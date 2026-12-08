import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { sanitizePublicRequest } from "../supabase/functions/public-request/validate.js";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const migration = await read("supabase/migrations/202612080002_aivendormap_backend_hardening.sql");
const edge = await read("supabase/functions/public-request/index.ts");
const validator = await read("supabase/functions/public-request/validate.js");
const adapter = await read("src/aivendormap-supabase-adapter.js");
const rlsTest = await read("supabase/tests/rls_isolation_test.sql");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\/[^\n]*/g, " ");
}

test("every tenant table has an explicit RLS policy in the hardening migration", () => {
  for (const table of ["tool_requests", "ai_tools", "workspace_members", "audit_events", "request_links"]) {
    assert.match(migration, new RegExp(`on public\\.${table}`, "i"), `missing policy for ${table}`);
  }
  assert.match(migration, /requests_select_own on public\.tool_requests/i);
  assert.match(migration, /requests_select_reviewer on public\.tool_requests/i);
  assert.match(migration, /ai_tools_select_active_member on public\.ai_tools/i);
  assert.match(migration, /audit_select_reviewer on public\.audit_events/i);
  assert.match(migration, /members_select_self on public\.workspace_members/i);
});

test("anonymous users receive no table grants", () => {
  assert.match(migration, /revoke all on all tables in schema public from anon/i);
  assert.match(migration, /revoke all on public\.workspaces[\s\S]*?from anon/i);
  assert.doesNotMatch(migration, /grant\s+(select|insert|update|delete)[^;]*\bto\s+anon/i);
  assert.doesNotMatch(migration, /to\s+anon\s*(using|with check)/i);
});

test("public link RPC is SECURITY DEFINER with a locked search path and constant-time token check", () => {
  const block = migration.slice(migration.indexOf("function public.submit_public_request"));
  assert.match(block, /security definer/i);
  assert.match(block, /set search_path = ''/i);
  assert.match(block, /app_private\.constant_time_equal\(l\.token_hash, v_hash\)/i);
  assert.match(block, /app_private\.sha256_hex\(p_token\)/i);
  assert.match(block, /for update/i);
  assert.match(block, /LINK_REVOKED/);
  assert.match(block, /LINK_EXPIRED/);
  assert.match(block, /LINK_EXHAUSTED/);
  assert.match(block, /LINK_RATE_LIMITED/);
  assert.match(block, /rate_limit_window_seconds/);
  assert.match(block, /insert into public\.tool_requests/i);
  assert.match(block, /set_config\('aivendormap\.public_request', 'on', true\)/i);
  assert.match(migration, /PUBLIC_REQUEST_MUST_NOT_HAVE_USER/);
  assert.doesNotMatch(block, /from public\.workspaces/i);
  assert.doesNotMatch(block, /from public\.policies/i);
  assert.doesNotMatch(block, /from public\.audit_events/i);
});

