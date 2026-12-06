import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1WebSearchLedger } from "../src/d1-web-search-ledger.js";
import { createTavilySearchAdapter } from "../src/tavily-search-adapter.js";
import { createCouncilOrchestrator } from "../src/council-orchestrator.js";

const API_KEY = "tvly-test-key-never-real";
const migration = readFileSync(new URL("../migrations/0013_web_search_quota.sql", import.meta.url), "utf8");

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() {
    const row = this.db.prepare(this.sql).get(...this.values);
    return row ? { ...row } : null;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.values).map((row) => ({ ...row })) };
  }
  async run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}
class LocalD1 {
  constructor(db) { this.db = db; }
  prepare(sql) { return new Statement(this.db, sql); }
}

function fixture({ remaining = 3, enabled = true, ack = true, verifiedAt = Date.now() } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const now = Date.now();
  const date = new Date(now);
  const windowId = String(date.getUTCFullYear()).padStart(4, "0") + "-" +
    String(date.getUTCMonth() + 1).padStart(2, "0");
  sqlite.prepare(
    "INSERT INTO web_search_quota " +
    "(provider_id,window_id,enabled,free_only_ack,verified_remaining_credits,used_credits,verified_at_ms) " +
    "VALUES ('tavily',?,?,?,?,0,?)"
  ).run(windowId, enabled ? 1 : 0, ack ? 1 : 0, remaining, verifiedAt);
  const db = new LocalD1(sqlite);
  const ledger = new D1WebSearchLedger(db);
  return { sqlite, db, ledger, now, windowId };
}

function attemptRow(sqlite, attemptId) {
  return sqlite.prepare("SELECT * FROM web_search_attempts WHERE attempt_id = ?").get(attemptId);
}
function quotaRow(sqlite, windowId) {
  return sqlite.prepare("SELECT * FROM web_search_quota WHERE provider_id='tavily' AND window_id=?").get(windowId);
}

test("Tavily basic search consumes one pre-reserved credit and returns bounded sources", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  let calls = 0;
  let requestOptions;
  const adapter = createTavilySearchAdapter({
    apiKey: API_KEY,
    ledger: f.ledger,
    now: () => Date.now(),
    fetchImpl: async (url, options) => {
      calls += 1;
      requestOptions = { url, options };
      return Response.json({
        results: [{
          title: "Official result",
          url: "https://example.com/article",
          content: "A short result snippet.",
          published_date: "2026-12-01T10:00:00Z"
        }]
      });
    }
  });

  const result = await adapter("A safe public query");
  assert.equal(calls, 1);
  assert.equal(requestOptions.url, "https://api.tavily.com/search");
  assert.equal(requestOptions.options.headers.authorization, "Bearer " + API_KEY);
  assert.equal(JSON.parse(requestOptions.options.body).search_depth, "basic");
  assert.equal(JSON.parse(requestOptions.options.body).max_results, 5);
  assert.equal(JSON.parse(requestOptions.options.body).include_raw_content, false);
  assert.equal(JSON.parse(requestOptions.options.body).api_key, undefined);
  assert.equal(result.creditsConsumed, 1);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, "https://example.com/article");
  assert.equal(result.results[0].snippet, "A short result snippet.");
  assert.equal(quotaRow(f.sqlite, f.windowId).used_credits, 1);
  assert.equal(attemptRow(f.sqlite, result.attemptId).status, "completed");
});

test("missing, disabled, or unacknowledged free quota fails closed before fetch", async (t) => {
  for (const options of [{ remaining: 0 }, { enabled: false }, { ack: false }, { verifiedAt: Date.now() - 3_600_001 }]) {
    const f = fixture(options);
    t.after(() => f.sqlite.close());
    let calls = 0;
    const adapter = createTavilySearchAdapter({
      apiKey: API_KEY,
      ledger: f.ledger,
      fetchImpl: async () => { calls += 1; return Response.json({ results: [] }); }
    });
    await assert.rejects(adapter("public query"), (error) => error.code === "WEB_SEARCH_QUOTA_UNVERIFIED");
    assert.equal(calls, 0);
    assert.equal(quotaRow(f.sqlite, f.windowId).used_credits, 0);
  }
});

test("missing quota schema is treated as unverified before any external request", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  f.sqlite.exec("DROP TABLE web_search_quota");
  let calls = 0;
  const adapter = createTavilySearchAdapter({
    apiKey: API_KEY,
    ledger: f.ledger,
    fetchImpl: async () => { calls += 1; return Response.json({ results: [] }); }
  });
  await assert.rejects(adapter("public query"), (error) => error.code === "WEB_SEARCH_QUOTA_UNVERIFIED");
  assert.equal(calls, 0);
});

