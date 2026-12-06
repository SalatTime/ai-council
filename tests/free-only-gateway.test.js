import test from "node:test";
import assert from "node:assert/strict";
import { createCouncilGateway } from "../src/free-only-gateway.js";

const NOW = Date.parse("2026-12-04T19:00:00.000Z");

function makeHarness(options = {}) {
  const calls = {
    selectionInput: null,
    dispatched: 0,
    dispatchStarted: 0,
    preDispatch: 0,
    order: [],
    reserved: 0,
    settled: 0,
    released: 0,
    unknown: 0,
    held: 0,
    audit: [],
    secretLookups: 0,
    reservationInput: null,
    settlementInput: null,
    adapterSignal: null,
    adapterTimeoutMs: null,
  };

  const candidate = {
    providerId: "groq-account",
    adapterId: "openai-compatible",
    authMode: "api_key",
    modelId: "openai/gpt-oss-120b",
    familyId: "openai",
    windowId: "provider-window-2026-12-04",
    ...options.candidate,
  };

  const snapshot = {
    providerId: candidate.providerId,
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified: true,
      humanApproved: true,
    registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z",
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
      checkedAt: "2026-12-04T18:55:00.000Z",
      validUntil: "2026-12-04T19:05:00.000Z",
      remainingRequests: 10,
      remainingTokens: 50000,
      ...options.quota,
    },
    ...options.snapshot,
  };

  const adapter = {
    async validatePreDispatch() {
      calls.preDispatch += 1;
      calls.order.push("validate");
      if (options.preDispatchError) throw options.preDispatchError;
    },
    async complete(input) {
      calls.order.push("complete");
      calls.dispatched += 1;
      calls.adapterSignal = input.signal;
      calls.adapterTimeoutMs = input.timeoutMs;
      if (options.adapterNeverResolves) return new Promise(() => {});
      assert.equal(calls.dispatchStarted, 1);
      if (input.authMode === "cloudflare_ai_binding") assert.equal(input.apiKey, null);
      else assert.equal(input.apiKey, "server-only-secret-value");
      assert.equal(input.maxOutputTokens, 512);
      if (options.adapterError) throw options.adapterError;
      return options.adapterResult || {
        text: "Verified mock answer",
        modelId: candidate.modelId,
        usage: { inputTokens: 40, outputTokens: 60 },
      };
    },
  };

  const handler = createCouncilGateway({
    authenticate: async () => options.unauthenticated ? null : { subjectId: "user-1" },
    selectCandidates: async (input) => { calls.selectionInput = input; return options.candidates || [candidate]; },
    getProviderSnapshot: async () => snapshot,
    secretStore: {
      getApiKey: async () => {
        calls.secretLookups += 1;
        if (options.forbidSecretLookup) throw new Error("binding auth must not look up a key");
        return "server-only-secret-value";
      },
    },
    adapters: { get: () => adapter },
    quotaLedger: {
      reserve: async (input) => {
        calls.reserved += 1;
        calls.reservationInput = input;
        return options.reserveDenied ? { ok: false } : { ok: true };
      },
      markDispatchStarted: async () => {
        if (options.dispatchStartError) throw options.dispatchStartError;
        calls.dispatchStarted += 1;
        calls.order.push("dispatch");
      },
      settle: async (reservationId, usage, now, resource) => {
        calls.settled += 1;
        calls.settlementInput = { reservationId, usage, now, resource };
      },
      releaseNotSent: async () => {
        if (options.releaseError) throw options.releaseError;
        calls.released += 1;
      },
      markUnknown: async () => { calls.unknown += 1; },
      holdProvider: async () => { calls.held += 1; },
    },
    audit: {
      record: async (entry) => { calls.audit.push(entry); },
    },
    estimatePromptTokens: options.estimatePromptTokens || (() => 100),
    newId: () => "reservation-123456",
    clock: () => NOW,
    providerRequestTimeoutMs: options.providerRequestTimeoutMs,
  });

  return { handler, calls, candidate };
}

function request(body) {
  return new Request("https://council.example/v1/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("requires authentication before candidate selection or dispatch", async () => {
  const { handler, calls } = makeHarness({ unauthenticated: true });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 401);
  assert.equal(calls.dispatched, 0);
  assert.equal(calls.reserved, 0);
});

