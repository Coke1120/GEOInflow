import { expect, it, vi } from 'vitest';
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