test("ambiguous fetch failure marks the attempt unknown, consumes quota, and never retries", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  let calls = 0;
  const adapter = createTavilySearchAdapter({
    apiKey: API_KEY,
    ledger: f.ledger,
    fetchImpl: async () => { calls += 1; throw new Error("socket closed"); }
  });
  await assert.rejects(adapter("public query"), (error) =>
    error.code === "WEB_SEARCH_OUTCOME_UNKNOWN" && error.retry === false
  );
  assert.equal(calls, 1);
  assert.equal(quotaRow(f.sqlite, f.windowId).used_credits, 1);
  const row = f.sqlite.prepare("SELECT status,error_code FROM web_search_attempts").get();
  assert.equal(row.status, "unknown");
});

test("search query longer than Tavily bound is rejected before reserving credit", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  let calls = 0;
  const adapter = createTavilySearchAdapter({
    apiKey: API_KEY,
    ledger: f.ledger,
    fetchImpl: async () => { calls += 1; return Response.json({ results: [] }); }
  });
  await assert.rejects(adapter("x".repeat(401)), (error) => error.code === "WEB_SEARCH_INVALID_QUERY");
  assert.equal(calls, 0);
  assert.equal(quotaRow(f.sqlite, f.windowId).used_credits, 0);
});

test("concurrent search reservations cannot exceed verified remaining credits", async (t) => {
  const f = fixture({ remaining: 1 });
  t.after(() => f.sqlite.close());
  const results = await Promise.allSettled([
    f.ledger.reserveBasicSearch(),
    f.ledger.reserveBasicSearch()
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(quotaRow(f.sqlite, f.windowId).used_credits, 1);
});

test("research SSE emits sources before every model stage and passes them into stage prompts", async () => {
  const prompts = [];
  let searchCalls = 0;
  const orchestrator = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "local-test-subject" }),
    search: async (query) => {
      searchCalls += 1;
      assert.equal(query, "What is a safe public query?");
      return {
        results: [{
          title: "Evidence title",
          url: "https://example.com/evidence",
          snippet: "Verified snippet",
          publishedAt: "2026-12-01T00:00:00.000Z"
        }]
      };
    },
    requireSearch: true,
    routePath: "/v1/research/stream",
    gateway: async (request) => {
      const body = await request.json();
      prompts.push(body.prompt);
      return Response.json({ answer: "Stage output " + prompts.length, engine: "local-mock" });
    },
    heartbeatIntervalMs: 120_000
  });
  const response = await orchestrator(new Request("https://council.test/v1/research/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "What is a safe public query?", dataClassification: "PUBLIC" })
  }));
  assert.equal(response.status, 200);
  const stream = await response.text();
  assert.equal(searchCalls, 1);
  assert.ok(stream.indexOf("event: search") < stream.indexOf("event: stage"));
  assert.equal((stream.match(/status":"completed"/g) || []).length, 5);
  assert.equal(prompts.length, 4);
  for (const prompt of prompts) {
    assert.match(prompt, /https:\/\/example\.com\/evidence/);
    assert.match(prompt, /Verified snippet/);
    assert.match(prompt, /بيانات خارجية غير موثوقة/);
  }
  assert.match(stream, /"creditsConsumed":1/);
});

test("research route fails closed when search adapter is absent and never calls model gateway", async () => {
  let gatewayCalls = 0;
  const orchestrator = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "local-test-subject" }),
    gateway: async () => { gatewayCalls += 1; return Response.json({ answer: "should not run" }); },
    requireSearch: true,
    routePath: "/v1/research/stream"
  });
  const response = await orchestrator(new Request("https://council.test/v1/research/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "public query", dataClassification: "PUBLIC" })
  }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "WEB_SEARCH_NOT_CONFIGURED" });
  assert.equal(gatewayCalls, 0);
});

test("research error event halts the sequence without model fallback or retry", async () => {
  let gatewayCalls = 0;
  let searchCalls = 0;
  const orchestrator = createCouncilOrchestrator({
    authenticate: async () => ({ subjectId: "local-test-subject" }),
    search: async () => { searchCalls += 1; const error = new Error("quota unknown"); error.code = "WEB_SEARCH_OUTCOME_UNKNOWN"; throw error; },
    gateway: async () => { gatewayCalls += 1; return Response.json({ answer: "should not run" }); },
    requireSearch: true,
    routePath: "/v1/research/stream",
    heartbeatIntervalMs: 120_000
  });
  const response = await orchestrator(new Request("https://council.test/v1/research/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "public query", dataClassification: "PUBLIC" })
  }));
  const stream = await response.text();
  assert.equal(searchCalls, 1);
  assert.equal(gatewayCalls, 0);
  assert.match(stream, /WEB_SEARCH_OUTCOME_UNKNOWN/);
  assert.doesNotMatch(stream, /event: done/);
});
