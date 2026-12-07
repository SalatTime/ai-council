import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createCouncilGateway } from "../src/free-only-gateway.js";
import { checkDispatchEligibility } from "../src/free-only-guard.js";
import { validateProviderRegistry } from "../src/provider-registry.js";
import {
  MAX_TAVILY_SEARCH_QUERY_CHARS,
  TAVILY_CANDIDATE,
  TAVILY_CANDIDATE_BLOCKERS,
  createTavilySearchCandidateAdapter,
  sanitizeTavilyCandidateQuery,
} from "../src/tavily-search-candidate.js";

const NOW = Date.parse("2026-12-07T10:00:00.000Z");

const TAVILY_CANDIDATE_ENTRY = Object.freeze({
  providerId: "tavily",
  adapterId: "tavily-search-candidate",
  authMode: "api_key",
  modelId: "tavily-search-basic",
  familyId: "tavily-search",
  windowId: "tavily-free-month-2026-12",
  privacyMode: "emergency_public_query_only",
  quotaUnit: "tokens",
  inputUnitsPerToken: 1,
  outputUnitsPerToken: 1,
});

function eligibleSnapshot(providerId, overrides = {}) {
  return {
    providerId,
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified: true,
    registryEvidenceValidUntil: "2026-12-14T09:55:00.000Z",
    humanApproved: true,
    dispatchHold: false,
    billing: {
      verification: "no_paid_path_confirmed",
      paidPathEnabled: false,
      autoRechargeEnabled: false,
      cardRequired: false,
      cardPresent: false,
    },
    quota: {
      state: "available",
      evidenceSource: "provider_dashboard",
      checkedAt: "2026-12-07T09:55:00.000Z",
      validUntil: "2026-12-07T10:05:00.000Z",
      remainingRequests: 10,
      remainingTokens: 50000,
    },
    ...overrides,
  };
}

function createHarness({ candidates = [TAVILY_CANDIDATE_ENTRY], snapshots = {}, adapters = [] } = {}) {
  const calls = {
    dispatched: [],
    reserved: 0,
    settled: 0,
    released: 0,
    unknown: 0,
    held: 0,
  };
  const adapterMap = new Map(adapters);
  const handler = createCouncilGateway({
    authenticate: async () => ({ subjectId: "user-1" }),
    selectCandidates: async () => candidates,
    getProviderSnapshot: async (providerId) => snapshots[providerId] ?? eligibleSnapshot(providerId),
    secretStore: { getApiKey: async () => "server-only-tavily-secret" },
    adapters: { get: (adapterId) => adapterMap.get(adapterId) ?? null },
    quotaLedger: {
      reserve: async () => { calls.reserved += 1; return { ok: true }; },
      markDispatchStarted: async () => {},
      settle: async () => { calls.settled += 1; },
      releaseNotSent: async () => { calls.released += 1; },
      markUnknown: async () => { calls.unknown += 1; },
      holdProvider: async () => { calls.held += 1; },
    },
    estimatePromptTokens: () => 100,
    newId: () => "reservation-123456",
    clock: () => NOW,
  });
  return { handler, calls };
}

function searchRequest(prompt) {
  return new Request("https://council.example/v1/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt,
      role: "search",
      dataClassification: "PUBLIC_SEARCH_QUERY",
    }),
  });
}

function recordingTavilyAdapter(dispatched) {
  const adapter = createTavilySearchCandidateAdapter();
  return {
    async complete(input) {
      dispatched.push("tavily");
      return adapter.complete(input);
    },
  };
}

test("Tavily candidate constants expose the 512-character cap and no activation", () => {
  assert.equal(MAX_TAVILY_SEARCH_QUERY_CHARS, 512);
  assert.equal(TAVILY_CANDIDATE.maxQueryCharacters, 512);
  assert.equal(TAVILY_CANDIDATE.monthlyCreditAllowance, 1000);
  assert.equal(TAVILY_CANDIDATE.basicSearchCreditCost, 1);
  assert.equal(TAVILY_CANDIDATE.advancedSearchCreditCost, 2);
  assert.equal(TAVILY_CANDIDATE.networkDispatchEnabled, false);
  assert.equal(TAVILY_CANDIDATE.quotaWindowCreated, false);
  assert.equal(TAVILY_CANDIDATE.envSecretName, "TAVILY_API_KEY");
  assert.ok(TAVILY_CANDIDATE_BLOCKERS.includes("LEDGER_QUOTA_UNIT_CREDITS_UNSUPPORTED"));
  assert.ok(TAVILY_CANDIDATE_BLOCKERS.includes("MONTHLY_1000_CREDIT_HARD_STOP_NOT_PROVEN"));
});

test("Tavily candidate validator accepts only short generic public queries", () => {
  assert.equal(
    sanitizeTavilyCandidateQuery("  Latest   open-source AI agent research  "),
    "Latest open-source AI agent research",
  );
  assert.equal(sanitizeTavilyCandidateQuery("x".repeat(512)), "x".repeat(512));
  assert.equal(sanitizeTavilyCandidateQuery("x".repeat(513)), null);
});

