import { probeAnalysisExpansion } from '../lib/liekan/upstream/analysis-expansion';
import { pumpDashboardDemand } from '../lib/liekan/upstream/dashboard-snapshots';
import {
  ANALYSIS_QUERY_QUEUE,
  ANALYSIS_BUILD_QUEUE,
} from '../lib/liekan/upstream/analysis-query-model';
import {
  pumpAnalysisQueries,
  processAnalysisQueryDelivery,
} from '../lib/liekan/upstream/analysis-queries';
import {
  pumpAnalysisBuilds,
  processAnalysisBuild,
} from '../lib/liekan/upstream/analysis-build-queue';
import {
  reconcileAnalysisRollups,
  bootstrapAnalysisHistory,
} from '../lib/liekan/upstream/analysis-rollups-worker';
import { withAnalysisPermit } from '../lib/liekan/upstream/analysis-background';
import {
  GEO_SNAPSHOT_QUEUE,
  processGeoSnapshotDelivery,
  reconcileGeoSnapshots,
  type GeoSnapshotJob,
} from '../lib/liekan/upstream/geo-weight-snapshots';
import { writeFile } from 'node:fs/promises';
import { PgBoss } from 'pg-boss';
import { QUEUE_SCHEMA } from '../lib/liekan/log-ingestion/queue';
import {
  ANALYTICS_QUEUE,
  type AnalyticsRefreshJob,
  pumpAnalyticsHot,
} from '../lib/liekan/upstream/analytics-hot';
import { analyticsRedis } from '../lib/liekan/upstream/analytics-redis';
import prisma from '../lib/prisma';
import { processAnalyticsRefresh, readAnalyticsHotStrongVersion } from './analytics-refresh';
import { runAnalyticsMaintenance } from './analytics-maintenance';

const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: QUEUE_SCHEMA,
  migrate: false,
  max: 2,
  schedule: false,
  supervise: true,
});
boss.on('error', () => console.error('Liekan analytics queue unavailable'));
let stopped = false,
  pumping = false;
async function pump() {
  if (stopped || pumping) return;
  pumping = true;
  try {
    await runAnalyticsMaintenance({
      bootstrapAnalysisHistory,
      reconcileAnalysisRollups,
      pumpDashboardDemand,
      pumpAnalysisQueries: () => pumpAnalysisQueries(boss),
      pumpAnalysisBuilds: () => pumpAnalysisBuilds(boss),
      pumpAnalyticsHot: () => pumpAnalyticsHot(boss, readAnalyticsHotStrongVersion),
    });
  } finally {
    pumping = false;
  }
}
await boss.start();
await boss.work<GeoSnapshotJob>(
  GEO_SNAPSHOT_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 },
  async jobs => {
    for (const job of jobs) if (!stopped) await processGeoSnapshotDelivery(job, boss);
  },
);
const geoMaintenance = setInterval(() => {
  if (!stopped) {
    void runAnalyticsMaintenance({ reconcileGeoSnapshots: () => reconcileGeoSnapshots(boss) });
    void runAnalyticsMaintenance({ probeAnalysisExpansion });
  }
}, 60000);
void runAnalyticsMaintenance({ reconcileGeoSnapshots: () => reconcileGeoSnapshots(boss) });
await boss.work<AnalyticsRefreshJob>(
  ANALYTICS_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 },
  async jobs => {
    for (const job of jobs)
      if (!stopped) await withAnalysisPermit('preheat', () => processAnalyticsRefresh(job.data));
  },
);
await boss.work<{ id: string }>(
  ANALYSIS_QUERY_QUEUE,
  { localConcurrency: 2, batchSize: 1, pollingIntervalSeconds: 1, includeMetadata: true },
  async jobs => {
    for (const job of jobs) if (!stopped) await processAnalysisQueryDelivery(job, boss);
  },
);
await boss.work<{ id: string; kind: 'history' | 'incremental' }>(
  ANALYSIS_BUILD_QUEUE,
  { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 },
  async jobs => {
    for (const job of jobs)
      if (!stopped)
        await processAnalysisBuild(job.data.id, job.data.kind, { shouldStop: () => stopped });
  },
);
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
    stopped = true;
    clearInterval(maintenance);
    clearInterval(geoMaintenance);
    clearInterval(heartbeat);
    await boss.stop({ graceful: true });
    analyticsRedis.close();
    await prisma.client.$disconnect();
    process.exit(0);
  });
