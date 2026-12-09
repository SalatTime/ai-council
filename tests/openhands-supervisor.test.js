import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BYOK_ACK_LITERAL,
  CONVERSATION_SEARCH_LIMIT,
  DEFAULT_MIN_LAUNCH_INTERVAL_MINUTES,
  LAUNCH_MARKER_PREFIX,
  MAX_AUTOMATED_LAUNCHES_PER_DAY,
  MAX_CONVERSATION_SEARCH_LIMIT,
  REPOSITORY,
  STATUS,
  UNKNOWN_MARKER_REFRESH_DAYS,
  UNKNOWN_OUTCOME_MARKER_PREFIX,
  buildStartPayload,
  classifyConversation,
  countLaunchMarkers,
  countUnknownOutcomeMarkers,
  createArtifactLedger,
  createHttpClient,
  createOpenHandsApi,
  decide,
  evaluateFreeOnlyGate,
  evaluateFreeQuotaEvidence,
  evaluateGates,
  evaluateQuotaSafety,
  launchMarkerName,
  parseCredits,
  runSupervisor,
  selectRepositoryConversations,
  shouldRefreshUnknownMarker,
  summarizeUnknownOutcomeMarkers,
  unknownMarkerName,
} from "../scripts/openhands-supervisor.mjs";

const API_BASE = "https://app.all-hands.dev";
const CONVERSATION_URL = `${API_BASE}/conversations/conv-1`;
const TODAY = "2026-12-06";

function makeEnv(overrides = {}) {
  return {
    OPENHANDS_SUPERVISOR_ENABLED: "true",
    OPENHANDS_FREE_BYOK_ACK: BYOK_ACK_LITERAL,
    OPENHANDS_FREE_QUOTA_EXPIRES_AT: "2099-01-01T00:00:00Z",
    OPENHANDS_FREE_PROFILE_NAME: "FreeBYOK",
    OPENHANDS_FREE_MODEL: "deepseek/deepseek-chat",
    OPENHANDS_API_KEY: "test-api-key-value",
    GITHUB_TOKEN: "test-github-token",
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_RUN_ID: "4242",
    ...overrides,
  };
}

function makeLedger(count = 0, { unknown = 0, newestUnknownCreatedAt = null } = {}) {
  const state = { countCalls: 0, markerCalls: 0, unknownMarkerCalls: 0 };
  return {
    state,
    markerName() {
      state.markerCalls += 1;
      return `${LAUNCH_MARKER_PREFIX}-${TODAY}-run4242`;
    },
    unknownMarkerName() {
      state.unknownMarkerCalls += 1;
      return `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run4242`;
    },
    async countToday() {
      state.countCalls += 1;
      return count;
    },
    async countAllToday() {
      state.countCalls += 1;
      return { launches: count, unknown, newestUnknownCreatedAt };
    },
  };
}

