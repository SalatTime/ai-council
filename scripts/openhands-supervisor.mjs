#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const REPOSITORY = "SalatTime/ai-council";
export const DEFAULT_API_BASE_URL = "https://app.all-hands.dev";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
export const MAX_AUTOMATED_LAUNCHES_PER_DAY = 8;
export const LAUNCH_MARKER_PREFIX = "openhands-supervisor-launch";
export const SUPERVISOR_ENABLED_LITERAL = "true";
export const BYOK_ACK_LITERAL = "verified-free-byok-no-at-cost-v1";
export const PROMPT_PATH = "docs/AI_COUNCIL_AUTONOMOUS_SUPERVISOR_AR.md";
export const CONVERSATION_SEARCH_LIMIT = 50;
export const MARKER_DIRECTORY = ".openhands-supervisor";
export const MARKER_PATH = join(MARKER_DIRECTORY, "marker.txt");
export const MIN_PROMPT_LENGTH = 400;

const STARTUP_KNOWN = new Set([
  "STARTING",
  "WORKING",
  "WAITING_FOR_SANDBOX",
  "PREPARING_REPOSITORY",
  "SETTING_UP_SKILLS",
  "READY",
  "ERROR",
]);
const STARTUP_BLOCKING = new Set([
  "STARTING",
  "WORKING",
  "WAITING_FOR_SANDBOX",
  "PREPARING_REPOSITORY",
  "SETTING_UP_SKILLS",
]);
const SANDBOX_KNOWN = new Set(["STARTING", "RUNNING", "PAUSED", "ERROR", "MISSING"]);
const SANDBOX_BLOCKING = new Set(["STARTING", "RUNNING", "PAUSED"]);
const EXECUTION_KNOWN = new Set([
  "idle",
  "running",
  "paused",
  "waiting_for_confirmation",
  "finished",
  "error",
  "stuck",
]);
const EXECUTION_BLOCKING = new Set(["running", "paused", "idle"]);
const EXECUTION_ATTENTION = new Set(["waiting_for_confirmation", "stuck", "error"]);
const START_STATUSES = new Set([
  "STARTING",
  "WORKING",
  "WAITING_FOR_SANDBOX",
  "PREPARING_REPOSITORY",
  "SETTING_UP_SKILLS",
  "READY",
]);

export function evaluateGates(env = process.env) {
  const reasons = [];
  if (env.OPENHANDS_SUPERVISOR_ENABLED !== SUPERVISOR_ENABLED_LITERAL) {
    reasons.push(
      `Repository variable OPENHANDS_SUPERVISOR_ENABLED must equal "${SUPERVISOR_ENABLED_LITERAL}".`,
    );
  }
  if (env.OPENHANDS_FREE_BYOK_ACK !== BYOK_ACK_LITERAL) {
    reasons.push(
      `Repository variable OPENHANDS_FREE_BYOK_ACK must equal "${BYOK_ACK_LITERAL}".`,
    );
  }
  if (typeof env.OPENHANDS_API_KEY !== "string" || env.OPENHANDS_API_KEY.trim() === "") {
    reasons.push("Secret OPENHANDS_API_KEY is missing or empty.");
  }
  if (env.OPENHANDS_SUPERVISOR_REPOSITORY !== undefined && env.OPENHANDS_SUPERVISOR_REPOSITORY !== REPOSITORY) {
    reasons.push(`Supervisor repository must be exactly ${REPOSITORY}.`);
  }
  if (env.GITHUB_REPOSITORY !== undefined && env.GITHUB_REPOSITORY !== REPOSITORY) {
    reasons.push(`Artifact ledger repository must be exactly ${REPOSITORY}.`);
  }
  return { ok: reasons.length === 0, reasons };
}

