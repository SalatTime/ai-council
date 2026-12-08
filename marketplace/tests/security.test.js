import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, access } from "node:fs/promises";
import { constants } from "node:fs";
import { DEFAULT_CONFIG } from "../js/config.js";
import { seed } from "./helpers.js";

const root = new URL("../", import.meta.url);

async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) files.push(...(await collect(url)));
    else files.push(url);
  }
  return files;
}

const jsFiles = (await collect(new URL("js/", root))).filter((url) => url.pathname.endsWith(".js"));
const htmlFiles = (await collect(root)).filter((url) => url.pathname.endsWith(".html") && !url.pathname.includes("/tests/"));
const sourceFiles = [...jsFiles, ...htmlFiles];

test("browser source never contains an Appwrite API key header or env key name", async () => {
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /X-Appwrite-Key/i, file.pathname);
    assert.doesNotMatch(text, /APPWRITE_API_KEY/, file.pathname);
  }
});

test("no committed secret-shaped strings", async () => {
  const patterns = [
    /sk-[A-Za-z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /ghp_[A-Za-z0-9]{20,}/,
    /xox[baprs]-[A-Za-z0-9-]{10,}/,
  ];
  for (const file of sourceFiles) {
    const text = await readFile(file, "utf8");
    for (const pattern of patterns) assert.doesNotMatch(text, pattern, `${file.pathname} matched ${pattern}`);
  }
});

test("no default or hardcoded admin credentials", async () => {
  for (const file of sourceFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /(admin|root)@[a-z0-9.-]+\.[a-z]{2,}/i, file.pathname);
    assert.doesNotMatch(text, /(password|passwd)\s*[:=]\s*["'][^"']{4,}["']/i, file.pathname);
    assert.doesNotMatch(text, /default[_-]?admin/i, file.pathname);
  }
});

test("no AI model provider calls or local inference references", async () => {
  const forbidden = [/openai\.com/i, /api\.anthropic\.com/i, /generativelanguage\.googleapis/i, /api\.groq\.com/i, /ollama/i, /huggingface\.co/i, /api\.cohere\.ai/i, /api\.mistral\.ai/i];
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    for (const pattern of forbidden) assert.doesNotMatch(text, pattern, `${file.pathname} matched ${pattern}`);
  }
});

test("no billing provider, checkout or auto-recharge calls", async () => {
  const forbidden = [/stripe/i, /paddle/i, /gumroad/i, /paypal/i, /checkout\.session/i, /auto[_-]?recharge/i, /charge\.create/i];
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    for (const pattern of forbidden) assert.doesNotMatch(text, pattern, `${file.pathname} matched ${pattern}`);
  }
});

