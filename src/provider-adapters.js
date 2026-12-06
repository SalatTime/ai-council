/**
 * Server-side adapter contract for AI Council.
 *
 * The gateway receives adapters only through an injected registry. There is no
 * default adapter and no client-controlled fallback. This module deliberately
 * contains no network code: live adapters must be added and reviewed
 * separately after a provider is verified and human-approved.
 *
 * Optional `validatePreDispatch(input)` must be pure: it may reject a
 * deterministic model/auth/prompt mismatch but must never perform network I/O.
 * The gateway runs it before writing the durable dispatch marker so such a
 * rejection can release quota without holding the provider.
 */

const ADAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

function createDisabledError() {
  const error = new Error("LIVE_CONNECTORS_DISABLED");
  error.dispatchState = "not_sent";
  return error;
}

export function createDisabledAdapter() {
  return Object.freeze({
    async validatePreDispatch() {
      throw createDisabledError();
    },
    async complete() {
      throw createDisabledError();
    },
  });
}

export function createDisabledAdapters() {
  return Object.freeze({
    get(adapterId) {
      if (typeof adapterId !== "string" || adapterId.length === 0) return null;
      return createDisabledAdapter();
    },
  });
}

function validateAdapter(adapter, adapterId) {
  if (!adapter || typeof adapter !== "object" || typeof adapter.complete !== "function") {
    throw new TypeError("Adapter " + adapterId + " does not implement complete().");
  }
  return adapter;
}

/**
 * Builds a server-side adapter allowlist. Unknown ids resolve to null so the
 * gateway skips the candidate instead of falling back to another adapter.
 */
export function createAdapterRegistry(entries = []) {
  if (!Array.isArray(entries)) throw new TypeError("Adapter entries must be an array.");

  const adapters = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      throw new TypeError("Adapter entry must be an object.");
    }
    const { adapterId, adapter } = entry;
    if (typeof adapterId !== "string" || !ADAPTER_ID_PATTERN.test(adapterId)) {
      throw new TypeError("Invalid adapter id.");
    }
    if (adapters.has(adapterId)) {
      throw new TypeError("Duplicate adapter id: " + adapterId);
    }
    adapters.set(adapterId, validateAdapter(adapter, adapterId));
  }

  return Object.freeze({
    get(adapterId) {
      if (typeof adapterId !== "string" || adapterId.length === 0) return null;
      return adapters.get(adapterId) ?? null;
    },
  });
}
