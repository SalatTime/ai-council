import { DEFAULT_CONFIG, isAppwriteConfigured, mergeConfig, resolveMode } from "./config.js";
import { createAppwriteStore } from "./appwrite-store.js";
import { createBrowserStorage, createDemoStore } from "./store.js";
import { createPaymentService } from "./payments.js";

async function loadSeed(fetchImpl) {
  const response = await fetchImpl(new URL("../data/providers.seed.json", import.meta.url));
  if (!response.ok) throw new Error("Could not load the provider seed data.");
  return response.json();
}

export async function createServices({ overrides = {}, fetchImpl = globalThis.fetch, storage, seed } = {}) {
  const config = mergeConfig({ ...DEFAULT_CONFIG, ...overrides });
  const mode = resolveMode(config);
  let store;
  if (mode === "appwrite" && isAppwriteConfigured(config)) {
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
