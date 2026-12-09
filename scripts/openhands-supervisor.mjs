#!/usr/bin/env node
import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const REPOSITORY = "SalatTime/ai-council";
export const DEFAULT_API_BASE_URL = "https://app.all-hands.dev";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
export const MAX_AUTOMATED_LAUNCHES_PER_DAY = 8;
export const DEFAULT_MIN_LAUNCH_INTERVAL_MINUTES = 30;
export const MAX_CONVERSATION_SEARCH_LIMIT = 100;
export const LAUNCH_MARKER_PREFIX = "openhands-supervisor-launch";
export const UNKNOWN_OUTCOME_MARKER_PREFIX = "openhands-supervisor-unknown";
export const SUPERVISOR_ENABLED_LITERAL = "true";
export const BYOK_ACK_LITERAL = "verified-free-byok-no-at-cost-v1";
export const PROMPT_PATH = "docs/AI_COUNCIL_AUTONOMOUS_SUPERVISOR_AR.md";
export const CONVERSATION_SEARCH_LIMIT = 50;
export const MARKER_DIRECTORY = ".openhands-supervisor";
export const MARKER_PATH = join(MARKER_DIRECTORY, "marker.txt");
export const UNKNOWN_MARKER_PATH = join(MARKER_DIRECTORY, "unknown.txt");
export const MIN_PROMPT_LENGTH = 400;
export const SUPERVISOR_MODE_DRY_RUN = "dry-run";
export const SUPERVISOR_MODE_DISPATCH = "dispatch";
export const DEFAULT_BRANCH_REF = "refs/heads/main";
export const MANAGED_LLM_PROXY_HOSTS = new Set(["llm-proxy.app.all-hands.dev"]);
export const OPENHANDS_PROVIDER = "openhands";
export const MODEL_SEARCH_PAGE_LIMIT = 100;
export const MAX_MODEL_SEARCH_PAGES = 10;
export const BILLING_MODE_FREE_MANAGED = "free-managed";
export const BILLING_MODE_BYOK = "byok";
export const QUOTA_STATUS_PATH = "/api/quota/status";
// Refresh an unresolved unknown-outcome marker before its 30-day artifact
// retention can expire. The margin must stay well below that retention.
export const UNKNOWN_MARKER_REFRESH_DAYS = 14;

export const STATUS = Object.freeze({
  READY: "READY",
  DRY_RUN_OK: "DRY_RUN_OK",
  DRY_RUN_WOULD_BLOCK: "DRY_RUN_WOULD_BLOCK",
  BLOCKED_GATES: "BLOCKED_GATES",
  BLOCKED_CLIENT: "BLOCKED_CLIENT",
  BLOCKED_LEDGER: "BLOCKED_LEDGER",
  BLOCKED_UNKNOWN_OUTCOME: "BLOCKED_UNKNOWN_OUTCOME",
  BLOCKED_SEARCH: "BLOCKED_SEARCH",
  BLOCKED_PROMPT: "BLOCKED_PROMPT",
  BLOCKED_ACTIVE_TASK: "BLOCKED_ACTIVE_TASK",
  BLOCKED_DAILY_CAP: "BLOCKED_DAILY_CAP",
  BLOCKED_COOLDOWN: "BLOCKED_COOLDOWN",
  BLOCKED_FREE_QUOTA_UNVERIFIED: "BLOCKED_FREE_QUOTA_UNVERIFIED",
  BLOCKED_BILLING_UNVERIFIED: "BLOCKED_BILLING_UNVERIFIED",
  BLOCKED_BILLING_RISK: "BLOCKED_BILLING_RISK",
  BLOCKED_QUOTA_UNVERIFIED: "BLOCKED_QUOTA_UNVERIFIED",
  BLOCKED_QUOTA_EXHAUSTED: "BLOCKED_QUOTA_EXHAUSTED",
  BLOCKED_MODEL_PROFILE_UNVERIFIED: "BLOCKED_MODEL_PROFILE_UNVERIFIED",
  BLOCKED_START_REJECTED: "BLOCKED_START_REJECTED",
  LAUNCHED: "LAUNCHED",
  NO_LAUNCH: "NO_LAUNCH",
});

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
  "failed",
  "stuck",
  "deleting",
]);
const EXECUTION_BLOCKING = new Set(["running", "paused"]);
const EXECUTION_ATTENTION = new Set(["waiting_for_confirmation", "stuck", "error", "failed"]);
const START_STATUSES = new Set([
  "STARTING",
  "WORKING",
  "WAITING_FOR_SANDBOX",
  "PREPARING_REPOSITORY",
  "SETTING_UP_SKILLS",
  "READY",
]);

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

export function resolveMode(env = process.env) {
  const value = env.OPENHANDS_SUPERVISOR_DRY_RUN;
  if (value === undefined || value === "" || value === "false") return SUPERVISOR_MODE_DISPATCH;
  if (value === "true") return SUPERVISOR_MODE_DRY_RUN;
  return "invalid";
}

