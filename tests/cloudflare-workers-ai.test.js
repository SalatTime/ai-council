import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createCloudflareWorkersAIAdapter } from "../src/cloudflare-workers-ai-adapter.js";

const MODEL = "@cf/zai-org/glm-4.7-flash";

test("Cloudflare Workers AI adapter calls only the pinned free-tier model and rejects busy capacity", async () => {
  const calls = [];
  const adapter = createCloudflareWorkersAIAdapter({
    async run(modelId, input, options) {
      calls.push({ modelId, input, options });
      return {
        response: "تحليل تجريبي",
        usage: { prompt_tokens: 17, completion_tokens: 23, total_tokens: 40 },
      };
    },
  });
  const result = await adapter.complete({
    authMode: "cloudflare_ai_binding",
    apiKey: null,
    modelId: MODEL,
    prompt: "Public test prompt",
    role: "analysis",
    maxOutputTokens: 512,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].modelId, MODEL);
  assert.equal(calls[0].options.rejectIfBusy, true);
  assert.equal(calls[0].input.stream, false);
  assert.deepEqual(result, {
    text: "تحليل تجريبي",
    modelId: MODEL,
    usage: { inputTokens: 17, outputTokens: 23 },
  });
});

test("Cloudflare Workers AI adapter never accepts API-key auth or a different model", async () => {
  let calls = 0;
  const adapter = createCloudflareWorkersAIAdapter({
    async run() { calls += 1; return {}; },
  });
  await assert.rejects(adapter.complete({
    authMode: "api_key", apiKey: "not-used", modelId: MODEL,
    prompt: "test", role: "analysis", maxOutputTokens: 64,
  }), (error) => {
    assert.match(error.message, /AUTH_MODE_MISMATCH/);
    assert.equal(error.dispatchState, "not_sent");
    return true;
  });
  await assert.rejects(adapter.complete({
    authMode: "cloudflare_ai_binding", apiKey: null, modelId: "@cf/zai-org/glm-5.2",
    prompt: "test", role: "analysis", maxOutputTokens: 64,
  }), /NOT_ALLOWLISTED/);
  assert.equal(calls, 0);
});

test("Cloudflare pre-dispatch validation rejects deterministic input without calling the binding", async () => {
  let calls = 0;
  const adapter = createCloudflareWorkersAIAdapter({
    async run() { calls += 1; return {}; },
  });
  const valid = {
    authMode: "cloudflare_ai_binding", apiKey: null, modelId: MODEL,
    prompt: "test", role: "analysis", maxOutputTokens: 64,
  };
  for (const input of [
    { ...valid, authMode: "api_key", apiKey: "not-used" },
    { ...valid, modelId: "@cf/zai-org/glm-5.2" },
    { ...valid, prompt: "   " },
    { ...valid, role: "root" },
    { ...valid, maxOutputTokens: 0 },
  ]) {
    await assert.rejects(adapter.validatePreDispatch(input), (error) => {
      assert.equal(error.dispatchState, "not_sent");
      return true;
    });
  }
  await adapter.validatePreDispatch(valid);
  assert.equal(calls, 0);
});

test("Cloudflare Workers AI adapter holds unknown responses without fabricating usage", async () => {
  const adapter = createCloudflareWorkersAIAdapter({
    async run() { return { response: "answer", usage: null }; },
  });
  await assert.rejects(adapter.complete({
    authMode: "cloudflare_ai_binding", apiKey: null, modelId: MODEL,
    prompt: "test", role: "analysis", maxOutputTokens: 64,
  }), (error) => {
    assert.match(error.message, /USAGE_UNVERIFIED/);
    assert.equal(error.dispatchState, "unknown");
    return true;
  });
});

test("staging Worker alone receives the native AI binding; migrator remains D1-only", async () => {
  const [staging, migrator] = await Promise.all([
    readFile(new URL("../wrangler.staging.toml", import.meta.url), "utf8"),
    readFile(new URL("../wrangler.staging-migrator.example.toml", import.meta.url), "utf8"),
  ]);
  assert.match(staging, /\[ai\]\s+binding = "AI"/);
  assert.match(staging, /database_name = "ai-council-staging"/);
  assert.doesNotMatch(staging, /ai-council-db|ccabdf85/);
  assert.doesNotMatch(migrator, /\[ai\]/);
  assert.match(migrator, /database_name = "ai-council-staging"/);
});

test("new auth-mode migration preserves API-key defaults and pins the binding adapter", async () => {
  const sql = await readFile(new URL("../migrations/0010_provider_auth_mode.sql", import.meta.url), "utf8");
  assert.match(sql, /DEFAULT 'api_key'/);
  assert.match(sql, /cloudflare_ai_binding/);
  assert.match(sql, /PROVIDER_AUTH_MODE_ADAPTER_MISMATCH/);
});

test("Cloudflare candidate migration seeds only a quarantined disabled candidate", async () => {
  const sql = await readFile(
    new URL("../migrations/0012_cloudflare_workers_ai_candidate.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /INSERT OR IGNORE INTO provider_controls/);
  assert.match(sql, /INSERT OR IGNORE INTO provider_models/);
  assert.match(sql, /'cloudflare-workers-ai',\s*'BILLING_RISK',\s*0,\s*0,\s*0,\s*NULL,\s*0,\s*0,\s*NULL,\s*0,\s*0,\s*0,\s*0,\s*0,\s*1,/);
  assert.match(sql, /'@cf\/zai-org\/glm-4\.7-flash'/);
  assert.match(sql, /'analysis,critique,alternative,answer'/);
  assert.doesNotMatch(sql, /analysis,critique,alternative,answer,search/);
  assert.match(sql, /'micro_neurons'/);
  assert.match(sql, /5500,\s*36400/);
  assert.match(sql, /'cloudflare_ai_binding'/);
  assert.match(sql, /'standard'/);
  assert.doesNotMatch(sql, /provider_quota_windows/i);
});