function makeApi({
  items = [],
  startResult,
  billing,
  profiles,
  agentProfiles,
  freeModels,
  modelsError,
  quota,
  quotaError,
} = {}) {
  const calls = {
    search: 0,
    start: [],
    billing: 0,
    subscription: 0,
    paymentMethod: 0,
    quota: 0,
    profiles: 0,
    agentProfiles: 0,
    models: 0,
  };
  const safeQuota =
    quota ?? { daily_limit: 20, used_today: 0, remaining: 20, reset_at: "2026-12-07T00:00:00Z" };
  const safeBilling = billing ?? { credits: "10.00", subscription: null, hasPaymentMethod: false };
  const safeFreeModels =
    freeModels instanceof Set ? freeModels : new Set(freeModels ?? ["openhands/deepseek-v4.1-flash"]);
  const safeProfiles = profiles ?? {
    profiles: [
      {
        name: "FreeBYOK",
        model: "deepseek/deepseek-chat",
        base_url: "https://api.deepseek.com",
        api_key_set: true,
      },
    ],
    active_profile: "FreeBYOK",
  };
  const safeAgentProfiles = agentProfiles ?? {
    profiles: [{ id: "agent-1", name: "Free Agent", llm_profile_ref: "FreeBYOK" }],
    active_agent_profile_id: "agent-1",
  };
  return {
    calls,
    async searchRecentConversations(limit) {
      calls.search += 1;
      calls.searchLimit = limit;
      return items;
    },
    async getBillingCredits() {
      calls.billing += 1;
      return { credits: safeBilling.credits };
    },
    async getSubscriptionAccess() {
      calls.subscription += 1;
      return safeBilling.subscription;
    },
    async hasPaymentMethod() {
      calls.paymentMethod += 1;
      return safeBilling.hasPaymentMethod;
    },
    async getQuotaStatus() {
      calls.quota += 1;
      if (quotaError) throw new Error(quotaError);
      return safeQuota;
    },
    async listProfiles() {
      calls.profiles += 1;
      return safeProfiles;
    },
    async listAgentProfiles() {
      calls.agentProfiles += 1;
      return safeAgentProfiles;
    },
    async searchOpenHandsModels() {
      calls.models += 1;
      if (modelsError) throw new Error(modelsError);
      return {
        freeModels: safeFreeModels,
        items: [...safeFreeModels].map((id) => ({
          provider: "openhands",
          name: id.replace(/^openhands\//, ""),
          free: true,
          verified: true,
        })),
      };
    },
    async startConversation(payload) {
      calls.start.push(payload);
      return (
        startResult ?? {
          started: true,
          id: "task-1",
          status: "WORKING",
          url: CONVERSATION_URL,
          uncertain: false,
        }
      );
    },
  };
}

function makeSinks() {
  const summary = [];
  const outputs = new Map();
  return {
    summary,
    outputs,
    summarySink: (markdown) => summary.push(markdown),
    outputSink: (key, value) => outputs.set(key, value),
    summaryText: () => summary.join("\n"),
  };
}

function conversation(overrides = {}) {
  return {
    id: "conv-1",
    selected_repository: REPOSITORY,
    sandbox_status: "RUNNING",
    execution_status: "running",
    ...overrides,
  };
}

async function runWith({
  env = makeEnv(),
  api = makeApi(),
  ledger = makeLedger(0),
  readPrompt,
  writeMarker,
  writeUnknownMarker,
  clearUnknownMarker,
  now,
} = {}) {
  const sinks = makeSinks();
  const markers = [];
  const unknownMarkers = [];
  const clears = [];
  let unknownState = null;
  const result = await runSupervisor({
    env,
    api,
    ledger,
    now,
    readPrompt: readPrompt ?? (async () => "نص مهمة تجريبي طويل بما يكفي لتجاوز الحد الأدنى المطلوب في السكربت.".repeat(8)),
    writeMarker:
      writeMarker ??
      ((markerName, started) => {
        markers.push({ markerName, started });
      }),
    writeUnknownMarker:
      writeUnknownMarker ??
      ((markerName, started) => {
        unknownMarkers.push({ markerName, started });
        unknownState = markerName;
      }),
    clearUnknownMarker:
      clearUnknownMarker ??
      (() => {
        clears.push(true);
        unknownState = null;
      }),
    summarySink: sinks.summarySink,
    outputSink: sinks.outputSink,
    logger: { info() {}, error() {} },
  });
  return { result, api, ledger, sinks, markers, unknownMarkers, unknownState, clears };
}

test("activation gates stay closed when any gate is missing", () => {
  const cases = [
    { OPENHANDS_SUPERVISOR_ENABLED: undefined },
    { OPENHANDS_SUPERVISOR_ENABLED: "TRUE" },
    { OPENHANDS_API_KEY: "" },
    { OPENHANDS_API_KEY: undefined },
    { GITHUB_REPOSITORY: "someone/else" },
    { OPENHANDS_SUPERVISOR_REPOSITORY: "someone/else" },
    { OPENHANDS_SUPERVISOR_DRY_RUN: "yes" },
    { OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES: "-1" },
    { GITHUB_REF: "refs/heads/automation/openhands-supervisor-10m" },
  ];
  for (const override of cases) {
    const gates = evaluateGates(makeEnv(override));
    assert.equal(gates.ok, false, `expected closed gates for ${JSON.stringify(override)}`);
    assert.ok(gates.reasons.length > 0);
  }
  assert.deepEqual(evaluateGates(makeEnv()), { ok: true, reasons: [], warnings: [] });
});

test("closed gates make no API call and never launch", async () => {
  const { result, api, ledger, sinks } = await runWith({
    env: makeEnv({ OPENHANDS_SUPERVISOR_ENABLED: undefined }),
  });
  assert.equal(result.code, 0);
  assert.equal(result.launched, false);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.equal(ledger.state.countCalls, 0);
  assert.equal(sinks.outputs.get("launched"), "false");
  assert.match(sinks.summaryText(), /Disabled by gates/);
  assert.doesNotMatch(sinks.summaryText(), /test-api-key-value/);
});

test("start payload matches the documented V1 shape exactly", () => {
  const payload = buildStartPayload({ prompt: "مهمة" });
  assert.deepEqual(payload, {
    initial_message: { content: [{ type: "text", text: "مهمة" }] },
    selected_repository: REPOSITORY,
  });
  assert.deepEqual(Object.keys(payload).sort(), ["initial_message", "selected_repository"]);
  assert.throws(() => buildStartPayload({ prompt: "   " }), /prompt is empty/);
});

test("supervisor launches once with explicit free profile selection when nothing is active", async () => {
  const prompt = await readFile(new URL("../docs/AI_COUNCIL_AUTONOMOUS_SUPERVISOR_AR.md", import.meta.url), "utf8");
  const { result, api, sinks, markers } = await runWith({ readPrompt: async () => prompt });

  assert.equal(result.code, 0);
  assert.equal(result.launched, true);
  assert.equal(result.status, STATUS.LAUNCHED);
  assert.equal(api.calls.search, 1);
  assert.equal(api.calls.searchLimit, CONVERSATION_SEARCH_LIMIT);
  assert.equal(api.calls.billing, 1);
  assert.equal(api.calls.subscription, 1);
  assert.equal(api.calls.paymentMethod, 1);
  assert.equal(api.calls.profiles, 1);
  assert.equal(api.calls.agentProfiles, 1);
  assert.equal(api.calls.models, 1);
  assert.equal(api.calls.start.length, 1);
  assert.deepEqual(api.calls.start[0], {
    initial_message: { content: [{ type: "text", text: prompt }] },
    selected_repository: REPOSITORY,
    llm_model: "deepseek/deepseek-chat",
    agent_profile_id: "agent-1",
  });
  assert.equal(markers.length, 1);
  assert.equal(markers[0].markerName, `${LAUNCH_MARKER_PREFIX}-${TODAY}-run4242`);
  assert.equal(sinks.outputs.get("launched"), "true");
  assert.equal(sinks.outputs.get("status"), STATUS.LAUNCHED);
  assert.equal(sinks.outputs.get("marker_name"), markers[0].markerName);
  assert.match(sinks.summaryText(), /Started a new OpenHands task/);
  assert.match(sinks.summaryText(), /Free-only dispatch gate/);
});

test("one active repository conversation blocks a new launch", async () => {
  const activeStates = [
    conversation({ execution_status: "running", sandbox_status: "RUNNING" }),
    conversation({ execution_status: "paused", sandbox_status: "RUNNING" }),
    conversation({ execution_status: undefined, sandbox_status: "RUNNING" }),
    conversation({ execution_status: undefined, sandbox_status: "STARTING" }),
    conversation({ execution_status: undefined, sandbox_status: "PAUSED" }),
    conversation({ execution_status: undefined, sandbox_status: undefined, status: "WORKING" }),
    conversation({ execution_status: undefined, sandbox_status: undefined, status: "WAITING_FOR_SANDBOX" }),
    conversation({ execution_status: undefined, sandbox_status: undefined, status: "PREPARING_REPOSITORY" }),
    conversation({ execution_status: undefined, sandbox_status: undefined, status: "SETTING_UP_SKILLS" }),
    conversation({ execution_status: undefined, sandbox_status: undefined, status: "STARTING" }),
  ];
  for (const item of activeStates) {
    const { result, api } = await runWith({ api: makeApi({ items: [item] }) });
    assert.equal(result.launched, false, `expected no launch for ${JSON.stringify(item)}`);
    assert.equal(result.status, STATUS.BLOCKED_ACTIVE_TASK);
    assert.equal(api.calls.start.length, 0);
  }
});

test("idle repository conversations do not block a launch", async () => {
  const { result, api, sinks } = await runWith({
    api: makeApi({ items: [conversation({ execution_status: "idle", sandbox_status: "RUNNING" })] }),
  });
  assert.equal(result.status, STATUS.LAUNCHED);
  assert.equal(result.launched, true);
  assert.equal(api.calls.start.length, 1);
  assert.doesNotMatch(sinks.summaryText(), /execution_status=idle/);
});

test("finished repository conversations do not block a launch", async () => {
  const { result, api } = await runWith({
    api: makeApi({
      items: [
        conversation({
          execution_status: "finished",
          sandbox_status: "MISSING",
          created_at: "2020-01-01T00:00:00Z",
        }),
      ],
    }),
  });
  assert.equal(result.status, STATUS.LAUNCHED);
  assert.equal(result.launched, true);
  assert.equal(api.calls.start.length, 1);
});

test("failed and deleting conversations are classified correctly", () => {
  const failed = classifyConversation(conversation({ execution_status: "failed" }));
  assert.equal(failed.blocking, true);
  assert.equal(failed.attention, true);
  assert.match(failed.reason, /failed/);

  const deleting = classifyConversation(conversation({ execution_status: "deleting" }));
  assert.equal(deleting.blocking, false);
  assert.equal(deleting.attention, false);
});

test("waiting_for_confirmation blocks and reports the conversation URL", async () => {
  const { result, api, sinks } = await runWith({
    api: makeApi({ items: [conversation({ execution_status: "waiting_for_confirmation" })] }),
  });
  assert.equal(result.launched, false);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /need owner attention/);
  assert.match(sinks.summaryText(), new RegExp(CONVERSATION_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(sinks.summaryText(), /waiting_for_confirmation/);
});

test("stuck and errored conversations block and report the conversation URL", async () => {
  for (const item of [
    conversation({ execution_status: "stuck" }),
    conversation({ execution_status: "error" }),
    conversation({ execution_status: undefined, sandbox_status: "ERROR" }),
  ]) {
    const { result, api, sinks } = await runWith({ api: makeApi({ items: [item] }) });
    assert.equal(result.launched, false);
    assert.equal(api.calls.start.length, 0);
    assert.match(sinks.summaryText(), /need owner attention/);
    assert.ok(sinks.summaryText().includes(CONVERSATION_URL));
  }
});

test("unknown or missing status fields fail closed", () => {
  const unknownCases = [
    conversation({ execution_status: "sleeping" }),
    conversation({ sandbox_status: "HIBERNATING" }),
    conversation({ execution_status: undefined, sandbox_status: undefined }),
    { id: "conv-1", selected_repository: REPOSITORY, sandbox_status: undefined, execution_status: undefined },
  ];
  for (const item of unknownCases) {
    const classification = classifyConversation(item);
    assert.equal(classification.blocking, true, `expected block for ${JSON.stringify(item)}`);
    assert.equal(classification.attention, true);
  }
  assert.equal(classifyConversation({ ...conversation(), id: undefined }).blocking, true);
});

test("a deleted sandbox is terminal unless its execution needs attention", () => {
  const deleted = classifyConversation(conversation({ execution_status: undefined, sandbox_status: "MISSING" }));
  assert.equal(deleted.blocking, false);
  assert.equal(deleted.attention, false);

  const deletedWithError = classifyConversation(conversation({ execution_status: "error", sandbox_status: "MISSING" }));
  assert.equal(deletedWithError.blocking, true);
  assert.equal(deletedWithError.attention, true);
});

test("conversations from other repositories are ignored", () => {
  const items = [
    conversation({ id: "other-1", selected_repository: "someone/other-repo", execution_status: "running" }),
    conversation({ id: "ours-1", execution_status: "finished" }),
  ];
  const selected = selectRepositoryConversations(items);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, "ours-1");
});

test("malformed search responses fail closed", async () => {
  const malformedApi = {
    async searchRecentConversations() {
      return { items: [] };
    },
    async startConversation() {
      throw new Error("must not be called");
    },
  };
  const { result } = await runWith({ api: malformedApi });
  assert.equal(result.code, 1);
  assert.equal(result.launched, false);

  let startCalls = 0;
  const api = {
    async searchRecentConversations() {
      return [{ selected_repository: REPOSITORY }];
    },
    async startConversation() {
      startCalls += 1;
      throw new Error("must not be called");
    },
  };
  const second = await runWith({ api });
  assert.equal(second.result.code, 1);
  assert.equal(startCalls, 0);
});

test("unknown JSON from the search endpoint fails closed through the API client", async () => {
  const http = async () => ({ status: 200, headers: {}, text: "not-json" });
  const api = createOpenHandsApi({ apiKey: "k", http });
  await assert.rejects(() => api.searchRecentConversations(), /not valid JSON/);

  const schemaHttp = async () => ({ status: 200, headers: {}, text: JSON.stringify({ results: [] }) });
  const schemaApi = createOpenHandsApi({ apiKey: "k", http: schemaHttp });
  await assert.rejects(() => schemaApi.searchRecentConversations(), /unexpected response schema/);
});

test("the OpenHands model search reads the DB-driven free flag and paginates", async () => {
  const pages = [
    {
      items: [
        { provider: "openhands", name: "deepseek-v4.1-flash", free: true, verified: true },
        { provider: "openhands", name: "deepseek-v4-pro", free: false, verified: true },
      ],
      next_page_id: "page-2",
    },
    {
      items: [{ provider: "openhands", name: "deepseek-v4-flash", free: true, verified: true }],
      next_page_id: null,
    },
  ];
  const urls = [];
  const http = async (url) => {
    urls.push(url);
    return { status: 200, headers: {}, text: JSON.stringify(pages.shift()) };
  };
  const api = createOpenHandsApi({ apiKey: "k", baseUrl: API_BASE, http });
  const result = await api.searchOpenHandsModels();
  assert.deepEqual(
    [...result.freeModels].sort(),
    ["openhands/deepseek-v4-flash", "openhands/deepseek-v4.1-flash"].sort(),
  );
  assert.equal(result.items.length, 3);
  assert.equal(urls[0], `${API_BASE}/api/v1/config/models/search?provider__eq=openhands&limit=100`);
  assert.equal(urls[1], `${API_BASE}/api/v1/config/models/search?provider__eq=openhands&limit=100&page_id=page-2`);
});

test("the OpenHands model search fails closed on malformed or unavailable metadata", async () => {
  const malformedHttp = async () => ({
    status: 200,
    headers: {},
    text: JSON.stringify({ items: [{ provider: "openhands", name: "x", free: "yes" }], next_page_id: null }),
  });
  const malformedApi = createOpenHandsApi({ apiKey: "k", http: malformedHttp });
  await assert.rejects(() => malformedApi.searchOpenHandsModels(), /free flag must be a boolean/);

  const errorHttp = async () => ({ status: 500, headers: {}, text: "" });
  const errorApi = createOpenHandsApi({ apiKey: "k", http: errorHttp });
  await assert.rejects(() => errorApi.searchOpenHandsModels(), /HTTP 500/);

  const missingItemsHttp = async () => ({ status: 200, headers: {}, text: JSON.stringify({ models: [] }) });
  const missingItemsApi = createOpenHandsApi({ apiKey: "k", http: missingItemsHttp });
  await assert.rejects(() => missingItemsApi.searchOpenHandsModels(), /unexpected response schema/);
});

test("authentication and API failures fail closed without launching", async () => {
  const failingApi = {
    async searchRecentConversations() {
      throw new Error("conversation search failed with HTTP 401");
    },
    async startConversation() {
      throw new Error("must not be called");
    },
  };
  const { result, sinks } = await runWith({ api: failingApi });
  assert.equal(result.code, 1);
  assert.equal(result.launched, false);
  assert.match(sinks.summaryText(), /HTTP 401/);
});

test("the OpenHands client sends only bearer auth to the documented endpoints", async () => {
  const calls = [];
  const http = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/search?limit=50")) {
      return { status: 200, headers: {}, text: JSON.stringify({ items: [] }) };
    }
    return {
      status: 200,
      headers: {},
      text: JSON.stringify({ id: "task-1", status: "WORKING", app_conversation_id: "conv-1" }),
    };
  };
  const api = createOpenHandsApi({ apiKey: "secret-key", baseUrl: API_BASE, http });
  await api.searchRecentConversations();
  const started = await api.startConversation(buildStartPayload({ prompt: "x" }));

  assert.equal(calls[0].url, `${API_BASE}/api/v1/app-conversations/search?limit=50`);
  assert.equal(calls[0].options.headers.Authorization, "Bearer secret-key");
  assert.equal(calls[1].url, `${API_BASE}/api/v1/app-conversations`);
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].options.headers["Content-Type"], "application/json");
  assert.equal(started.url, CONVERSATION_URL);
  assert.equal(started.started, true);
});