export function classifyConversation(item) {
  const id = typeof item?.id === "string" ? item.id : "";
  const url = id ? `${DEFAULT_API_BASE_URL}/conversations/${id}` : "";
  const startStatus = item?.start_task_status ?? item?.status;
  const sandbox = item?.sandbox_status;
  const execution = item?.execution_status;

  if (!id) {
    return { id, url, blocking: true, attention: true, reason: "conversation id is missing from the API response" };
  }
  if (execution !== undefined && execution !== null && !EXECUTION_KNOWN.has(execution)) {
    return { id, url, blocking: true, attention: true, reason: `unknown execution_status: ${String(execution)}` };
  }
  if (sandbox !== undefined && sandbox !== null && !SANDBOX_KNOWN.has(sandbox)) {
    return { id, url, blocking: true, attention: true, reason: `unknown sandbox_status: ${String(sandbox)}` };
  }
  if (startStatus !== undefined && startStatus !== null && !STARTUP_KNOWN.has(startStatus)) {
    return { id, url, blocking: true, attention: true, reason: `unknown start task status: ${String(startStatus)}` };
  }

  if (execution === "finished") {
    // A finished task is terminal. Its sandbox may linger in RUNNING or PAUSED while
    // it is reclaimed, so treating those sandbox states as blocking here would pin the
    // supervisor forever and it would never launch again.
    return { id, url, blocking: false, attention: false, reason: "execution_status=finished" };
  }

  if (EXECUTION_ATTENTION.has(execution)) {
    return { id, url, blocking: true, attention: true, reason: `execution_status=${execution}` };
  }
  if (EXECUTION_BLOCKING.has(execution)) {
    return { id, url, blocking: true, attention: false, reason: `execution_status=${execution}` };
  }
  if (sandbox === "ERROR") {
    return { id, url, blocking: true, attention: true, reason: "sandbox_status=ERROR" };
  }
  if (SANDBOX_BLOCKING.has(sandbox)) {
    return { id, url, blocking: true, attention: false, reason: `sandbox_status=${sandbox}` };
  }
  if (STARTUP_BLOCKING.has(startStatus)) {
    return { id, url, blocking: true, attention: false, reason: `start task status=${startStatus}` };
  }
  if (sandbox === "MISSING") {
    // A deleted sandbox cannot be doing work, so it does not occupy the worker.
    return { id, url, blocking: false, attention: false, reason: "sandbox_status=MISSING" };
  }
  if (execution === undefined && sandbox === undefined && startStatus === undefined) {
    return { id, url, blocking: true, attention: true, reason: "API response has no status fields" };
  }
  if (execution === undefined) {
    return { id, url, blocking: true, attention: true, reason: "execution_status is missing from the API response" };
  }
  return { id, url, blocking: true, attention: true, reason: `unhandled state (sandbox=${String(sandbox)}, execution=${String(execution)})` };
}

export function selectRepositoryConversations(items, repository = REPOSITORY) {
  if (!Array.isArray(items)) {
    throw new Error("conversation search response does not contain an items array");
  }
  const selected = [];
  for (const item of items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("conversation search response contains a malformed item");
    }
    if (item.selected_repository !== repository) continue;
    if (typeof item.id !== "string" || item.id === "") {
      throw new Error("conversation search response contains a repository conversation without an id");
    }
    selected.push(item);
  }
  return selected;
}

export function decide({ conversations, launchesToday, maxPerDay = MAX_AUTOMATED_LAUNCHES_PER_DAY }) {
  if (!Number.isInteger(launchesToday) || launchesToday < 0) {
    throw new Error(`launch ledger returned an invalid count: ${String(launchesToday)}`);
  }
  const classifications = conversations.map(classifyConversation);
  const blocking = classifications.filter((entry) => entry.blocking);
  if (blocking.length > 0) {
    return {
      launch: false,
      reason: `${blocking.length} repository conversation(s) are still active or need attention`,
      blocking,
      launchesToday,
    };
  }
  if (launchesToday >= maxPerDay) {
    return {
      launch: false,
      reason: `daily cap reached (${launchesToday}/${maxPerDay} automated launches used today)`,
      blocking: [],
      launchesToday,
    };
  }
  return {
    launch: true,
    reason: `no active repository conversation and ${launchesToday}/${maxPerDay} automated launches used today`,
    blocking: [],
    launchesToday,
  };
}

export function buildStartPayload({ prompt, repository = REPOSITORY }) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    throw new Error("task prompt is empty");
  }
  return {
    initial_message: { content: [{ type: "text", text: prompt }] },
    selected_repository: repository,
  };
}

export function launchMarkerName({ date, runId, prefix = LAUNCH_MARKER_PREFIX }) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`invalid ledger date: ${String(date)}`);
  }
  if (!/^\d+$/.test(String(runId))) {
    throw new Error(`invalid workflow run id: ${String(runId)}`);
  }
  return `${prefix}-${date}-run${runId}`;
}

