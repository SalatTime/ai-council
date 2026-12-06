import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../web/council-stream.js", import.meta.url), "utf8");

const enabledConfig = {
  enabled: true,
  baseUrl: "https://ai-council-staging.example.workers.dev"
};
const validToken = "test-access-token-with-sufficient-length";

function createClient({ config = enabledConfig, auth = true } = {}) {
  const window = {
    AICOUNCIL_API_CONFIG: config,
    fetch: async () => {
      throw new Error("Unexpected implicit fetch");
    }
  };
  if (auth) {
    window.AICouncilAuth = {
      async getAccessToken() {
        return validToken;
      }
    };
  }

  vm.runInNewContext(source, {
    window,
    Object,
    Array,
    Set,
    URL,
    Promise,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    AbortController,
    Math,
    Date,
    setTimeout,
    clearTimeout
  });
  return window.AICouncilStream;
}

function makeResponse(events, options = {}) {
  const comments = (options.prefixComments || [])
    .map((comment) => ":" + comment + "\r\n\r\n")
    .join("");
  const text = comments + events.map(([name, data]) =>
    "event: " + name + "\r\ndata: " + JSON.stringify(data) + "\r\n\r\n"
  ).join("");
  const bytes = new TextEncoder().encode(text);
  const chunkSize = options.chunkSize || bytes.length;
  const body = new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
      }
      controller.close();
    }
  });
  return new Response(body, {
    status: options.status ?? 200,
    headers: {
      "content-type": options.contentType || "text/event-stream; charset=utf-8"
    }
  });
}

function completedEvents() {
  const stages = [
    ["analysis", "التحليل المستقل"],
    ["critique", "النقد وكشف الثغرات"],
    ["alternative", "البدائل والاحتمالات"],
    ["answer", "تركيب الإجابة النهائية"]
  ];
  const events = [["session", { status: "started", stageCount: 4, policy: "free-only-per-stage" }]];
  for (const [id, label] of stages) {
    events.push(["stage", { id, label, status: "started" }]);
    events.push(["stage", {
      id,
      label,
      status: "completed",
      engine: { providerId: "free-provider", modelId: "free-model" },
      usage: { inputTokens: 12, outputTokens: 18, chargedUnits: 30 },
      answer: "نتيجة " + label + " 🌌"
    }]);
  }
  events.push(["done", {
    answer: "الخلاصة النهائية من المجلس",
    stages: stages.map(([id, label]) => ({ id, label, engine: null, usage: null })),
    providerDiversity: "not_guaranteed"
  }]);
  return events;
}

test("client stays unavailable unless an HTTPS endpoint and Auth0 token provider exist", () => {
  const noConfig = createClient({ config: { enabled: false, baseUrl: "" } });
  assert.equal(noConfig.isConfigured(), false);
  assert.equal(noConfig.isAvailable(), false);

  const noAuth = createClient({ auth: false });
  assert.equal(noAuth.isConfigured(), true);
  assert.equal(noAuth.isAvailable(), false);

  const invalid = createClient({ config: { enabled: true, baseUrl: "http://insecure.example.test" } });
  assert.equal(invalid.isConfigured(), false);
});

test("requires an explicit public-data confirmation before obtaining a token or sending", async () => {
  const stream = createClient();
  let calls = 0;
  await assert.rejects(
    stream.run({
      prompt: "A public question",
      confirmedPublic: false,
      fetchImpl: async () => { calls += 1; }
    }),
    (error) => error.code === "PUBLIC_CONFIRMATION_REQUIRED"
  );
  assert.equal(calls, 0);
});

test("streams four verified stages over POST and safely decodes split UTF-8 chunks", async () => {
  const stream = createClient();
  let requestUrl = "";
  let requestOptions;
  const received = [];

  const result = await stream.run({
    prompt: "حلل موضوعًا عامًا 🌍",
    confirmedPublic: true,
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return makeResponse(completedEvents(), { chunkSize: 7 });
    },
    onEvent: (name, data) => received.push({ name, data })
  });

  assert.equal(requestUrl, enabledConfig.baseUrl + "/v1/council/stream");
  assert.equal(requestOptions.method, "POST");
  assert.equal(requestOptions.credentials, "omit");
  assert.equal(requestOptions.redirect, "error");
  assert.equal(requestOptions.headers.Accept, "text/event-stream");
  assert.equal(requestOptions.headers.Authorization, "Bearer " + validToken);

  const body = JSON.parse(requestOptions.body);
  assert.deepEqual(Object.keys(body).sort(), ["dataClassification", "prompt"]);
  assert.equal(body.dataClassification, "PUBLIC");
  assert.equal(body.prompt, "حلل موضوعًا عامًا 🌍");
  assert.equal(received.filter((event) => event.name === "stage" && event.data.status === "started").length, 4);
  assert.equal(received.filter((event) => event.name === "stage" && event.data.status === "completed").length, 4);
  assert.equal(result.answer, "الخلاصة النهائية من المجلس");
  assert.equal(result.providerDiversity, "not_guaranteed");
});