test("an ERROR start task is reported and not counted as a launch", async () => {
  const { result, api, markers, sinks } = await runWith({
    api: makeApi({
      startResult: { started: false, id: "task-1", status: "ERROR", url: CONVERSATION_URL, uncertain: false },
    }),
  });
  assert.equal(result.code, 1);
  assert.equal(result.launched, false);
  assert.equal(api.calls.start.length, 1);
  assert.equal(markers.length, 0);
  assert.equal(sinks.outputs.get("launched"), "false");
  assert.match(sinks.summaryText(), /rejected the start task/);
});

test("an unknown start status is counted against quota and fails the run", async () => {
  const { result, markers, sinks } = await runWith({
    api: makeApi({
      startResult: { started: true, id: "task-1", status: "QUEUED", url: CONVERSATION_URL, uncertain: true },
    }),
  });
  assert.equal(result.code, 1);
  assert.equal(result.launched, true);
  assert.equal(markers.length, 1);
  assert.equal(sinks.outputs.get("launched"), "true");
});

test("a short or unreadable prompt never launches", async () => {
  const short = await runWith({ readPrompt: async () => "short" });
  assert.equal(short.result.code, 1);
  assert.equal(short.api.calls.start.length, 0);

  const unreadable = await runWith({
    readPrompt: async () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(unreadable.result.code, 1);
  assert.equal(unreadable.api.calls.start.length, 0);
});

test("daily cap of eight automated launches blocks the ninth", async () => {
  assert.equal(MAX_AUTOMATED_LAUNCHES_PER_DAY, 8);
  const atCap = await runWith({ ledger: makeLedger(8) });
  assert.equal(atCap.result.launched, false);
  assert.equal(atCap.api.calls.start.length, 0);
  assert.match(atCap.sinks.summaryText(), /daily cap reached \(8\/8/);

  const belowCap = await runWith({ ledger: makeLedger(7) });
  assert.equal(belowCap.result.launched, true);
  assert.equal(belowCap.api.calls.start.length, 1);
});

test("a broken launch ledger fails closed before any conversation search", async () => {
  const ledger = {
    markerName: () => "unused",
    async countToday() {
      throw new Error("artifact ledger unavailable: HTTP 403");
    },
  };
  const { result, api, sinks } = await runWith({ ledger });
  assert.equal(result.code, 1);
  assert.equal(result.launched, false);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /Launch ledger unavailable/);
});

test("decision logic treats idle as free and validates the ledger count", () => {
  const idle = decide({ conversations: [conversation({ execution_status: "idle" })], launchesToday: 0 });
  assert.equal(idle.launch, true);
  assert.equal(idle.status, STATUS.READY);

  const free = decide({ conversations: [], launchesToday: 0 });
  assert.equal(free.launch, true);

  const capped = decide({ conversations: [], launchesToday: 8 });
  assert.equal(capped.launch, false);
  assert.equal(capped.status, STATUS.BLOCKED_DAILY_CAP);

  assert.throws(() => decide({ conversations: [], launchesToday: -1 }), /invalid count/);
  assert.throws(() => decide({ conversations: [], launchesToday: 1.5 }), /invalid count/);
});

test("two consecutive runs never duplicate a launch", async () => {
  const api = makeApi();
  const first = await runWith({ api, ledger: makeLedger(0) });
  assert.equal(first.result.launched, true);

  const activeAfterLaunch = makeApi({ items: [conversation({ execution_status: "running" })] });
  const second = await runWith({ api: activeAfterLaunch, ledger: makeLedger(1) });
  assert.equal(second.result.launched, false);
  assert.equal(second.api.calls.start.length, 0);
});

test("marker names use the UTC date and the workflow run id", () => {
  assert.equal(
    launchMarkerName({ date: TODAY, runId: "987654" }),
    `${LAUNCH_MARKER_PREFIX}-${TODAY}-run987654`,
  );
  assert.throws(() => launchMarkerName({ date: "6-12-2026", runId: "1" }), /invalid ledger date/);
  assert.throws(() => launchMarkerName({ date: TODAY, runId: "abc" }), /invalid workflow run id/);
});

test("the ledger counts only today's supervisor markers", () => {
  const artifacts = [
    { name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run1` },
    { name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run2` },
    { name: `${LAUNCH_MARKER_PREFIX}-2026-12-05-run3` },
    { name: "android-apk-debug" },
    { name: "coverage-report" },
  ];
  assert.equal(countLaunchMarkers(artifacts, { date: TODAY }), 2);
  assert.equal(countLaunchMarkers([], { date: TODAY }), 0);

  assert.throws(() => countLaunchMarkers(null, { date: TODAY }), /artifacts array/);
  assert.throws(() => countLaunchMarkers([{}], { date: TODAY }), /without a name/);
  assert.throws(
    () => countLaunchMarkers([{ name: `${LAUNCH_MARKER_PREFIX}-${TODAY}` }], { date: TODAY }),
    /unrecognised supervisor artifact name/,
  );
});

test("the artifact ledger reads GitHub Actions artifacts with actions:read", async () => {
  const calls = [];
  const http = async (url, options) => {
    calls.push({ url, headers: options.headers });
    return {
      status: 200,
      headers: {},
      text: JSON.stringify({
        total_count: 1,
        artifacts: [{ name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run77` }],
      }),
    };
  };
  const ledger = createArtifactLedger({
    token: "github-token",
    repository: REPOSITORY,
    runId: "4242",
    http,
    now: () => new Date(`${TODAY}T23:59:00Z`),
  });

  assert.equal(await ledger.countToday(), 1);
  assert.equal(calls[0].url, `https://api.github.com/repos/${REPOSITORY}/actions/artifacts?per_page=100`);
  assert.equal(calls[0].headers.Authorization, "Bearer github-token");
  assert.equal(ledger.markerName(), `${LAUNCH_MARKER_PREFIX}-${TODAY}-run4242`);
});

test("the artifact ledger follows one next-page link and refuses endless pagination", async () => {
  const pages = [
    {
      status: 200,
      headers: { link: '<https://api.github.com/page2>; rel="next"' },
      text: JSON.stringify({ artifacts: [{ name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run1` }] }),
    },
    {
      status: 200,
      headers: {},
      text: JSON.stringify({ artifacts: [{ name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run2` }] }),
    },
  ];
  let index = 0;
  const http = async () => pages[index++];
  const ledger = createArtifactLedger({
    token: "t",
    repository: REPOSITORY,
    runId: "1",
    http,
    now: () => new Date(`${TODAY}T00:00:00Z`),
  });
  assert.equal(await ledger.countToday(), 2);

  const endless = createArtifactLedger({
    token: "t",
    repository: REPOSITORY,
    runId: "1",
    http: async () => ({
      status: 200,
      headers: { link: '<https://api.github.com/page2>; rel="next"' },
      text: JSON.stringify({ artifacts: [] }),
    }),
    now: () => new Date(`${TODAY}T00:00:00Z`),
  });
  await assert.rejects(() => endless.countToday(), /refusing to guess the launch count/);
});

test("the artifact ledger rejects bad configuration and API errors", async () => {
  const http = async () => ({ status: 200, headers: {}, text: JSON.stringify({ artifacts: [] }) });
  assert.throws(() => createArtifactLedger({ token: "", repository: REPOSITORY, runId: "1", http }), /GITHUB_TOKEN/);
  assert.throws(
    () => createArtifactLedger({ token: "t", repository: "someone/else", runId: "1", http }),
    /must be exactly/,
  );
  assert.throws(() => createArtifactLedger({ token: "t", repository: REPOSITORY, runId: "", http }), /GITHUB_RUN_ID/);

  const denied = createArtifactLedger({
    token: "t",
    repository: REPOSITORY,
    runId: "1",
    http: async () => ({ status: 403, headers: {}, text: "{}" }),
  });
  await assert.rejects(() => denied.countToday(), /HTTP 403/);

  const badSchema = createArtifactLedger({
    token: "t",
    repository: REPOSITORY,
    runId: "1",
    http: async () => ({ status: 200, headers: {}, text: JSON.stringify({ items: [] }) }),
  });
  await assert.rejects(() => badSchema.countToday(), /unexpected response schema/);
});

test("the HTTP client rejects redirects instead of following them", async () => {
  const http = createHttpClient({
    timeoutMs: 50,
    fetchImpl: async () => ({ status: 302, headers: {}, text: async () => "" }),
  });
  await assert.rejects(() => http("https://example.invalid/redirect"), /unexpected redirect/);
});

test("the HTTP client times out instead of hanging", async () => {
  const http = createHttpClient({
    timeoutMs: 20,
    fetchImpl: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  await assert.rejects(() => http("https://example.invalid/slow"), /timed out after 20ms/);
});

test("the HTTP client bounds response size", async () => {
  const http = createHttpClient({
    timeoutMs: 200,
    maxBytes: 8,
    fetchImpl: async () => ({ status: 200, headers: {}, text: async () => "0123456789" }),
  });
  await assert.rejects(() => http("https://example.invalid/big"), /size limit/);
});

test("a missing ledger configuration fails closed before any API call", async () => {
  const api = makeApi();
  const sinks = makeSinks();
  const result = await runSupervisor({
    env: makeEnv({ GITHUB_TOKEN: "" }),
    api,
    readPrompt: async () => "x".repeat(500),
    summarySink: sinks.summarySink,
    outputSink: sinks.outputSink,
    logger: { info() {}, error() {} },
  });
  assert.equal(result.code, 1);
  assert.equal(result.launched, false);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /Launch ledger unavailable/);
});

test("the workflow has a scheduled heartbeat, a branch-safe dry run, and a main-only dispatch guard", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/openhands-supervisor.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /cron: "\*\/10 \* \* \* \*"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /options:\s*\n\s*- dry-run\s*\n\s*- dispatch/);
  assert.match(workflow, /default: dry-run/);
  assert.match(workflow, /mode=dry-run/);
  assert.match(workflow, /refs\/heads\/main/);
  assert.match(workflow, /github\.event\.inputs\.mode != 'dispatch'/);
  assert.match(workflow, /default branch/);
  assert.match(workflow, /github\.event\.comment\.body == '\/openhands-next'/);
  assert.match(workflow, /github\.event\.comment\.user\.login == 'SalatTime'/);
  assert.match(workflow, /group: openhands-supervisor-ai-council/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /actions: read/);
  assert.doesNotMatch(workflow, /write-all|contents: write|actions: write|issues: write|pull-requests: write/);
  const debugSection = workflow.split("Debug context (no secrets)")[1].split("Resolve mode")[0];
  assert.match(debugSection, /github\.event_name/);
  assert.match(debugSection, /github\.ref/);
  assert.doesNotMatch(debugSection, /secrets\./);
  assert.match(workflow, /OPENHANDS_SUPERVISOR_ENABLED/);
  assert.match(workflow, /OPENHANDS_FREE_BYOK_ACK/);
  assert.match(workflow, /OPENHANDS_FREE_QUOTA_EXPIRES_AT/);
  assert.match(workflow, /OPENHANDS_FREE_PROFILE_NAME/);
  assert.match(workflow, /OPENHANDS_FREE_MODEL/);
  assert.match(workflow, /retention-days: 2/);
  assert.match(workflow, /retention-days: 30/);
  assert.match(workflow, /unknown_marker_name != ''/);
  assert.match(workflow, /if-no-files-found: ignore/);
  const dryRunSection = workflow.split("Run supervisor dry run")[1].split("Run supervisor dispatch")[0];
  assert.doesNotMatch(dryRunSection, /secrets\.OPENHANDS_API_KEY/);
  assert.match(dryRunSection, /OPENHANDS_SUPERVISOR_DRY_RUN: "true"/);
  const dispatchSection = workflow.split("Run supervisor dispatch")[1];
  assert.match(dispatchSection, /secrets\.OPENHANDS_API_KEY/);
  assert.match(dispatchSection, /OPENHANDS_SUPERVISOR_DRY_RUN: "false"/);
  for (const match of workflow.matchAll(/uses: ([^\s]+)@([0-9a-f]+)/g)) {
    assert.equal(match[2].length, 40, `${match[1]} must be pinned to a full commit SHA`);
  }
});

test("the task prompt preserves every owner rule", async () => {
  const prompt = await readFile(
    new URL("../docs/AI_COUNCIL_AUTONOMOUS_SUPERVISOR_AR.md", import.meta.url),
    "utf8",
  );
  assert.ok(prompt.length >= 400);
  for (const rule of [
    "لا دمج",
    "main",
    "Cloudflare",
    "D1",
    "DigitalOcean",
    "KV",
    "الأسرار",
    "الفوترة",
    "الصلاحيات",
    "workflow_dispatch",
    "PostHog",
    "BYOK",
    "at-cost",
    "PR #32",
    "PR #33",
    "مسودة",
    "كاتب واحد",
    "فشل مغلق",
  ]) {
    assert.ok(prompt.includes(rule), `prompt is missing the owner rule: ${rule}`);
  }
});

test("the setup guide documents the scheduled heartbeat, free-only gate, and exact owner action", async () => {
  const guide = await readFile(
    new URL("../docs/OPENHANDS_SUPERVISOR_SETUP_AR.md", import.meta.url),
    "utf8",
  );
  for (const required of [
    "OpenHands API",
    "LLM Key",
    "10 دولارات",
    "OPENHANDS_API_KEY",
    "OPENHANDS_SUPERVISOR_ENABLED",
    "OPENHANDS_FREE_BYOK_ACK",
    "verified-free-byok-no-at-cost-v1",
    "OPENHANDS_FREE_QUOTA_EXPIRES_AT",
    "OPENHANDS_FREE_PROFILE_NAME",
    "OPENHANDS_FREE_MODEL",
    "الفرع الافتراضي",
    "8",
    "/openhands-next",
    "ChatGPT",
    "المسار الاحتياطي",
    "نبضة كل 10 دقائق",
    "DRY_RUN",
    "BLOCKED_FREE_QUOTA_UNVERIFIED",
    "llm-proxy.app.all-hands.dev",
    "openhands/deepseek-v4.1-flash",
    "config/models/search",
    "free: true",
    "Agent Profile",
    "ملف وكيل",
    "PR #34",
    "integration/p2-core-consolidation",
    "غير مفعّلة",
    "api/quota/status",
    "BLOCKED_QUOTA_UNVERIFIED",
    "BLOCKED_QUOTA_EXHAUSTED",
    "30 يومًا",
    "14 يومًا",
    "diverged",
    "63",
    "لا تُعِد توجيه",
  ]) {
    assert.ok(guide.includes(required), `setup guide is missing: ${required}`);
  }
  assert.doesNotMatch(guide, /تعمل كل 10 دقائق/);
});

test("the setup guide states the marker-retention limit and the live quota source", async () => {
  const guide = await readFile(
    new URL("../docs/OPENHANDS_SUPERVISOR_SETUP_AR.md", import.meta.url),
    "utf8",
  );
  // The block must not be described as permanent while it lives in artifacts.
  assert.match(guide, /مدة احتفاظ محدودة/);
  assert.match(guide, /if: always\(\)/);
  assert.match(guide, /if-no-files-found: ignore/);
  assert.match(guide, /لم نمنح أي صلاحية كتابة/);
  // free:true is pricing, not remaining allowance.
  assert.match(guide, /لا يثبت.*الحصة/s);
  assert.match(guide, /GetQuota|quota\/status/);
});

test("the manual failover guide keeps Copilot and OpenCode disabled until free usage is verified", async () => {
  const guide = await readFile(
    new URL("../docs/AGENT_FAILOVER_AR.md", import.meta.url),
    "utf8",
  );
  assert.match(guide, /ChatGPT مع GitHub/);
  assert.match(guide, /OpenCode/);
  assert.match(guide, /GitHub Copilot CLI/);
  assert.match(guide, /لا نضيف هذا المسار تلقائيًا/);
  assert.match(guide, /لا تُنشأ مهمتان/);
});

test("the HTTP client reports transport failures without leaking request headers", async () => {
  const http = createHttpClient({
    timeoutMs: 100,
    fetchImpl: async () => {
      throw new Error("socket hang up");
    },
  });
  await assert.rejects(
    () => http("https://example.invalid/x", { headers: { Authorization: "Bearer super-secret" } }),
    (error) => {
      assert.match(error.message, /socket hang up/);
      assert.doesNotMatch(error.message, /super-secret/);
      return true;
    },
  );
});

test("dry run makes no API calls and reports DRY_RUN_OK", async () => {
  const { result, api, ledger, sinks } = await runWith({
    env: makeEnv({ OPENHANDS_SUPERVISOR_DRY_RUN: "true", OPENHANDS_API_KEY: undefined }),
  });
  assert.equal(result.code, 0);
  assert.equal(result.launched, false);
  assert.equal(result.status, STATUS.DRY_RUN_OK);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.equal(api.calls.billing, 0);
  assert.equal(ledger.state.countCalls, 0);
  assert.equal(sinks.outputs.get("mode"), "dry-run");
  assert.equal(sinks.outputs.get("status"), STATUS.DRY_RUN_OK);
  assert.equal(sinks.outputs.get("launched"), "false");
  assert.match(sinks.summaryText(), /DRY RUN/);
  assert.match(sinks.summaryText(), /no OpenHands API calls were made/);
});

test("dry run reports DRY_RUN_WOULD_BLOCK when free-quota evidence is missing", async () => {
  const { result, api, sinks } = await runWith({
    env: makeEnv({ OPENHANDS_SUPERVISOR_DRY_RUN: "true", OPENHANDS_FREE_QUOTA_EXPIRES_AT: undefined }),
  });
  assert.equal(result.status, STATUS.DRY_RUN_WOULD_BLOCK);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /BLOCKED_FREE_QUOTA_UNVERIFIED/);
  assert.match(sinks.summaryText(), /OPENHANDS_FREE_QUOTA_EXPIRES_AT/);
});

test("free-quota evidence must be complete and current", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  assert.equal(evaluateFreeQuotaEvidence(makeEnv(), now).ok, true);

  const missingAck = evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_BYOK_ACK: undefined }), now);
  assert.equal(missingAck.ok, false);
  assert.ok(missingAck.reasons.some((reason) => /OPENHANDS_FREE_BYOK_ACK/.test(reason)));

  const missingExpiry = evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_QUOTA_EXPIRES_AT: undefined }), now);
  assert.equal(missingExpiry.ok, false);

  const expired = evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_QUOTA_EXPIRES_AT: "2026-12-01T00:00:00Z" }), now);
  assert.equal(expired.ok, false);
  assert.ok(expired.reasons.some((reason) => /expired/.test(reason)));

  assert.equal(evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_PROFILE_NAME: undefined }), now).ok, false);
  assert.equal(evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_MODEL: undefined }), now).ok, false);
  assert.equal(evaluateFreeQuotaEvidence(makeEnv({ OPENHANDS_FREE_QUOTA_EXPIRES_AT: "2099-01-01" }), now).ok, false);
});

