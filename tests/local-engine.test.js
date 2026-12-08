import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalModelClient,
  normalizeLocalEndpoint,
  runCouncilStages,
} from "../web/local-engine.js";

test("accepts loopback and private endpoints but rejects public model APIs", () => {
  assert.deepEqual(normalizeLocalEndpoint("http://localhost:11434"), {
    endpoint: "http://localhost:11434",
    addressSpace: "loopback",
  });
  assert.equal(normalizeLocalEndpoint("http://127.0.0.1:11434").addressSpace, "loopback");
  assert.equal(normalizeLocalEndpoint("http://192.168.1.25:11434").addressSpace, "local");
  assert.equal(normalizeLocalEndpoint("http://10.0.0.8:1234").addressSpace, "local");
  assert.equal(normalizeLocalEndpoint("http://ollama.local:11434").addressSpace, "local");
  assert.throws(() => normalizeLocalEndpoint("https://api.example.com"), /LOCAL_ENDPOINT_REQUIRED/);
  assert.throws(() => normalizeLocalEndpoint("http://8.8.8.8:11434"), /LOCAL_ENDPOINT_REQUIRED/);
  assert.throws(() => normalizeLocalEndpoint("http://169.254.169.254"), /LOCAL_ENDPOINT_REQUIRED/);
  assert.throws(() => normalizeLocalEndpoint("http://[fe80::1]"), /LOCAL_ENDPOINT_REQUIRED/);
  assert.throws(() => normalizeLocalEndpoint("http://localhost.evil.example:11434"), /LOCAL_ENDPOINT_REQUIRED/);
  assert.throws(() => normalizeLocalEndpoint("file:///tmp/model"), /LOCAL_ENDPOINT_INVALID/);
  assert.throws(() => normalizeLocalEndpoint("http://user:pass@localhost:11434"), /LOCAL_ENDPOINT_INVALID/);
});

test("lists local models through the local-network browser boundary without credentials", async () => {
  const requests = [];
  const client = new LocalModelClient({
    endpoint: "http://127.0.0.1:11434",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: "qwen3:8b", owned_by: "library" },
            { id: "llama3.2:3b", owned_by: "library" },
            { id: "gemma4:cloud", owned_by: "ollama" },
            { id: "deepseek-v3:32b-cloud", owned_by: "ollama" },
            { id: "model-with-cloud-owner", owned_by: "cloud" },
          ],
        }),
      };
    },
  });

  const models = await client.listModels();

  assert.deepEqual(models.map((model) => model.id), ["qwen3:8b", "llama3.2:3b"]);
  assert.equal(models.some((model) => /cloud/i.test(model.id)), false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://127.0.0.1:11434/v1/models");
  assert.equal(requests[0].options.method, "GET");
  assert.equal(requests[0].options.mode, "cors");
  assert.equal(requests[0].options.credentials, "omit");
  assert.equal(requests[0].options.targetAddressSpace, "loopback");
  assert.equal(new Headers(requests[0].options.headers).has("authorization"), false);
});

test("sends completion only to the configured local endpoint and parses the returned text", async () => {
  let captured;
  const client = new LocalModelClient({
    endpoint: "http://192.168.1.25:1234",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "إجابة محلية" } }],
        }),
      };
    },
  });

  const answer = await client.complete({
    model: "qwen3:8b",
    messages: [
      { role: "system", content: "حلل بدقة." },
      { role: "user", content: "ما المطلوب؟" },
    ],
    mode: "normal",
  });

  assert.equal(answer, "إجابة محلية");
  assert.equal(captured.url, "http://192.168.1.25:1234/v1/chat/completions");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.targetAddressSpace, "local");
  assert.equal(captured.options.credentials, "omit");
  assert.equal(new Headers(captured.options.headers).has("authorization"), false);
  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, "qwen3:8b");
  assert.equal(body.stream, false);
  assert.equal(body.messages.length, 2);
});