test("rejects client-controlled provider, URL, and API-key fields", async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(request({
    prompt: "Hello",
    role: "analysis",
    dataClassification: "PUBLIC",
    providerId: "other-provider",
    apiKey: "attacker-value",
    baseURL: "https://attacker.invalid",
  }));
  assert.equal(response.status, 400);
  assert.equal(calls.dispatched, 0);
});

test("accepts a valid public request and returns actual model identity", async () => {
  const { handler, calls, candidate } = makeHarness();
  const response = await handler(request({
    prompt: "Hello Council",
    role: "analysis",
    dataClassification: "PUBLIC",
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.answer, "Verified mock answer");
  assert.deepEqual(body.engine, {
    providerId: candidate.providerId,
    modelId: candidate.modelId,
    familyId: candidate.familyId,
  });
  assert.equal(calls.dispatched, 1);
  assert.equal(calls.reserved, 1);
  assert.equal(calls.settled, 1);
});

test("accepts only a minimized public search query and passes its privacy class to candidate selection", async () => {
  const { handler, calls } = makeHarness({
    candidate: { privacyMode: "emergency_public_query_only" },
    adapterResult: {
      text: "Search summary with citations.",
      modelId: "openai/gpt-oss-120b",
      usage: { inputTokens: 40, outputTokens: 60 },
      sources: [{ url: "https://example.org/source", title: "Source" }],
    },
  });
  const response = await handler(request({
    prompt: "  Public   AI safety research  ",
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(calls.selectionInput.dataClassification, "PUBLIC_SEARCH_QUERY");
  assert.equal(calls.selectionInput.role, "search");
  assert.deepEqual(body.sources, [{ url: "https://example.org/source", title: "Source" }]);
  assert.deepEqual(body.searchPrivacy, {
    dataClassification: "PUBLIC_SEARCH_QUERY",
    queryMinimized: true,
    searchSubprocessor: "Exa",
    subprocessorDataUseTermsForGroqIntegration: "not_independently_verified",
    queryDisclosureScope: "minimized_public_query_only",
  });
});

test("rejects personal or confidential search queries before candidate selection", async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(request({
    prompt: "Find information about my email person@example.com",
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
  }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "SEARCH_QUERY_NOT_PUBLIC_OR_SAFE");
  assert.equal(calls.selectionInput, null);
  assert.equal(calls.reserved, 0);
  assert.equal(calls.dispatched, 0);
});

test("does not allow the emergency search classification for normal reasoning roles", async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(request({
    prompt: "Public AI research",
    role: "analysis",
    dataClassification: "PUBLIC_SEARCH_QUERY",
  }));
  assert.equal(response.status, 400);
  assert.equal(calls.selectionInput, null);
  assert.equal(calls.dispatched, 0);
});

test("does not dispatch when free quota is exhausted", async () => {
  const { handler, calls } = makeHarness({
    snapshot: { quota: { state: "exhausted" } },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.dispatched, 0);
  assert.equal(calls.reserved, 0);
});

test("does not dispatch when billing evidence is unknown", async () => {
  const { handler, calls } = makeHarness({
    snapshot: { billing: { verification: "unknown" } },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.dispatched, 0);
});

test("blocks non-public data until privacy controls are implemented", async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(request({
    prompt: "Sensitive data",
    role: "analysis",
    dataClassification: "CONFIDENTIAL",
  }));
  assert.equal(response.status, 400);
  assert.equal(calls.dispatched, 0);
});

test("reserves before dispatch and does not dispatch if reservation is denied", async () => {
  const { handler, calls } = makeHarness({ reserveDenied: true });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 1);
  assert.equal(calls.dispatched, 0);
});

test("does not call a provider or release when the dispatch marker write is uncertain", async () => {
  const { handler, calls } = makeHarness({ dispatchStartError: new Error("D1 unavailable") });
  const response = await handler(request({prompt:"Hello",role:"analysis",dataClassification:"PUBLIC"}));
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,"DISPATCH_MARKER_UNCONFIRMED_NO_RETRY");
  assert.equal(calls.dispatched,0);
  assert.equal(calls.released,0);
});

test("runs deterministic pre-dispatch validation before the dispatch marker", async () => {
  const { handler, calls } = makeHarness();
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls.order, ["validate", "dispatch", "complete"]);
});

test("releases quota without holding when deterministic pre-dispatch validation fails", async () => {
  const { handler, calls } = makeHarness({
    preDispatchError: new Error("MODEL_NOT_ALLOWLISTED"),
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "NO_ELIGIBLE_FREE_PROVIDER");
  assert.equal(calls.reserved, 1);
  assert.equal(calls.preDispatch, 1);
  assert.equal(calls.dispatchStarted, 0);
  assert.equal(calls.dispatched, 0);
  assert.equal(calls.released, 1);
  assert.equal(calls.unknown, 0);
  assert.equal(calls.held, 0);
  assert.equal(calls.settled, 0);
  assert.deepEqual(calls.order, ["validate"]);
});

test("stops without dispatch or hold when a pre-dispatch release fails", async () => {
  const { handler, calls } = makeHarness({
    preDispatchError: new Error("INVALID_PROMPT"),
    releaseError: new Error("D1 unavailable"),
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(
    (await response.json()).error,
    "RESERVATION_RELEASE_FAILED_PROVIDER_SELECTION_STOPPED",
  );
  assert.equal(calls.dispatchStarted, 0);
  assert.equal(calls.dispatched, 0);
  assert.equal(calls.unknown, 0);
  assert.equal(calls.held, 0);
});

test("continues to the next candidate only after a confirmed pre-dispatch release", async () => {
  const order = [];
  const released = [];
  const candidates = [
    {
      providerId: "provider-one", adapterId: "adapter-one", modelId: "model-one",
      familyId: "family-one", windowId: "window-one",
    },
    {
      providerId: "provider-two", adapterId: "adapter-two", modelId: "model-two",
      familyId: "family-two", windowId: "window-two",
    },
  ];
  const snapshotFor = (providerId) => ({
    providerId,
    enabled: true,
    freeStatus: "VERIFIED_FREE",
    freeOnlyPolicyEnabled: true,
    officialEvidenceVerified: true,
    humanApproved: true,
    registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z",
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
      checkedAt: "2026-12-04T18:55:00.000Z",
      validUntil: "2026-12-04T19:05:00.000Z",
      remainingRequests: 10,
      remainingTokens: 50000,
    },
  });

  let reservation = 0;
  const handler = createCouncilGateway({
    authenticate: async () => ({ subjectId: "user-1" }),
    selectCandidates: async () => candidates,
    getProviderSnapshot: async (providerId) => snapshotFor(providerId),
    secretStore: { getApiKey: async () => "server-only-secret-value" },
    adapters: {
      get(adapterId) {
        if (adapterId === "adapter-one") {
          return {
            async validatePreDispatch() {
              order.push("validate-one");
              throw new Error("MODEL_NOT_ALLOWLISTED");
            },
            async complete() {
              order.push("complete-one");
              throw new Error("must not dispatch");
            },
          };
        }
        return {
          async validatePreDispatch() { order.push("validate-two"); },
          async complete() {
            order.push("complete-two");
            return {
              text: "second provider answer",
              modelId: "model-two",
              usage: { inputTokens: 3, outputTokens: 4 },
            };
          },
        };
      },
    },
    quotaLedger: {
      reserve: async () => ({ ok: true }),
      markDispatchStarted: async () => { order.push("dispatch-two"); },
      settle: async () => { order.push("settle-two"); },
      releaseNotSent: async (reservationId, now, reason) => {
        released.push(reason);
      },
      markUnknown: async () => { order.push("unknown"); },
      holdProvider: async () => { order.push("hold"); },
    },
    estimatePromptTokens: () => 10,
    newId: () => "reservation-" + (++reservation),
    clock: () => NOW,
  });

  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.answer, "second provider answer");
  assert.deepEqual(released, ["adapter_confirmed_not_sent"]);
  assert.deepEqual(order, [
    "validate-one", "validate-two", "dispatch-two", "complete-two", "settle-two",
  ]);
});

test("bounds a stalled provider request and records an unknown outcome without retry", async () => {
  const { handler, calls } = makeHarness({
    providerRequestTimeoutMs: 5,
    adapterNeverResolves: true,
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.error, "PROVIDER_OUTCOME_UNKNOWN_PROVIDER_HELD");
  assert.equal(calls.dispatched, 1);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
  assert.equal(calls.released, 0);
  assert.equal(calls.settled, 0);
  assert.equal(calls.adapterSignal.aborted, true);
  assert.equal(calls.adapterTimeoutMs, 5);
});

test("does not retry after an unknown provider outcome and places provider on hold", async () => {
  const { handler, calls } = makeHarness({
    adapterError: new Error("connection ended after dispatch"),
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 502);
  assert.equal(calls.dispatched, 1);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
});

test("treats adapter not-sent claims after dispatch as unknown and holds provider", async () => {
  const error = new Error("adapter claims not sent after dispatch marker");
  error.dispatchState = "not_sent";
  const { handler, calls } = makeHarness({ adapterError: error });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 502);
  assert.equal(calls.released, 0);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
  assert.equal(calls.dispatched, 1);
});

test("rejects zero input usage as unverified after a non-empty prompt", async () => {
  const { handler, calls } = makeHarness({
    adapterResult: {
      text: "A response was returned",
      modelId: "openai/gpt-oss-120b",
      usage: { inputTokens: 0, outputTokens: 0 },
    },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 502);
  assert.equal(calls.settled, 0);
  assert.equal(calls.released, 0);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
});

test("holds provider if returned model identity differs from selected model", async () => {
  const { handler, calls } = makeHarness({
    adapterResult: {
      text: "Unexpected model",
      modelId: "different-model",
      usage: { inputTokens: 10, outputTokens: 10 },
    },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 502);
  assert.equal(calls.unknown, 1);
  assert.equal(calls.held, 1);
});

test("holds provider when actual usage exceeds reserved estimate", async () => {
  const { handler, calls } = makeHarness({
    adapterResult: {
      text: "Answer",
      modelId: "openai/gpt-oss-120b",
      usage: { inputTokens: 200, outputTokens: 900 },
    },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.settled, 1);
  assert.equal(calls.held, 1);
});

test("rejects invalid roles and too-large prompts before dispatch", async () => {
  const { handler, calls } = makeHarness();
  const badRole = await handler(request({
    prompt: "Hello", role: "root", dataClassification: "PUBLIC",
  }));
  assert.equal(badRole.status, 400);

  const tooLarge = await handler(request({
    prompt: "x".repeat(12_001), role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(tooLarge.status, 400);
  assert.equal(calls.dispatched, 0);
});

test("does not reveal the server-side API key in the response", async () => {
  const { handler } = makeHarness();
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  const raw = await response.text();
  assert.equal(raw.includes("server-only-secret-value"), false);
});

test("does not dispatch if registry snapshot identity differs from selected provider", async () => {
  const { handler, calls } = makeHarness({
    snapshot: { providerId: "another-provider" },
  });
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.dispatched, 0);
});

test("reservation and settlement carry exact model identity and usage", async () => {
  const { handler, calls, candidate } = makeHarness();
  const response = await handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls.reservationInput, {
    providerId: candidate.providerId,
    windowId: candidate.windowId,
    reservationId: "reservation-123456",
    estimatedTokens: 612,
    estimatedUnits: 612,
    quotaUnit: "tokens",
    inputUnitsPerToken: 1,
    outputUnitsPerToken: 1,
    modelId: candidate.modelId,
    familyId: candidate.familyId,
    now: NOW,
  });
  assert.deepEqual(calls.settlementInput, {
    reservationId: "reservation-123456",
    usage: { inputTokens: 40, outputTokens: 60 },
    now: NOW,
    resource: { actualUnits: 100, quotaUnit: "tokens" },
  });
});

test("does not attempt another model after an unknown dispatch outcome", async () => {
  const harness = makeHarness({
    candidates: [
      harnessCandidate(),
      { ...harnessCandidate(), modelId: "qwen/qwen3.8-27b", familyId: "qwen" },
    ],
    adapterError: new Error("possibly sent"),
  });
  const response = await harness.handler(request({
    prompt: "Hello", role: "analysis", dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 502);
  assert.equal(harness.calls.dispatched, 1);
  assert.equal(harness.calls.unknown, 1);
});

function harnessCandidate() {
  return {
    providerId: "groq-account",
    adapterId: "openai-compatible",
    modelId: "openai/gpt-oss-120b",
    familyId: "openai",
    windowId: "provider-window-2026-12-04",
  };
}


test("stops after unknown outcome if provider hold cannot be confirmed", async () => {
  const candidate = harnessCandidate();
  let dispatchCalls = 0;
  let unknownCalls = 0;
  let holdCalls = 0;
  const handler = createCouncilGateway({
    authenticate: async () => ({ subjectId: "user-1" }),
    selectCandidates: async () => [candidate],
    getProviderSnapshot: async () => ({
      providerId: candidate.providerId, enabled: true, freeStatus: "VERIFIED_FREE",
      freeOnlyPolicyEnabled: true, officialEvidenceVerified: true, humanApproved: true,
      registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z", dispatchHold: false,
      billing: { verification: "no_paid_path_confirmed", paidPathEnabled: false,
        autoRechargeEnabled: false, cardRequired: false, cardPresent: false },
      quota: { state: "available", evidenceSource: "provider_dashboard",
        checkedAt: "2026-12-04T18:55:00.000Z", validUntil: "2026-12-04T19:05:00.000Z",
        remainingRequests: 10, remainingTokens: 50000 },
    }),
    secretStore: { getApiKey: async () => "server-only-secret-value" },
    adapters: { get: () => ({ complete: async () => {
      dispatchCalls += 1;
      throw new Error("possibly sent");
    } }) },
    quotaLedger: {
      reserve: async () => ({ ok: true }), markDispatchStarted: async () => {}, settle: async () => {},
      releaseNotSent: async () => {},
      markUnknown: async () => { unknownCalls += 1; },
      holdProvider: async () => { holdCalls += 1; throw new Error("D1 unavailable"); },
    },
    audit: { record: async () => {} },
    estimatePromptTokens: () => 10, newId: () => "reservation-fail-hold",
    clock: () => NOW,
  });
  const response = await handler(request({ prompt: "Hello", role: "analysis", dataClassification: "PUBLIC" }));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "PROVIDER_SAFETY_STATE_UNCONFIRMED_NO_RETRY");
  assert.equal(dispatchCalls, 1);
  assert.equal(unknownCalls, 1);
  assert.equal(holdCalls, 1);
});

test("does not continue to another provider when reservation release fails", async () => {
  const first = harnessCandidate();
  const second = { ...harnessCandidate(), providerId: "second-provider", modelId: "second/model" };
  let dispatchCalls = 0;
  let snapshotCalls = 0;
  let adapterLookupCalls = 0;
  const handler = createCouncilGateway({
    authenticate: async () => ({ subjectId: "user-1" }),
    selectCandidates: async () => [first, second],
    getProviderSnapshot: async (providerId) => {
      snapshotCalls += 1;
      return {
        providerId, enabled: true, freeStatus: "VERIFIED_FREE", freeOnlyPolicyEnabled: true,
        officialEvidenceVerified: true, humanApproved: true,
        registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z", dispatchHold: false,
        billing: { verification: "no_paid_path_confirmed", paidPathEnabled: false,
          autoRechargeEnabled: false, cardRequired: false, cardPresent: false },
        quota: { state: "available", evidenceSource: "provider_dashboard",
          checkedAt: "2026-12-04T18:55:00.000Z", validUntil: "2026-12-04T19:05:00.000Z",
          remainingRequests: 10, remainingTokens: 50000 },
      };
    },
    secretStore: { getApiKey: async () => "server-only-secret-value" },
    adapters: { get: () => { adapterLookupCalls += 1; throw new Error("adapter unavailable"); } },
    quotaLedger: { reserve: async () => ({ ok: true }), markDispatchStarted: async () => {}, settle: async () => {},
      releaseNotSent: async () => { throw new Error("D1 unavailable"); },
      markUnknown: async () => {}, holdProvider: async () => {} },
    audit: { record: async () => {} },
    estimatePromptTokens: () => 10, newId: () => "reservation-release-fail",
    clock: () => NOW,
  });
  const response = await handler(request({ prompt: "Hello", role: "analysis", dataClassification: "PUBLIC" }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "RESERVATION_RELEASE_FAILED_PROVIDER_SELECTION_STOPPED");
  assert.equal(snapshotCalls, 1);
  assert.equal(adapterLookupCalls, 1);
  assert.equal(dispatchCalls, 0);
});

test("returns a provider hold warning without inviting a retry after completed response", async () => {
  const handler = createCouncilGateway({
    authenticate: async () => ({ subjectId: "user-1" }),
    selectCandidates: async () => [harnessCandidate()],
    getProviderSnapshot: async () => ({
      providerId: "groq-account", enabled: true, freeStatus: "VERIFIED_FREE",
      freeOnlyPolicyEnabled: true, officialEvidenceVerified: true,
      humanApproved: true,
      registryEvidenceValidUntil: "2026-12-11T18:55:00.000Z", dispatchHold: false,
      billing: { verification: "no_paid_path_confirmed", paidPathEnabled: false,
        autoRechargeEnabled: false, cardRequired: false, cardPresent: false },
      quota: { state: "available", evidenceSource: "provider_dashboard",
        checkedAt: "2026-12-04T18:55:00.000Z", validUntil: "2026-12-04T19:05:00.000Z",
        remainingRequests: 10, remainingTokens: 50000 },
    }),
    secretStore: { getApiKey: async () => "server-only-secret-value" },
    adapters: { get: () => ({ complete: async () => ({ text: "done",
      modelId: "openai/gpt-oss-120b", usage: { inputTokens: 200, outputTokens: 900 } }) }) },
    quotaLedger: { reserve: async () => ({ ok: true }), markDispatchStarted: async () => {}, settle: async () => {},
      releaseNotSent: async () => {}, markUnknown: async () => {},
      holdProvider: async () => { throw new Error("D1 unavailable"); } },
    audit: { record: async () => {} },
    estimatePromptTokens: () => 1, newId: () => "reservation-overrun-01",
    clock: () => NOW,
  });
  const response = await handler(request({ prompt: "Hello", role: "analysis", dataClassification: "PUBLIC" }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.answer, "done");
  assert.equal(body.providerHoldWarning, true);
});

test("enforces the request byte limit while streaming even without Content-Length", async () => {
  const { handler, calls } = makeHarness();
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const streamedRequest = new Request("https://council.example/v1/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  });

  assert.equal(streamedRequest.headers.get("content-length"), null);
  const response = await handler(streamedRequest);

  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "REQUEST_TOO_LARGE");
  assert.equal(cancelled, true);
  assert.equal(calls.reserved, 0);
  assert.equal(calls.dispatched, 0);
});

test("micro-neuron candidate reserves and settles exact model-priced resource units", async () => {
  const modelId = "@cf/zai-org/glm-4.7-flash";
  const { handler, calls } = makeHarness({
    candidate: {
      modelId,
      familyId: "zai",
      quotaUnit: "micro_neurons",
      inputUnitsPerToken: 5500,
      outputUnitsPerToken: 36400,
    },
    quota: {
      quotaUnit: "micro_neurons",
      remainingUnits: 10_000_000_000,
      remainingTokens: 0,
    },
    estimatePromptTokens: () => 10,
    adapterResult: {
      text: "verified test response",
      modelId,
      usage: { inputTokens: 2, outputTokens: 3 },
    },
  });

  const response = await handler(request({
    prompt: "اختبار عربي",
    role: "analysis",
    dataClassification: "PUBLIC",
  }));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(calls.reservationInput.quotaUnit, "micro_neurons");
  assert.equal(calls.reservationInput.estimatedTokens, 522);
  assert.equal(calls.reservationInput.estimatedUnits, 18_691_800);
  assert.equal(calls.reservationInput.inputUnitsPerToken, 5500);
  assert.equal(calls.reservationInput.outputUnitsPerToken, 36400);
  assert.equal(calls.settlementInput.resource.actualUnits, 120_200);
  assert.equal(calls.settlementInput.resource.quotaUnit, "micro_neurons");
  assert.equal(body.usage.quotaUnit, "micro_neurons");
  assert.equal(body.usage.chargedUnits, 120_200);
});

test("gateway refuses to reserve when model and quota-window units disagree", async () => {
  const { handler, calls } = makeHarness({
    candidate: {
      quotaUnit: "micro_neurons",
      inputUnitsPerToken: 5500,
      outputUnitsPerToken: 36400,
    },
    quota: {
      quotaUnit: "tokens",
      remainingUnits: 50000,
    },
  });
  const response = await handler(request({
    prompt: "Hello",
    role: "analysis",
    dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 0);
  assert.equal(calls.dispatched, 0);
});

test("gateway refuses Neuron candidates without explicit server-side model rates", async () => {
  const { handler, calls } = makeHarness({
    candidate: { quotaUnit: "micro_neurons" },
    quota: {
      quotaUnit: "micro_neurons",
      remainingUnits: 10_000_000_000,
    },
  });
  const response = await handler(request({
    prompt: "Hello",
    role: "analysis",
    dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 503);
  assert.equal(calls.reserved, 0);
  assert.equal(calls.dispatched, 0);
});


test("native Cloudflare AI binding auth bypasses API-key lookup without weakening quota gates", async () => {
  const { handler, calls } = makeHarness({
    candidate: { authMode: "cloudflare_ai_binding", adapterId: "cloudflare-workers-ai" },
    forbidSecretLookup: true,
  });
  const response = await handler(request({
    prompt: "Public-only test prompt",
    role: "analysis",
    dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.secretLookups, 0);
  assert.equal(calls.dispatched, 1);
  assert.equal(calls.reserved, 1);
  assert.equal(calls.settled, 1);
});
