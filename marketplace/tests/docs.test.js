import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";

const docs = [
  "README.md",
  "README_AR.md",
  "ARCHITECTURE.md",
  "SECURITY.md",
  "SECURITY_AR.md",
  "DEPLOYMENT.md",
  "DEPLOYMENT_AR.md",
  "FREE_TIER_QUOTAS.md",
  "FREE_TIER_QUOTAS_AR.md",
  "PAYMENTS_BLOCKER.md",
  "PAYMENTS_BLOCKER_AR.md",
  "TESTING.md",
  "APPWRITE_SCHEMA.md",
  "NEON_STAGING.md",
  "NEON_STAGING_AR.md",
];

const contents = new Map();
for (const doc of docs) {
  contents.set(doc, await readFile(new URL(doc, new URL("../../docs/matchbrief/", import.meta.url)), "utf8"));
}

test("all English and Arabic documentation files exist", async () => {
  for (const doc of docs) await access(new URL(doc, new URL("../../docs/matchbrief/", import.meta.url)));
  const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
  assert.match(readme, /MatchBrief/);
  assert.match(readme, /Brief once/);
});

test("Arabic documents contain Arabic prose", () => {
  for (const doc of docs.filter((name) => name.endsWith("_AR.md"))) {
    const text = contents.get(doc);
    assert.match(text, /[\u0600-\u06FF]/, doc);
    assert.match(text, /MatchBrief/, doc);
  }
});

test("documentation describes the privacy boundary and fail-closed design", () => {
  const architecture = contents.get("ARCHITECTURE.md");
  assert.match(architecture, /contactUnlocked: false/);
  assert.match(architecture, /mb_request_contacts/);
  assert.match(architecture, /Fail-closed/i);
  const security = contents.get("SECURITY.md");
  assert.match(security, /A provider never receives buyer contact details/i);
  assert.match(security, /no client read or write permission/i);
});

test("security documentation separates the demo, the staging backend and the unshipped build", () => {
  const security = contents.get("SECURITY.md");
  assert.match(security, /static site/i);
  assert.match(security, /\b52a44d1\b/);
  assert.match(security, /matchbrief-staging/);
  assert.match(security, /Not deployed/i);
  assert.match(security, /sandbox device/i);
  assert.match(security, /single\s+SHA-256 digest/i);
  assert.match(security, /provider-managed/i);
  assert.match(security, /scrypt/);
  assert.match(security, /search_path = matchbrief, pg_temp/);
  assert.match(security, /\*\*NOT YET VERIFIED\*\*/);
  assert.match(security, /SameSite/);
  assert.match(security, /UptimeRobot/);
  assert.match(security, /two separate layers/i);
  assert.match(security, /pSingleVal/);
  assert.match(security, /pListVal/);
  assert.match(security, /%22/);
  assert.match(security, /Deliberately unsupported/);
  assert.match(security, /set-auth-jwt/);
  assert.match(security, /Access-Control-Expose-Headers/);
  assert.match(security, /third-party/i);
  assert.match(security, /credentials: "omit"/);
  assert.doesNotMatch(security, /Appwrite Auth is the reference authentication provider/i);
  assert.doesNotMatch(security, /independently audited/i);

  const arabic = contents.get("SECURITY_AR.md");
  assert.match(arabic, /SHA-256/);
  assert.match(arabic, /غير مُتحقق بعد/);
  assert.match(arabic, /طبقتان منفصلتان/);
  assert.match(arabic, /pListVal/);
  assert.match(arabic, /set-auth-jwt/);
  assert.match(arabic, /Access-Control-Expose-Headers/);
  assert.match(arabic, /UptimeRobot/);
  assert.match(arabic, /matchbrief-staging/);
});

test("deployment notes state that nothing was deployed or purchased", () => {
  const deployment = contents.get("DEPLOYMENT.md");
  assert.match(deployment, /Status: Neon staging prepared, not launched/i);
  assert.match(deployment, /no domain was purchased/i);
  assert.match(deployment, /no paid hosting/i);
  assert.match(deployment, /Do not add MatchBrief collections to it/i);
  assert.match(deployment, /rollback/i);
  const arabic = contents.get("DEPLOYMENT_AR.md");
  assert.match(arabic, /لم يتم النشر/);
});

test("Neon runbook documents the exact trusted origin and server-only secrets", () => {
  const neon = contents.get("NEON_STAGING.md");
  assert.match(neon, /https:\/\/matchbrief-pilot\.onrender\.com/);
  assert.match(neon, /https:\/\/aivendormap-preview\.onrender\.com/);
  assert.match(neon, /Do not use a wildcard/i);
  assert.match(neon, /DATABASE_URL/);
  assert.match(neon, /server-only/i);
  assert.match(neon, /does \*\*not\*\* change the remote Neon configuration/i);
  assert.match(neon, /## Client integration: startup validation and status banner/);
  assert.match(neon, /misconfigured/);
  assert.match(neon, /never fall back to demo data/i);
  assert.match(neon, /## Manual staging verification/);
  assert.match(neon, /is a \*\*static site\*\*|\*\*static site\*\*/);
  assert.match(neon, /Do \*\*not\*\* add UptimeRobot/i);
  assert.match(neon, /33,267,712 bytes/);
  assert.match(neon, /819,514 bytes/);
  assert.match(neon, /Do \*\*not\*\*\s+state a remaining monthly quota/i);
  assert.match(neon, /NOT YET VERIFIED/);
});

test("free-tier notes require verification and forbid paid fallback", () => {
  const quotas = contents.get("FREE_TIER_QUOTAS.md");
  assert.match(quotas, /Verify these values in the Neon console/i);
  assert.match(quotas, /No paid upgrade/i);
  assert.match(quotas, /Do not fill this table with guesses/i);
  const arabic = contents.get("FREE_TIER_QUOTAS_AR.md");
  assert.match(arabic, /لا بديل مدفوع/);
});

test("payments documentation keeps billing disabled and refuses invented payout support", () => {
  const payments = contents.get("PAYMENTS_BLOCKER.md");
  assert.match(payments, /PAYMENT_ENABLED` is `false/);
  assert.match(payments, /No payment provider is connected/i);
  assert.match(payments, /Do not claim payout support/i);
  assert.match(payments, /billing stays disabled/i);
  const arabic = contents.get("PAYMENTS_BLOCKER_AR.md");
  assert.match(arabic, /تبقى الفوترة معطلة/);
});

test("schema documentation keeps MatchBrief separate from council-core", () => {
  const schema = contents.get("APPWRITE_SCHEMA.md");
  assert.match(schema, /Database ID: `matchbrief`/);
  assert.match(schema, /Never apply this schema to the AI Council database or `council-core`/);
  assert.match(schema, /no client create\/update\/delete/i);
});

test("documentation contains no secret-shaped values", () => {
  const patterns = [/sk-[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, /ghp_[A-Za-z0-9]{20,}/];
  for (const [doc, text] of contents) {
    for (const pattern of patterns) assert.doesNotMatch(text, pattern, doc);
  }
});

test("documentation does not claim a production launch or guaranteed results", () => {
  for (const [doc, text] of contents) {
    assert.doesNotMatch(text, /we have deployed to production/i, doc);
    assert.doesNotMatch(text, /guaranteed (sales|results|outcomes)/i, doc);
  }
});