test("request links store only a hash and never log token material", () => {
  assert.match(migration, /token_hash/i);
  assert.match(migration, /request_links_token_hash_format[\s\S]*?\^\[0-9a-f\]\{64\}\$/i);
  assert.match(migration, /v_hash := app_private\.sha256_hex\(v_token\)/i);
  assert.match(migration, /values \([\s\S]*?p_workspace_id, v_hash, left\(v_hash, 8\)/i);
  const linkAudit = migration.slice(migration.indexOf("function app_private.record_link_audit"));
  const linkAuditBody = stripComments(linkAudit.slice(0, linkAudit.indexOf("$$;")));
  assert.doesNotMatch(linkAuditBody, /token_hash|token_prefix|v_token/i);
});

test("decision and revocation RPCs enforce reviewer roles and explicit reasons", () => {
  for (const name of ["decide_request", "revoke_approval", "create_request_link", "revoke_request_link"]) {
    assert.match(migration, new RegExp(`function public\\.${name}`, "i"));
  }
  const decide = migration.slice(migration.indexOf("function public.decide_request"));
  assert.match(decide, /REVIEWER_ROLE_REQUIRED/);
  assert.match(decide, /DECISION_REASON_REQUIRED/);
  assert.match(decide, /APPROVED_DATA_CLASSES_REQUIRED/);
  assert.match(decide, /APPROVED_DATA_CLASSES_NOT_SUBSET/);
  assert.match(decide, /CONDITIONS_REQUIRED/);
  assert.match(decide, /approved_by, approved_at, review_at/i);

  const revoke = migration.slice(migration.indexOf("function public.revoke_approval"));
  assert.match(revoke, /REVIEWER_ROLE_REQUIRED/);
  assert.match(revoke, /NOT_APPROVED/);
  assert.match(revoke, /set status = 'revoked'/i);
});

test("role escalation and tenant-integrity triggers are installed", () => {
  for (const trigger of [
    "member_escalation",
    "member_audit",
    "request_integrity",
    "tool_integrity",
    "tool_audit",
    "link_audit",
    "workspace_integrity",
  ]) {
    assert.match(migration, new RegExp(`create trigger ${trigger}`, "i"));
  }
  assert.match(migration, /ONLY_OWNER_CAN_GRANT_OWNER/);
  assert.match(migration, /LAST_OWNER_CANNOT_BE_REMOVED/);
  assert.match(migration, /TOOL_REQUEST_WORKSPACE_MISMATCH/);
  assert.match(migration, /REQUEST_WORKSPACE_IMMUTABLE/);
});

test("owner identity cannot be changed through API grants", () => {
  assert.match(migration, /revoke update on public\.workspaces from authenticated/i);
  assert.match(migration, /grant update \(name, default_review_days\) on public\.workspaces to authenticated/i);
  assert.match(migration, /revoke insert, update, delete on public\.request_links from authenticated/i);
});

test("stored link hashes are not readable through authenticated column grants", () => {
  assert.match(migration, /revoke select on public\.request_links from authenticated/i);
  assert.match(migration, /grant select \(id, workspace_id, token_prefix/i);
  assert.doesNotMatch(migration, /grant select \([^)]*token_hash/i);
});

test("function execution is revoked from PUBLIC and granted narrowly", () => {
  assert.match(migration, /revoke all on all functions in schema app_private from public/i);
  assert.match(migration, /grant execute on function app_private\.is_workspace_member\(uuid\) to authenticated/i);
  assert.match(migration, /grant execute on function app_private\.has_workspace_role\(uuid, text\[\]\) to authenticated/i);
  assert.match(migration, /grant execute on function public\.submit_public_request\(text, jsonb\) to anon, authenticated/i);
  assert.match(migration, /revoke all on function public\.expire_due_approvals\(\) from public/i);
  assert.match(migration, /grant execute on function public\.expire_due_approvals\(\) to service_role/i);
});

test("Edge Function uses the public anon key, forwards to the RPC, and leaks nothing", () => {
  const code = stripComments(edge);
  assert.match(code, /SUPABASE_ANON_KEY/);
  assert.doesNotMatch(code, /service[_-]?role|SERVICE_ROLE/i);
  assert.match(code, /rpc\("submit_public_request"/);
  assert.match(code, /sanitizePublicRequest/);
  assert.match(code, /MAX_BODY_BYTES/);
  assert.match(code, /Cache-Control/);
  assert.match(code, /no-store/);
  assert.doesNotMatch(code, /console\.(log|error|warn|info)/);
  assert.doesNotMatch(code, /requestId/);
  assert.doesNotMatch(code, /select\(/);
});

test("shared public validator rejects secrets and unknown shapes", () => {
  const valid = {
    toolName: "Figma AI",
    vendor: "Figma",
    website: "https://figma.com",
    intendedUse: "Generate layout variations from internal wireframes.",
    businessPurpose: "Speed up early design exploration.",
    dataClasses: ["internal"],
    integrations: ["Figma"],
    accessMode: "read",
    externalSharing: false,
    accountType: "unknown",
    vendorTerms: "unknown",
    ownerName: "",
    budgetKnown: false,
    budgetMonthly: null,
    requesterName: "Jonas Weber",
    requesterEmail: "jonas@northwind.example",
    department: "Design",
    status: "approved",
    requester_id: "should-be-stripped",
  };
  const result = sanitizePublicRequest(valid);
  assert.equal(result.ok, true);
  assert.equal(result.value.status, undefined);
  assert.equal(result.value.requester_id, undefined);
  assert.deepEqual(result.value.dataClasses, ["internal"]);

  assert.equal(sanitizePublicRequest({ ...valid, password: "x" }).error, "FORBIDDEN_FIELD");
  assert.equal(sanitizePublicRequest({ ...valid, website: "http://example.com" }).error, "INVALID_WEBSITE");
  assert.equal(sanitizePublicRequest({ ...valid, requesterEmail: "nope" }).error, "INVALID_EMAIL");
  assert.equal(sanitizePublicRequest({ ...valid, dataClasses: [] }).error, "INVALID_DATA_CLASSES");
  assert.equal(sanitizePublicRequest({ ...valid, dataClasses: ["secrets"] }).error, "INVALID_DATA_CLASSES");
  assert.equal(
    sanitizePublicRequest({ ...valid, integrations: Array.from({ length: 11 }, (_, i) => `tool-${i}`) }).error,
    "INVALID_CONNECTORS",
  );
  assert.equal(
    sanitizePublicRequest({ ...valid, budgetKnown: true, budgetMonthly: -1 }).error,
    "INVALID_BUDGET",
  );
});

test("adapter never creates a privileged client and scopes tenant queries", () => {
  const code = stripComments(adapter);
  assert.doesNotMatch(code, /service[_-]?role|SERVICE_ROLE/i);
  assert.doesNotMatch(code, /createClient\s*\(/);
  assert.match(code, /TENANT_ACCESS_DENIED/);
  assert.match(code, /\.eq\("workspace_id", workspaceId\)/);
  assert.match(code, /sanitizePublicRequest/);
  assert.match(code, /canAccessWorkspace/);
});

test("cross-tenant SQL test covers isolation, roles, audit and public-link scope", () => {
  assert.match(rlsTest, /create extension if not exists pgtap/i);
  assert.match(rlsTest, /workspace A/i);
  assert.match(rlsTest, /workspace B/i);
  assert.match(rlsTest, /cross-tenant/i);
  assert.match(rlsTest, /submit_public_request/i);
  assert.match(rlsTest, /anon/i);
  assert.match(rlsTest, /rate limit/i);
  assert.match(rlsTest, /owner/i);
  assert.match(rlsTest, /reviewer/i);
  assert.match(rlsTest, /audit_events/i);
  assert.match(rlsTest, /finish\(\)/i);
});

test("backend files contain no secret-shaped values or remote connection strings", () => {
  const files = { migration, edge, validator, adapter, rlsTest };
  const patterns = [
    /sk-[A-Za-z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /gh[pousr]_[A-Za-z0-9]{20,}/,
    /AIza[0-9A-Za-z_-]{30,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /postgres:\/\/[^\s"']+/i,
    /https:\/\/[a-z0-9]+\.supabase\.co/i,
  ];
  for (const [name, content] of Object.entries(files)) {
    for (const pattern of patterns) {
      assert.doesNotMatch(content, pattern, `secret-shaped value in ${name}`);
    }
  }
});