test("Tavily candidate validator rejects URLs, identifiers, secrets, sensitive topics, and code", () => {
  const rejected = [
    ["URL with scheme", "read https://example.com/private/report"],
    ["bare domain", "example.com annual pricing"],
    ["IP address", "connect to 192.168.1.10"],
    ["email", "person@example.com latest research"],
    ["phone-like sequence", "call +1 202 555 0143 about the report"],
    ["API token", "sk-12345678901234567890 research"],
    ["bearer token", "Bearer abcdefghijklmnop"],
    ["personal identifier", "my home address is 123 Main Street"],
    ["sensitive topic", "patient diagnosis and prescription details"],
    ["code marker", "const answer = 1;"],
    ["SQL marker", "SELECT * FROM users"],
    ["config marker", "api_key=secret-value"],
    ["HTML marker", "<script>alert(1)</script>"],
    ["brace marker", "return { value: 1 }"],
  ];
  for (const [label, query] of rejected) {
    assert.equal(sanitizeTavilyCandidateQuery(query), null, label);
  }
});

test("Tavily candidate adapter rejects a suspicious query before any network work", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("must not fetch"); };
  try {
    const adapter = createTavilySearchCandidateAdapter();
    await assert.rejects(
      adapter.complete({
        apiKey: "server-only-tavily-secret",
        authMode: "api_key",
        modelId: "tavily-search-basic",
        prompt: "person@example.com private research",
        role: "search",
        dataClassification: "PUBLIC_SEARCH_QUERY",
        maxOutputTokens: 512,
      }),
      (error) => {
        assert.equal(error.message, "TAVILY_CANDIDATE_QUERY_REJECTED");
        assert.equal(error.dispatchState, "not_sent");
        assert.doesNotMatch(error.message, /person@example\.com/);
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Tavily candidate adapter never dispatches a valid query while quarantined", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("must not fetch"); };
  try {
    const adapter = createTavilySearchCandidateAdapter();
    await assert.rejects(
      adapter.complete({
        apiKey: "server-only-tavily-secret",
        authMode: "api_key",
        modelId: "tavily-search-basic",
        prompt: "Latest public AI safety research",
        role: "search",
        dataClassification: "PUBLIC_SEARCH_QUERY",
        maxOutputTokens: 512,
      }),
      (error) => {
        assert.equal(error.message, "TAVILY_CANDIDATE_QUARANTINED_NO_DISPATCH");
        assert.equal(error.dispatchState, "not_sent");
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Tavily candidate adapter rejects policy mismatches before any network work", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("must not fetch"); };
  try {
    const adapter = createTavilySearchCandidateAdapter();
    const base = {
      apiKey: "server-only-tavily-secret",
      authMode: "api_key",
      modelId: "tavily-search-basic",
      prompt: "Latest public AI safety research",
      role: "search",
      dataClassification: "PUBLIC_SEARCH_QUERY",
      maxOutputTokens: 512,
    };
    const cases = [
      { ...base, authMode: "cloudflare_ai_binding" },
      { ...base, modelId: "tavily-search-advanced" },
      { ...base, role: "analysis" },
      { ...base, dataClassification: "PUBLIC" },
      { ...base, maxOutputTokens: 513 },
      { ...base, apiKey: null },
    ];
    for (const input of cases) {
      await assert.rejects(
        adapter.complete(input),
        /TAVILY_CANDIDATE_INPUT_OR_POLICY_MISMATCH/,
      );
    }
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Tavily candidate never logs or returns the raw query", async () => {
  const originalFetch = globalThis.fetch;
  const originalConsole = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    info: console.info,
    debug: console.debug,
  };
  const consoleCalls = [];
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("must not fetch"); };
  for (const method of Object.keys(originalConsole)) {
    console[method] = (...args) => { consoleCalls.push({ method, args }); };
  }
  try {
    const adapter = createTavilySearchCandidateAdapter();
    const rawQuery = "private launch plan for project falcon";
    await assert.rejects(
      adapter.complete({
        apiKey: "server-only-tavily-secret",
        authMode: "api_key",
        modelId: "tavily-search-basic",
        prompt: rawQuery,
        role: "search",
        dataClassification: "PUBLIC_SEARCH_QUERY",
        maxOutputTokens: 512,
      }),
      (error) => {
        assert.equal(error.message, "TAVILY_CANDIDATE_QUARANTINED_NO_DISPATCH");
        assert.doesNotMatch(error.message, /falcon/i);
        assert.doesNotMatch(JSON.stringify(error), /falcon/i);
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
    assert.equal(consoleCalls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(console, originalConsole);
  }
});

test("gateway does not dispatch the Tavily candidate when billing state is unknown", async () => {
  const dispatched = [];
  const { handler, calls } = createHarness({
    snapshots: {
      tavily: eligibleSnapshot("tavily", {
        billing: { verification: "unknown" },
      }),
    },
    adapters: [["tavily-search-candidate", recordingTavilyAdapter(dispatched)]],
  });
  const response = await handler(searchRequest("Latest public AI safety research"));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 0);
  assert.deepEqual(dispatched, []);
});

test("gateway does not dispatch the Tavily candidate when quota state is unknown", async () => {
  const dispatched = [];
  const { handler, calls } = createHarness({
    snapshots: {
      tavily: eligibleSnapshot("tavily", { quota: { state: "unknown" } }),
    },
    adapters: [["tavily-search-candidate", recordingTavilyAdapter(dispatched)]],
  });
  const response = await handler(searchRequest("Latest public AI safety research"));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 0);
  assert.deepEqual(dispatched, []);
});

test("quota exhaustion is a hard stop before dispatch", async () => {
  const snapshot = eligibleSnapshot("tavily", { quota: { state: "exhausted" } });
  assert.equal(
    checkDispatchEligibility(snapshot, NOW).reason,
    "FREE_QUOTA_EXHAUSTED",
  );

  const dispatched = [];
  const { handler, calls } = createHarness({
    snapshots: { tavily: snapshot },
    adapters: [["tavily-search-candidate", recordingTavilyAdapter(dispatched)]],
  });
  const response = await handler(searchRequest("Latest public AI safety research"));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 0);
  assert.deepEqual(dispatched, []);
});

test("Tavily quarantine never falls back to another provider", async () => {
  const dispatched = [];
  const fallback = Object.freeze({
    providerId: "fallback-provider",
    adapterId: "fallback-adapter",
    authMode: "api_key",
    modelId: "fallback-model",
    familyId: "fallback-family",
    windowId: "fallback-window",
    quotaUnit: "tokens",
    inputUnitsPerToken: 1,
    outputUnitsPerToken: 1,
  });
  const { handler, calls } = createHarness({
    candidates: [TAVILY_CANDIDATE_ENTRY, fallback],
    adapters: [
      ["tavily-search-candidate", recordingTavilyAdapter(dispatched)],
      ["fallback-adapter", {
        async complete() {
          dispatched.push("fallback");
          return {
            text: "fallback answer",
            modelId: "fallback-model",
            usage: { inputTokens: 10, outputTokens: 10 },
          };
        },
      }],
    ],
  });
  const response = await handler(searchRequest("Latest public AI safety research"));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "PROVIDER_OUTCOME_UNKNOWN_PROVIDER_HELD");
  assert.deepEqual(dispatched, ["tavily"]);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
  assert.equal(calls.settled, 0);
});

test("Tavily registry entry stays quarantined with no verified evidence", async () => {
  const raw = await readFile(new URL("../registry/providers.json", import.meta.url), "utf8");
  const registry = JSON.parse(raw);
  assert.equal(validateProviderRegistry(registry, NOW).valid, true);

  const tavily = registry.discoveryQueue.find((provider) => provider.providerId === "tavily");
  assert.ok(tavily);
  assert.equal(tavily.status, "BILLING_RISK");
  assert.deepEqual(tavily.officialEvidence, []);
  assert.equal(tavily.quarantine.dispatchEnabled, false);
  assert.equal(tavily.quarantine.networkAdapterEnabled, false);
  assert.equal(tavily.quarantine.quotaWindowCreated, false);
  assert.equal(tavily.quarantine.apiKeyStored, false);
  assert.equal(tavily.quarantine.envSecretName, "TAVILY_API_KEY");
  assert.equal(tavily.quarantine.allowedDataClassification, "PUBLIC_SEARCH_QUERY");
  assert.equal(tavily.quarantine.maxQueryCharacters, 512);
  assert.equal(tavily.quarantine.hardStopAtMonthlyCreditsProven, false);
  assert.equal(tavily.quarantine.payAsYouGoDisabledVerified, false);
  assert.equal(tavily.quarantine.accountStateVerified, false);
  assert.ok(tavily.quarantine.blockers.includes("MONTHLY_1000_CREDIT_HARD_STOP_NOT_PROVEN"));
  assert.match(tavily.reason, /NOT VERIFIED/i);
  assert.match(tavily.reason, /never log the raw query/i);
  assert.ok(tavily.discoverySources.some((source) => source.url === "https://www.tavily.com/pricing"));
  assert.ok(tavily.discoverySources.some((source) => source.url === "https://www.tavily.com/privacy"));
});

test("Tavily candidate is not wired into the Worker adapter registry", async () => {
  const worker = await readFile(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(worker, /tavily/i);
});

test("migrations remain contiguous and no Tavily migration or quota window is added", async () => {
  const directory = new URL("../migrations/", import.meta.url);
  const names = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  const numbers = names.map((name) => Number(name.slice(0, 4)));
  numbers.forEach((number, index) => assert.equal(number, index + 1, names.join(", ")));
  assert.equal(names.some((name) => /tavily/i.test(name)), false);
});
