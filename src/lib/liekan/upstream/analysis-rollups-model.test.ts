// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    vi.restoreAllMocks();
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
  it('delegates wrapper getters to MiB precedence over deprecated byte env vars', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      getAnalysisSiteLimit({
        LIEKAN_ANALYSIS_SITE_LIMIT_MIB: '2048',
        LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: '6442450944',
      }),
    ).toBe(2 * 1024 ** 3);
    expect(
      getAnalysisGlobalLimit({
        LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES: '17179869184',
      }),
    ).toBe(17179869184);
    expect(
      getAnalysisSiteLimit({
        LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: String(16 * 1024 ** 3),
      }),
    ).toBe(16 * 1024 ** 3);
    expect(
      getAnalysisGlobalLimit({
        LIEKAN_ANALYSIS_SITE_LIMIT_BYTES: String(16 * 1024 ** 3),
      }),
    ).toBe(16 * 1024 ** 3);
    expect(warn).toHaveBeenCalled();
  });
});