test("accepts multiple bounded CRLF frames coalesced into one network chunk", async () => {
  const stream = createClient();
  const result = await stream.run({
    prompt: "Public question",
    confirmedPublic: true,
    fetchImpl: async () => makeResponse(completedEvents(), {
      chunkSize: 64 * 1024,
      prefixComments: ["a".repeat(18_000), "b".repeat(18_000)]
    })
  });
  assert.equal(result.answer, "الخلاصة النهائية من المجلس");
});

test("rejects stage events that are out of order and never treats them as progress", async () => {
  const stream = createClient();
  const observed = [];
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => makeResponse([
        ["session", { status: "started", stageCount: 4 }],
        ["stage", { id: "critique", label: "critique", status: "started" }]
      ]),
      onEvent: (name, data) => observed.push({ name, data })
    }),
    (error) => error.code === "SSE_STAGE_OUT_OF_SEQUENCE"
  );
  assert.equal(observed.some((item) => item.name === "stage"), false);
});

test("surfaces the real server error and does not advance to another stage", async () => {
  const stream = createClient();
  const observed = [];
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => makeResponse([
        ["session", { status: "started", stageCount: 4 }],
        ["stage", { id: "analysis", label: "analysis", status: "started" }],
        ["error", { code: "NO_ELIGIBLE_FREE_PROVIDER", failedStage: "analysis", retry: false }]
      ]),
      onEvent: (name, data) => observed.push({ name, data })
    }),
    (error) => error.code === "NO_ELIGIBLE_FREE_PROVIDER"
  );
  assert.equal(observed.some((item) => item.data?.id === "critique"), false);
});

test("refuses a truncated SSE stream without a genuine done event", async () => {
  const stream = createClient();
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => makeResponse([
        ["session", { status: "started", stageCount: 4 }],
        ["stage", { id: "analysis", label: "analysis", status: "started" }]
      ])
    }),
    (error) => error.code === "COUNCIL_STREAM_INCOMPLETE"
  );
});

test("rejects invalid response content type and preserves HTTP failure categories", async () => {
  const stream = createClient();
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => makeResponse([], { contentType: "application/json" })
    }),
    (error) => error.code === "COUNCIL_INVALID_CONTENT_TYPE"
  );

  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => new Response("{}", { status: 503, headers: { "content-type": "application/json" } })
    }),
    (error) => error.code === "COUNCIL_NOT_READY" && error.status === 503
  );
});

test("limits prompt length and requires an authenticated token before dispatch", async () => {
  const stream = createClient();
  let calls = 0;
  await assert.rejects(
    stream.run({
      prompt: "x".repeat(4_001),
      confirmedPublic: true,
      fetchImpl: async () => { calls += 1; }
    }),
    (error) => error.code === "INVALID_PROMPT"
  );
  assert.equal(calls, 0);

  const noAuth = createClient({ auth: false });
  await assert.rejects(
    noAuth.run({
      prompt: "Public question",
      confirmedPublic: true,
      fetchImpl: async () => { calls += 1; }
    }),
    (error) => error.code === "AUTH_NOT_CONFIGURED"
  );
  assert.equal(calls, 0);
});

test("fails closed when the request is cancelled before dispatch", async () => {
  const stream = createClient();
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      signal: controller.signal,
      fetchImpl: async () => { calls += 1; }
    }),
    (error) => error.code === "CANCELLED"
  );
  assert.equal(calls, 0);
});

test("ignores SSE comment heartbeats without changing stage state", async () => {
  const stream = createClient();
  const frames = completedEvents().map(([name, data]) =>
    "event: " + name + "\r\ndata: " + JSON.stringify(data) + "\r\n\r\n"
  );
  frames.splice(1, 0, ": keep-alive\r\n\r\n");
  frames.splice(3, 0, ": keep-alive\r\n\r\n");
  const bytes = new TextEncoder().encode(frames.join(""));
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  }), {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  });

  const result = await stream.run({
    prompt: "Public question",
    confirmedPublic: true,
    fetchImpl: async () => response
  });
  assert.equal(result.answer, "الخلاصة النهائية من المجلس");
});

test("fails with an idle timeout when the stream stalls without closing", async () => {
  const stream = createClient();
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        'event: session\r\ndata: {"status":"started","stageCount":4}\r\n\r\n'
      ));
    }
  }), {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  });

  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      idleTimeoutMs: 5,
      fetchImpl: async () => response
    }),
    (error) => error.code === "COUNCIL_STREAM_IDLE_TIMEOUT"
  );
});

test("rejects an invalid idle timeout before obtaining a token or sending", async () => {
  const stream = createClient();
  let calls = 0;
  await assert.rejects(
    stream.run({
      prompt: "Public question",
      confirmedPublic: true,
      idleTimeoutMs: 0,
      fetchImpl: async () => { calls += 1; }
    }),
    (error) => error.code === "INVALID_IDLE_TIMEOUT"
  );
  assert.equal(calls, 0);
});