test("billing risk and unknown billing block dispatch before any start call", async () => {
  const cases = [
    {
      billing: { credits: "10.00", subscription: null, hasPaymentMethod: true },
      status: STATUS.BLOCKED_BILLING_RISK,
    },
    {
      billing: { credits: "10.00", subscription: { start_at: "2026-01-01" }, hasPaymentMethod: false },
      status: STATUS.BLOCKED_BILLING_RISK,
    },
    {
      billing: { credits: "-1.00", subscription: null, hasPaymentMethod: false },
      status: STATUS.BLOCKED_BILLING_RISK,
    },
    {
      billing: { credits: null, subscription: null, hasPaymentMethod: false },
      status: STATUS.BLOCKED_BILLING_UNVERIFIED,
    },
    {
      billing: { credits: "10.00", subscription: undefined, hasPaymentMethod: false },
      status: STATUS.BLOCKED_BILLING_UNVERIFIED,
    },
  ];
  for (const item of cases) {
    const { result, api, sinks } = await runWith({ api: makeApi({ billing: item.billing }) });
    assert.equal(result.status, item.status, `expected ${item.status} for ${JSON.stringify(item.billing)}`);
    assert.equal(result.launched, false);
    assert.equal(api.calls.start.length, 0);
    assert.match(sinks.summaryText(), /Free-only dispatch gate/);
  }
});

