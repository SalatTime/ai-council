import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  assertProductionSafe,
  describeEnvironment,
  findPublicConfigSecrets,
  isNeonConfigured,
  mergeConfig,
  parseNeonPublicUrl,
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

test("arbitrary https hosts are refused: credentials must only go to a Neon-managed endpoint", () => {
  const arbitrary = {
    mode: "neon",
    neon: { authUrl: "https://evil.example/auth", dataApiUrl: "https://evil.example/rest/v1" },
  };
  const result = validatePublicConfig(arbitrary);
  assert.equal(result.ok, false, "both URLs being valid https URLs is not enough");
  assert.match(result.problems.join(" "), /NEON_AUTH_URL must be a Neon-managed Auth endpoint/);
  assert.match(result.problems.join(" "), /NEON_DATA_API_URL must be a Neon-managed Data API endpoint/);
  assert.equal(isNeonConfigured(arbitrary), false);
});

test("lookalike host suffixes never pass the endpoint check", () => {
  for (const [authUrl, dataApiUrl] of [
    ["https://ep-x.neonauth.attacker.example/auth", "https://ep-x.apirest.attacker.example/rest/v1"],
    ["https://ep-x.neonauth.neon.tech.attacker.example/auth", "https://ep-x.apirest.neon.tech.attacker.example/rest/v1"],
    ["https://ep-x.neonauth.attacker.example.neon.tech.attacker.example/auth", "https://ep-x.apirest.attacker.example/rest/v1"],
    ["https://neonauth.neon.tech.attacker.example/auth", "https://apirest.neon.tech.attacker.example/rest/v1"],
    ["https://ep-x.neonauth.aws.neon.build.attacker.example/auth", "https://ep-x.apirest.aws.neon.build.attacker.example/rest/v1"],
    ["https://ep-x.neonauth.c-2.us-east-2.aws.neon.build.attacker.example/auth", "https://ep-x.apirest.c-2.us-east-2.aws.neon.build.attacker.example/rest/v1"],
    ["https://ep-x.neonauth.neon.build.attacker.example/auth", "https://ep-x.apirest.neon.build.attacker.example/rest/v1"],
  ]) {
    assert.equal(validatePublicConfig({ mode: "neon", neon: { authUrl, dataApiUrl } }).ok, false, authUrl);
  }
});

test("each URL must use the host label for its own role", () => {
  const swapped = {
    mode: "neon",
    neon: {
      authUrl: "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1",
      dataApiUrl: "https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth",
    },
  };
  const problems = validatePublicConfig(swapped).problems.join(" ");
  assert.match(problems, /NEON_AUTH_URL must use the neonauth host label/);
  assert.match(problems, /NEON_DATA_API_URL must use the apirest host label/);
  assert.equal(isNeonConfigured(swapped), false);
});

test("cross-endpoint ids, bad schemes, userinfo, queries and fragments are refused", () => {
  const cases = [
    ["https://ep-a.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth", "https://ep-b.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1", /different Neon endpoints/],
    ["http://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth", STAGING.neon.dataApiUrl, /NEON_AUTH_URL/],
    ["https://user:pass@ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth", STAGING.neon.dataApiUrl, /NEON_AUTH_URL/],
    ["https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth?token=1", STAGING.neon.dataApiUrl, /NEON_AUTH_URL/],
    ["https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth#frag", STAGING.neon.dataApiUrl, /NEON_AUTH_URL/],
    [STAGING.neon.authUrl, "javascript:alert(1)", /NEON_DATA_API_URL/],
    [STAGING.neon.authUrl, "https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech.attacker.example/x/rest/v1", /NEON_DATA_API_URL/],
  ];
  for (const [authUrl, dataApiUrl, expected] of cases) {
    const result = validatePublicConfig({ mode: "neon", neon: { authUrl, dataApiUrl } });
    assert.equal(result.ok, false, `${authUrl} / ${dataApiUrl}`);
    assert.match(result.problems.join(" "), expected);
  }
});

test("a known staging-shaped endpoint pair is accepted", () => {
  assert.deepEqual(validatePublicConfig(STAGING), { ok: true, problems: [] });
  assert.equal(isNeonConfigured(STAGING), true);
  const parsed = parseNeonPublicUrl(STAGING.neon.authUrl);
  assert.equal(parsed.endpointId, "ep-lucky-shape-bhptx11e");
  assert.equal(parsed.service, "neonauth");
  assert.equal(parsed.suffix, "c-10.eu-central-1.aws.neon.tech");
  assert.equal(parseNeonPublicUrl(STAGING.neon.dataApiUrl).service, "apirest");
});

