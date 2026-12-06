import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  BYOK_ACK_LITERAL,
  CONVERSATION_SEARCH_LIMIT,
  LAUNCH_MARKER_PREFIX,
  MAX_AUTOMATED_LAUNCHES_PER_DAY,
  REPOSITORY,
  buildStartPayload,
  classifyConversation,
  countLaunchMarkers,
  createArtifactLedger,
  createHttpClient,
  createOpenHandsApi,
  decide,
  evaluateGates,
  launchMarkerName,
  runSupervisor,
  selectRepositoryConversations,
} from "../scripts/openhands-supervisor.mjs";

const API_BASE = "https://app.all-hands.dev";
const CONVERSATION_URL = `${API_BASE}/conversations/conv-1`;
const TODAY = "2026-12-06";

function makeEnv(overrides = {}) {
  return {
    OPENHANDS_SUPERVISOR_ENABLED: "true",
    OPENHANDS_FREE_BYOK_ACK: BYOK_ACK_LITERAL,
    OPENHANDS_API_KEY: "test-api-key-value",
    GITHUB_TOKEN: "test-github-token",
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_RUN_ID: "4242",
    ...overrides,
  };
}

function makeLedger(count = 0) {
  const state = { countCalls: 0, markerCalls: 0 };
  return {
    state,
    markerName() {
      state.markerCalls += 1;
      return `${LAUNCH_MARKER_PREFIX}-${TODAY}-run4242`;
    },
    async countToday() {
      state.countCalls += 1;
      return count;
    },
  };
}

function makeApi({ items = [], startResult } = {}) {
  const calls = { search: 0, start: [] };
  return {
    calls,
    async searchRecentConversations(limit) {
      calls.search += 1;
      calls.searchLimit = limit;
      return items;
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

async function runWith({ env = makeEnv(), api = makeApi(), ledger = makeLedger(0), readPrompt, writeMarker } = {}) {
  const sinks = makeSinks();
  const markers = [];
  const result = await runSupervisor({
    env,
    api,
    ledger,
    readPrompt: readPrompt ?? (async () => "نص مهمة تجريبي طويل بما يكفي لتجاوز الحد الأدنى المطلوب في السكربت.".repeat(8)),
    writeMarker:
      writeMarker ??
      ((markerName, started) => {
        markers.push({ markerName, started });
      }),
    summarySink: sinks.summarySink,
    outputSink: sinks.outputSink,
    logger: { info() {}, error() {} },
  });
  return { result, api, ledger, sinks, markers };
}

test("activation gates stay closed when any gate is missing", () => {
  const cases = [
    { OPENHANDS_SUPERVISOR_ENABLED: undefined },
    { OPENHANDS_SUPERVISOR_ENABLED: "TRUE" },
    { OPENHANDS_FREE_BYOK_ACK: undefined },
    { OPENHANDS_FREE_BYOK_ACK: "verified" },
    { OPENHANDS_API_KEY: "" },
    { OPENHANDS_API_KEY: undefined },
    { GITHUB_REPOSITORY: "someone/else" },
    { OPENHANDS_SUPERVISOR_REPOSITORY: "someone/else" },
  ];
  for (const override of cases) {
    const gates = evaluateGates(makeEnv(override));
    assert.equal(gates.ok, false, `expected closed gates for ${JSON.stringify(override)}`);
    assert.ok(gates.reasons.length > 0);
  }
  assert.deepEqual(evaluateGates(makeEnv()), { ok: true, reasons: [] });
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

test("supervisor launches once with the repository prompt file when nothing is active", async () => {
  const prompt = await readFile(new URL("../docs/AI_COUNCIL_AUTONOMOUS_SUPERVISOR_AR.md", import.meta.url), "utf8");
  const { result, api, sinks, markers } = await runWith({ readPrompt: async () => prompt });

  assert.equal(result.code, 0);
  assert.equal(result.launched, true);
  assert.equal(api.calls.search, 1);
  assert.equal(api.calls.searchLimit, CONVERSATION_SEARCH_LIMIT);
  assert.equal(api.calls.start.length, 1);
  assert.deepEqual(api.calls.start[0], {
    initial_message: { content: [{ type: "text", text: prompt }] },
    selected_repository: REPOSITORY,
  });
  assert.equal(markers.length, 1);
  assert.equal(markers[0].markerName, `${LAUNCH_MARKER_PREFIX}-${TODAY}-run4242`);
  assert.equal(sinks.outputs.get("launched"), "true");
  assert.equal(sinks.outputs.get("marker_name"), markers[0].markerName);
  assert.match(sinks.summaryText(), /Started a new OpenHands task/);
});

test("one active repository conversation blocks a new launch", async () => {
  const activeStates = [
    conversation({ execution_status: "running", sandbox_status: "RUNNING" }),
    conversation({ execution_status: "idle", sandbox_status: "RUNNING" }),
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
    assert.equal(api.calls.start.length, 0);
  }
});

test("finished repository conversations do not block a launch", async () => {
  const { result, api } = await runWith({
    api: makeApi({ items: [conversation({ execution_status: "finished", sandbox_status: "MISSING" })] }),
  });
  assert.equal(result.launched, true);
  assert.equal(api.calls.start.length, 1);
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

test("decision logic treats idle as occupied and validates the ledger count", () => {
  const idle = decide({ conversations: [conversation({ execution_status: "idle" })], launchesToday: 0 });
  assert.equal(idle.launch, false);

  const free = decide({ conversations: [], launchesToday: 0 });
  assert.equal(free.launch, true);

  const capped = decide({ conversations: [], launchesToday: 8 });
  assert.equal(capped.launch, false);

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

test("the workflow is owner-triggered only, has no cron, and keeps concurrency/read-only permissions", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/openhands-supervisor.yml", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(workflow, /schedule:|cron:/i);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /issue_comment:/);
  assert.match(workflow, /github\.event\.comment\.body == '\/openhands-next'/);
  assert.match(workflow, /github\.event\.comment\.user\.login == 'SalatTime'/);
  assert.match(workflow, /group: openhands-supervisor-ai-council/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /actions: read/);
  assert.doesNotMatch(workflow, /write-all|contents: write|actions: write|issues: write|pull-requests: write/);
  assert.match(workflow, /OPENHANDS_SUPERVISOR_ENABLED/);
  assert.match(workflow, /verified-free-byok-no-at-cost-v1/);
  assert.match(workflow, /secrets\.OPENHANDS_API_KEY/);
  assert.match(workflow, /retention-days: 2/);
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

test("the setup guide explains on-demand triggers, manual failover, gates and daily cap", async () => {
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
    "الفرع الافتراضي",
    "8",
    "بلا Cron",
    "/openhands-next",
    "ChatGPT",
    "المسار الاحتياطي",
  ]) {
    assert.ok(guide.includes(required), `setup guide is missing: ${required}`);
  }
  assert.doesNotMatch(guide, /تعمل كل 10 دقائق/);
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
