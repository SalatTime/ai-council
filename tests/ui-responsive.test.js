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

test("published site reads only its static status snapshot and never dispatches models", () => {
  assert.match(js, /fetch\\("\\/site-status\\.json"/);
  assert.doesNotMatch(js, /fetch\\(["'`].*\\/v1\\//);
  assert.doesNotMatch(js, /fetch\\(["'`].*\\/api\\//);
  assert.doesNotMatch(js, /\\bXMLHttpRequest\\b/);
  assert.doesNotMatch(js, /\\bWebSocket\\b/);
  assert.match(js, /health\\?\\.apiReady === true/);
  assert.match(html, /id="service-live-status"/);
  assert.match(html, /id="service-live-detail"/);
  assert.match(html, /لا يتم إرسال أي طلب/);
  assert.match(html, /جميعهم في حالة حجر احترازي/);
});

test("draft storage is explicitly local and does not send a request", () => {
  assert.match(js, /localStorage\.setItem\(draftStorageKey/);
  assert.match(html, /المسودة لا تغادر متصفحك/);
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
test("cinematic deliberation stages never claim live search or model execution", () => {
  assert.match(html, /class="cinematic-runway"/);
  assert.match(html, /مصادر البحث غير مفعلة/);
  assert.match(html, /المحركات غير متصلة/);
});
test("ambient motion respects reduced-motion preferences", () => {
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)[\s\S]*?\.orbit-core/);
  assert.match(css, /@keyframes core-breathe/);
});
