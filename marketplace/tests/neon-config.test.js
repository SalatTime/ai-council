import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProductionSafe,
  isNeonConfigured,
  mergeConfig,
  readRuntimeConfig,
  resolveMode,
} from "../js/config.js";
import { createServices } from "../js/services.js";
import { createMemoryStorage } from "../js/store.js";
import { config as previewConfig } from "../js/config.js";

const completeNeon = {
  neon: {
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
  },
};

test("the deployed preview selects the isolated Neon staging backend and keeps payments off", () => {
  assert.equal(previewConfig.mode, "neon");
  assert.equal(previewConfig.neon.authUrl, "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth");
  assert.equal(previewConfig.neon.dataApiUrl, "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1");
  assert.equal(previewConfig.flags.PAYMENT_ENABLED, false);
  assert.equal(previewConfig.flags.DEMO_SANDBOX_ENABLED, false);
});

test("auto mode uses the labelled demo only when no backend is configured", () => {
  assert.equal(resolveMode(mergeConfig()), "demo");
  assert.equal(resolveMode(mergeConfig(completeNeon)), "neon");
  assert.equal(isNeonConfigured(mergeConfig(completeNeon)), true);
});

test("partial Neon configuration is treated as intent and fails safe, not as demo", () => {
  const partial = mergeConfig({ neon: { authUrl: completeNeon.neon.authUrl, dataApiUrl: "" } });
  assert.equal(resolveMode(partial), "neon");
  assert.equal(isNeonConfigured(partial), false);
  const safety = assertProductionSafe(partial);
  assert.equal(safety.ok, false);
  assert.match(safety.problems.join(" "), /fail closed/i);
});

test("payments can never be enabled by configuration", () => {
  const safety = assertProductionSafe(mergeConfig({ flags: { PAYMENT_ENABLED: true } }));
  assert.equal(safety.ok, false);
  assert.match(safety.problems.join(" "), /PAYMENT_ENABLED/);
});

test("runtime config is read from a public-only global object", () => {
  const runtime = readRuntimeConfig({ MATCHBRIEF_CONFIG: completeNeon });
  assert.equal(runtime.neon.authUrl, completeNeon.neon.authUrl);
  assert.deepEqual(readRuntimeConfig({}), {});
});

test("services refuse to start with incomplete Neon configuration instead of falling back to demo", async () => {
  await assert.rejects(
    () => createServices({ overrides: { mode: "neon", neon: { authUrl: completeNeon.neon.authUrl, dataApiUrl: "" } } }),
    /fail closed|NEON_DATA_API_URL|https/i,
  );
});

test("services select the Neon store when both public URLs are configured", async () => {
  const services = await createServices({ overrides: { ...completeNeon, mode: "neon" } });
  assert.equal(services.mode, "neon");
  assert.equal(services.store.mode, "neon");
  assert.equal(services.payments.enabled, false);
});

test("services still provide the explicitly labelled demo sandbox", async () => {
  const services = await createServices({
    overrides: { mode: "demo", flags: { DEMO_SANDBOX_ENABLED: true } },
    seed: { providers: [] },
    storage: createMemoryStorage(),
  });
  assert.equal(services.mode, "demo");
  assert.equal(services.store.mode, "demo");
});
