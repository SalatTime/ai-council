import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const pages = [
  "index.html",
  "buyer-request.html",
  "providers.html",
  "provider.html",
  "provider-onboarding.html",
  "sign-in.html",
  "sign-up.html",
  "forgot-password.html",
  "reset-password.html",
  "buyer-dashboard.html",
  "provider-dashboard.html",
  "pricing.html",
  "faq.html",
  "terms.html",
  "privacy.html",
  "security.html",
  "contact.html",
  "admin.html",
  "404.html",
];

const contents = new Map();
for (const page of pages) contents.set(page, await readFile(new URL(page, root), "utf8"));
const css = await readFile(new URL("assets/styles.css", root), "utf8");

test("all product pages exist with English LTR document metadata", () => {
  for (const page of pages) {
    const html = contents.get(page);
    assert.match(html, /<!doctype html>/i, page);
    assert.match(html, /<html lang="en" dir="ltr">/, page);
    assert.match(html, /<meta charset="utf-8">/, page);
    assert.match(html, /name="viewport"[^>]*width=device-width/, page);
    assert.match(html, /name="theme-color"/, page);
    assert.match(html, /<title>[^<]+<\/title>/, page);
    assert.match(html, /name="description"/, page);
    assert.match(html, /rel="canonical"/, page);
    assert.match(html, /rel="icon"/, page);
    assert.match(html, /href="assets\/styles.css"/, page);
  }
});

test("page titles are unique", () => {
  const titles = pages.map((page) => contents.get(page).match(/<title>([^<]+)<\/title>/)[1]);
  assert.equal(new Set(titles).size, titles.length);
});

test("marketing pages include Open Graph and Twitter metadata", () => {
  for (const page of ["index.html", "buyer-request.html", "providers.html", "provider-onboarding.html", "pricing.html", "faq.html", "contact.html"]) {
    const html = contents.get(page);
    assert.match(html, /property="og:title"/, page);
    assert.match(html, /property="og:description"/, page);
    assert.match(html, /property="og:url"/, page);
    assert.match(html, /property="og:image"/, page);
    assert.match(html, /name="twitter:card"/, page);
  }
});

test("landing and FAQ include structured data", () => {
  assert.match(contents.get("index.html"), /application\/ld\+json/);
  assert.match(contents.get("index.html"), /"@type": "Organization"/);
  assert.match(contents.get("faq.html"), /"@type": "FAQPage"/);
  assert.match(contents.get("faq.html"), /"@type": "Question"/);
});

test("every page has skip link, main landmark, shared header and footer mounts", () => {
  for (const page of pages) {
    const html = contents.get(page);
    assert.match(html, /class="skip-link" href="#main"/, page);
    assert.match(html, /<main id="main"/, page);
    assert.match(html, /id="site-header"/, page);
    assert.match(html, /id="site-footer"/, page);
    assert.match(html, /type="module" src="js\/page-[^"]+\.js"/, page);
  }
});

test("no external scripts, fonts, trackers or inline event handlers", () => {
  for (const page of pages) {
    const html = contents.get(page);
    assert.doesNotMatch(html, /<script[^>]+src="https?:/i, page);
    assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"[^>]+href="https?:/i, page);
    assert.doesNotMatch(html, /\son[a-z]+="/i, page);
    assert.doesNotMatch(html, /google-analytics|googletagmanager|facebook\.net|hotjar/i, page);
  }
});

test("responsive breakpoints cover 320, 360, 768, 1024 and 1440 widths", () => {
  for (const width of [1024, 900, 768, 480, 360]) {
    assert.ok(css.includes(`@media (max-width: ${width}px)`), `missing max-width ${width}`);
  }
  assert.match(css, /@media \(min-width: 1440px\)/);
  assert.match(css, /min-width: 320px/);
  assert.match(css, /\.wizard-progress \.progress-track \{ grid-column: 1 \/ -1; \}/);
});

test("accessibility styles and semantics are present", async () => {
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\.skip-link/);
  const combined = pages.map((page) => contents.get(page)).join("\n");
  assert.match(combined, /aria-live=/);
  assert.match(combined, /aria-current="step"/);
  assert.match(combined, /role="tab"/);
  assert.match(combined, /aria-selected="false"/);
  const layout = await readFile(new URL("js/layout.js", root), "utf8");
  assert.match(layout, /aria-modal/);
  assert.match(layout, /role: "dialog"/);
  assert.match(combined, /class="honeypot"/);
});

test("buyer wizard covers the required steps and explicit consent", () => {
  const html = contents.get("buyer-request.html");
  for (const step of [1, 2, 3, 4, 5]) assert.match(html, new RegExp(`data-step-target="${step}"`));
  assert.match(html, /consentContactShare/);
  assert.match(html, /consentPrivacy/);
  assert.match(html, /consentTerms/);
  assert.match(html, /only after I approve that intro/i);
  assert.match(html, /Contact details are still private/i);
  assert.match(html, /Do not include passwords, API keys, customer files or confidential documents/i);
});

