/* global __FEATURE_CL_COLLECTION_SCANNER__, __FEATURE_CL_QUICK_COMPS__ */

export const FEATURE_STORAGE_PREFIX = 'psa_cf_flag_';

/**
 * Compile-time feature flags.
 * Production builds inject `false` via esbuild `define`, enabling full dead-code
 * elimination of experimental modules. Experimental builds (`--experimental`)
 * inject `true`. Guarded with `typeof` so direct Node ESM test imports work.
 *
 * For guaranteed esbuild tree-shaking in production builds, guard experimental
 * entry points with the compile-time symbol directly:
 *   `if (typeof __FEATURE_CL_COLLECTION_SCANNER__ !== 'undefined' && __FEATURE_CL_COLLECTION_SCANNER__ && isFeatureEnabled('clCollectionScanner'))`
 */
export const FEATURE_CL_COLLECTION_SCANNER =
  typeof __FEATURE_CL_COLLECTION_SCANNER__ !== 'undefined' && !!__FEATURE_CL_COLLECTION_SCANNER__;

export const FEATURE_CL_QUICK_COMPS =
  typeof __FEATURE_CL_QUICK_COMPS__ !== 'undefined' && !!__FEATURE_CL_QUICK_COMPS__;

export const COMPILED_FEATURES = /* @__PURE__ */ Object.freeze({
  clCollectionScanner: FEATURE_CL_COLLECTION_SCANNER,
  clQuickComps: FEATURE_CL_QUICK_COMPS,
});

/**
 * Read an optional runtime boolean override from localStorage (`psa_cf_flag_<name>`).
 * Returns `true`, `false`, or `null` when unset or unreadable.
 */
export function readFeatureOverride(name, storage) {
  const store = storage !== undefined
    ? storage
    : (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store || typeof store.getItem !== 'function') return null;
  try {
    const raw = store.getItem(`${FEATURE_STORAGE_PREFIX}${name}`);
    if (raw == null) return null;
    const norm = String(raw).trim().toLowerCase();
    if (norm === '0' || norm === 'false' || norm === 'off') return false;
    if (norm === '1' || norm === 'true' || norm === 'on') return true;
  } catch {
    // Ignore storage access errors (sandboxed frames / private browsing).
  }
  return null;
}

/**
 * Runtime feature check gated by compile-time availability.
 * Always returns `false` when the feature is not compiled into the bundle.
 */
export function isFeatureEnabled(name, storage, defaultEnabled = true) {
  if (name === 'clCollectionScanner') {
    if (!FEATURE_CL_COLLECTION_SCANNER) return false;
  } else if (name === 'clQuickComps') {
    if (!FEATURE_CL_QUICK_COMPS) return false;
  } else {
    return false;
  }
  const override = readFeatureOverride(name, storage);
  return override !== null ? override : Boolean(defaultEnabled);
}
