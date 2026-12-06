import test from "node:test";
import assert from "node:assert/strict";
import { createCouncilOrchestrator } from "../src/council-orchestrator.js";

function request(body, options = {}) {
  return new Request("https://council.example/v1/council/stream", {
    method: options.method || "POST",
    headers: {
      "content-type": options.contentType || "application/json",
      ...(options.authorization ? { authorization: options.authorization } : {}),
    },
    body: body === undefined || ["GET", "HEAD"].includes(options.method || "POST") ? undefined : JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

function parseEvents(text) {
  return text.trim().split("\n\n").map((frame) => {
    const event = frame.match(/^event: (.+)$/m)?.[1];
    const data = frame.match(/^data: (.+)$/m)?.[1];
    return { event, data: data ? JSON.parse(data) : null };
  });
}

test("requires authentication before starting a Council stream", async () => {
  let gatewayCalls = 0;
  const handler = createCouncilOrchestrator({
    authenticate: async () => null,
    gateway: async () => { gatewayCalls += 1; },
  });
  const response = await handler(request({ prompt: "Public question", dataClassification: "PUBLIC" }));
  assert.equal(response.status, 401);
  assert.equal(gatewayCalls, 0);
});

test("rejects non-public data and client-controlled provider fields before dispatch", async () => {
  let gatewayCalls = 0;
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async () => { gatewayCalls += 1; },
  });
  const privateResponse = await handler(request({ prompt: "Private", dataClassification: "CONFIDENTIAL" }));
  assert.equal(privateResponse.status, 400);
  const providerResponse = await handler(request({
    prompt: "Public", dataClassification: "PUBLIC", providerId: "attacker-choice",
  }));
  assert.equal(providerResponse.status, 400);
  assert.equal(gatewayCalls, 0);
});

test("streams four truthful stages sequentially through the quota-gated gateway", async () => {
  const calls = [];
  const handler = createCouncilOrchestrator({
    authenticate: async (req) => {
      assert.equal(req.headers.get("authorization"), "Bearer test-token");
      return { subjectId: "user-1" };
    },
    gateway: async (req) => {
      const body = await req.json();
      calls.push(body);
      return new Response(JSON.stringify({
        answer: "نتيجة " + body.role,
        engine: { providerId: "groq", modelId: "openai/gpt-oss-20b", familyId: "gpt-oss" },
        usage: { inputTokens: 20, outputTokens: 10, quotaUnit: "tokens", chargedUnits: 30 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const response = await handler(request({
    prompt: "حلل استراتيجية عامة",
    dataClassification: "PUBLIC",
  }, { authorization: "Bearer test-token" }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const events = parseEvents(await response.text());
  assert.deepEqual(calls.map((item) => item.role), ["analysis", "critique", "alternative", "answer"], JSON.stringify(events));
  assert.ok(calls.every((item) => item.dataClassification === "PUBLIC"));
  assert.ok(calls.every((item) => !("providerId" in item)));
  assert.equal(events.filter((item) => item.event === "stage" && item.data.status === "started").length, 4);
  assert.equal(events.filter((item) => item.event === "stage" && item.data.status === "completed").length, 4);
  const done = events.find((item) => item.event === "done");
  assert.equal(done.data.answer, "نتيجة answer");
  assert.equal(done.data.providerDiversity, "not_guaranteed");
});

test("stops immediately on a failed stage and never retries or advances", async () => {
  const roles = [];
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async (req) => {
      const body = await req.json();
      roles.push(body.role);
      if (body.role === "critique") {
        return new Response(JSON.stringify({ error: "NO_ELIGIBLE_FREE_PROVIDER" }), { status: 503 });
      }
      return new Response(JSON.stringify({ answer: "ok", engine: {}, usage: {} }), { status: 200 });
    },
  });
  const response = await handler(request({ prompt: "Public question", dataClassification: "PUBLIC" }));
  const events = parseEvents(await response.text());
  assert.deepEqual(roles, ["analysis", "critique"]);
  assert.equal(events.filter((item) => item.event === "error").length, 1);
  assert.equal(events.some((item) => item.event === "done"), false);
  assert.equal(events.some((item) => item.data?.id === "alternative"), false);
});

test("rejects malformed methods and body classifications", async () => {
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async () => { throw new Error("must not dispatch"); },
  });
  const methodResponse = await handler(request({ prompt: "x", dataClassification: "PUBLIC" }, { method: "GET" }));
  assert.equal(methodResponse.status, 405);
  const typeResponse = await handler(request({ prompt: "x" }, { contentType: "text/plain" }));
  assert.equal(typeResponse.status, 415);
});


test("bounds every internal stage prompt by UTF-8 bytes for multibyte Arabic and emoji input", async () => {
  const prompts = [];
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async (req) => {
      const body = await req.json();
      prompts.push(body.prompt);
      return new Response(JSON.stringify({
        answer: "😀".repeat(5_000),
        engine: { providerId: "mock", modelId: "mock-model", familyId: "mock" },
        usage: { inputTokens: 1, outputTokens: 1 },
      }), { status: 200 });
    },
  });
  const response = await handler(request({
    prompt: "😀".repeat(2_000),
    dataClassification: "PUBLIC",
  }));
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(prompts.length, 4);
  for (const prompt of prompts) {
    assert.ok(new TextEncoder().encode(prompt).byteLength <= 10_000);
  }
});

test("emits SSE comment heartbeats while a stage is pending and clears the timer", async () => {
  let heartbeatTick = null;
  let cleared = 0;
  let releaseStage;
  const stageGate = new Promise((resolve) => { releaseStage = resolve; });
  let gatewayCalls = 0;
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async () => {
      gatewayCalls += 1;
      if (gatewayCalls === 1) await stageGate;
      return new Response(JSON.stringify({
        answer: "ok",
        engine: { providerId: "mock", modelId: "mock-model", familyId: "mock" },
        usage: { inputTokens: 1, outputTokens: 1 },
      }), { status: 200 });
    },
    heartbeatIntervalMs: 5,
    setIntervalFn: (fn) => {
      heartbeatTick = fn;
      return { unref() {} };
    },
    clearIntervalFn: () => { cleared += 1; },
  });

  const response = await handler(request({
    prompt: "Public question",
    dataClassification: "PUBLIC",
  }));
  const textPromise = response.text();
  assert.equal(typeof heartbeatTick, "function");
  heartbeatTick();
  releaseStage();
  const text = await textPromise;

  assert.match(text, /^: keep-alive$/m);
  assert.match(text, /^event: done$/m);
  assert.ok(cleared >= 1);
});

test("rejects an invalid heartbeat interval at construction", () => {
  assert.throws(() => createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async () => new Response("{}"),
    heartbeatIntervalMs: 0,
  }), /Invalid Council heartbeat configuration/);
});

