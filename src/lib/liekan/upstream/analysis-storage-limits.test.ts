// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

it('keeps the 4 GiB / 8 GiB defaults and permits a bounded capacity expansion', async () => {
  const { readAnalysisStorageLimits } = await import('./analysis-storage-limits');
  expect(readAnalysisStorageLimits({})).toEqual({
    siteLimit: 4 * 1024 ** 3,
    globalLimit: 8 * 1024 ** 3,
  });
  expect(
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: '   ',
      LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '',
    }),
  ).toEqual({
    siteLimit: 4 * 1024 ** 3,
    globalLimit: 8 * 1024 ** 3,
  });
  expect(
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '2048',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: '16384',
    }),
  ).toEqual({ siteLimit: 2 * 1024 ** 3, globalLimit: 16 * 1024 ** 3 });
});
it.each(['0', '-1', '1.5', 'Infinity', 'NaN', '9007199254740991', '32', '511'])(
  'rejects invalid site capacity %s',
  async value => {
    const { readAnalysisStorageLimits } = await import('./analysis-storage-limits');
    expect(() => readAnalysisStorageLimits({ LIEKAN_ANALYSIS_SITE_LIMIT_MIB: value })).toThrow(
      'LIEKAN_ANALYSIS_SITE_LIMIT_MIB',
    );
  },
);
it('rejects a global budget that cannot cover a site or the result reserve', async () => {
  const { readAnalysisStorageLimits } = await import('./analysis-storage-limits');
  for (const value of ['128', '512', '2047'])
    expect(() => readAnalysisStorageLimits({ LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: value })).toThrow(
      'LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB',
    );
  expect(() =>
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '16384',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: '8192',
    }),
  ).toThrow('LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB');
});
it('supports deprecated *_LIMIT_BYTES as fallback, prefers *_LIMIT_MIB, and deduplicates warnings', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { readAnalysisStorageLimits } = await import('./analysis-storage-limits');

  expect(
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '6442450944',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '17179869184',
    }),
  ).toEqual({
    siteLimit: 6442450944,
    globalLimit: 17179869184,
  });
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenNthCalledWith(
    1,
    '[liekan] DEPRECATED: LIEKAN_ANALYSIS_SITE_LIMIT_BYTES is deprecated; migrate to LIEKAN_ANALYSIS_SITE_LIMIT_MIB=6144 (scheduled for removal in next minor release).',
  );
  expect(warn).toHaveBeenNthCalledWith(
    2,
    '[liekan] DEPRECATED: LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES is deprecated; migrate to LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB=16384 (scheduled for removal in next minor release).',
  );

  // Repeated fallback reads in the same process must not spam logs.
  readAnalysisStorageLimits({
    LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '6442450944',
    LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '17179869184',
  });
  expect(warn).toHaveBeenCalledTimes(2);

  // *_LIMIT_MIB takes precedence over *_LIMIT_BYTES.
  expect(
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '2048',
      LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '6442450944',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: '8192',
      LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '17179869184',
    }),
  ).toEqual({
    siteLimit: 2 * 1024 ** 3,
    globalLimit: 8 * 1024 ** 3,
  });
  expect(warn).toHaveBeenCalledTimes(4);
  expect(warn).toHaveBeenNthCalledWith(
    3,
    '[liekan] DEPRECATED: LIEKAN_ANALYSIS_SITE_LIMIT_BYTES ignored because LIEKAN_ANALYSIS_SITE_LIMIT_MIB is set; remove LIEKAN_ANALYSIS_SITE_LIMIT_BYTES from .env.',
  );

  // Unilateral large *_SITE_LIMIT_BYTES raises globalLimit to preserve globalLimit >= siteLimit.
  expect(
    readAnalysisStorageLimits({
      LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: String(16 * 1024 ** 3),
    }),
  ).toEqual({
    siteLimit: 16 * 1024 ** 3,
    globalLimit: 16 * 1024 ** 3,
  });

  // Invalid or below-minimum *_BYTES safely falls back to 4 GiB / 8 GiB defaults.
  for (const invalid of ['0', '-1', '1.5', 'abc', '9007199254740992', String(100 * 1024 ** 2)]) {
    expect(
      readAnalysisStorageLimits({
        LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: invalid,
        LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: invalid,
      }),
    ).toEqual({
      siteLimit: 4 * 1024 ** 3,
      globalLimit: 8 * 1024 ** 3,
    });
  }
});
it('retains construction headroom below the recovery line at the smallest valid budgets', async () => {
  const { readAnalysisStorageLimits } = await import('./analysis-storage-limits');
  const { hasAnalysisBuildCapacity, storageHistoryAllowed } = await import('./storage-capacity');
  const limits = readAnalysisStorageLimits({
    LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '512',
    LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: '2048',
  });
  const capacity = {
    ...limits,
    siteBytes: String(Math.floor(limits.siteLimit * 0.89)),
    globalBytes: String(Math.floor(limits.globalLimit * 0.89)),
  };
  expect(storageHistoryAllowed(capacity)).toBe(true);
  expect(hasAnalysisBuildCapacity(capacity)).toBe(true);
});
it('uses the configured capacity for build admission and both SQL thresholds', async () => {
  vi.stubEnv('LIEKAN_ANALYSIS_SITE_LIMIT_MIB', '2048');
  vi.stubEnv('LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB', '16384');
  vi.resetModules();
  const limits = await import('./analysis-storage-limits');
  const { hasAnalysisBuildCapacity, storageHistorySiteAllowedSql, storageSitePressureSql } =
    await import('./storage-capacity');
  expect(storageHistorySiteAllowedSql).toContain(`${limits.ANALYSIS_SITE_LIMIT}::bigint*90`);
  expect(storageSitePressureSql).toContain(`${limits.ANALYSIS_SITE_LIMIT}::bigint*80`);
  expect(
    hasAnalysisBuildCapacity({
      siteBytes: String(1014 * 1024 ** 2),
      globalBytes: '0',
      siteLimit: limits.ANALYSIS_SITE_LIMIT,
      globalLimit: limits.ANALYSIS_GLOBAL_LIMIT,
    }),
  ).toBe(true);
});
