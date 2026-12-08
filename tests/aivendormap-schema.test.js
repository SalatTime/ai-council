import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../supabase/migrations/202612080001_aivendormap_initial_schema.sql", import.meta.url), "utf8");

test("all tenant tables have RLS enabled", () => {
  for (const table of ["workspaces","workspace_members","ai_tools","tool_requests","policies","audit_events","request_links"]) {
    assert.match(sql, new RegExp("alter table public\\."+table+" enable row level security", "i"));
  }
});

test("no anonymous table reads or writes are granted", () => {
  assert.match(sql, /revoke all on public\.workspaces[\s\S]*?from anon/i);
  assert.doesNotMatch(sql, /to anon (using|with check)/i);
});

test("audit events have select-only authenticated grant and no update/delete policy", () => {
  assert.match(sql, /grant select on public\.audit_events to authenticated/i);
  assert.doesNotMatch(sql, /create policy[^;]*audit_events[^;]*for (update|delete|all)/i);
});

test("public request links store hashes and have no anonymous policy", () => {
  assert.match(sql, /token_hash text not null unique check \(length\(token_hash\) = 64\)/i);
  assert.match(sql, /intentionally not exposed by this migration/i);
});

test("tenant membership checks use SECURITY DEFINER and a locked search path", () => {
  assert.match(sql, /function app_private\.is_workspace_member[\s\S]*?security definer[\s\S]*?set search_path = ''/i);
  assert.match(sql, /function app_private\.has_workspace_role[\s\S]*?security definer[\s\S]*?set search_path = ''/i);
});
