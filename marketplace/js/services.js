import {
  DEFAULT_CONFIG,
  assertProductionSafe,
  isAppwriteConfigured,
  mergeConfig,
  readRuntimeConfig,
  resolveMode,
} from "./config.js";
import { createAppwriteStore } from "./appwrite-store.js";
import { createNeonStore } from "./neon-store.js";
import { createBrowserStorage, createDemoStore } from "./store.js";
import { createPaymentService } from "./payments.js";

async function loadSeed(fetchImpl) {
  const response = await fetchImpl(new URL("../data/providers.seed.json", import.meta.url));
  if (!response.ok) throw new Error("Could not load the provider seed data.");
  return response.json();
}

export async function createServices({ overrides = {}, fetchImpl = globalThis.fetch, storage, seed } = {}) {
  const config = mergeConfig({ ...readRuntimeConfig(), ...overrides });
  const safety = assertProductionSafe(config);
  if (!safety.ok) throw new Error(safety.problems.join(" "));
  const mode = resolveMode(config);
  let store;
  if (mode === "neon") {
    // Throws when the public Neon URLs are incomplete. It never falls back to demo data.
    store = createNeonStore({ config, fetchImpl });
  } else if (mode === "appwrite" && isAppwriteConfigured(config)) {
    store = createAppwriteStore({ config, fetchImpl });
  } else {
    const seedData = seed || (await loadSeed(fetchImpl));
    store = createDemoStore({
      seedProviders: seedData.providers || seedData,
      storage: storage || createBrowserStorage(),
    });
  }
  const payments = createPaymentService({
    flags: config.flags,
    audit: (action, detail) => {
      if (typeof store.audit === "function") store.audit(action, null, "billing", null, JSON.stringify(detail));
    },
  });
  return { config, mode, store, payments };
}