test("no unsafe DOM injection or dynamic code execution", async () => {
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /\.innerHTML\s*=/, file.pathname);
    assert.doesNotMatch(text, /outerHTML\s*=/, file.pathname);
    assert.doesNotMatch(text, /document\.write\s*\(/, file.pathname);
    assert.doesNotMatch(text, /\beval\s*\(/, file.pathname);
    assert.doesNotMatch(text, /new\s+Function\s*\(/, file.pathname);
  }
});

test("payment and contact-unlock flags are false by default", () => {
  assert.equal(DEFAULT_CONFIG.flags.PAYMENT_ENABLED, false);
  assert.equal(DEFAULT_CONFIG.flags.CONTACT_UNLOCK_ENABLED, false);
  assert.equal(DEFAULT_CONFIG.flags.MATCH_FUNCTION_ENABLED, false);
  assert.equal(DEFAULT_CONFIG.flags.PROVIDER_DISTRIBUTION_ENABLED, false);
  assert.equal(DEFAULT_CONFIG.flags.ADMIN_FUNCTION_ENABLED, false);
});

test("seed provider data contains no private contact or owner identifiers", () => {
  for (const provider of seed.providers) {
    assert.equal(provider.contactEmail, undefined);
    assert.equal(provider.contactPhone, undefined);
    assert.equal(provider.ownerUserId, undefined);
  }
});

test(".env.example contains only blank placeholders", async () => {
  const text = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
  for (const line of text.split("\n")) {
    if (!line || line.trim().startsWith("#")) continue;
    const [key, ...valueParts] = line.split("=");
    const value = valueParts.join("=").trim();
    if (["APPWRITE_ENDPOINT", "APPWRITE_PROJECT_ID", "APPWRITE_API_KEY", "DATABASE_URL", "NEON_API_KEY", "NEON_DATA_API_URL", "MATCHBRIEF_PROVISION_ACK"].includes(key.trim())) {
      assert.equal(value, "", `${key} must be blank in the example`);
    }
  }
});

test("no .env file is present in the workspace", async () => {
  await assert.rejects(() => access(new URL("../../.env", import.meta.url), constants.F_OK));
});

test("provider seed data is explicitly labelled as demo data", async () => {
  const data = JSON.parse(await readFile(new URL("../data/providers.seed.json", import.meta.url), "utf8"));
  assert.match(data.generatedFor, /demo/i);
  assert.equal(data.version, 1);
});

test("buyer draft storage excludes contact fields", async () => {
  const text = await readFile(new URL("../js/page-buyer-request.js", import.meta.url), "utf8");
  const draftBlock = text.slice(text.indexOf("function saveDraft"), text.indexOf("function restoreDraft"));
  assert.match(draftBlock, /companyName: ""/);
  assert.doesNotMatch(draftBlock, /contactEmail/);
  assert.doesNotMatch(draftBlock, /contactPhone/);
  assert.doesNotMatch(draftBlock, /contactName/);
});

test("browser code never contains database connection secrets", async () => {
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /DATABASE_URL/, file.pathname);
    assert.doesNotMatch(text, /NEON_API_KEY/, file.pathname);
    assert.doesNotMatch(text, /PGPASSWORD/, file.pathname);
    assert.doesNotMatch(text, /postgres(ql)?:\/\//i, file.pathname);
  }
});

test("browser modules do not import bare npm packages or deprecated Neon scopes", async () => {
  for (const file of jsFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /from\s+["']@neon\//, file.pathname);
    assert.doesNotMatch(text, /from\s+["']@neondatabase\//, file.pathname);
    assert.doesNotMatch(text, /from\s+["']@electric-sql\//, file.pathname);
  }
  const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  for (const scope of ["@neondatabase/neon-js", "@neondatabase/auth"]) {
    assert.equal(Boolean(pkg.dependencies?.[scope] || pkg.devDependencies?.[scope]), false, `${scope} is deprecated`);
  }
});

test("CSP keeps scripts self-hosted and allows only Neon for API calls", async () => {
  const headers = await readFile(new URL("../_headers", import.meta.url), "utf8");
  assert.match(headers, /Content-Security-Policy:/);
  assert.match(headers, /script-src 'self'/);
  assert.match(headers, /object-src 'none'/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.match(headers, /connect-src 'self' https:\/\/\*\.neon\.tech/);
  assert.doesNotMatch(headers, /unsafe-eval/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /X-Frame-Options: DENY/);
});

test("auth pages expose email OTP verification and a visible pilot label", async () => {
  const signUp = await readFile(new URL("../sign-up.html", import.meta.url), "utf8");
  const signIn = await readFile(new URL("../sign-in.html", import.meta.url), "utf8");
  for (const page of [signUp, signIn]) {
    assert.match(page, /autocomplete="one-time-code"/);
    assert.match(page, /verify/i);
  }
  const layout = await readFile(new URL("../js/layout.js", import.meta.url), "utf8");
  assert.match(layout, /Pilot preview/);
  assert.match(layout, /payments are disabled/i);
  assert.match(layout, /Demo data/);
});

test("no placeholder support mailbox is presented as a working contact route", async () => {
  for (const file of sourceFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /support@matchbrief\.example/i, file.pathname);
    assert.doesNotMatch(text, /mailto:support@/i, file.pathname);
  }
});
