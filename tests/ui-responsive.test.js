import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../web/styles.css", import.meta.url), "utf8");
const js = await readFile(new URL("../web/app.js", import.meta.url), "utf8");

const requiredScreens = ["home", "council", "engines", "quota", "activity", "settings"];

test("interface declares Arabic right-to-left layout and mobile viewport", () => {
  assert.match(html, /<html lang="ar" dir="rtl"/);
  assert.match(html, /name="viewport"[^>]*width=device-width/);
  assert.match(html, /name="theme-color"/);
});

test("all six product screens have both a view and a navigation entry", () => {
  for (const screen of requiredScreens) {
    assert.match(html, new RegExp('data-screen-view="' + screen + '"'));
    assert.match(html, new RegExp('data-screen="' + screen + '"'));
  }
});

test("small phones, phones, tablets and desktop widths have explicit breakpoints", () => {
  for (const width of [1180, 900, 680, 390, 340]) {
    assert.ok(css.includes("@media (max-width: " + width + "px)"), "Missing responsive breakpoint at " + width + "px");
  }
  assert.match(css, /@media \(min-width: 1600px\)/);
  assert.match(css, /min-width: 320px/);
});

test("mobile layout provides a bottom navigation and a compact more menu", () => {
  assert.match(html, /class="mobile-bottom-nav"/);
  assert.match(html, /id="mobile-more-menu"/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.mobile-bottom-nav/);
});

test("layout supports reduced motion and keyboard-visible focus", () => {
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /:focus-visible/);
  assert.match(html, /class="skip-link"/);
});

test("local preview never performs provider or backend network calls", () => {
  assert.doesNotMatch(js, /\bfetch\s*\(/);
  assert.doesNotMatch(js, /\bXMLHttpRequest\b/);
  assert.doesNotMatch(js, /\bWebSocket\b/);
  assert.match(html, /لن تُرسل رسائلك إلى أي مزود/);
  assert.match(html, /جميعهم في حالة حجر احترازي/);
});

test("draft storage is explicitly local and does not send a request", () => {
  assert.match(js, /localStorage\.setItem\(draftStorageKey/);
  assert.match(html, /حفظ محليًا/);
  assert.match(html, /public-data-confirm/);
  assert.match(html, /save-draft/);
});

test("all screen navigation controls are backed by an implemented screen name", () => {
  assert.match(js, /const pageTitles = \{/);
  for (const screen of requiredScreens) assert.match(js, new RegExp(screen + ":"));
});


test("cinematic command deck defaults to dark mode and communicates real connection state", () => {
  assert.match(html, /data-theme="dark"/);
  assert.match(css, /html\[data-theme="dark"\]\s*\{[\s\S]*?--bg: #080b16/);
  assert.match(html, /class="cinematic-stage"/);
  assert.match(html, /لا محركات متصلة حاليًا/);
  assert.match(html, /لن نعرض نشاطًا وهميًا/);
});
test("cinematic runway maps only the four real server-side stages", () => {
  assert.match(html, /class="cinematic-runway"/);
  for (const stage of ["analysis", "critique", "alternative", "answer"]) {
    assert.match(html, new RegExp('data-council-stage="' + stage + '"'));
  }
  assert.match(html, /هذا المسار لا ينفذ بحثًا على الويب/);
  assert.match(html, /ولا تتحرك أي مرحلة إلا عند وصول حدثها الحقيقي من الخادم/);
});

test("Council requests remain disabled until OIDC, staging, and public-data confirmation exist", () => {
  assert.match(html, /id="start-council" disabled/);
  assert.match(html, /id="public-data-confirm"/);
  assert.match(js, /window\.AICouncilStream\.isAvailable\(\)/);
  assert.match(js, /confirmedPublic: true/);
  assert.match(js, /window\.AICouncilStream\.run/);
  assert.match(js, /dataClassification|PUBLIC_CONFIRMATION_REQUIRED/);
  assert.match(js, /onEvent: handleCouncilEvent/);
});
test("live session telemetry uses measured time and server-confirmed stage events only", () => {
  assert.match(html, /class="council-telemetry-strip"/);
  assert.match(html, /id="council-elapsed"/);
  assert.match(html, /id="council-completed-count"/);
  assert.match(html, /id="council-last-event"/);
  assert.match(js, /window\.setInterval\(updateCouncilMetrics, 1000\)/);
  assert.match(js, /startCouncilMetrics\(\)/);
  assert.match(js, /councilCompletedStages\.add\(data\.id\)/);
  assert.match(js, /stopCouncilMetrics\("اكتملت المداولة"\)/);
  assert.match(css, /\.council-telemetry-strip/);
  assert.match(css, /font-variant-numeric:tabular-nums/);
});

test("the home cinematic orb reflects only real SSE lifecycle events", () => {
  assert.match(html, /id="home-stage-live-label"/);
  assert.match(js, /setOrbCouncilState\("LIVE"/);
  assert.match(js, /setOrbCouncilState\("COMPLETE"/);
  assert.match(js, /setOrbCouncilState\("HALTED"/);
  assert.match(js, /setOrbStageStatus\(data\.id, "active"\)/);
  assert.match(js, /setOrbStageStatus\(data\.id, "complete"\)/);
  assert.match(js, /setOrbStageStatus\(stageId, "failed"\)/);
  assert.match(css, /\.orbit-node\.is-active/);
  assert.match(css, /\.orbit-node\.is-complete/);
  assert.match(css, /\.orbit-node\.is-failed/);
});
test("Auth0 Native login controls are present and disabled until configured", () => {
  assert.match(html, /id="auth-status-value"/);
  assert.match(html, /id="auth-login" disabled/);
  assert.match(html, /id="auth-logout" disabled/);
  assert.match(html, /Auth0 Native \/ PKCE/);
  assert.match(js, /refreshAuthStatus\(\)/);
  assert.match(js, /auth\.login\(\)/);
  assert.match(js, /auth\.logout\(\)/);
  assert.match(js, /رمز الدخول محفوظ مشفرًا على الجهاز/);
  assert.match(js, /AICouncilStream\.isAvailable\(\)/);
});

test("ambient motion respects reduced-motion preferences", () => {
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)[\s\S]*?\.orbit-core/);
  assert.match(css, /@keyframes core-breathe/);
});
