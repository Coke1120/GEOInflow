type StorageEnvironment = Record<string, string | undefined>;
const mib = 1024 ** 2;

export const DEFAULT_ANALYSIS_SITE_LIMIT_MIB = 4096;
export const DEFAULT_ANALYSIS_GLOBAL_LIMIT_MIB = 8192;
export const MINIMUM_ANALYSIS_SITE_LIMIT_MIB = 512;
export const MINIMUM_ANALYSIS_GLOBAL_LIMIT_MIB = 2048;
export const DEFAULT_ANALYSIS_SITE_LIMIT = DEFAULT_ANALYSIS_SITE_LIMIT_MIB * mib;
export const DEFAULT_ANALYSIS_GLOBAL_LIMIT = DEFAULT_ANALYSIS_GLOBAL_LIMIT_MIB * mib;

const warnedDeprecations = new Set<string>();

function warnDeprecationOnce(key: string, message: string) {
  if (warnedDeprecations.has(key)) return;
  warnedDeprecations.add(key);
  console.warn(message);
}

type LimitSource = 'mib' | 'bytes' | 'default';

/** Read once per process; web and workers receive the same installation settings. */
export function readAnalysisStorageLimits(env: StorageEnvironment = process.env) {
  const readScope = (
    mibKey: 'LIEKAN_ANALYSIS_SITE_LIMIT_MIB' | 'LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB',
    bytesKey: 'LIEKAN_ANALYSIS_SITE_LIMIT_BYTES' | 'LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES',
    fallbackMib: number,
    minimumMib: number,
  ): { value: number; source: LimitSource } => {
    const rawMib = env[mibKey];
    const trimmedMib = typeof rawMib === 'string' ? rawMib.trim() : '';
    const rawBytes = env[bytesKey];
    const trimmedBytes = typeof rawBytes === 'string' ? rawBytes.trim() : '';

    if (rawMib !== undefined && trimmedMib !== '') {
      const value = Number(trimmedMib);
      if (!/^\d+$/.test(trimmedMib) || !Number.isSafeInteger(value * mib) || value < minimumMib)
        throw new Error(
          `Invalid ${mibKey}: expected an integer MiB capacity of at least ${minimumMib}`,
        );
      if (trimmedBytes !== '') {
        warnDeprecationOnce(
          `ignored:${bytesKey}`,
          `[liekan] DEPRECATED: ${bytesKey} ignored because ${mibKey} is set; remove ${bytesKey} from .env.`,
        );
      }
      return { value: value * mib, source: 'mib' };
    }

    if (rawBytes !== undefined && trimmedBytes !== '') {
      const parsed = Number(trimmedBytes);
      if (
        /^\d+$/.test(trimmedBytes) &&
        Number.isSafeInteger(parsed) &&
        parsed >= minimumMib * mib
      ) {
        warnDeprecationOnce(
          `bytes:${bytesKey}`,
          `[liekan] DEPRECATED: ${bytesKey} is deprecated; migrate to ${mibKey}=${Math.ceil(parsed / mib)} (scheduled for removal in next minor release).`,
        );
        return { value: parsed, source: 'bytes' };
      }
      warnDeprecationOnce(
        `invalid-bytes:${bytesKey}`,
        `[liekan] DEPRECATED: ${bytesKey} is invalid or below ${minimumMib} MiB; falling back to default ${fallbackMib} MiB.`,
      );
      return { value: fallbackMib * mib, source: 'default' };
    }

    return { value: fallbackMib * mib, source: 'default' };
  };

  // Keep the fixed result reserves below the 10% recovery headroom.
  const site = readScope(
    'LIEKAN_ANALYSIS_SITE_LIMIT_MIB',
    'LIEKAN_ANALYSIS_SITE_LIMIT_BYTES',
    DEFAULT_ANALYSIS_SITE_LIMIT_MIB,
    MINIMUM_ANALYSIS_SITE_LIMIT_MIB,
  );
  const global = readScope(
    'LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB',
    'LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES',
    DEFAULT_ANALYSIS_GLOBAL_LIMIT_MIB,
    MINIMUM_ANALYSIS_GLOBAL_LIMIT_MIB,
  );

  let globalLimit = global.value;
  if (globalLimit < site.value) {
    if (site.source === 'mib' || global.source === 'mib')
      throw new Error('Invalid LIEKAN_ANALYSIS_GLOBAL_LIMIT_MIB: must cover the site capacity');
    globalLimit = Math.max(globalLimit, site.value);
    warnDeprecationOnce(
      'clamped:LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES',
      `[liekan] DEPRECATED: LIEKAN_ANALYSIS_GLOBAL_LIMIT_BYTES adjusted to ${Math.ceil(globalLimit / mib)} MiB to cover LIEKAN_ANALYSIS_SITE_LIMIT_BYTES; migrate both to *_LIMIT_MIB.`,
    );
  }
  return { siteLimit: site.value, globalLimit };
}

export function getAnalysisSiteLimit(env: StorageEnvironment = process.env): number {
  return readAnalysisStorageLimits(env).siteLimit;
}

export function getAnalysisGlobalLimit(env: StorageEnvironment = process.env): number {
  return readAnalysisStorageLimits(env).globalLimit;
}

export const { siteLimit: ANALYSIS_SITE_LIMIT, globalLimit: ANALYSIS_GLOBAL_LIMIT } =
  readAnalysisStorageLimits();