test("both first-party Neon suffixes are accepted: neon.tech and neon.build", () => {
  // The official SDK derives ep-<id>.<service>.<region>.aws.neon.build
  // (packages/neon-js/src/client/derive-urls.ts), while this project's staging
  // branch uses .aws.neon.tech. Both are Neon-managed and must keep working.
  const shapes = [
    ["staging aws.neon.tech", STAGING.neon.authUrl, STAGING.neon.dataApiUrl, "c-10.eu-central-1.aws.neon.tech"],
    [
      "sdk aws.neon.build",
      "https://ep-xxx.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth",
      "https://ep-xxx.apirest.c-2.us-east-2.aws.neon.build/dbname/rest/v1",
      "c-2.us-east-2.aws.neon.build",
    ],
    [
      "bare neon.tech service host",
      "https://ep-host.neonauth.neon.tech/neondb/auth",
      "https://ep-host.apirest.neon.tech/neondb/rest/v1",
      "neon.tech",
    ],
  ];
  for (const [label, authUrl, dataApiUrl, suffix] of shapes) {
    const config = { mode: "neon", neon: { authUrl, dataApiUrl }, flags: { PAYMENT_ENABLED: false } };
    assert.deepEqual(validatePublicConfig(config), { ok: true, problems: [] }, label);
    assert.equal(isNeonConfigured(config), true, label);
    assert.equal(parseNeonPublicUrl(authUrl).suffix, suffix, label);
    assert.equal(parseNeonPublicUrl(authUrl).suffix, parseNeonPublicUrl(dataApiUrl).suffix, `${label}: same routing suffix`);
  }
});

