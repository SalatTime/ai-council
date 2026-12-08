import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  assertProductionSafe,
  describeEnvironment,
  findPublicConfigSecrets,
  mergeConfig,
  validatePublicConfig,
} from "../js/config.js";
import { createServices } from "../js/services.js";
import { matchSummaryText } from "../js/matching.js";
import { scanSource } from "../../scripts/check-marketplace-public-config.mjs";

const STAGING = {
  mode: "neon",
  neon: {
    authUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    dataApiUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
  },
  flags: { PAYMENT_ENABLED: false },
};

test("an absent public config is a truthful demo, not a live connection", () => {
  assert.deepEqual(validatePublicConfig({}), { ok: true, problems: [] });
  const environment = describeEnvironment(mergeConfig());
  assert.equal(environment.state, "demo");
  assert.match(environment.message, /Nothing is saved to a remote database/i);
});

test("a complete public Neon config validates and reports a live environment", () => {
  assert.deepEqual(validatePublicConfig(STAGING), { ok: true, problems: [] });
  const environment = describeEnvironment(mergeConfig(STAGING));
  assert.equal(environment.state, "live");
  assert.match(environment.message, /Neon staging is connected/i);
  assert.match(environment.message, /contact details are shared only after/i);
});

test("partial Neon config fails closed and is never downgraded to demo", () => {
  const result = validatePublicConfig({ mode: "neon", neon: { authUrl: STAGING.neon.authUrl, dataApiUrl: "" } });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /NEON_DATA_API_URL is missing/);

  const environment = describeEnvironment(mergeConfig({ neon: { authUrl: STAGING.neon.authUrl } }));
  assert.equal(environment.state, "misconfigured");
  assert.match(environment.message, /stopped before connecting/i);
  assert.equal(assertProductionSafe(mergeConfig({ neon: { authUrl: STAGING.neon.authUrl } })).ok, false);
});

test("a credential in the public config is rejected by key name without echoing the value", () => {
  const secrets = findPublicConfigSecrets({
    mode: "neon",
    neon: { authUrl: STAGING.neon.authUrl, dataApiUrl: STAGING.neon.dataApiUrl, apiKey: "not-a-real-key" },
  });
  assert.deepEqual(secrets, ["MATCHBRIEF_CONFIG.neon.apiKey"]);

  const result = validatePublicConfig({
    mode: "neon",
    neon: { ...STAGING.neon, apiKey: "not-a-real-key" },
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /MATCHBRIEF_CONFIG\.neon\.apiKey/);
  assert.equal(result.problems.join(" ").includes("not-a-real-key"), false, "the value must never be repeated");
});

test("a database URL pasted into a public value is rejected", () => {
  const result = validatePublicConfig({ neon: { authUrl: "postgresql://user:secret@host/db", dataApiUrl: "" } });
  assert.equal(result.ok, false);
  assert.equal(result.problems.some((problem) => /credential/i.test(problem)), true);
});

test("mixing two Neon endpoints is rejected so branches cannot be mixed", () => {
  const result = validatePublicConfig({
    mode: "neon",
    neon: {
      authUrl: "https://ep-winter-pond-bhi21lol.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
      dataApiUrl: STAGING.neon.dataApiUrl,
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /different Neon endpoints/);
});

test("public URLs with credentials or query strings are rejected", () => {
  for (const bad of [
    "https://user:pass@ep-x.neonauth.example/db/auth",
    "https://ep-x.neonauth.example/db/auth?token=1",
    "http://ep-x.neonauth.example/db/auth",
  ]) {
    assert.equal(validatePublicConfig({ mode: "neon", neon: { authUrl: bad, dataApiUrl: STAGING.neon.dataApiUrl } }).ok, false, bad);
  }
});

test("services refuse to start from a credential-bearing public config", async () => {
  await assert.rejects(
    () => createServices({ overrides: { mode: "neon", neon: { ...STAGING.neon, serviceKey: "nope" } } }),
    /credential/i,
  );
});

test("an unreachable configured backend is reported instead of a live banner", () => {
  const environment = describeEnvironment(mergeConfig(STAGING), { reachable: false });
  assert.equal(environment.state, "unreachable");
  assert.match(environment.message, /demo data is not shown/i);
});

test("the public config guard rejects credential shapes and unknown public keys", () => {
  assert.deepEqual(scanSource("/repo/marketplace/runtime-config.js", "window.MATCHBRIEF_CONFIG = { mode: 'neon' };"), []);
  const problems = scanSource(
    "/repo/marketplace/runtime-config.js",
    'window.MATCHBRIEF_CONFIG = { neon: { authUrl: "https://a.example", dataApiUrl: "https://b.example" }, serviceRole: "abc" };',
  );
  assert.equal(problems.length > 0, true);
  assert.equal(problems.some((problem) => problem.includes("serviceRole")), true);

  const dbUrl = scanSource("/repo/marketplace/js/x.js", 'const url = "postgresql://user:pass@db.example/neondb";');
  assert.deepEqual(dbUrl, ["/repo/marketplace/js/x.js: postgres-url-with-credentials"]);
});

test("the committed public configuration passes the guard", async () => {
  for (const file of ["../runtime-config.js", "../neon/runtime-config.example.js"]) {
    const url = new URL(file, import.meta.url);
    assert.deepEqual(scanSource(url.pathname, await readFile(url, "utf8")), [], url.pathname);
  }
});

test("the match summary never renders an undefined eligible count", () => {
  const neonMeta = { matchingVersion: "rules-v1-sql", threshold: 45, limit: 3, returned: 1 };
  assert.equal(matchSummaryText(neonMeta), "Matching rules-v1-sql · threshold 45 · 1 of 1 eligible providers shown.");
  assert.match(matchSummaryText({}), /^Matching rules-v1 · threshold 45 · 0 of 0 eligible providers shown\.$/);
});