export function countLaunchMarkers(artifacts, { date, prefix = LAUNCH_MARKER_PREFIX }) {
  if (!Array.isArray(artifacts)) {
    throw new Error("artifact ledger response does not contain an artifacts array");
  }
  const pattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})-run(\\d+)$`);
  let count = 0;
  for (const artifact of artifacts) {
    const name = artifact?.name;
    if (typeof name !== "string") {
      throw new Error("artifact ledger response contains an entry without a name");
    }
    if (!name.startsWith(`${prefix}-`)) continue;
    const match = name.match(pattern);
    if (!match) {
      throw new Error(`unrecognised supervisor artifact name: ${name}`);
    }
    if (match[1] !== date) continue;
    count += 1;
  }
  return count;
}

async function readBoundedBody(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error("response exceeded the size limit");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("response exceeded the size limit");
      chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // the stream is already closed or errored
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createHttpClient({ fetchImpl = globalThis.fetch, timeoutMs = 15000, maxBytes = 1_000_000 } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("no fetch implementation is available");
  }
  return async function request(url, { method = "GET", headers = {}, body } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let text;
    try {
      response = await fetchImpl(url, { method, headers, body, redirect: "manual", signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        throw new Error(`unexpected redirect (HTTP ${response.status}) for ${method} ${url}`);
      }
      text = await readBoundedBody(response, maxBytes);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`request timed out after ${timeoutMs}ms: ${method} ${url}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return { status: response.status, headers: response.headers, text };
  };
}

