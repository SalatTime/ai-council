import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../functions/matchbrief-api/src/main.js", import.meta.url), "utf8");

test("protected function implements the expected actions", () => {
  for (const action of ["create_buyer_request", "express_interest", "approve_intro", "decline_intro", "admin_set_provider_status", "admin_resolve_abuse", "get_admin_data"]) {
    assert.match(source, new RegExp(`"${action}"`), action);
  }
});

test("sensitive actions are switched off unless the server environment explicitly enables them", () => {
  assert.match(source, /MATCHBRIEF_MATCH_ENABLED === "true"/);
  assert.match(source, /MATCHBRIEF_CONTACT_UNLOCK_ENABLED === "true"/);
  assert.match(source, /MATCHBRIEF_ADMIN_ENABLED === "true"/);
  assert.match(source, /MATCHING_DISABLED/);
  assert.match(source, /CONTACT_UNLOCK_DISABLED/);
  assert.match(source, /ADMIN_DISABLED/);
});

test("contact unlock is buyer-owned and writes a consent record", () => {
  assert.match(source, /intro\.buyerUserId !== userIdValue/);
  assert.match(source, /intro\.status !== "requested"/);
  assert.match(source, /contact\.consentVersion/);
  assert.match(source, /intro\.providerUserId/);
  assert.match(source, /permissionsFor\(\[userIdValue, intro\.providerUserId\]\)/);
});

test("provider opportunities never include contact fields", () => {
  const opportunityBlock = source.slice(source.indexOf("providerOpportunities, ID.unique()"), source.indexOf("await databases.updateDocument(DATABASE_ID, COLLECTIONS.memberships"));
  assert.doesNotMatch(opportunityBlock, /contactEmail|contactPhone|contactName/);
  assert.match(opportunityBlock, /briefJson/);
});

test("moderation actions require a server-side admin label and explicit enablement", () => {
  assert.match(source, /isAdmin\(users, userIdValue\)/);
  assert.match(source, /user\.labels\.includes\("admin"\)/);
  assert.match(source, /admin\.provider_status/);
  assert.match(source, /admin\.abuse_status/);
});

test("rate limits and audit events are written server-side", () => {
  assert.match(source, /checkRateLimit/);
  assert.match(source, /mb_rate_limits|COLLECTIONS\.rateLimits/);
  assert.match(source, /COLLECTIONS\.auditLog/);
  assert.match(source, /buyer_request\.created/);
  assert.match(source, /intro\.requested/);
  assert.match(source, /intro\.approved/);
});

test("function never uses a public read permission for private records", () => {
  assert.doesNotMatch(source, /Role\.any\(\)/);
  assert.doesNotMatch(source, /Permission\.write/);
});