test("buyer request refreshes the shared header after demo sign-in", async () => {
  const js = await readFile(new URL("js/page-buyer-request.js", root), "utf8");
  assert.match(js, /refreshSessionUI\(session\)/);
});

test("provider onboarding covers profile, capabilities, commercial fit, coverage and contact", () => {
  const html = contents.get("provider-onboarding.html");
  for (const step of [1, 2, 3, 4, 5]) assert.match(html, new RegExp(`data-provider-step-target="${step}"`));
  assert.match(html, /category-options/);
  assert.match(html, /capability-options/);
  assert.match(html, /budget-options/);
  assert.match(html, /coverage-options/);
  assert.match(html, /consentVerification/);
  assert.match(html, /Billing is disabled|billing is disabled/i);
});

test("dashboards expose privacy controls and never publish contact details", async () => {
  const buyer = contents.get("buyer-dashboard.html");
  assert.match(buyer, /Approve contact sharing|approve/i);
  assert.match(buyer, /Delete marketplace data/);
  assert.match(buyer, /support messages/);
  assert.match(buyer, /Export JSON/);
  assert.match(buyer, /Print \/ save as PDF/);
  const provider = contents.get("provider-dashboard.html");
  const providerJs = await readFile(new URL("js/page-provider-dashboard.js", root), "utf8");
  assert.match(providerJs, /Buyer contact is locked/);
  assert.match(provider, /Billing is disabled/);
  assert.match(provider, /No card is requested/);
  assert.match(provider, /Delete marketplace data/);
  assert.match(provider, /support messages/);
});

test("admin foundations are role-gated and exclude contact data", () => {
  const html = contents.get("admin.html");
  assert.match(html, /Admin access required/);
  assert.match(html, /protected moderation function/);
  assert.match(html, /Contact details are intentionally excluded/);
  assert.match(html, /Provider verification/);
  assert.match(html, /Abuse reports/);
  assert.match(html, /Support inbox/);
  assert.match(html, /Only admins can read this inbox|Access is restricted to the database-owned admin role/);
  assert.match(html, /Audit log/);
});

test("legal, privacy and security pages include explicit disclaimers", () => {
  const terms = contents.get("terms.html");
  assert.match(terms, /not legal advice/i);
  assert.match(terms, /party to any contract/i);
  assert.match(terms, /Billing is disabled/i);
  const privacy = contents.get("privacy.html");
  assert.match(privacy, /Contact sharing/i);
  assert.match(privacy, /retention/i);
  assert.match(privacy, /rights/i);
  assert.match(privacy, /Neon Managed Better Auth/);
  assert.match(privacy, /Neon Postgres/);
  assert.match(privacy, /Render Static Site/);
  const security = contents.get("security.html");
  assert.match(security, /No certification claim/i);
  assert.match(security, /fails closed/i);
  assert.match(security, /No AI model provider receives the brief/i);
});

test("product pages do not reference old AI Council, poultry or local inference positioning", () => {
  const combined = pages.map((page) => contents.get(page)).join("\n").toLowerCase();
  for (const forbidden of ["ai council", "council-core", "poultry", "agriculture", "livestock", "breeding", "ollama", "localhost", "127.0.0.1", "device inference"]) {
    assert.equal(combined.includes(forbidden), false, `found forbidden term: ${forbidden}`);
  }
});

test("SEO support files exist and point at the Render preview URL", async () => {
  const robots = await readFile(new URL("robots.txt", root), "utf8");
  const sitemap = await readFile(new URL("sitemap.xml", root), "utf8");
  const manifest = JSON.parse(await readFile(new URL("manifest.webmanifest", root), "utf8"));
  assert.match(robots, /Sitemap: https:\/\/matchbrief-pilot\.onrender\.com\/sitemap\.xml/);
  assert.match(sitemap, /<urlset/);
  assert.match(sitemap, /buyer-request\.html/);
  assert.match(sitemap, /https:\/\/matchbrief-pilot\.onrender\.com\//);
  assert.equal(manifest.name, "MatchBrief");
  assert.equal(manifest.theme_color, "#0b1220");
});

test("the page scripts are all present", async () => {
  const files = await readdir(new URL("js/", root));
  for (const script of files.filter((file) => file.startsWith("page-") && file.endsWith(".js"))) {
    assert.ok(script.length > 5);
  }
  for (const required of ["page-home.js", "page-buyer-request.js", "page-providers.js", "page-provider.js", "page-provider-onboarding.js", "page-sign-in.js", "page-sign-up.js", "page-buyer-dashboard.js", "page-provider-dashboard.js", "page-admin.js", "page-pricing.js", "page-contact.js", "page-static.js"]) {
    assert.ok(files.includes(required), `missing ${required}`);
  }
});
