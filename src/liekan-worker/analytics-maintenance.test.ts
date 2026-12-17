import { expect, it, vi } from 'vitest';
import { WarehouseConflict } from '../lib/liekan/warehouse/control-db';
import { runAnalyticsMaintenance } from './analytics-maintenance';

it('runs later maintenance after an earlier failure and logs only diagnostic metadata', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const pumpAnalysisBuilds = vi.fn(async () => {});
  try {
    await runAnalyticsMaintenance({
      bootstrapAnalysisHistory: async () => {
        throw new TypeError('private connection details');
      },
      pumpAnalysisBuilds,
    });

    expect(pumpAnalysisBuilds).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: 'analytics-maintenance-failed',
        step: 'bootstrapAnalysisHistory',
        errorType: 'TypeError',
      }),
    );
  } finally {
    log.mockRestore();
  }
});

it('rethrows WarehouseConflict so warehouse authority wrappers abort the stale run', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const pumpAnalysisBuilds = vi.fn(async () => {});
  try {
    await expect(
      runAnalyticsMaintenance({
        bootstrapAnalysisHistory: async () => {
          throw new WarehouseConflict('warehouse-authority-changed');
        },
        pumpAnalysisBuilds,
      }),
    ).rejects.toThrow('warehouse-authority-changed');

    expect(pumpAnalysisBuilds).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
