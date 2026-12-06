import test from "node:test";
import assert from "node:assert/strict";
import {
  createAdapterRegistry,
  createDisabledAdapter,
  createDisabledAdapters,
} from "../src/provider-adapters.js";

test("disabled adapter refuses every call before any network work", async () => {
  const adapter = createDisabledAdapter();
  await assert.rejects(adapter.complete({ prompt: "Hello" }), (error) => {
    assert.equal(error.message, "LIVE_CONNECTORS_DISABLED");
    assert.equal(error.dispatchState, "not_sent");
    return true;
  });
});

test("disabled adapter factory is frozen and returns null for invalid ids", () => {
  const adapters = createDisabledAdapters();
  assert.equal(Object.isFrozen(adapters), true);
  assert.equal(adapters.get(""), null);
  assert.equal(adapters.get(undefined), null);
  assert.equal(adapters.get(42), null);
  assert.notEqual(adapters.get("openai-compatible"), null);
});

test("adapter registry returns only explicitly registered adapters", () => {
  const registered = createDisabledAdapter();
  const registry = createAdapterRegistry([
    { adapterId: "openai-compatible", adapter: registered },
  ]);

  assert.equal(registry.get("openai-compatible"), registered);
  assert.equal(registry.get("cloudflare-workers-ai"), null);
  assert.equal(registry.get(""), null);
  assert.equal(registry.get(null), null);
});

test("adapter registry rejects duplicate ids", () => {
  assert.throws(
    () => createAdapterRegistry([
      { adapterId: "openai-compatible", adapter: createDisabledAdapter() },
      { adapterId: "openai-compatible", adapter: createDisabledAdapter() },
    ]),
    /Duplicate adapter id/,
  );
});

test("adapter registry rejects invalid ids and missing complete()", () => {
  assert.throws(() => createAdapterRegistry([{ adapterId: "Bad Id", adapter: createDisabledAdapter() }]), /Invalid adapter id/);
  assert.throws(() => createAdapterRegistry([{ adapterId: "ok-id", adapter: {} }]), /complete\(\)/);
  assert.throws(() => createAdapterRegistry([{ adapterId: "ok-id" }]), /complete\(\)/);
  assert.throws(() => createAdapterRegistry([null]), /Adapter entry must be an object/);
  assert.throws(() => createAdapterRegistry("not-an-array"), /must be an array/);
});


import { createGroqChatCompletionsAdapter } from "../src/groq-chat-completions-adapter.js";
import { sanitizePublicSearchQuery } from "../src/public-search-query.js";

test("public search query sanitizer accepts short public queries only", () => {
  assert.equal(
    sanitizePublicSearchQuery("  Latest   open-source AI agent research  "),
    "Latest open-source AI agent research",
  );
  assert.equal(sanitizePublicSearchQuery("My email is person@example.com"), null);
  assert.equal(sanitizePublicSearchQuery("Bearer abcdefghijklmnop"), null);
  assert.equal(sanitizePublicSearchQuery("مفتاح API: sk-12345678901234567890"), null);
  assert.equal(sanitizePublicSearchQuery("معلومات داخلية عن مشروعنا"), null);
  assert.equal(sanitizePublicSearchQuery("x".repeat(513)), null);
});

test("Groq browser search sends only the minimized public query and returns verified usage and sources", async () => {
  let sent;
  const adapter = createGroqChatCompletionsAdapter(async (url, options) => {
    sent = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              content: "ملخص بحث موثق [1].",
              annotations: [{
                type: "url_citation",
                url_citation: {
                  url: "https://example.org/research",
                  title: "Primary research",
                },
              }],
            },
          }],
          usage: { prompt_tokens: 80, completion_tokens: 45 },
        };
      },
    };
  });
  const result = await adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "  Latest   public AI safety research  ",
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
    maxOutputTokens: 512,
    signal: new AbortController().signal,
  });
  assert.equal(sent.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(sent.options.headers.authorization, "Bearer server-side-groq-secret");
  assert.equal(sent.body.model, "openai/gpt-oss-20b");
  assert.equal(sent.body.tool_choice, "required");
  assert.deepEqual(sent.body.tools, [{ type: "browser_search" }]);
  assert.equal(sent.body.messages[1].content, "Latest public AI safety research");
  assert.doesNotMatch(JSON.stringify(sent.body), /server-side-groq-secret/);
  assert.equal(result.modelId, "openai/gpt-oss-20b");
  assert.deepEqual(result.usage, { inputTokens: 80, outputTokens: 45 });
  assert.deepEqual(result.sources, [{
    url: "https://example.org/research",
    title: "Primary research",
  }]);
});

