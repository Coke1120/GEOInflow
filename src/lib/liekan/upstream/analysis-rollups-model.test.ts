// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./server', () => ({
  primary: vi.fn(),
  LiekanError: class extends Error {},
}));

import { analysisCapacity } from './analysis-rollups-db';
import {
  ANALYSIS_GLOBAL_LIMIT,
  ANALYSIS_SITE_LIMIT,
  analysisSafeNumber,
  DEFAULT_ANALYSIS_GLOBAL_LIMIT,
  DEFAULT_ANALYSIS_SITE_LIMIT,
  getAnalysisGlobalLimit,
  getAnalysisSiteLimit,
  hourCeil,
  hourFloor,
} from './analysis-rollups-model';

describe('exact analysis numeric and bucket boundaries', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses precision loss at the JSON number boundary', () => {
    expect(analysisSafeNumber('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => analysisSafeNumber('9007199254740992')).toThrow('analysis-count-overflow');
    expect(() => analysisSafeNumber(-1)).toThrow('analysis-count-overflow');
  });
  it('keeps UTC hours independent of a caller local timezone', () => {
    expect(hourFloor('2026-01-01T23:59:59+08:00').toISOString()).toBe('2026-01-01T15:00:00.000Z');
    expect(hourCeil('2026-01-01T23:59:59+08:00').toISOString()).toBe('2026-01-01T16:00:00.000Z');
  });

  it('defaults analysis capacity limits to 4 GiB per site and 8 GiB globally', () => {
    expect(DEFAULT_ANALYSIS_SITE_LIMIT).toBe(4 * 1024 ** 3);
    expect(DEFAULT_ANALYSIS_GLOBAL_LIMIT).toBe(8 * 1024 ** 3);
    expect(ANALYSIS_SITE_LIMIT).toBe(4 * 1024 ** 3);
    expect(ANALYSIS_GLOBAL_LIMIT).toBe(8 * 1024 ** 3);
    expect(getAnalysisSiteLimit({})).toBe(4 * 1024 ** 3);
    expect(getAnalysisGlobalLimit({})).toBe(8 * 1024 ** 3);
  });

  it('overrides limits with valid positive integer environment variables including site > global', async () => {
    expect(getAnalysisSiteLimit({ LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '6442450944' })).toBe(
      6442450944,
    );
    expect(getAnalysisGlobalLimit({ LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '17179869184' })).toBe(
      17179869184,
    );
    vi.stubEnv('LIEKAN_ANALYSIS_SITE_LIMIT_BYTES', String(16 * 1024 ** 3));
    vi.stubEnv('LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES', String(8 * 1024 ** 3));
    const tx = {
      $executeRawUnsafe: vi.fn(),
      $queryRawUnsafe: vi
        .fn()
        .mockResolvedValueOnce([{ bytes: 1024n }])
        .mockResolvedValueOnce([{ bytes: 2048n }]),
    };
    const cap = await analysisCapacity(tx, '11111111-1111-4111-8111-111111111111');
    expect(cap.siteLimit).toBe(16 * 1024 ** 3);
    expect(cap.globalLimit).toBe(8 * 1024 ** 3);
  });

  it('falls back to default limits on unset, empty, negative, non-integer, or unsafe values', () => {
    for (const invalid of [
      undefined,
      '',
      '   ',
      '0',
      '-1',
      '-1024',
      '1.5',
      '1024abc',
      'abc',
      'NaN',
      'Infinity',
      '0x100',
      '1e9',
      '9007199254740992',
    ]) {
      expect(getAnalysisSiteLimit({ LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: invalid })).toBe(
        4 * 1024 ** 3,
      );
      expect(getAnalysisGlobalLimit({ LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: invalid })).toBe(
        8 * 1024 ** 3,
      );
    }
  });
});
