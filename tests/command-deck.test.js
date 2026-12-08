
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../web/command-deck.css", import.meta.url), "utf8");
const js = await readFile(new URL("../web/command-deck.js", import.meta.url), "utf8");
const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");

test("command deck is the initial screen and keeps secondary screens reachable", () => {
  assert.match(html, /data-screen-view="command"/);
  assert.match(html, /data-screen="engines"/);
  assert.match(html, /data-screen="quota"/);
  assert.match(html, /data-screen="command"/);
  assert.match(appJs, /command: "غرفة الأوامر"/);
  assert.match(appJs, /: "command"/);
});

test("composer includes Normal, DeepThink, local attachment, disabled Voice and send controls", () => {
  assert.match(html, /placeholder="Ask anything\.\.\."/);
  assert.match(html, /data-mode="normal"/);
  assert.match(html, /data-mode="deepthink"/);
  assert.match(html, /id="command-files"/);
  assert.match(html, /id="command-attach-button"/);
  assert.match(html, /command-voice[^>]*disabled/);
  assert.match(html, /id="command-form"/);
});

test("report preview has five clear sections and is honestly marked as a template", () => {
  for (const section of ["summary", "method", "evidence", "differences", "conclusion"]) {
    assert.match(html, new RegExp('data-report-tab="' + section + '"'));
    assert.match(html, new RegExp('data-report-panel="' + section + '"'));
  }
  assert.match(html, /قالب بانتظار البيانات/);
  assert.match(html, /ليست نتيجة بحث/);
});

test("command deck is self-contained, dark, responsive and respects reduced motion", () => {
  assert.match(css, /--deck-bg: #0d0f14/);
  assert.match(css, /--deck-panel: #11131a/);
  assert.match(css, /linear-gradient\(126deg, #e98255/);
  for (const width of [760, 480, 360]) assert.ok(css.includes("@media (max-width: " + width + "px)"));
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(html, /dir="rtl"/);
});

test("Command Deck only dispatches after the local engine has been explicitly connected", () => {
  assert.doesNotMatch(js, /\\bfetch\\s*\\(/);
  assert.doesNotMatch(js, /\\bXMLHttpRequest\\b/);
  assert.doesNotMatch(js, /\\bWebSocket\\b/);
  assert.match(js, /window\\.aiCouncilLocalEngine/);
  assert.match(js, /localEngine\\.isConnected/);
  assert.match(js, /ai-council-command-draft-v1/);
  assert.match(js, /لم يبدأ البحث الفعلي/);
  assert.match(js, /لا يتم رفعها أو تحليل محتواها/);
});

