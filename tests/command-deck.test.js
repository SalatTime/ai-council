import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const js = await readFile(new URL("../web/command-deck.js", import.meta.url), "utf8");
const css = await readFile(new URL("../web/command-deck.css", import.meta.url), "utf8");
const app = await readFile(new URL("../web/app.js", import.meta.url), "utf8");

test("command screen is wired to the real authenticated research stream", () => {
  assert.match(html, /data-screen-view="command"/);
  assert.match(html, /id="command-public-confirm"/);
  assert.match(html, /id="command-cancel"/);
  assert.match(html, /src="\\.\\/council-stream\\.js"/);
  assert.match(html, /src="\\.\\/command-deck\\.js"/);
  assert.ok(html.indexOf('src="./council-stream.js"') < html.indexOf('src="./command-deck.js"'));
  assert.match(js, /window\\.AICouncilStream/);
  assert.match(js, /stream\\.runResearch\\(/);
  assert.match(js, /confirmedPublic: true/);
  assert.match(js, /signal: activeController\\.signal/);
});

test("command does not claim a local draft is a completed search or send attachments", () => {
  assert.match(js, /حُفظ.*مسودة محلية/);
  assert.match(js, /لم تصل إشارة بدء من الخادم بعد/);
  assert.match(js, /لا يتم رفع الملفات أو إرسال محتواها/);
  assert.doesNotMatch(js, /fetch\\s*\\(/);
  assert.doesNotMatch(js, /XMLHttpRequest/);
});

test("report panels are populated only by received search and stage events", () => {
  assert.match(js, /function handleEvent\\(name, data\\)/);
  assert.match(js, /name === "search"/);
  assert.match(js, /name === "stage"/);
  assert.match(js, /name === "done"/);
  assert.match(js, /createTextElement/);
  assert.doesNotMatch(js, /innerHTML\\s*=/);
  assert.match(html, /id="report-evidence-list"/);
  assert.match(html, /id="report-method-list"/);
});

test("DeepThink and voice are honestly disabled until their backend paths exist", () => {
  assert.match(html, /data-mode="deepthink"[^>]*disabled/);
  assert.match(html, /command-voice[^>]*disabled/);
});

test("command presentation stays responsive and respects reduced motion", () => {
  assert.match(css, /@media \\(max-width: 760px\\)/);
  assert.match(css, /@media \\(max-width: 480px\\)/);
  assert.match(css, /@media \\(max-width: 360px\\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(app, /root\\.classList\\.toggle\\("command-mode"/);
  assert.match(app, /initialScreen : "command"/);
});

test("PR #35 navigation and five-tab report structure are preserved in the #37 implementation", () => {
  assert.match(html, /data-screen="command"/);
  assert.match(app, /command: "غرفة الأوامر"/);
  for (const section of ["summary", "method", "evidence", "differences", "conclusion"]) {
    assert.match(html, new RegExp('data-report-tab="' + section + '"'));
    assert.match(html, new RegExp('data-report-panel="' + section + '"'));
  }
  assert.equal((html.match(/data-report-tab="/g) || []).length, 5);
  assert.equal((html.match(/data-report-panel="/g) || []).length, 5);
});

test("local attachments preserve the filename-only privacy boundary", () => {
  assert.match(html, /id="command-files"/);
  assert.match(html, /id="command-attach-button"/);
  assert.match(js, /fileInput\\.files/);
  assert.match(js, /file\\.name/);
  assert.match(js, /لا يتم رفع الملفات أو إرسال محتواها إلى الخادم/);
  assert.doesNotMatch(js, /new FormData|FileReader|arrayBuffer\\(|file\\.text\\(/);
});

test("the local draft fallback remains available under the versioned v2 storage key", () => {
  assert.match(js, /ai-council-command-draft-v2/);
  assert.match(js, /window\\.localStorage\\.setItem\\(storageKey/);
  assert.match(html, /maxlength="4000"/);
});
