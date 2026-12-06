import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../web/council-stream.js", import.meta.url), "utf8");

function runtime({ enabled = true, authenticated = true, authConfigured = true } = {}) {
  const events = [];
  const window = {
    AICOUNCIL_API_CONFIG: { enabled, baseUrl: "https://council.example" },
    AICouncilAuth: authConfigured ? {
      isConfigured: () => true,
      isAuthenticated: () => authenticated,
      getAccessToken: async () => "local-test-token-value"
    } : undefined
  };
  const context = {
    window,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    Object,
    Array,
    String,
    Error
  };
  vm.runInNewContext(source, context, { filename: "council-stream.js" });
  return { stream: window.AICouncilStream, events };
}

function sseResponse(frames) {
  const text = frames.map(([event, data]) =>
    "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"
  ).join("");
  return new Response(text, {
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  });
}

const searchSource = {
  title: "Test source",
  url: "https://example.com/source",
  snippet: "Test snippet",
  publishedAt: null
};
const frames = [
  ["session", { status: "started", stageCount: 4, policy: "free-only-per-stage", searchRequired: true }],
  ["search", { status: "started", provider: "tavily" }],
  ["search", { status: "completed", provider: "tavily", resultCount: 1, creditsConsumed: 1, results: [searchSource] }],
  ...["analysis", "critique", "alternative", "answer"].flatMap((id) => [
    ["stage", { id, label: id, status: "started" }],
    ["stage", { id, label: id, status: "completed", answer: "Answer for " + id, engine: "local-mock" }]
  ]),
  ["done", { answer: "Final answer", stages: [
    { id: "analysis" }, { id: "critique" }, { id: "alternative" }, { id: "answer" }
  ], providerDiversity: "not_guaranteed" }]
];

test("research SSE accepts search-before-stage sequence and returns the final result", async () => {
  const { stream } = runtime();
  const events = [];
  let calls = 0;
  const result = await stream.run({
    prompt: "public query",
    confirmedPublic: true,
    fetchImpl: async (url, options) => {
      calls += 1;
      assert.equal(url, "https://council.example/v1/research/stream");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      return sseResponse(frames);
    },
    onEvent: (event, data) => events.push({ event, data })
  });
  assert.equal(calls, 1);
  assert.equal(result.answer, "Final answer");
  assert.equal(events[0].event, "session");
  assert.equal(events[1].event, "search");
  assert.equal(events[2].event, "search");
  assert.equal(events.filter((item) => item.event === "stage").length, 8);
  assert.equal(events.at(-1).event, "done");
});

test("SSE rejects model stages that arrive before web search completes", async () => {
  const { stream } = runtime();
  const invalid = [
    frames[0],
    frames[1],
    ["stage", { id: "analysis", status: "started" }]
  ];
  await assert.rejects(stream.run({
    prompt: "public query",
    confirmedPublic: true,
    fetchImpl: async () => sseResponse(invalid)
  }), (error) => error.code === "SSE_STAGE_BEFORE_SEARCH");
});

test("search results with an unsafe URL are rejected", async () => {
  const { stream } = runtime();
  const invalid = [
    frames[0],
    frames[1],
    ["search", { status: "completed", provider: "tavily", resultCount: 1, creditsConsumed: 1, results: [{
      title: "bad", url: "javascript:alert(1)", snippet: "bad"
    }]}]
  ];
  await assert.rejects(stream.run({
    prompt: "public query",
    confirmedPublic: true,
    fetchImpl: async () => sseResponse(invalid)
  }), (error) => error.code === "SSE_INVALID_SEARCH_RESULT");
});

test("disabled API configuration and missing authentication fail before network calls", async () => {
  for (const config of [
    { enabled: false, authenticated: true, authConfigured: true, code: "COUNCIL_API_DISABLED" },
    { enabled: true, authenticated: false, authConfigured: true, code: "AUTH_TOKEN_UNAVAILABLE" },
    { enabled: true, authenticated: true, authConfigured: false, code: "AUTH_NOT_CONFIGURED" }
  ]) {
    const { stream } = runtime(config);
    let calls = 0;
    await assert.rejects(stream.run({
      prompt: "public query",
      confirmedPublic: true,
      fetchImpl: async () => { calls += 1; return sseResponse(frames); }
    }), (error) => error.code === config.code);
    assert.equal(calls, 0);
  }
});

test("network uncertainty is surfaced without automatic retry", async () => {
  const { stream } = runtime();
  let calls = 0;
  await assert.rejects(stream.run({
    prompt: "public query",
    confirmedPublic: true,
    fetchImpl: async () => { calls += 1; throw new Error("network lost"); }
  }), (error) => error.code === "COUNCIL_NETWORK_UNAVAILABLE");
  assert.equal(calls, 1);
});