test("runs all four Council stages sequentially on the same explicitly selected local model", async () => {
  const calls = [];
  const stageEvents = [];
  const client = {
    async complete(request) {
      calls.push(request);
      return "نتيجة " + calls.length;
    },
  };

  const result = await runCouncilStages({
    client,
    model: "qwen3:8b",
    prompt: "قارن بين بديلين.",
    mode: "deepthink",
    onStage: (event) => stageEvents.push(event.id + ":" + event.status),
  });

  assert.deepEqual(result.map((stage) => stage.id), ["analysis", "critique", "alternatives", "synthesis"]);
  assert.deepEqual(result.map((stage) => stage.answer), ["نتيجة 1", "نتيجة 2", "نتيجة 3", "نتيجة 4"]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.model === "qwen3:8b"));
  assert.match(calls[0].messages[1].content, /قارن بين بديلين/);
  assert.match(calls[1].messages[1].content, /نتيجة 1/);
  assert.match(calls[2].messages[1].content, /نتيجة 2/);
  assert.match(calls[3].messages[1].content, /نتيجة 3/);
  assert.deepEqual(stageEvents, [
    "analysis:running", "analysis:completed",
    "critique:running", "critique:completed",
    "alternatives:running", "alternatives:completed",
    "synthesis:running", "synthesis:completed",
  ]);
});

test("assigns a different preselected local model to each Council role", async () => {
  const calls = [];
  const models = {
    analysis: "qwen3:8b",
    critique: "deepseek-r1:8b",
    alternatives: "llama3.2:3b",
    synthesis: "qwen3:8b",
  };
  const client = {
    async complete(request) {
      calls.push(request);
      return "إجابة " + request.model;
    },
  };

  const results = await runCouncilStages({
    client,
    model: "qwen3:8b",
    models,
    prompt: "اختبر توزيع النماذج.",
  });

  assert.deepEqual(calls.map((call) => call.model), [
    "qwen3:8b",
    "deepseek-r1:8b",
    "llama3.2:3b",
    "qwen3:8b",
  ]);
  assert.deepEqual(results.map((result) => result.model), [
    "qwen3:8b",
    "deepseek-r1:8b",
    "llama3.2:3b",
    "qwen3:8b",
  ]);
  assert.equal(calls.length, 4);
});

test("rejects a cloud model in any Council role before the first local request", async () => {
  let calls = 0;
  const client = { async complete() { calls += 1; return "unexpected"; } };

  await assert.rejects(
    runCouncilStages({
      client,
      model: "qwen3:8b",
      models: {
        analysis: "qwen3:8b",
        critique: "gemma4:cloud",
        alternatives: "llama3.2:3b",
        synthesis: "qwen3:8b",
      },
      prompt: "تحقق من الحظر المسبق.",
    }),
    /LOCAL_ENGINE_CLOUD_MODEL_BLOCKED/,
  );
  assert.equal(calls, 0);
});

test("stops the Council sequence immediately when a local stage fails", async () => {
  let calls = 0;
  const client = {
    async complete() {
      calls += 1;
      if (calls === 2) throw new Error("LOCAL_ENGINE_HTTP_503");
      return "نتيجة التحليل";
    },
  };

  await assert.rejects(
    runCouncilStages({
      client,
      model: "qwen3:8b",
      prompt: "اختبر التوقف الآمن.",
    }),
    /LOCAL_ENGINE_HTTP_503/,
  );
  assert.equal(calls, 2);
});

test("rejects empty or oversized prompts before invoking the local model", async () => {
  let calls = 0;
  const client = { async complete() { calls += 1; return "unexpected"; } };

  await assert.rejects(
    runCouncilStages({ client, model: "qwen3:8b", prompt: "   " }),
    /PROMPT_REQUIRED/,
  );
  await assert.rejects(
    runCouncilStages({ client, model: "qwen3:8b", prompt: "س".repeat(8001) }),
    /PROMPT_TOO_LARGE/,
  );
  assert.equal(calls, 0);
});

test("cloud model identifiers are rejected before any local completion request", async () => {
  let calls = 0;
  const client = new LocalModelClient({
    endpoint: "http://127.0.0.1:11434",
    fetchImpl: async () => {
      calls += 1;
      throw new Error("Unexpected request");
    },
  });

  await assert.rejects(
    client.complete({
      model: "gemma4:cloud",
      messages: [{ role: "user", content: "hello" }],
    }),
    /LOCAL_ENGINE_CLOUD_MODEL_BLOCKED/,
  );
  assert.equal(calls, 0);
});