export function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}: response body is not valid JSON`);
  }
}

export function createOpenHandsApi({ apiKey, baseUrl = DEFAULT_API_BASE_URL, http }) {
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    throw new Error("OPENHANDS_API_KEY is required");
  }
  if (typeof http !== "function") {
    throw new Error("an http client is required");
  }
  const authHeaders = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  return {
    async searchRecentConversations(limit = CONVERSATION_SEARCH_LIMIT) {
      const response = await http(`${baseUrl}/api/v1/app-conversations/search?limit=${limit}`, {
        headers: authHeaders,
      });
      if (response.status !== 200) {
        throw new Error(`conversation search failed with HTTP ${response.status}`);
      }
      const payload = parseJson(response.text, "conversation search");
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
        throw new Error("conversation search: unexpected response schema");
      }
      return payload.items;
    },
    async startConversation(payload) {
      const response = await http(`${baseUrl}/api/v1/app-conversations`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`start conversation failed with HTTP ${response.status}`);
      }
      const result = parseJson(response.text, "start conversation");
      if (!result || typeof result !== "object" || typeof result.id !== "string" || result.id === "") {
        throw new Error("start conversation: unexpected response schema");
      }
      const conversationId =
        typeof result.app_conversation_id === "string" && result.app_conversation_id !== ""
          ? result.app_conversation_id
          : result.id;
      const url = `${baseUrl}/conversations/${conversationId}`;
      if (!START_STATUSES.has(result.status)) {
        if (result.status === "ERROR") {
          return { started: false, id: result.id, status: result.status, url, uncertain: false };
        }
        return { started: true, id: result.id, status: String(result.status), url, uncertain: true };
      }
      return { started: true, id: result.id, status: result.status, url, uncertain: false };
    },
  };
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

function nextPageUrl(headers) {
  const link = headerValue(headers, "link");
  if (typeof link !== "string") return undefined;
  for (const part of link.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return undefined;
}

export function createArtifactLedger({
  token,
  repository,
  runId,
  githubApiUrl = DEFAULT_GITHUB_API_URL,
  http,
  now = () => new Date(),
  maxPages = 20,
}) {
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("GITHUB_TOKEN is required for the launch ledger");
  }
  if (repository !== REPOSITORY) {
    throw new Error(`launch ledger repository must be exactly ${REPOSITORY}`);
  }
  if (!/^\d+$/.test(String(runId))) {
    throw new Error("GITHUB_RUN_ID is required for the launch ledger");
  }
  if (typeof http !== "function") {
    throw new Error("an http client is required");
  }
  const date = now().toISOString().slice(0, 10);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  async function listArtifacts() {
    let url = `${githubApiUrl}/repos/${repository}/actions/artifacts?per_page=100`;
    const artifacts = [];
    for (let page = 0; page < maxPages; page += 1) {
      const response = await http(url, { headers });
      if (response.status !== 200) {
        throw new Error(`artifact ledger unavailable: HTTP ${response.status}`);
      }
      const payload = parseJson(response.text, "artifact ledger");
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.artifacts)) {
        throw new Error("artifact ledger: unexpected response schema");
      }
      artifacts.push(...payload.artifacts);
      const next = nextPageUrl(response.headers);
      if (!next) return artifacts;
      url = next;
    }
    throw new Error(
      `artifact ledger: more than ${maxPages} pages of artifacts, refusing to guess the launch count`,
    );
  }

  return {
    date,
    markerName: () => launchMarkerName({ date, runId }),
    async countToday() {
      const artifacts = await listArtifacts();
      return countLaunchMarkers(artifacts, { date });
    },
  };
}

function renderSummary({ gates, decision, ledgerError, launchesToday, started, promptError, error }) {
  const lines = ["## AI Council OpenHands supervisor", ""];
  if (gates && !gates.ok) {
    lines.push("**Disabled by gates. No OpenHands API call was made and no task was launched.**", "");
    for (const reason of gates.reasons) lines.push(`- ${reason}`);
    lines.push("", "See `docs/OPENHANDS_SUPERVISOR_SETUP_AR.md` for the owner setup steps.");
    return `${lines.join("\n")}\n`;
  }
  if (ledgerError) {
    lines.push(`**Launch ledger unavailable, so the run failed closed.** ${ledgerError}`, "");
    lines.push("No task was launched.");
    return `${lines.join("\n")}\n`;
  }
  if (error) {
    lines.push(`**Run failed closed:** ${error}`, "");
  }
  if (typeof launchesToday === "number") {
    lines.push(`Automated launches used today: **${launchesToday}/${MAX_AUTOMATED_LAUNCHES_PER_DAY}**.`, "");
  }
  if (decision) {
    lines.push(`Decision: **${decision.launch ? "launch one task" : "do not launch"}** — ${decision.reason}.`, "");
    const attention = decision.blocking.filter((entry) => entry.attention);
    if (attention.length > 0) {
      lines.push("### Conversations that need owner attention", "");
      for (const entry of attention) {
        lines.push(`- ${entry.url || "(no id)"} — ${entry.reason}`);
      }
      lines.push("");
    }
    const active = decision.blocking.filter((entry) => !entry.attention);
    if (active.length > 0) {
      lines.push("### Conversations still occupying the worker", "");
      for (const entry of active) {
        lines.push(`- ${entry.url || "(no id)"} — ${entry.reason}`);
      }
      lines.push("");
    }
  }
  if (promptError) {
    lines.push(`**Task prompt could not be used:** ${promptError}`, "");
  }
  if (started) {
    if (started.started) {
      lines.push(`Started a new OpenHands task: ${started.url} (start status: ${started.status}).`, "");
    } else {
      lines.push(`OpenHands rejected the start task (status: ${started.status}). No task is running.`, "");
    }
  }
  return `${lines.join("\n")}\n`;
}

function createSummary(sink) {
  return {
    append(markdown) {
      if (typeof sink === "function") sink(markdown);
    },
  };
}

export async function runSupervisor({
  env = process.env,
  http,
  api,
  ledger,
  now = () => new Date(),
  readPrompt = () => readFile(PROMPT_PATH, "utf8"),
  writeMarker = (markerName, started) => {
    mkdirSync(MARKER_DIRECTORY, { recursive: true });
    writeFileSync(
      MARKER_PATH,
      `${JSON.stringify({ marker: markerName, conversation: started.url, started_at: new Date().toISOString() })}\n`,
      "utf8",
    );
  },
  summarySink,
  outputSink,
  logger = console,
} = {}) {
  const summary = createSummary(summarySink);
  const outputs = {
    set(key, value) {
      if (typeof outputSink === "function") outputSink(key, String(value));
    },
  };

  const gates = evaluateGates(env);
  if (!gates.ok) {
    summary.append(renderSummary({ gates }));
    outputs.set("launched", "false");
    logger.info?.("supervisor: activation gates are closed; no API call was made");
    return { code: 0, launched: false, reason: "gates-closed" };
  }

  const httpClient =
    http ?? createHttpClient({ timeoutMs: Number(env.OPENHANDS_SUPERVISOR_TIMEOUT_MS ?? 15000) });

  let openHands = api;
  if (!openHands) {
    try {
      openHands = createOpenHandsApi({
        apiKey: env.OPENHANDS_API_KEY,
        baseUrl: env.OPENHANDS_API_BASE_URL ?? DEFAULT_API_BASE_URL,
        http: httpClient,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      summary.append(renderSummary({ error: `OpenHands client unavailable: ${message}` }));
      outputs.set("launched", "false");
      logger.error?.(`supervisor: OpenHands client unavailable: ${message}`);
      return { code: 1, launched: false, reason: "client-unavailable" };
    }
  }

  let launchLedger = ledger;
  if (!launchLedger) {
    try {
      launchLedger = createArtifactLedger({
        token: env.GITHUB_TOKEN,
        repository: env.GITHUB_REPOSITORY,
        runId: env.GITHUB_RUN_ID,
        githubApiUrl: env.GITHUB_API_URL ?? DEFAULT_GITHUB_API_URL,
        http: httpClient,
        now,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      summary.append(renderSummary({ ledgerError: `configuration rejected: ${message}` }));
      outputs.set("launched", "false");
      logger.error?.(`supervisor: launch ledger unavailable: ${message}`);
      return { code: 1, launched: false, reason: "ledger-unavailable" };
    }
  }

  let launchesToday;
  try {
    launchesToday = await launchLedger.countToday();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summary.append(renderSummary({ ledgerError: message }));
    outputs.set("launched", "false");
    logger.error?.(`supervisor: launch ledger failed: ${message}`);
    return { code: 1, launched: false, reason: "ledger-unavailable" };
  }

  let conversations;
  try {
    const items = await openHands.searchRecentConversations(CONVERSATION_SEARCH_LIMIT);
    conversations = selectRepositoryConversations(items);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summary.append(renderSummary({ launchesToday, error: message }));
    outputs.set("launched", "false");
    logger.error?.(`supervisor: conversation search failed: ${message}`);
    return { code: 1, launched: false, reason: "search-failed" };
  }

  const decision = decide({ conversations, launchesToday });
  if (!decision.launch) {
    summary.append(renderSummary({ decision, launchesToday }));
    outputs.set("launched", "false");
    logger.info?.(`supervisor: no launch — ${decision.reason}`);
    return { code: 0, launched: false, reason: "no-launch", decision };
  }

  let prompt;
  try {
    prompt = await readPrompt();
    if (typeof prompt !== "string" || prompt.trim().length < MIN_PROMPT_LENGTH) {
      throw new Error(`task prompt must contain at least ${MIN_PROMPT_LENGTH} characters`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summary.append(renderSummary({ decision, launchesToday, promptError: message }));
    outputs.set("launched", "false");
    logger.error?.(`supervisor: task prompt unavailable: ${message}`);
    return { code: 1, launched: false, reason: "prompt-unavailable" };
  }

  const payload = buildStartPayload({ prompt });
  let started;
  try {
    started = await openHands.startConversation(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summary.append(renderSummary({ decision, launchesToday, error: message }));
    outputs.set("launched", "false");
    logger.error?.(`supervisor: start conversation failed: ${message}`);
    return { code: 1, launched: false, reason: "start-failed" };
  }

  if (!started.started) {
    summary.append(renderSummary({ decision, launchesToday, started }));
    outputs.set("launched", "false");
    logger.error?.("supervisor: OpenHands reported an ERROR start task; no task is running");
    return { code: 1, launched: false, reason: "start-rejected", decision, started };
  }

  const markerName = launchLedger.markerName();
  writeMarker(markerName, started);
  outputs.set("launched", "true");
  outputs.set("marker_name", markerName);
  outputs.set("conversation_url", started.url);
  summary.append(renderSummary({ decision, launchesToday, started }));
  logger.info?.(`supervisor: launched ${started.url} (marker ${markerName})`);

  if (started.uncertain) {
    return { code: 1, launched: true, reason: "start-status-unknown", decision, started, markerName };
  }
  return { code: 0, launched: true, reason: "launched", decision, started, markerName };
}

function main() {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  const outputPath = process.env.GITHUB_OUTPUT;
  const summarySink = summaryPath
    ? (markdown) => appendFileSync(summaryPath, markdown.endsWith("\n") ? markdown : `${markdown}\n`)
    : undefined;
  const outputSink = outputPath
    ? (key, value) => appendFileSync(outputPath, `${key}=${value.replace(/\n/g, " ")}\n`)
    : undefined;

  runSupervisor({ env: process.env, summarySink, outputSink })
    .then((result) => {
      process.exitCode = result.code;
    })
    .catch((error) => {
      console.error(`supervisor: unexpected failure: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