test("stops scheduling new stages after the client disconnects", async () => {
  const controller = new AbortController();
  const roles = [];
  let firstCalled;
  const firstCalledPromise = new Promise((resolve) => { firstCalled = resolve; });
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async (req) => {
      const body = await req.json();
      roles.push(body.role);
      if (roles.length === 1) {
        firstCalled();
        await firstGate;
      }
      return new Response(JSON.stringify({
        answer: "ok",
        engine: { providerId: "mock", modelId: "mock-model", familyId: "mock" },
        usage: { inputTokens: 1, outputTokens: 1 },
      }), { status: 200 });
    },
  });

  const response = await handler(request(
    { prompt: "Public question", dataClassification: "PUBLIC" },
    { signal: controller.signal },
  ));
  const textPromise = response.text();
  await firstCalledPromise;
  controller.abort();
  releaseFirst();
  const text = await textPromise;

  assert.deepEqual(roles, ["analysis"]);
  assert.equal(text.includes("event: done"), false);
  assert.equal(text.includes("event: error"), false);
});

test("does not miss an abort that lands while the signal listener is registered", async () => {
  let gatewayCalls = 0;
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    gateway: async () => {
      gatewayCalls += 1;
      return new Response(JSON.stringify({
        answer: "ok",
        engine: { providerId: "mock", modelId: "mock-model", familyId: "mock" },
        usage: { inputTokens: 1, outputTokens: 1 },
      }), { status: 200 });
    },
  });

  const req = request({ prompt: "Public question", dataClassification: "PUBLIC" });
  const signal = {
    aborted: false,
    addEventListener() {
      // Simulate an abort racing the registration: the already-aborted signal
      // does not replay the event to the listener that was just added.
      this.aborted = true;
    },
    removeEventListener() {},
  };
  Object.defineProperty(req, "signal", { value: signal, configurable: true });

  const response = await handler(req);
  const text = await response.text();
  assert.equal(gatewayCalls, 0);
  assert.equal(text.includes("event: session"), false);
});


test("does not dispatch web search when the client is already disconnected before research starts", async () => {
  let searchCalls = 0;
  let gatewayCalls = 0;
  const handler = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "user-1" }),
    search: async () => { searchCalls += 1; return { results: [] }; },
    gateway: async () => {
      gatewayCalls += 1;
      return new Response(JSON.stringify({ answer: "must not run" }), { status: 200 });
    },
    requireSearch: true,
    routePath: "/v1/research/stream",
  });

  const req = new Request("https://council.example/v1/research/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "Public question", dataClassification: "PUBLIC" }),
  });
  const signal = {
    aborted: false,
    addEventListener() { this.aborted = true; },
    removeEventListener() {},
  };
  Object.defineProperty(req, "signal", { value: signal, configurable: true });

  const response = await handler(req);
  const stream = await response.text();
  assert.equal(searchCalls, 0);
  assert.equal(gatewayCalls, 0);
  assert.equal(stream, "");
});