export function evaluateGates(env = process.env, { mode = SUPERVISOR_MODE_DISPATCH } = {}) {
  const reasons = [];
  const warnings = [];
  if (env.OPENHANDS_SUPERVISOR_ENABLED !== SUPERVISOR_ENABLED_LITERAL) {
    reasons.push(
      `Repository variable OPENHANDS_SUPERVISOR_ENABLED must equal "${SUPERVISOR_ENABLED_LITERAL}".`,
    );
  }
  if (mode === SUPERVISOR_MODE_DISPATCH) {
    if (!isNonEmptyString(env.OPENHANDS_API_KEY)) {
      reasons.push("Secret OPENHANDS_API_KEY is missing or empty.");
    }
  } else if (!isNonEmptyString(env.OPENHANDS_API_KEY)) {
    warnings.push("Secret OPENHANDS_API_KEY is not present in this dry run; no API call will be made.");
  }
  if (env.OPENHANDS_SUPERVISOR_REPOSITORY !== undefined && env.OPENHANDS_SUPERVISOR_REPOSITORY !== REPOSITORY) {
    reasons.push(`Supervisor repository must be exactly ${REPOSITORY}.`);
  }
  if (env.GITHUB_REPOSITORY !== undefined && env.GITHUB_REPOSITORY !== REPOSITORY) {
    reasons.push(`Artifact ledger repository must be exactly ${REPOSITORY}.`);
  }
  if (mode === SUPERVISOR_MODE_DISPATCH && env.GITHUB_REF !== undefined && env.GITHUB_REF !== DEFAULT_BRANCH_REF) {
    reasons.push(`Real dispatch is only allowed on ${DEFAULT_BRANCH_REF}; this run is ${env.GITHUB_REF}.`);
  }
  if (
    env.OPENHANDS_SUPERVISOR_DRY_RUN !== undefined &&
    env.OPENHANDS_SUPERVISOR_DRY_RUN !== "" &&
    env.OPENHANDS_SUPERVISOR_DRY_RUN !== "true" &&
    env.OPENHANDS_SUPERVISOR_DRY_RUN !== "false"
  ) {
    reasons.push('OPENHANDS_SUPERVISOR_DRY_RUN must be "true" or "false".');
  }
  if (env.OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES !== undefined) {
    const minutes = Number(env.OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES);
    if (!Number.isInteger(minutes) || minutes < 0) {
      reasons.push("OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES must be a non-negative integer.");
    }
  }
  return { ok: reasons.length === 0, reasons, warnings };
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

  if (execution === "finished" || execution === "deleting") {
    const attention = sandbox === "ERROR";
    return {
      id,
      url,
      blocking: false,
      attention,
      reason: attention ? `execution_status=${execution}; sandbox_status=ERROR` : `execution_status=${execution}`,
    };
  }

  if (execution === "idle") {
    const attention = sandbox === "ERROR";
    return {
      id,
      url,
      blocking: false,
      attention,
      reason: attention ? "execution_status=idle; sandbox_status=ERROR" : "execution_status=idle",
    };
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

function cooldownFromConversations(conversations, now, minLaunchIntervalMinutes) {
  if (minLaunchIntervalMinutes <= 0) return null;
  let newest;
  for (const item of conversations) {
    if (item.created_at === undefined || item.created_at === null) continue;
    const created = new Date(item.created_at);
    if (Number.isNaN(created.getTime())) {
      return { invalid: true, id: item.id, value: item.created_at };
    }
    if (!newest || created.getTime() > newest.created.getTime()) {
      newest = { created, id: item.id };
    }
  }
  if (!newest) return null;
  const ageMs = Math.max(0, now.getTime() - newest.created.getTime());
  const ageMinutes = Math.floor(ageMs / 60000);
  if (ageMinutes < minLaunchIntervalMinutes) {
    return { id: newest.id, createdAt: newest.created.toISOString(), ageMinutes };
  }
  return null;
}

export function decide({
  conversations,
  launchesToday,
  maxPerDay = MAX_AUTOMATED_LAUNCHES_PER_DAY,
  minLaunchIntervalMinutes = DEFAULT_MIN_LAUNCH_INTERVAL_MINUTES,
  now = new Date(),
}) {
  if (!Number.isInteger(launchesToday) || launchesToday < 0) {
    throw new Error(`launch ledger returned an invalid count: ${String(launchesToday)}`);
  }
  if (!Number.isInteger(minLaunchIntervalMinutes) || minLaunchIntervalMinutes < 0) {
    throw new Error(`invalid minimum launch interval: ${String(minLaunchIntervalMinutes)}`);
  }
  const classifications = conversations.map(classifyConversation);
  const blocking = classifications.filter((entry) => entry.blocking);
  if (blocking.length > 0) {
    return {
      launch: false,
      status: STATUS.BLOCKED_ACTIVE_TASK,
      reason: `${blocking.length} repository conversation(s) are still active or need attention`,
      blocking,
      launchesToday,
    };
  }
  if (launchesToday >= maxPerDay) {
    return {
      launch: false,
      status: STATUS.BLOCKED_DAILY_CAP,
      reason: `daily cap reached (${launchesToday}/${maxPerDay} automated launches used today)`,
      blocking: [],
      launchesToday,
    };
  }
  const cooldown = cooldownFromConversations(conversations, now, minLaunchIntervalMinutes);
  if (cooldown?.invalid) {
    return {
      launch: false,
      status: STATUS.BLOCKED_COOLDOWN,
      reason: `repository conversation ${cooldown.id} has an invalid created_at (${String(cooldown.value)}); fail closed`,
      blocking: [],
      launchesToday,
      cooldown,
    };
  }
  if (cooldown) {
    return {
      launch: false,
      status: STATUS.BLOCKED_COOLDOWN,
      reason: `last repository conversation ${cooldown.id} was created ${cooldown.ageMinutes} minute(s) ago; minimum interval is ${minLaunchIntervalMinutes}`,
      blocking: [],
      launchesToday,
      cooldown,
    };
  }
  return {
    launch: true,
    status: STATUS.READY,
    reason: `no active repository conversation, cooldown clear, and ${launchesToday}/${maxPerDay} automated launches used today`,
    blocking: [],
    launchesToday,
  };
}

export function buildStartPayload({ prompt, repository = REPOSITORY, llmModel, agentProfileId }) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    throw new Error("task prompt is empty");
  }
  const payload = {
    initial_message: { content: [{ type: "text", text: prompt }] },
    selected_repository: repository,
  };
  if (isNonEmptyString(llmModel)) payload.llm_model = llmModel.trim();
  if (isNonEmptyString(agentProfileId)) payload.agent_profile_id = agentProfileId.trim();
  return payload;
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

export function unknownMarkerName({ date, runId }) {
  return launchMarkerName({ date, runId, prefix: UNKNOWN_OUTCOME_MARKER_PREFIX });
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

export function summarizeUnknownOutcomeMarkers(artifacts, { prefix = UNKNOWN_OUTCOME_MARKER_PREFIX } = {}) {
  if (!Array.isArray(artifacts)) {
    throw new Error("artifact ledger response does not contain an artifacts array");
  }
  const pattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})-run(\\d+)$`);
  let count = 0;
  let newestCreatedAt = null;
  for (const artifact of artifacts) {
    const name = artifact?.name;
    if (typeof name !== "string") {
      throw new Error("artifact ledger response contains an entry without a name");
    }
    if (!name.startsWith(`${prefix}-`)) continue;
    if (!pattern.test(name)) {
      throw new Error(`unrecognised unknown-outcome artifact name: ${name}`);
    }
    count += 1;
    const created = typeof artifact.created_at === "string" ? new Date(artifact.created_at) : null;
    if (created && !Number.isNaN(created.getTime())) {
      if (!newestCreatedAt || created.getTime() > newestCreatedAt.getTime()) newestCreatedAt = created;
    }
  }
  return { count, newestCreatedAt: newestCreatedAt ? newestCreatedAt.toISOString() : null };
}

export function countUnknownOutcomeMarkers(artifacts, options = {}) {
  return summarizeUnknownOutcomeMarkers(artifacts, options).count;
}

export function shouldRefreshUnknownMarker(
  newestCreatedAt,
  now,
  refreshDays = UNKNOWN_MARKER_REFRESH_DAYS,
) {
  if (!Number.isFinite(refreshDays) || refreshDays <= 0) return false;
  if (typeof newestCreatedAt !== "string") return true;
  const created = new Date(newestCreatedAt);
  if (Number.isNaN(created.getTime())) return true;
  return now.getTime() - created.getTime() >= refreshDays * 24 * 60 * 60 * 1000;
}

export function parseCredits(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseIsoTimestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const raw = value.trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function evaluateFreeQuotaEvidence(env = {}, now = new Date()) {
  const reasons = [];
  if (env.OPENHANDS_FREE_BYOK_ACK !== BYOK_ACK_LITERAL) {
    reasons.push(
      `Repository variable OPENHANDS_FREE_BYOK_ACK must equal "${BYOK_ACK_LITERAL}" after the owner verifies a free BYOK profile and no at-cost model.`,
    );
  }
  const expiresAt = parseIsoTimestamp(env.OPENHANDS_FREE_QUOTA_EXPIRES_AT);
  if (!expiresAt) {
    reasons.push("Repository variable OPENHANDS_FREE_QUOTA_EXPIRES_AT must be an ISO-8601 timestamp with a timezone.");
  } else if (expiresAt.getTime() <= now.getTime()) {
    reasons.push(`Free-quota evidence expired at ${expiresAt.toISOString()}; re-verify before dispatch.`);
  }
  if (!isNonEmptyString(env.OPENHANDS_FREE_PROFILE_NAME)) {
    reasons.push("Repository variable OPENHANDS_FREE_PROFILE_NAME must name the verified free LLM profile.");
  }
  if (!isNonEmptyString(env.OPENHANDS_FREE_MODEL)) {
    reasons.push("Repository variable OPENHANDS_FREE_MODEL must name the verified free model.");
  }
  return { ok: reasons.length === 0, reasons };
}

function hostFromUrl(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const raw = value.trim();
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isManagedProxyHost(host) {
  if (typeof host !== "string" || host === "") return false;
  const normalized = host.toLowerCase();
  return MANAGED_LLM_PROXY_HOSTS.has(normalized) || normalized.endsWith(".all-hands.dev");
}

function evaluateBillingSafety(billing, { freeInference = false } = {}) {
  if (!billing || typeof billing !== "object") {
    return {
      ok: false,
      status: STATUS.BLOCKED_BILLING_UNVERIFIED,
      reasons: ["Billing evidence could not be read."],
      warnings: [],
    };
  }
  const reasons = [];
  const warnings = [];
  let status = null;
  if (typeof billing.hasPaymentMethod !== "boolean") {
    status ??= STATUS.BLOCKED_BILLING_UNVERIFIED;
    reasons.push("Payment-method status is unknown.");
  } else if (billing.hasPaymentMethod) {
    status ??= STATUS.BLOCKED_BILLING_RISK;
    reasons.push("A payment method is on file; a paid fallback or auto-recharge could occur.");
  }
  if (billing.subscription === undefined) {
    status ??= STATUS.BLOCKED_BILLING_UNVERIFIED;
    reasons.push("Subscription status is unknown.");
  } else if (billing.subscription !== null) {
    status ??= STATUS.BLOCKED_BILLING_RISK;
    reasons.push("An active paid subscription exists on the OpenHands account.");
  }
  const credits = parseCredits(billing.credits);
  if (credits === null) {
    status ??= STATUS.BLOCKED_BILLING_UNVERIFIED;
    reasons.push("Credit balance is unknown.");
  } else if (credits < 0) {
    status ??= STATUS.BLOCKED_BILLING_RISK;
    reasons.push("Credit balance is negative; the account may be in arrears, so dispatch stays blocked.");
  } else if (!freeInference && credits <= 0) {
    status ??= STATUS.BLOCKED_BILLING_RISK;
    reasons.push("Credit balance is not positive and the inference path is not verified free.");
  } else if (freeInference && credits === 0) {
    warnings.push(
      "Credit balance is 0.00; dispatch is allowed only because the verified inference path is free and OpenHands does not charge it.",
    );
  }
  return { ok: reasons.length === 0, status, reasons, warnings };
}

// `free: true` only proves the model is priced at $0. It says nothing about
// how many sandboxes the account may still start today, so dispatch also needs
// this live, account-scoped remaining count. Any gap fails closed.
export function evaluateQuotaSafety(quota) {
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
      reasons: ["Daily sandbox quota status could not be read."],
    };
  }
  if (!Number.isInteger(quota.daily_limit) || quota.daily_limit <= 0) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
      reasons: ["Daily sandbox quota limit is unknown; refusing to assume remaining allowance."],
    };
  }
  if (!Number.isInteger(quota.remaining)) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
      reasons: [
        "Remaining daily sandbox quota is unknown; a free model flag does not prove remaining allowance.",
      ],
    };
  }
  if (!Number.isInteger(quota.used_today) || quota.used_today < 0) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
      reasons: ["Daily sandbox quota used-today count is invalid."],
    };
  }
  const resetAt = parseIsoTimestamp(quota.reset_at);
  if (!resetAt) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
      reasons: ["Daily sandbox quota reset_at is not a valid timestamp."],
    };
  }
  if (quota.remaining <= 0) {
    return {
      ok: false,
      status: STATUS.BLOCKED_QUOTA_EXHAUSTED,
      reasons: [
        `Daily sandbox quota is exhausted (${quota.used_today}/${quota.daily_limit} used); it resets at ${resetAt.toISOString()}.`,
      ],
    };
  }
  return {
    ok: true,
    status: "QUOTA_AVAILABLE",
    reasons: [],
    quota: {
      dailyLimit: quota.daily_limit,
      usedToday: quota.used_today,
      remaining: quota.remaining,
      resetAt: resetAt.toISOString(),
    },
  };
}

function evaluateProfileSafety({ env, profiles, agentProfiles, freeModels }) {
  const pinnedProfile = env.OPENHANDS_FREE_PROFILE_NAME;
  const pinnedModel = env.OPENHANDS_FREE_MODEL;
  if (!profiles || typeof profiles !== "object" || !Array.isArray(profiles.profiles)) {
    return { ok: false, status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED, reasons: ["LLM profiles could not be read."] };
  }
  if (!isNonEmptyString(profiles.active_profile)) {
    return { ok: false, status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED, reasons: ["No active LLM profile is set."] };
  }
  if (profiles.active_profile !== pinnedProfile) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: [
        `Active LLM profile "${profiles.active_profile}" does not match OPENHANDS_FREE_PROFILE_NAME "${pinnedProfile}".`,
      ],
    };
  }
  const profile = profiles.profiles.find((candidate) => candidate && candidate.name === profiles.active_profile);
  if (!profile) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: [`Active LLM profile "${profiles.active_profile}" is missing from the profile list.`],
    };
  }
  if (profile.model !== pinnedModel) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: [`Active profile model "${String(profile.model)}" does not match OPENHANDS_FREE_MODEL "${pinnedModel}".`],
    };
  }
  if (!(freeModels instanceof Set)) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: ["Free-model metadata could not be read; refusing to assume any model is free."],
    };
  }
  const baseUrlHost = hostFromUrl(profile.base_url);
  // A missing base_url means the profile falls back to the OpenHands-managed
  // provider, so treat it like the managed proxy rather than a BYOK endpoint.
  const managedHost = baseUrlHost === null || isManagedProxyHost(baseUrlHost);
  const modelIsFree = freeModels.has(profile.model);
  let billingMode;
  if (managedHost) {
    if (profile.api_key_set !== false) {
      return {
        ok: false,
        status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
        reasons: [
          "A managed OpenHands profile must not carry a stored user key; a stored key may route to an at-cost LLM key.",
        ],
      };
    }
    if (!modelIsFree) {
      return {
        ok: false,
        status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
        reasons: [
          `The managed model "${String(profile.model)}" is not marked free by the OpenHands model list; it may be at-cost.`,
        ],
      };
    }
    billingMode = BILLING_MODE_FREE_MANAGED;
  } else {
    if (profile.api_key_set !== true) {
      return {
        ok: false,
        status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
        reasons: ["The active BYOK profile has no stored API key; it may use an OpenHands-managed at-cost model."],
      };
    }
    billingMode = BILLING_MODE_BYOK;
  }
  if (!agentProfiles || typeof agentProfiles !== "object" || !Array.isArray(agentProfiles.profiles)) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: ["Agent profiles could not be read; create one that references the verified free LLM profile."],
    };
  }
  const candidates = agentProfiles.profiles.filter(
    (candidate) =>
      candidate &&
      typeof candidate.id === "string" &&
      candidate.id !== "" &&
      candidate.llm_profile_ref === profile.name,
  );
  const activeAgentId = agentProfiles.active_agent_profile_id;
  const agent = candidates.find((candidate) => candidate.id === activeAgentId) ?? candidates[0];
  if (!agent) {
    return {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: [
        `No agent profile references the verified free LLM profile "${profile.name}"; create one in OpenHands settings.`,
      ],
    };
  }
  return {
    ok: true,
    status: "FREE_ONLY_VERIFIED",
    reasons: [],
    dispatch: {
      llmModel: profile.model,
      agentProfileId: agent.id,
      profileName: profile.name,
      baseUrlHost: baseUrlHost ?? "managed",
      billingMode,
      modelIsFree,
    },
  };
}

export function evaluateFreeOnlyGate({
  env = {},
  billing,
  profiles,
  agentProfiles,
  freeModels,
  now = new Date(),
} = {}) {
  const evidence = evaluateFreeQuotaEvidence(env, now);
  if (!evidence.ok) {
    return { ok: false, status: STATUS.BLOCKED_FREE_QUOTA_UNVERIFIED, reasons: evidence.reasons, warnings: [] };
  }
  const profileResult = evaluateProfileSafety({ env, profiles, agentProfiles, freeModels });
  const billingResult = evaluateBillingSafety(billing, { freeInference: profileResult.ok });
  if (!billingResult.ok || !profileResult.ok) {
    return {
      ok: false,
      status: profileResult.ok ? billingResult.status : profileResult.status,
      reasons: [...profileResult.reasons, ...billingResult.reasons],
      warnings: [...(profileResult.warnings ?? []), ...(billingResult.warnings ?? [])],
    };
  }
  return { ...profileResult, warnings: billingResult.warnings ?? [] };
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

  async function getJson(path, label) {
    const response = await http(`${baseUrl}${path}`, { headers: authHeaders });
    if (response.status !== 200) {
      throw new Error(`${label} failed with HTTP ${response.status}`);
    }
    return parseJson(response.text, label);
  }

  return {
    async searchRecentConversations(limit = CONVERSATION_SEARCH_LIMIT) {
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONVERSATION_SEARCH_LIMIT) {
        throw new Error(`conversation search limit must be between 1 and ${MAX_CONVERSATION_SEARCH_LIMIT}`);
      }
      const payload = await getJson(`/api/v1/app-conversations/search?limit=${limit}`, "conversation search");
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
        throw new Error("conversation search: unexpected response schema");
      }
      return payload.items;
    },
    async getBillingCredits() {
      const payload = await getJson("/api/billing/credits", "billing credits");
      if (!payload || typeof payload !== "object" || !("credits" in payload)) {
        throw new Error("billing credits: unexpected response schema");
      }
      if (payload.credits !== null && typeof payload.credits !== "string") {
        throw new Error("billing credits: credits must be a string or null");
      }
      return payload;
    },
    async getSubscriptionAccess() {
      const payload = await getJson("/api/billing/subscription-access", "subscription access");
      if (payload === null) return null;
      if (typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("subscription access: unexpected response schema");
      }
      return payload;
    },
    async hasPaymentMethod() {
      const response = await http(`${baseUrl}/api/billing/has-payment-method`, {
        method: "POST",
        headers: authHeaders,
      });
      if (response.status !== 200) {
        throw new Error(`payment-method check failed with HTTP ${response.status}`);
      }
      const payload = parseJson(response.text, "payment-method check");
      if (typeof payload !== "boolean") {
        throw new Error("payment-method check: unexpected response schema");
      }
      return payload;
    },
    async getQuotaStatus() {
      const payload = await getJson(QUOTA_STATUS_PATH, "quota status");
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("quota status: unexpected response schema");
      }
      if (payload.daily_limit !== null && !Number.isInteger(payload.daily_limit)) {
        throw new Error("quota status: daily_limit must be an integer or null");
      }
      if (payload.remaining !== null && !Number.isInteger(payload.remaining)) {
        throw new Error("quota status: remaining must be an integer or null");
      }
      if (!Number.isInteger(payload.used_today) || payload.used_today < 0) {
        throw new Error("quota status: used_today must be a non-negative integer");
      }
      if (typeof payload.reset_at !== "string" || payload.reset_at.trim() === "") {
        throw new Error("quota status: reset_at must be a timestamp");
      }
      return payload;
    },
    async listProfiles() {
      const payload = await getJson("/api/v1/settings/profiles", "LLM profiles");
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.profiles)) {
        throw new Error("LLM profiles: unexpected response schema");
      }
      if (payload.active_profile !== null && typeof payload.active_profile !== "string") {
        throw new Error("LLM profiles: active_profile must be a string or null");
      }
      for (const profile of payload.profiles) {
        if (!profile || typeof profile !== "object" || !isNonEmptyString(profile.name)) {
          throw new Error("LLM profiles: profile entry is malformed");
        }
        if (profile.model !== null && typeof profile.model !== "string") {
          throw new Error("LLM profiles: profile model must be a string or null");
        }
        if (profile.base_url !== null && typeof profile.base_url !== "string") {
          throw new Error("LLM profiles: profile base_url must be a string or null");
        }
        if (typeof profile.api_key_set !== "boolean") {
          throw new Error("LLM profiles: profile api_key_set must be a boolean");
        }
      }
      return payload;
    },
    async listAgentProfiles() {
      const payload = await getJson("/api/agent-profiles", "agent profiles");
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.profiles)) {
        throw new Error("agent profiles: unexpected response schema");
      }
      if (payload.active_agent_profile_id !== null && typeof payload.active_agent_profile_id !== "string") {
        throw new Error("agent profiles: active_agent_profile_id must be a string or null");
      }
      for (const profile of payload.profiles) {
        if (!profile || typeof profile !== "object" || !isNonEmptyString(profile.name)) {
          throw new Error("agent profiles: profile entry is malformed");
        }
        if (profile.id !== null && typeof profile.id !== "string") {
          throw new Error("agent profiles: profile id must be a string or null");
        }
        if (profile.llm_profile_ref !== null && typeof profile.llm_profile_ref !== "string") {
          throw new Error("agent profiles: llm_profile_ref must be a string or null");
        }
      }
      return payload;
    },
    async searchOpenHandsModels() {
      const freeModels = new Set();
      const items = [];
      const seenPageIds = new Set();
      let pageId;
      for (let page = 0; page < MAX_MODEL_SEARCH_PAGES; page += 1) {
        const params = new URLSearchParams({
          provider__eq: OPENHANDS_PROVIDER,
          limit: String(MODEL_SEARCH_PAGE_LIMIT),
        });
        if (pageId) params.set("page_id", pageId);
        const payload = await getJson(
          `/api/v1/config/models/search?${params.toString()}`,
          "OpenHands model search",
        );
        if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
          throw new Error("OpenHands model search: unexpected response schema");
        }
        for (const item of payload.items) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new Error("OpenHands model search: malformed model entry");
          }
          if (!isNonEmptyString(item.name)) {
            throw new Error("OpenHands model search: model entry has no name");
          }
          if (item.free !== undefined && typeof item.free !== "boolean") {
            throw new Error("OpenHands model search: model free flag must be a boolean");
          }
          items.push(item);
          if (item.free === true) {
            freeModels.add(`${OPENHANDS_PROVIDER}/${item.name}`);
          }
        }
        const next = payload.next_page_id;
        if (next === null || next === undefined) {
          return { freeModels, items };
        }
        if (!isNonEmptyString(next)) {
          throw new Error("OpenHands model search: next_page_id must be a string or null");
        }
        if (seenPageIds.has(next)) {
          throw new Error("OpenHands model search: repeated page id");
        }
        seenPageIds.add(next);
        pageId = next;
      }
      throw new Error(
        `OpenHands model search: more than ${MAX_MODEL_SEARCH_PAGES} pages, refusing to guess free status`,
      );
    },
    async startConversation(payload) {
      let response;
      try {
        response = await http(`${baseUrl}/api/v1/app-conversations`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, started: false, uncertain: true, error: message };
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        return {
          ok: false,
          started: false,
          uncertain: false,
          rejected: true,
          httpStatus: response.status,
          error: `start conversation was rejected with HTTP ${response.status}`,
        };
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          started: false,
          uncertain: true,
          httpStatus: response.status,
          error: `start conversation returned HTTP ${response.status}; outcome is unknown`,
        };
      }
      let result;
      try {
        result = parseJson(response.text, "start conversation");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, started: false, uncertain: true, error: message };
      }
      if (!result || typeof result !== "object" || typeof result.id !== "string" || result.id === "") {
        return {
          ok: false,
          started: false,
          uncertain: true,
          error: "start conversation: unexpected response schema",
        };
      }
      const conversationId =
        typeof result.app_conversation_id === "string" && result.app_conversation_id !== ""
          ? result.app_conversation_id
          : result.id;
      const url = `${baseUrl}/conversations/${conversationId}`;
      if (!START_STATUSES.has(result.status)) {
        if (result.status === "ERROR") {
          return { ok: true, started: false, id: result.id, status: result.status, url, uncertain: false };
        }
        return { ok: true, started: true, id: result.id, status: String(result.status), url, uncertain: true };
      }
      return { ok: true, started: true, id: result.id, status: result.status, url, uncertain: false };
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
    unknownMarkerName: () => unknownMarkerName({ date, runId }),
    async countToday() {
      const artifacts = await listArtifacts();
      return countLaunchMarkers(artifacts, { date });
    },
    async countAllToday() {
      const artifacts = await listArtifacts();
      const unknownSummary = summarizeUnknownOutcomeMarkers(artifacts);
      return {
        launches: countLaunchMarkers(artifacts, { date }),
        unknown: unknownSummary.count,
        newestUnknownCreatedAt: unknownSummary.newestCreatedAt,
      };
    },
  };
}

function renderSummary({
  mode = SUPERVISOR_MODE_DISPATCH,
  dryRun = false,
  gates,
  status,
  reason,
  decision,
  ledgerError,
  launchesToday,
  unknownMarkers,
  quota,
  started,
  promptError,
  freeOnly,
  error,
  markerName,
  unknownMarkerName: unknownName,
}) {
  const lines = ["## AI Council OpenHands supervisor", ""];
  if (dryRun) {
    lines.push("**DRY RUN — no OpenHands API calls were made and no task was launched.**", "");
  }
  lines.push(`Mode: **${mode}**`, "");
  if (status) lines.push(`Status: **${status}**`, "");
  if (reason) lines.push(`Reason: ${reason}`, "");
  lines.push("");
  if (gates && !gates.ok) {
    lines.push("**Disabled by gates. No OpenHands API call was made and no task was launched.**", "");
    for (const gateReason of gates.reasons) lines.push(`- ${gateReason}`);
    if (gates.warnings?.length) {
      lines.push("", "Warnings:", "");
      for (const warning of gates.warnings) lines.push(`- ${warning}`);
    }
    lines.push("", "See `docs/OPENHANDS_SUPERVISOR_SETUP_AR.md` for the owner setup steps.");
    return `${lines.join("\n")}\n`;
  }
  if (gates?.warnings?.length) {
    lines.push("Warnings:", "");
    for (const warning of gates.warnings) lines.push(`- ${warning}`);
    lines.push("");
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
  if (typeof unknownMarkers === "number") {
    lines.push(`Unresolved unknown-outcome markers: **${unknownMarkers}**.`, "");
  }
  if (quota) {
    lines.push("### Live daily sandbox quota", "");
    lines.push(
      `Remaining today: **${quota.remaining}/${quota.dailyLimit}** (used ${quota.usedToday}); resets ${quota.resetAt}.`,
      "",
    );
  }
  if (freeOnly) {
    lines.push("### Free-only dispatch gate", "");
    lines.push(`Result: **${freeOnly.status}**`, "");
    for (const gateReason of freeOnly.reasons ?? []) lines.push(`- ${gateReason}`);
    for (const warning of freeOnly.warnings ?? []) lines.push(`- Warning: ${warning}`);
    if (freeOnly.dispatch) {
      lines.push(`- Profile: ${freeOnly.dispatch.profileName} (${freeOnly.dispatch.baseUrlHost})`);
      lines.push(`- Model: ${freeOnly.dispatch.llmModel}${freeOnly.dispatch.modelIsFree ? " (free)" : ""}`);
      lines.push(`- Billing mode: ${freeOnly.dispatch.billingMode}`);
      lines.push(`- Agent profile id: ${freeOnly.dispatch.agentProfileId}`);
    }
    lines.push("");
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
    if (started.uncertain) {
      lines.push("**Start outcome is unknown. No retry will be attempted.**", "");
      if (started.url) {
        lines.push(`Possible conversation: ${started.url} (status: ${started.status ?? "unknown"}).`, "");
      }
      lines.push("Review the conversation, then delete the unknown-outcome marker artifact only after you confirm the state.");
      if (unknownName) lines.push(`Unknown-outcome marker: \`${unknownName}\`.`, "");
    } else if (started.started) {
      lines.push(`Started a new OpenHands task: ${started.url} (start status: ${started.status}).`, "");
      if (markerName) lines.push(`Launch marker: \`${markerName}\`.`, "");
    } else {
      lines.push(`OpenHands rejected the start task (status: ${started.status ?? "unknown"}). No task is running.`, "");
    }
  }
  if (dryRun && status === STATUS.DRY_RUN_OK) {
    lines.push("Dry run passed the local checks. Real dispatch still requires the free-only gate to pass on the default branch.", "");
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

function normalizeStartResult(result) {
  if (!result || typeof result !== "object") {
    return { ok: false, started: false, uncertain: true, error: "start conversation returned an invalid result" };
  }
  if (typeof result.ok === "boolean") return result;
  return { ok: true, ...result };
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
  writeUnknownMarker = (markerName, started) => {
    mkdirSync(MARKER_DIRECTORY, { recursive: true });
    writeFileSync(
      UNKNOWN_MARKER_PATH,
      `${JSON.stringify({ marker: markerName, conversation: started?.url ?? null, recorded_at: new Date().toISOString() })}\n`,
      "utf8",
    );
  },
  clearUnknownMarker = () => {
    try {
      unlinkSync(UNKNOWN_MARKER_PATH);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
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
  const mode = resolveMode(env);
  const dryRun = mode === SUPERVISOR_MODE_DRY_RUN;
  outputs.set("mode", mode);

  const gates = evaluateGates(env, { mode });
  if (!gates.ok) {
    const status = STATUS.BLOCKED_GATES;
    summary.append(renderSummary({ mode, dryRun, gates, status, reason: gates.reasons.join(" ") }));
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.info?.("supervisor: activation gates are closed; no API call was made");
    return { code: 0, launched: false, status, mode, reason: "gates-closed" };
  }

  let prompt;
  try {
    prompt = await readPrompt();
    if (typeof prompt !== "string" || prompt.trim().length < MIN_PROMPT_LENGTH) {
      throw new Error(`task prompt must contain at least ${MIN_PROMPT_LENGTH} characters`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = STATUS.BLOCKED_PROMPT;
    summary.append(renderSummary({ mode, dryRun, gates, status, reason: message, promptError: message }));
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.error?.(`supervisor: task prompt unavailable: ${message}`);
    return { code: 1, launched: false, status, mode, reason: "prompt-unavailable" };
  }

  if (dryRun) {
    const evidence = evaluateFreeQuotaEvidence(env, now());
    const status = evidence.ok ? STATUS.DRY_RUN_OK : STATUS.DRY_RUN_WOULD_BLOCK;
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status,
        reason: evidence.ok
          ? "local gates and prompt are valid; no OpenHands API call was made"
          : evidence.reasons.join(" "),
        freeOnly: evidence.ok
          ? undefined
          : { status: STATUS.BLOCKED_FREE_QUOTA_UNVERIFIED, reasons: evidence.reasons },
      }),
    );
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.info?.(`supervisor: dry run completed with status ${status}`);
    return { code: 0, launched: false, status, mode, reason: evidence.ok ? "dry-run-ok" : "dry-run-would-block" };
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
      const status = STATUS.BLOCKED_CLIENT;
      summary.append(renderSummary({ mode, dryRun, gates, status, error: `OpenHands client unavailable: ${message}` }));
      outputs.set("status", status);
      outputs.set("launched", "false");
      outputs.set("unknown_outcome", "false");
      logger.error?.(`supervisor: OpenHands client unavailable: ${message}`);
      return { code: 1, launched: false, status, mode, reason: "client-unavailable" };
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
      const status = STATUS.BLOCKED_LEDGER;
      summary.append(renderSummary({ mode, dryRun, gates, status, ledgerError: `configuration rejected: ${message}` }));
      outputs.set("status", status);
      outputs.set("launched", "false");
      outputs.set("unknown_outcome", "false");
      logger.error?.(`supervisor: launch ledger unavailable: ${message}`);
      return { code: 1, launched: false, status, mode, reason: "ledger-unavailable" };
    }
  }

  let launchesToday;
  let unknownMarkers;
  let newestUnknownCreatedAt = null;
  try {
    if (typeof launchLedger.countAllToday === "function") {
      const counts = await launchLedger.countAllToday();
      launchesToday = counts.launches;
      unknownMarkers = counts.unknown;
      newestUnknownCreatedAt = counts.newestUnknownCreatedAt ?? null;
    } else {
      launchesToday = await launchLedger.countToday();
      unknownMarkers = 0;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = STATUS.BLOCKED_LEDGER;
    summary.append(renderSummary({ mode, dryRun, gates, status, ledgerError: message }));
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.error?.(`supervisor: launch ledger failed: ${message}`);
    return { code: 1, launched: false, status, mode, reason: "ledger-unavailable" };
  }

  if (unknownMarkers > 0) {
    const status = STATUS.BLOCKED_UNKNOWN_OUTCOME;
    const refresh = shouldRefreshUnknownMarker(newestUnknownCreatedAt, now());
    const refreshName =
      typeof launchLedger.unknownMarkerName === "function"
        ? launchLedger.unknownMarkerName()
        : unknownMarkerName({ date: now().toISOString().slice(0, 10), runId: env.GITHUB_RUN_ID ?? "0" });
    if (refresh) {
      // Artifacts expire, so a marker left untouched can silently unblock
      // dispatch. Re-emit a fresh marker while the block is still active.
      writeUnknownMarker(refreshName, { phase: "refresh" });
      outputs.set("unknown_marker_name", refreshName);
    }
    const reason = `${unknownMarkers} unknown-outcome marker(s) exist. A previous start request may have created a task; no automatic retry is allowed until the owner reviews and deletes the marker artifact.${
      refresh
        ? " Refreshed the marker so it cannot expire while the supervisor keeps running."
        : " The newest marker is still inside the refresh margin."
    }`;
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status,
        reason,
        launchesToday,
        unknownMarkers,
        unknownMarkerName: refresh ? refreshName : undefined,
      }),
    );
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    outputs.set("unknown_marker_refreshed", refresh ? "true" : "false");
    logger.error?.(`supervisor: ${reason}`);
    return {
      code: 0,
      launched: false,
      status,
      mode,
      reason: "unknown-outcome-marker-present",
      refreshedUnknownMarker: refresh,
      unknownMarkerName: refresh ? refreshName : undefined,
    };
  }

  let conversations;
  try {
    const items = await openHands.searchRecentConversations(CONVERSATION_SEARCH_LIMIT);
    conversations = selectRepositoryConversations(items);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = STATUS.BLOCKED_SEARCH;
    summary.append(renderSummary({ mode, dryRun, gates, status, launchesToday, unknownMarkers, error: message }));
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.error?.(`supervisor: conversation search failed: ${message}`);
    return { code: 1, launched: false, status, mode, reason: "search-failed" };
  }

  const minLaunchIntervalMinutes =
    env.OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES === undefined
      ? DEFAULT_MIN_LAUNCH_INTERVAL_MINUTES
      : Number(env.OPENHANDS_SUPERVISOR_MIN_LAUNCH_INTERVAL_MINUTES);
  const decision = decide({
    conversations,
    launchesToday,
    minLaunchIntervalMinutes,
    now: now(),
  });
  if (!decision.launch) {
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status: decision.status,
        reason: decision.reason,
        decision,
        launchesToday,
        unknownMarkers,
      }),
    );
    outputs.set("status", decision.status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.info?.(`supervisor: no launch — ${decision.reason}`);
    return { code: 0, launched: false, status: decision.status, mode, reason: "no-launch", decision };
  }

  let freeOnly;
  let freeModelMetadata;
  try {
    freeModelMetadata = await openHands.searchOpenHandsModels();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    freeOnly = {
      ok: false,
      status: STATUS.BLOCKED_MODEL_PROFILE_UNVERIFIED,
      reasons: [`Free-model metadata could not be read: ${message}`],
    };
  }
  let quotaEvidence = null;
  if (!freeOnly) {
    try {
      const quotaStatus = await openHands.getQuotaStatus();
      const quotaResult = evaluateQuotaSafety(quotaStatus);
      if (!quotaResult.ok) {
        freeOnly = quotaResult;
      } else {
        quotaEvidence = quotaResult.quota;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      freeOnly = {
        ok: false,
        status: STATUS.BLOCKED_QUOTA_UNVERIFIED,
        reasons: [`Daily quota status could not be read: ${message}`],
      };
    }
  }
  if (!freeOnly) {
    try {
      const credits = await openHands.getBillingCredits();
      const subscription = await openHands.getSubscriptionAccess();
      const hasPaymentMethod = await openHands.hasPaymentMethod();
      const profiles = await openHands.listProfiles();
      const agentProfiles = await openHands.listAgentProfiles();
      freeOnly = evaluateFreeOnlyGate({
        env,
        billing: { credits: credits.credits, subscription, hasPaymentMethod },
        profiles,
        agentProfiles,
        freeModels: freeModelMetadata.freeModels,
        now: now(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      freeOnly = { ok: false, status: STATUS.BLOCKED_BILLING_UNVERIFIED, reasons: [message] };
    }
  }

  if (!freeOnly.ok) {
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status: freeOnly.status,
        reason: freeOnly.reasons.join(" "),
        decision,
        launchesToday,
        unknownMarkers,
        quota: quotaEvidence,
        freeOnly,
      }),
    );
    outputs.set("status", freeOnly.status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    logger.info?.(`supervisor: blocked by free-only gate — ${freeOnly.status}: ${freeOnly.reasons.join(" ")}`);
    return { code: 0, launched: false, status: freeOnly.status, mode, reason: "free-only-blocked", decision, freeOnly };
  }

  const payload = buildStartPayload({
    prompt,
    llmModel: freeOnly.dispatch.llmModel,
    agentProfileId: freeOnly.dispatch.agentProfileId,
  });

  const attemptDate = now().toISOString().slice(0, 10);
  const attemptRunId = env.GITHUB_RUN_ID ?? "0";
  const recordedUnknownName =
    typeof launchLedger.unknownMarkerName === "function"
      ? launchLedger.unknownMarkerName()
      : unknownMarkerName({ date: attemptDate, runId: attemptRunId });
  // Write and expose the sentinel before the POST. If the job is cancelled
  // mid-request, the always() upload step can still persist the marker; the
  // definitive-outcome paths below clear it again.
  writeUnknownMarker(recordedUnknownName, { phase: "pre-post" });
  outputs.set("unknown_marker_name", recordedUnknownName);

  let started;
  try {
    started = normalizeStartResult(await openHands.startConversation(payload));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    started = { ok: false, started: false, uncertain: true, error: message };
  }

  if (started.uncertain) {
    let recordedMarkerName;
    if (started.started) {
      recordedMarkerName = launchLedger.markerName();
      writeMarker(recordedMarkerName, started);
      outputs.set("marker_name", recordedMarkerName);
    }
    writeUnknownMarker(recordedUnknownName, started);
    const status = STATUS.BLOCKED_UNKNOWN_OUTCOME;
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status,
        reason: started.error ?? "start outcome is unknown",
        decision,
        launchesToday,
        unknownMarkers,
        quota: quotaEvidence,
        freeOnly,
        started,
        markerName: recordedMarkerName,
        unknownMarkerName: recordedUnknownName,
      }),
    );
    outputs.set("status", status);
    outputs.set("launched", started.started ? "true" : "false");
    outputs.set("unknown_outcome", "true");
    outputs.set("unknown_marker_name", recordedUnknownName);
    if (started.url) outputs.set("conversation_url", started.url);
    logger.error?.(`supervisor: start outcome unknown; recorded ${recordedUnknownName}; no retry`);
    return {
      code: 1,
      launched: Boolean(started.started),
      status,
      mode,
      reason: "start-status-unknown",
      decision,
      started,
      markerName: recordedMarkerName,
      unknownMarkerName: recordedUnknownName,
    };
  }

  if (!started.started) {
    const status = STATUS.BLOCKED_START_REJECTED;
    summary.append(
      renderSummary({
        mode,
        dryRun,
        gates,
        status,
        reason: started.error ?? `OpenHands rejected the start task (status: ${started.status ?? "unknown"})`,
        decision,
        launchesToday,
        unknownMarkers,
        quota: quotaEvidence,
        freeOnly,
        started,
      }),
    );
    clearUnknownMarker();
    outputs.set("status", status);
    outputs.set("launched", "false");
    outputs.set("unknown_outcome", "false");
    outputs.set("unknown_marker_name", "");
    logger.error?.("supervisor: OpenHands rejected the start task; no task is running");
    return { code: 1, launched: false, status, mode, reason: "start-rejected", decision, started };
  }

  const markerName = launchLedger.markerName();
  writeMarker(markerName, started);
  clearUnknownMarker();
  const status = STATUS.LAUNCHED;
  outputs.set("status", status);
  outputs.set("launched", "true");
  outputs.set("unknown_outcome", "false");
  outputs.set("unknown_marker_name", "");
  outputs.set("marker_name", markerName);
  outputs.set("conversation_url", started.url);
  summary.append(
    renderSummary({
      mode,
      dryRun,
      gates,
      status,
      reason: "launched",
      decision,
      launchesToday,
      unknownMarkers,
      quota: quotaEvidence,
      freeOnly,
      started,
      markerName,
    }),
  );
  logger.info?.(`supervisor: launched ${started.url} (marker ${markerName})`);
  return { code: 0, launched: true, status, mode, reason: "launched", decision, started, markerName };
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
