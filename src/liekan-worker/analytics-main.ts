import { writeFile } from 'node:fs/promises';
import { PgBoss } from 'pg-boss';
import { closeQueue, QUEUE_SCHEMA } from '../lib/liekan/log-ingestion/queue';
import { withAnalysisPermit } from '../lib/liekan/upstream/analysis-background';
import {
  processAnalysisBuild,
  pumpAnalysisBuilds,
} from '../lib/liekan/upstream/analysis-build-queue';
import { probeAnalysisExpansion } from '../lib/liekan/upstream/analysis-expansion';
import {
  processAnalysisQueryDelivery,
  pumpAnalysisQueries,
} from '../lib/liekan/upstream/analysis-queries';
import {
  ANALYSIS_BUILD_QUEUE,
  ANALYSIS_QUERY_QUEUE,
} from '../lib/liekan/upstream/analysis-query-model';
import {
  bootstrapAnalysisHistory,
  reconcileAnalysisRollups,
} from '../lib/liekan/upstream/analysis-rollups-worker';
import { pumpAnalyticsEngine } from '../lib/liekan/upstream/analytics-engine-worker';
import {
  ANALYTICS_QUEUE,
  type AnalyticsRefreshJob,
  pumpAnalyticsHot,
} from '../lib/liekan/upstream/analytics-hot';
import { maintainAnalyticsInputSummaries } from '../lib/liekan/upstream/analytics-input-summary';
import { analyticsRedis } from '../lib/liekan/upstream/analytics-redis';
import { pumpDashboardDemand } from '../lib/liekan/upstream/dashboard-snapshots';
import {
  GEO_SNAPSHOT_QUEUE,
  type GeoSnapshotJob,
  processGeoSnapshotDelivery,
  processGeoSnapshotJob,
  reconcileGeoSnapshots,
} from '../lib/liekan/upstream/geo-weight-snapshots';
import { pumpStorageRetention } from '../lib/liekan/upstream/storage-retention';
import {
  warehouseEnabled,
  withinWarehouseAuthority,
} from '../lib/liekan/warehouse/authority-routing';
import { closeWarehouseProcessResources } from '../lib/liekan/warehouse/process-resources';
import prisma from '../lib/prisma';
import { runAnalyticsMaintenance } from './analytics-maintenance';
import { processAnalyticsRefresh, readAnalyticsHotStrongVersion } from './analytics-refresh';

const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: QUEUE_SCHEMA,
  migrate: false,
  max: 2,
  schedule: false,
  supervise: true,
});
boss.on('error', () => console.error('Liekan analytics queue unavailable'));
let stopped = false;
const shutdown = new AbortController();
let pumping: Promise<void> | undefined;
async function pump() {
  if (stopped || pumping) return;
  pumping = withinWarehouseAuthority(pumpSelected)
    .catch(() => console.info('analytics_maintenance_deferred'))
    .finally(() => {
      pumping = undefined;
    });
}
async function pumpSelected() {
  if (stopped) return;
  if (warehouseEnabled()) return;
  await runAnalyticsMaintenance({
    pumpAnalysisQueriesInitial: () => pumpAnalysisQueries(boss),
    bootstrapAnalysisHistory,
    pumpAnalysisQueriesAfterBootstrap: () => pumpAnalysisQueries(boss),
    reconcileAnalysisRollups,
    pumpDashboardDemand: () => pumpDashboardDemand(() => pumpAnalysisQueries(boss)),
    pumpAnalysisQueriesAfterDemand: () => pumpAnalysisQueries(boss),
    pumpAnalysisBuilds: () => pumpAnalysisBuilds(boss),
    pumpAnalyticsHot: () => pumpAnalyticsHot(boss, readAnalyticsHotStrongVersion),
    maintainAnalyticsInputSummaries,
  });
}
await boss.start();
let storageScheduledAt = Date.now();
const storageMaintenance = setInterval(() => {
  const schedule = Date.now() - storageScheduledAt >= 60000;
  if (schedule) storageScheduledAt = Date.now();
  if (!stopped)
    void pumpStorageRetention(boss, { schedule, manualOnly: !schedule }).catch(() =>
      console.info('storage_cleanup_deferred'),
    );
}, 5000);
void pumpStorageRetention(boss).catch(() => console.info('storage_cleanup_deferred'));
await boss.work<GeoSnapshotJob>(
  GEO_SNAPSHOT_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1, includeMetadata: true },
  async jobs => {
    for (const job of jobs)
      if (!stopped) {
        await withinWarehouseAuthority(async () => {
          if (warehouseEnabled()) await processGeoSnapshotJob(job.data, boss);
          else await processGeoSnapshotDelivery(job, boss);
        });
      }
  },
);
const geoMaintenance = setInterval(() => {
  if (!stopped) {
    void withinWarehouseAuthority(() => reconcileGeoSnapshots(boss)).catch(() => {});
    void withinWarehouseAuthority(async () => {
      if (!warehouseEnabled()) await probeAnalysisExpansion();
    }).catch(() => {});
  }
}, 60000);
void withinWarehouseAuthority(() => reconcileGeoSnapshots(boss)).catch(() => {});
await boss.work<AnalyticsRefreshJob>(
  ANALYTICS_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 },
  async jobs => {
    for (const job of jobs)
      if (!stopped)
        await withinWarehouseAuthority(async () => {
          if (!warehouseEnabled())
            await withAnalysisPermit('preheat', () => processAnalyticsRefresh(job.data));
        });
  },
);
await boss.work<{ id: string }>(
  ANALYSIS_QUERY_QUEUE,
  { localConcurrency: 2, batchSize: 1, pollingIntervalSeconds: 1, includeMetadata: true },
  async jobs => {
    for (const job of jobs)
      if (!stopped)
        await withinWarehouseAuthority(async () => {
          if (!warehouseEnabled()) await processAnalysisQueryDelivery(job, boss);
        });
  },
);
await boss.work<{ id: string; kind: 'history' | 'incremental' }>(
  ANALYSIS_BUILD_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 },
  async jobs => {
    for (const job of jobs)
      if (!stopped)
        await withinWarehouseAuthority(async () => {
          if (!warehouseEnabled())
            await processAnalysisBuild(job.data.id, job.data.kind, { shouldStop: () => stopped });
        });
  },
);
const engineMaintenance = setInterval(() => {
  void pumpAnalyticsEngine().catch(() => {});
}, 5000);
void pumpAnalyticsEngine().catch(() => {});
const maintenance = setInterval(() => {
  void pump();
}, 5000);
void pump();
const heartbeat = setInterval(() => {
  void writeFile('/tmp/liekan-analytics-worker-heartbeat', String(Date.now()), { mode: 0o600 });
}, 30000);
await writeFile('/tmp/liekan-analytics-worker-heartbeat', String(Date.now()), { mode: 0o600 });
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, async () => {
    if (stopped) return;
    stopped = true;
    shutdown.abort();
    clearInterval(maintenance);
    clearInterval(engineMaintenance);
    clearInterval(geoMaintenance);
    clearInterval(heartbeat);
    clearInterval(storageMaintenance);
    await boss.stop({ graceful: true });
    await pumping;
    analyticsRedis.close();
    await Promise.all([closeWarehouseProcessResources(), closeQueue()]);
    await prisma.client.$disconnect();
    process.exit(0);
  });