test("the profile gate accepts only a verified free BYOK profile or a verified free managed model", async () => {
  const cases = [
    {
      profiles: {
        profiles: [
          { name: "Other", model: "deepseek/deepseek-chat", base_url: "https://api.deepseek.com", api_key_set: true },
        ],
        active_profile: "Other",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      profiles: {
        profiles: [
          { name: "FreeBYOK", model: "other-model", base_url: "https://api.deepseek.com", api_key_set: true },
        ],
        active_profile: "FreeBYOK",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      profiles: {
        profiles: [
          { name: "FreeBYOK", model: "deepseek/deepseek-chat", base_url: "https://api.deepseek.com", api_key_set: false },
        ],
        active_profile: "FreeBYOK",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      profiles: {
        profiles: [
          {
            name: "FreeBYOK",
            model: "deepseek/deepseek-chat",
            base_url: "https://llm-proxy.app.all-hands.dev",
            api_key_set: true,
          },
        ],
        active_profile: "FreeBYOK",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      profiles: {
        profiles: [
          {
            name: "FreeBYOK",
            model: "deepseek/deepseek-chat",
            base_url: "https://llm-proxy.app.all-hands.dev",
            api_key_set: false,
          },
        ],
        active_profile: "FreeBYOK",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      profiles: {
        profiles: [
          { name: "FreeBYOK", model: "deepseek/deepseek-chat", base_url: null, api_key_set: false },
        ],
        active_profile: "FreeBYOK",
      },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
    {
      agentProfiles: { profiles: [], active_agent_profile_id: null },
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
    },
  ];
  for (const item of cases) {
    const { result, api, sinks } = await runWith({
      api: makeApi({ profiles: item.profiles, agentProfiles: item.agentProfiles }),
    });
    assert.equal(result.status, item.status, `expected ${item.status} for ${JSON.stringify(item)}`);
    assert.equal(api.calls.start.length, 0);
    assert.match(sinks.summaryText(), /Free-only dispatch gate/);
  }
});

test("the real free OpenHands-routed model dispatches at $0 with zero credits", async () => {
  const { result, api, sinks } = await runWith({
    env: makeEnv({
      OPENHANDS_FREE_PROFILE_NAME: "Default",
      OPENHANDS_FREE_MODEL: "openhands/deepseek-v4.1-flash",
    }),
    api: makeApi({
      billing: { credits: "0.00", subscription: null, hasPaymentMethod: false },
      profiles: {
        profiles: [
          {
            name: "Default",
            model: "openhands/deepseek-v4.1-flash",
            base_url: "https://llm-proxy.app.all-hands.dev",
            api_key_set: false,
          },
        ],
        active_profile: "Default",
      },
      agentProfiles: {
        profiles: [{ id: "agent-default", name: "default", llm_profile_ref: "Default" }],
        active_agent_profile_id: null,
      },
      freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
    }),
  });
  assert.equal(result.code, 0);
  assert.equal(result.launched, true);
  assert.equal(result.status, STATUS.LAUNCHED);
  assert.equal(api.calls.start.length, 1);
  assert.equal(api.calls.start[0].llm_model, "openhands/deepseek-v4.1-flash");
  assert.equal(api.calls.start[0].agent_profile_id, "agent-default");
  assert.match(sinks.summaryText(), /free-managed/);
  assert.match(sinks.summaryText(), /\(free\)/);
  assert.match(sinks.summaryText(), /Credit balance is 0.00/);
});

test("a managed model that is not marked free stays blocked", async () => {
  const { result, api, sinks } = await runWith({
    env: makeEnv({
      OPENHANDS_FREE_PROFILE_NAME: "Default",
      OPENHANDS_FREE_MODEL: "openhands/deepseek-v4-pro",
    }),
    api: makeApi({
      profiles: {
        profiles: [
          {
            name: "Default",
            model: "openhands/deepseek-v4-pro",
            base_url: "https://llm-proxy.app.all-hands.dev",
            api_key_set: false,
          },
        ],
        active_profile: "Default",
      },
      agentProfiles: {
        profiles: [{ id: "agent-default", name: "default", llm_profile_ref: "Default" }],
        active_agent_profile_id: null,
      },
      freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
    }),
  });
  assert.equal(result.status, STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /not marked free/);
});

test("unreadable free-model metadata fails closed before any start call", async () => {
  const { result, api, sinks } = await runWith({
    api: makeApi({ modelsError: "model search returned HTTP 500" }),
  });
  assert.equal(result.status, STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /Free-model metadata could not be read/);
});

test("free-only gate accepts a verified free BYOK profile and a verified free managed model", () => {
  const byok = evaluateFreeOnlyGate({
    env: makeEnv(),
    billing: { credits: "10.00", subscription: null, hasPaymentMethod: false },
    profiles: {
      profiles: [
        {
          name: "FreeBYOK",
          model: "deepseek/deepseek-chat",
          base_url: "https://api.deepseek.com",
          api_key_set: true,
        },
      ],
      active_profile: "FreeBYOK",
    },
    agentProfiles: {
      profiles: [{ id: "agent-1", name: "Free Agent", llm_profile_ref: "FreeBYOK" }],
      active_agent_profile_id: "agent-1",
    },
    freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(byok.ok, true);
  assert.equal(byok.status, "FREE_ONLY_VERIFIED");
  assert.deepEqual(byok.dispatch, {
    llmModel: "deepseek/deepseek-chat",
    agentProfileId: "agent-1",
    profileName: "FreeBYOK",
    baseUrlHost: "api.deepseek.com",
    billingMode: "byok",
    modelIsFree: false,
  });

  const managed = evaluateFreeOnlyGate({
    env: makeEnv({
      OPENHANDS_FREE_PROFILE_NAME: "Default",
      OPENHANDS_FREE_MODEL: "openhands/deepseek-v4.1-flash",
    }),
    billing: { credits: "0.00", subscription: null, hasPaymentMethod: false },
    profiles: {
      profiles: [
        {
          name: "Default",
          model: "openhands/deepseek-v4.1-flash",
          base_url: "https://llm-proxy.app.all-hands.dev",
          api_key_set: false,
        },
      ],
      active_profile: "Default",
    },
    agentProfiles: {
      profiles: [{ id: "agent-default", name: "default", llm_profile_ref: "Default" }],
      active_agent_profile_id: null,
    },
    freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(managed.ok, true);
  assert.equal(managed.status, "FREE_ONLY_VERIFIED");
  assert.deepEqual(managed.dispatch, {
    llmModel: "openhands/deepseek-v4.1-flash",
    agentProfileId: "agent-default",
    profileName: "Default",
    baseUrlHost: "llm-proxy.app.all-hands.dev",
    billingMode: "free-managed",
    modelIsFree: true,
  });
  assert.equal(managed.warnings.length, 1);

  const noFreeMetadata = evaluateFreeOnlyGate({
    env: makeEnv({
      OPENHANDS_FREE_PROFILE_NAME: "Default",
      OPENHANDS_FREE_MODEL: "openhands/deepseek-v4.1-flash",
    }),
    billing: { credits: "0.00", subscription: null, hasPaymentMethod: false },
    profiles: {
      profiles: [
        {
          name: "Default",
          model: "openhands/deepseek-v4.1-flash",
          base_url: "https://llm-proxy.app.all-hands.dev",
          api_key_set: false,
        },
      ],
      active_profile: "Default",
    },
    agentProfiles: {
      profiles: [{ id: "agent-default", name: "default", llm_profile_ref: "Default" }],
      active_agent_profile_id: null,
    },
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(noFreeMetadata.ok, false);
  assert.equal(noFreeMetadata.status, STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED);
  assert.ok(noFreeMetadata.reasons.some((reason) => /Free-model metadata could not be read/.test(reason)));

  const managedWithKey = evaluateFreeOnlyGate({
    env: makeEnv({
      OPENHANDS_FREE_PROFILE_NAME: "Default",
      OPENHANDS_FREE_MODEL: "openhands/deepseek-v4.1-flash",
    }),
    billing: { credits: "0.00", subscription: null, hasPaymentMethod: false },
    profiles: {
      profiles: [
        {
          name: "Default",
          model: "openhands/deepseek-v4.1-flash",
          base_url: "https://llm-proxy.app.all-hands.dev",
          api_key_set: true,
        },
      ],
      active_profile: "Default",
    },
    agentProfiles: {
      profiles: [{ id: "agent-default", name: "default", llm_profile_ref: "Default" }],
      active_agent_profile_id: null,
    },
    freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(managedWithKey.ok, false);
  assert.equal(managedWithKey.status, STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED);
  assert.ok(managedWithKey.reasons.some((reason) => /must not carry a stored user key/.test(reason)));

  assert.equal(parseCredits("10.00"), 10);
  assert.equal(parseCredits(""), null);
  assert.equal(parseCredits(null), null);
  assert.equal(parseCredits("not-a-number"), null);
});

test("cooldown blocks a launch shortly after a repository conversation was created", async () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const recent = await runWith({
    now: () => now,
    api: makeApi({
      items: [
        conversation({
          execution_status: "finished",
          sandbox_status: "MISSING",
          created_at: "2026-12-06T11:55:00Z",
        }),
      ],
    }),
  });
  assert.equal(recent.result.status, STATUS.BLOCKED_COOLDOWN);
  assert.equal(recent.api.calls.start.length, 0);
  assert.match(recent.sinks.summaryText(), /minimum interval is 30/);

  const old = await runWith({
    now: () => now,
    api: makeApi({
      items: [
        conversation({
          execution_status: "finished",
          sandbox_status: "MISSING",
          created_at: "2026-12-06T10:00:00Z",
        }),
      ],
    }),
  });
  assert.equal(old.result.status, STATUS.LAUNCHED);
  assert.equal(old.api.calls.start.length, 1);

  const invalid = await runWith({
    now: () => now,
    api: makeApi({
      items: [
        conversation({
          execution_status: "finished",
          sandbox_status: "MISSING",
          created_at: "not-a-date",
        }),
      ],
    }),
  });
  assert.equal(invalid.result.status, STATUS.BLOCKED_COOLDOWN);
  assert.equal(invalid.api.calls.start.length, 0);
});

test("an unresolved unknown-outcome marker blocks every later run", async () => {
  const { result, api, sinks } = await runWith({ ledger: makeLedger(0, { unknown: 1 }) });
  assert.equal(result.status, STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.equal(result.launched, false);
  assert.equal(api.calls.search, 0);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /no automatic retry/);
});

test("an unknown start outcome writes both markers and never retries automatically", async () => {
  const first = await runWith({
    api: makeApi({
      startResult: {
        started: true,
        id: "task-1",
        status: "QUEUED",
        url: CONVERSATION_URL,
        uncertain: true,
      },
    }),
  });
  assert.equal(first.result.code, 1);
  assert.equal(first.result.launched, true);
  assert.equal(first.result.status, STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.equal(first.markers.length, 1);
  assert.ok(first.unknownMarkers.length >= 1);
  assert.equal(first.unknownState, `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run4242`);
  assert.equal(first.unknownMarkers.at(-1).markerName, `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run4242`);
  assert.equal(first.sinks.outputs.get("unknown_outcome"), "true");
  assert.equal(first.sinks.outputs.get("status"), STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.match(first.sinks.summaryText(), /No retry will be attempted/);

  const second = await runWith({ ledger: makeLedger(1, { unknown: 1 }) });
  assert.equal(second.result.status, STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.equal(second.api.calls.start.length, 0);
  assert.equal(second.api.calls.search, 0);
});

test("a 4xx start rejection is known and does not create an unknown-outcome marker", async () => {
  const api = {
    async searchRecentConversations() {
      return [];
    },
    async getBillingCredits() {
      return { credits: "10.00" };
    },
    async getSubscriptionAccess() {
      return null;
    },
    async hasPaymentMethod() {
      return false;
    },
    async getQuotaStatus() {
      return { daily_limit: 20, used_today: 0, remaining: 20, reset_at: "2026-12-07T00:00:00Z" };
    },
    async listProfiles() {
      return {
        profiles: [
          {
            name: "FreeBYOK",
            model: "deepseek/deepseek-chat",
            base_url: "https://api.deepseek.com",
            api_key_set: true,
          },
        ],
        active_profile: "FreeBYOK",
      };
    },
    async listAgentProfiles() {
      return {
        profiles: [{ id: "agent-1", name: "Free Agent", llm_profile_ref: "FreeBYOK" }],
        active_agent_profile_id: "agent-1",
      };
    },
    async searchOpenHandsModels() {
      return { freeModels: new Set(["openhands/deepseek-v4.1-flash"]), items: [] };
    },
    async startConversation() {
      return {
        ok: false,
        started: false,
        uncertain: false,
        rejected: true,
        httpStatus: 400,
        error: "start conversation was rejected with HTTP 400",
      };
    },
  };
  const { result, unknownState, sinks } = await runWith({ api });
  assert.equal(result.status, STATUS.BLOCKED_START_REJECTED);
  assert.equal(result.launched, false);
  assert.equal(unknownState, null);
  assert.equal(sinks.outputs.get("unknown_marker_name"), "");
  assert.match(sinks.summaryText(), /rejected the start task/);
});

test("5xx and transport start failures are unknown outcomes", async () => {
  const http500 = async () => ({ status: 500, headers: {}, text: "{}" });
  const api500 = createOpenHandsApi({ apiKey: "k", http: http500 });
  const result500 = await api500.startConversation(buildStartPayload({ prompt: "x" }));
  assert.equal(result500.uncertain, true);
  assert.equal(result500.started, false);

  const httpThrow = async () => {
    throw new Error("socket hang up");
  };
  const apiThrow = createOpenHandsApi({ apiKey: "k", http: httpThrow });
  const resultThrow = await apiThrow.startConversation(buildStartPayload({ prompt: "x" }));
  assert.equal(resultThrow.uncertain, true);
  assert.equal(resultThrow.started, false);

  const http400 = async () => ({ status: 400, headers: {}, text: "{}" });
  const api400 = createOpenHandsApi({ apiKey: "k", http: http400 });
  const result400 = await api400.startConversation(buildStartPayload({ prompt: "x" }));
  assert.equal(result400.uncertain, false);
  assert.equal(result400.rejected, true);
});

test("the summary never contains the API key or GitHub token", async () => {
  const env = makeEnv({
    OPENHANDS_API_KEY: "super-secret-api-key",
    GITHUB_TOKEN: "super-secret-github-token",
  });
  const { sinks } = await runWith({ env });
  assert.doesNotMatch(sinks.summaryText(), /super-secret-api-key/);
  assert.doesNotMatch(sinks.summaryText(), /super-secret-github-token/);
});

test("unknown marker names and counts are validated", () => {
  assert.equal(unknownMarkerName({ date: TODAY, runId: "7" }), `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run7`);
  assert.throws(() => unknownMarkerName({ date: "6-12-2026", runId: "7" }), /invalid ledger date/);

  const artifacts = [
    { name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run1` },
    { name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-2026-12-05-run2` },
    { name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run3` },
  ];
  assert.equal(countUnknownOutcomeMarkers(artifacts), 2);
  assert.throws(
    () => countUnknownOutcomeMarkers([{ name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-bad` }]),
    /unrecognised unknown-outcome artifact name/,
  );
  assert.throws(() => countUnknownOutcomeMarkers(null), /artifacts array/);
});

test("conversation discovery is bounded and the limit is enforced", async () => {
  assert.ok(CONVERSATION_SEARCH_LIMIT <= MAX_CONVERSATION_SEARCH_LIMIT);
  const http = async () => ({ status: 200, headers: {}, text: JSON.stringify({ items: [] }) });
  const api = createOpenHandsApi({ apiKey: "k", http });
  await assert.rejects(
    () => api.searchRecentConversations(MAX_CONVERSATION_SEARCH_LIMIT + 1),
    /between 1 and/,
  );
  await assert.rejects(() => api.searchRecentConversations(0), /between 1 and/);
});

test("the artifact ledger counts launch and unknown markers together", async () => {
  const http = async () => ({
    status: 200,
    headers: {},
    text: JSON.stringify({
      artifacts: [
        { name: `${LAUNCH_MARKER_PREFIX}-${TODAY}-run1` },
        { name: `${LAUNCH_MARKER_PREFIX}-2026-12-05-run2` },
        { name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run3` },
      ],
    }),
  });
  const ledger = createArtifactLedger({
    token: "t",
    repository: REPOSITORY,
    runId: "9",
    http,
    now: () => new Date(`${TODAY}T12:00:00Z`),
  });
  assert.deepEqual(await ledger.countAllToday(), {
    launches: 1,
    unknown: 1,
    newestUnknownCreatedAt: null,
  });
  assert.equal(ledger.unknownMarkerName(), `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run9`);
});

test("a non-main ref blocks real dispatch but allows dry run", async () => {
  const dispatch = await runWith({
    env: makeEnv({ GITHUB_REF: "refs/heads/automation/openhands-supervisor-10m" }),
  });
  assert.equal(dispatch.result.status, STATUS.BLOCKED_GATES);
  assert.equal(dispatch.api.calls.search, 0);

  const dry = await runWith({
    env: makeEnv({
      GITHUB_REF: "refs/heads/automation/openhands-supervisor-10m",
      OPENHANDS_SUPERVISOR_DRY_RUN: "true",
    }),
  });
  assert.equal(dry.result.status, STATUS.DRY_RUN_OK);
  assert.equal(dry.api.calls.search, 0);
});

test("the default cooldown is thirty minutes and can be disabled", () => {
  assert.equal(DEFAULT_MIN_LAUNCH_INTERVAL_MINUTES, 30);
  const recent = decide({
    conversations: [
      conversation({
        execution_status: "finished",
        sandbox_status: "MISSING",
        created_at: "2026-12-06T11:50:00Z",
      }),
    ],
    launchesToday: 0,
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(recent.status, STATUS.BLOCKED_COOLDOWN);

  const disabled = decide({
    conversations: [
      conversation({
        execution_status: "finished",
        sandbox_status: "MISSING",
        created_at: "2026-12-06T11:59:00Z",
      }),
    ],
    launchesToday: 0,
    minLaunchIntervalMinutes: 0,
    now: new Date("2026-12-06T12:00:00Z"),
  });
  assert.equal(disabled.status, STATUS.READY);
});

test("an exhausted daily sandbox quota blocks dispatch before any start", async () => {
  const { result, api, sinks } = await runWith({
    api: makeApi({
      quota: { daily_limit: 10, used_today: 10, remaining: 0, reset_at: "2026-12-07T00:00:00Z" },
    }),
  });
  assert.equal(result.status, STATUS.BLOCKED_QUOTA_EXHAUSTED);
  assert.equal(result.launched, false);
  assert.equal(api.calls.quota, 1);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /exhausted/);
});

test("a free model flag never substitutes for a remaining daily quota", async () => {
  // The free model is present and priced at $0, but the account has no
  // remaining sandbox for today, so dispatch must still block.
  const { result, api } = await runWith({
    api: makeApi({
      freeModels: new Set(["openhands/deepseek-v4.1-flash"]),
      quota: { daily_limit: 10, used_today: 10, remaining: 0, reset_at: "2026-12-07T00:00:00Z" },
    }),
  });
  assert.equal(result.status, STATUS.BLOCKED_QUOTA_EXHAUSTED);
  assert.equal(api.calls.start.length, 0);
});

test("unreadable daily quota fails closed before any start", async () => {
  const { result, api, sinks } = await runWith({
    api: makeApi({ quotaError: "quota status failed with HTTP 500" }),
  });
  assert.equal(result.status, STATUS.BLOCKED_QUOTA_UNVERIFIED);
  assert.equal(api.calls.start.length, 0);
  assert.match(sinks.summaryText(), /Daily quota status could not be read/);
});

test("the quota client validates the documented schema", async () => {
  const http = async () => ({
    status: 200,
    headers: {},
    text: JSON.stringify({
      daily_limit: 20,
      used_today: 5,
      remaining: 15,
      reset_at: "2026-12-10T00:00:00+00:00",
      work_email: null,
      work_email_verified: false,
      latest_request_status: null,
      latest_request_requested_limit: null,
    }),
  });
  const api = createOpenHandsApi({ apiKey: "k", baseUrl: API_BASE, http });
  const quota = await api.getQuotaStatus();
  assert.equal(quota.remaining, 15);

  const badHttp = async () => ({
    status: 200,
    headers: {},
    text: JSON.stringify({ daily_limit: "20", used_today: 5, remaining: 15, reset_at: "2026-12-10T00:00:00Z" }),
  });
  const badApi = createOpenHandsApi({ apiKey: "k", baseUrl: API_BASE, http: badHttp });
  await assert.rejects(() => badApi.getQuotaStatus(), /daily_limit must be an integer or null/);
});

test("evaluateQuotaSafety fails closed on any unknown quota field", () => {
  assert.equal(evaluateQuotaSafety(null).status, STATUS.BLOCKED_QUOTA_UNVERIFIED);
  assert.equal(
    evaluateQuotaSafety({ daily_limit: null, used_today: 0, remaining: 5, reset_at: "2026-12-07T00:00:00Z" }).status,
    STATUS.BLOCKED_QUOTA_UNVERIFIED,
  );
  assert.equal(
    evaluateQuotaSafety({ daily_limit: 20, used_today: 0, remaining: null, reset_at: "2026-12-07T00:00:00Z" }).status,
    STATUS.BLOCKED_QUOTA_UNVERIFIED,
  );
  assert.equal(
    evaluateQuotaSafety({ daily_limit: 20, used_today: -1, remaining: 5, reset_at: "2026-12-07T00:00:00Z" }).status,
    STATUS.BLOCKED_QUOTA_UNVERIFIED,
  );
  assert.equal(
    evaluateQuotaSafety({ daily_limit: 20, used_today: 0, remaining: 5, reset_at: "not-a-time" }).status,
    STATUS.BLOCKED_QUOTA_UNVERIFIED,
  );
  assert.equal(
    evaluateQuotaSafety({ daily_limit: 20, used_today: 20, remaining: 0, reset_at: "2026-12-07T00:00:00Z" }).status,
    STATUS.BLOCKED_QUOTA_EXHAUSTED,
  );
  const ok = evaluateQuotaSafety({
    daily_limit: 20,
    used_today: 5,
    remaining: 15,
    reset_at: "2026-12-10T00:00:00+00:00",
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.quota, {
    dailyLimit: 20,
    usedToday: 5,
    remaining: 15,
    resetAt: "2026-12-10T00:00:00.000Z",
  });
});

test("the unknown sentinel is written before the start call and cleared on success", async () => {
  let sentinelAtStart = null;
  let current = null;
  const api = makeApi({
    startResult: { started: true, id: "task-1", status: "WORKING", url: CONVERSATION_URL, uncertain: false },
  });
  const originalStart = api.startConversation;
  api.startConversation = async (payload) => {
    sentinelAtStart = current;
    return originalStart(payload);
  };
  const { result, sinks } = await runWith({
    api,
    writeUnknownMarker: (name) => {
      current = name;
    },
    clearUnknownMarker: () => {
      current = null;
    },
  });
  assert.equal(sentinelAtStart, `${UNKNOWN_OUTCOME_MARKER_PREFIX}-${TODAY}-run4242`);
  assert.equal(result.status, STATUS.LAUNCHED);
  assert.equal(current, null);
  assert.equal(sinks.outputs.get("unknown_marker_name"), "");
});

test("summarizeUnknownOutcomeMarkers reports the newest created_at", () => {
  const artifacts = [
    { name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-2026-12-01-run1`, created_at: "2026-12-01T10:00:00Z" },
    { name: `${UNKNOWN_OUTCOME_MARKER_PREFIX}-2026-12-05-run2`, created_at: "2026-12-05T10:00:00Z" },
    { name: `${LAUNCH_MARKER_PREFIX}-2026-12-06-run3` },
  ];
  const summary = summarizeUnknownOutcomeMarkers(artifacts);
  assert.equal(summary.count, 2);
  assert.equal(summary.newestCreatedAt, "2026-12-05T10:00:00.000Z");
});

test("shouldRefreshUnknownMarker refreshes before the 30-day retention can expire", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  assert.ok(UNKNOWN_MARKER_REFRESH_DAYS < 30);
  assert.equal(shouldRefreshUnknownMarker(null, now), true);
  assert.equal(shouldRefreshUnknownMarker("2026-12-18T00:00:00Z", now), false);
  assert.equal(shouldRefreshUnknownMarker("2026-12-01T00:00:00Z", now), true);
  assert.equal(shouldRefreshUnknownMarker("not-a-date", now), true);
});

test("an old unresolved marker is refreshed so it cannot expire silently", async () => {
  const { result, unknownMarkers, sinks } = await runWith({
    ledger: makeLedger(0, { unknown: 1, newestUnknownCreatedAt: "2026-12-01T00:00:00Z" }),
    now: () => new Date("2026-12-20T00:00:00Z"),
  });
  assert.equal(result.status, STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.equal(result.refreshedUnknownMarker, true);
  assert.equal(unknownMarkers.length, 1);
  assert.equal(sinks.outputs.get("unknown_marker_refreshed"), "true");
  assert.match(sinks.summaryText(), /Refreshed/);
});

test("a recent unresolved marker is not refreshed on every run", async () => {
  const { result, unknownMarkers, sinks } = await runWith({
    ledger: makeLedger(0, { unknown: 1, newestUnknownCreatedAt: "2026-12-19T00:00:00Z" }),
    now: () => new Date("2026-12-20T00:00:00Z"),
  });
  assert.equal(result.status, STATUS.BLOCKED_UNKNOWN_OUTCOME);
  assert.equal(result.refreshedUnknownMarker, false);
  assert.equal(unknownMarkers.length, 0);
  assert.equal(sinks.outputs.get("unknown_marker_refreshed"), "false");
});