test("auth and data URLs must share the full routing suffix, not only the endpoint id", () => {
  const result = validatePublicConfig({
    mode: "neon",
    neon: {
      authUrl: "https://ep-x.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth",
      dataApiUrl: "https://ep-x.apirest.c-3.us-east-2.aws.neon.build/dbname/rest/v1",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /different Neon domains/);
});

test("isNeonConfigured agrees with validatePublicConfig on every pair", () => {
  // A divergence here is a validation bypass for internal callers, so both must
  // be driven by the same predicate.
  const pairs = [
    [STAGING.neon.authUrl, STAGING.neon.dataApiUrl],
    ["https://ep-xxx.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth", "https://ep-xxx.apirest.c-2.us-east-2.aws.neon.build/dbname/rest/v1"],
    ["https://ep-host.neonauth.neon.tech/neondb/auth", "https://ep-host.apirest.neon.tech/neondb/rest/v1"],
    ["https://ep-x.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth", "https://ep-x.apirest.c-3.us-east-2.aws.neon.build/dbname/rest/v1"],
    ["https://ep-x.neonauth.c-2.aws.neon.build/db1/auth", "https://ep-x.apirest.c-2.aws.neon.build/db2/rest/v1"],
    ["https://ep-x.neonauth.c-2.aws.neon.build/dbname", "https://ep-x.apirest.c-2.aws.neon.build/dbname/rest/v1"],
    ["https://ep-x.neonauth.c-2.aws.neon.build:8443/db/auth", "https://ep-x.apirest.c-2.aws.neon.build:8443/db/rest/v1"],
    ["https://ep-x.neonauth.c-2.aws.neon.build/auth", "https://ep-x.apirest.c-2.aws.neon.build/rest/v1"],
    ["https://evil.example/auth", "https://evil.example/rest/v1"],
    ["https://ep-a.neonauth.c-2.aws.neon.build/d/auth", "https://ep-b.apirest.c-2.aws.neon.build/d/rest/v1"],
  ];
  for (const [authUrl, dataApiUrl] of pairs) {
    const config = { mode: "neon", neon: { authUrl, dataApiUrl }, flags: { PAYMENT_ENABLED: false } };
    assert.equal(
      isNeonConfigured(config),
      validatePublicConfig(config).ok,
      `disagreement for ${authUrl} / ${dataApiUrl}`,
    );
  }
});

test("isNeonConfigured rejects the same endpoint id on a different routing suffix", () => {
  const config = {
    mode: "neon",
    neon: {
      authUrl: "https://ep-x.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth",
      dataApiUrl: "https://ep-x.apirest.c-3.us-east-2.aws.neon.build/dbname/rest/v1",
    },
  };
  assert.equal(isNeonConfigured(config), false, "the endpoint id alone is not enough");
  assert.equal(assertProductionSafe({ ...config, flags: { PAYMENT_ENABLED: false } }).ok, false);
});

test("services refuse a suffix-mismatched pair without contacting anything", async () => {
  const calls = [];
  await assert.rejects(
    () =>
      createServices({
        overrides: {
          mode: "neon",
          neon: {
            authUrl: "https://ep-x.neonauth.c-2.us-east-2.aws.neon.build/dbname/auth",
            dataApiUrl: "https://ep-x.apirest.c-3.us-east-2.aws.neon.build/dbname/rest/v1",
          },
        },
        fetchImpl: async (url) => {
          calls.push(url);
          return new Response("{}", { status: 200 });
        },
      }),
    /different Neon domains/,
  );
  assert.deepEqual(calls, []);
});

test("the database path and the documented service path endings are enforced", () => {
  const cases = [
    [
      "different database",
      "https://ep-x.neonauth.c-2.aws.neon.build/db1/auth",
      "https://ep-x.apirest.c-2.aws.neon.build/db2/rest/v1",
      /different databases/,
    ],
    [
      "missing /auth",
      "https://ep-x.neonauth.c-2.aws.neon.build/dbname",
      "https://ep-x.apirest.c-2.aws.neon.build/dbname/rest/v1",
      /must include the database segment before \/auth/,
    ],
    [
      "missing /rest\/v1",
      "https://ep-x.neonauth.c-2.aws.neon.build/dbname/auth",
      "https://ep-x.apirest.c-2.aws.neon.build/dbname",
      /must include the database segment before \/rest\/v1/,
    ],
    [
      "custom port",
      "https://ep-x.neonauth.c-2.aws.neon.build:8443/db/auth",
      "https://ep-x.apirest.c-2.aws.neon.build:8443/db/rest/v1",
      /default https port/,
    ],
  ];
  for (const [label, authUrl, dataApiUrl, expected] of cases) {
    const result = validatePublicConfig({ mode: "neon", neon: { authUrl, dataApiUrl } });
    assert.equal(result.ok, false, label);
    assert.match(result.problems.join(" "), expected, label);
  }

  // An explicit :443 normalises to the default port and stays valid.
  assert.equal(
    validatePublicConfig({
      mode: "neon",
      neon: {
        authUrl: "https://ep-x.neonauth.c-2.aws.neon.build:443/db/auth",
        dataApiUrl: "https://ep-x.apirest.c-2.aws.neon.build:443/db/rest/v1",
      },
    }).ok,
    true,
  );
});

test("a root-only /auth and /rest/v1 pair names no database and is refused", () => {
  // The documented shape carries the database segment: /<database>/auth and
  // /<database>/rest/v1. A bare /auth and /rest/v1 would silently address
  // whatever the host serves at the root.
  const config = {
    mode: "neon",
    neon: {
      authUrl: "https://ep-x.neonauth.c-2.aws.neon.build/auth",
      dataApiUrl: "https://ep-x.apirest.c-2.aws.neon.build/rest/v1",
    },
    flags: { PAYMENT_ENABLED: false },
  };
  const result = validatePublicConfig(config);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /must include the database segment before \/auth/);
  assert.match(result.problems.join(" "), /must include the database segment before \/rest\/v1/);
  assert.equal(isNeonConfigured(config), false);
  assert.equal(parseNeonPublicUrl(config.neon.authUrl).pathBase, null);
  assert.equal(parseNeonPublicUrl("https://ep-x.neonauth.c-2.aws.neon.build//auth").pathBase, null);
  assert.equal(parseNeonPublicUrl("https://ep-x.neonauth.c-2.aws.neon.build/dbname/auth").pathBase, "/dbname");
});

test("services refuse a root-only path pair without contacting anything", async () => {
  const calls = [];
  await assert.rejects(
    () =>
      createServices({
        overrides: {
          mode: "neon",
          neon: {
            authUrl: "https://ep-x.neonauth.c-2.aws.neon.build/auth",
            dataApiUrl: "https://ep-x.apirest.c-2.aws.neon.build/rest/v1",
          },
        },
        fetchImpl: async (url) => {
          calls.push(url);
          return new Response("{}", { status: 200 });
        },
      }),
    /database segment/,
  );
  assert.deepEqual(calls, []);
});

test("no request leaves the browser for a rejected host", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  await assert.rejects(
    () =>
      createServices({
        overrides: { mode: "neon", neon: { authUrl: "https://evil.example/auth", dataApiUrl: "https://evil.example/rest/v1" } },
        fetchImpl,
      }),
    /Neon-managed/,
  );
  assert.deepEqual(calls, [], "the password and JWT endpoints must never be contacted");

  const environment = describeEnvironment(mergeConfig({
    mode: "neon",
    neon: { authUrl: "https://ep-x.neonauth.attacker.example/auth", dataApiUrl: "https://ep-x.apirest.attacker.example/rest/v1" },
  }));
  assert.equal(environment.state, "misconfigured");
});

test("services refuse to start from a credential-bearing public config", async () => {
  await assert.rejects(
    () => createServices({ overrides: { mode: "neon", neon: { ...STAGING.neon, serviceKey: "nope" } } }),
    /credential/i,
  );
});

test("a reachable Auth endpoint alone never claims the database is connected", () => {
  const authOnly = describeEnvironment(mergeConfig(STAGING), { reachable: true, databaseVerified: false });
  assert.equal(authOnly.state, "auth-only");
  assert.match(authOnly.message, /Neon Auth is reachable/i);
  assert.match(authOnly.message, /verified when you sign in or perform a permitted action/i);
  assert.doesNotMatch(authOnly.message, /stored in the database/i);
  assert.doesNotMatch(authOnly.message, /Neon staging is connected/i);

  const verified = describeEnvironment(mergeConfig(STAGING), { reachable: true, databaseVerified: true });
  assert.equal(verified.state, "live");
  assert.match(verified.message, /stored in the database/i);

  const unreachable = describeEnvironment(mergeConfig(STAGING), { reachable: false, databaseVerified: false });
  assert.equal(unreachable.state, "unreachable");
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