test("Groq browser search refuses unclassified or personal queries before network dispatch", async () => {
  let calls = 0;
  const adapter = createGroqChatCompletionsAdapter(async () => {
    calls += 1;
    throw new Error("must not call");
  });
  await assert.rejects(adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Search my email person@example.com",
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
    maxOutputTokens: 512,
  }), (error) => {
    assert.equal(error.message, "GROQ_CHAT_INPUT_OR_POLICY_MISMATCH");
    assert.equal(error.dispatchState, "not_sent");
    return true;
  });
  await assert.rejects(adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Public AI research",
    role: "search",
    dataClassification: "PUBLIC",
    maxOutputTokens: 512,
  }), /GROQ_CHAT_INPUT_OR_POLICY_MISMATCH/);
  assert.equal(calls, 0);
});

test("Groq pre-dispatch validation rejects deterministic mismatches without network", async () => {
  let calls = 0;
  const adapter = createGroqChatCompletionsAdapter(async () => {
    calls += 1;
    throw new Error("must not call");
  });
  const valid = {
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Public AI research",
    role: "analysis",
    dataClassification: "PUBLIC",
    maxOutputTokens: 512,
  };

  for (const input of [
    { ...valid, apiKey: "short" },
    { ...valid, modelId: "not-allowlisted" },
    { ...valid, role: "root" },
    { ...valid, prompt: "x".repeat(12_001) },
    { ...valid, maxOutputTokens: 513 },
  ]) {
    await assert.rejects(adapter.validatePreDispatch(input), (error) => {
      assert.equal(error.message, "GROQ_CHAT_INPUT_OR_POLICY_MISMATCH");
      assert.equal(error.dispatchState, "not_sent");
      return true;
    });
  }

  await adapter.validatePreDispatch(valid);
  assert.equal(calls, 0);
});

test("Groq post-network failures remain unknown after the dispatch marker", async () => {
  const adapter = createGroqChatCompletionsAdapter(async () => {
    throw new Error("transport failed after send");
  });
  await assert.rejects(adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Public AI research",
    role: "analysis",
    dataClassification: "PUBLIC",
    maxOutputTokens: 512,
  }), (error) => {
    assert.equal(error.dispatchState, "unknown");
    return true;
  });
});

test("Groq browser search fails closed when usage metadata is absent", async () => {
  const adapter = createGroqChatCompletionsAdapter(async () => ({
    ok: true,
    async json() {
      return { choices: [{ message: { content: "No verified usage." } }] };
    },
  }));
  await assert.rejects(adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Public AI research",
    role: "search",
    dataClassification: "PUBLIC_SEARCH_QUERY",
    maxOutputTokens: 512,
  }), /GROQ_CHAT_USAGE_OR_CONTENT_UNVERIFIED/);
});


test("Groq council reasoning roles send prompts only to Groq without browser search", async () => {
  let sent;
  const adapter = createGroqChatCompletionsAdapter(async (url, options) => {
    sent = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      async json() {
        return {
          choices: [{ message: { content: "تحليل مستقل", annotations: [] } }],
          usage: { prompt_tokens: 120, completion_tokens: 64 },
        };
      },
    };
  });
  const result = await adapter.complete({
    apiKey: "server-side-groq-secret",
    authMode: "api_key",
    modelId: "openai/gpt-oss-20b",
    prompt: "Analyze this public product strategy.",
    role: "analysis",
    dataClassification: "PUBLIC",
    maxOutputTokens: 512,
  });
  assert.equal(sent.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(sent.body.messages[1].content, "Analyze this public product strategy.");
  assert.equal(sent.body.tools, undefined);
  assert.equal(sent.body.tool_choice, undefined);
  assert.match(sent.body.messages[0].content, /independent council analyst/i);
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 64 });
});
