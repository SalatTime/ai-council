import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const js = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");

test("frontend defines SSE council session state variables", () => {
  assert.match(js, /let councilEventSource = null/);
  assert.match(js, /let councilSessionActive = false/);
});

test("frontend defines startCouncilSession function", () => {
  assert.match(js, /function startCouncilSession\(\)/);
});

test("frontend defines cancelCouncilSession function", () => {
  assert.match(js, /function cancelCouncilSession\(\)/);
});

test("frontend defines handleSSEFrame function", () => {
  assert.match(js, /function handleSSEFrame\(frame, stagesContainer, finalAnswer\)/);
});

test("frontend handles session event type", () => {
  assert.match(js, /case "session":/);
});

test("frontend handles stage event type", () => {
  assert.match(js, /case "stage":/);
});

test("frontend handles done event type", () => {
  assert.match(js, /case "done":/);
});

test("frontend handles error event type", () => {
  assert.match(js, /case "error":/);
});

test("frontend uses fetch for SSE streaming to Worker endpoint", () => {
  assert.match(js, /\bfetch\s*\(/);
  assert.match(js, /\/v1\/council\/stream/);
});

test("frontend parses SSE frames with event and data fields", () => {
  assert.ok(js.includes("frame.match(/^event: (.+)$/m)"));
  assert.ok(js.includes("frame.match(/^data: (.+)$/m)"));
});

test("frontend handles SSE buffer splitting on double newline", () => {
  assert.ok(js.includes("buffer.split")); 
});

test("frontend processes remaining buffer after stream ends", () => {
  assert.match(js, /if \(buffer\.trim\(\)\)/);
});

test("frontend adds stage UI on started status", () => {
  assert.match(js, /addStageToUI\(stagesContainer, data\.id, data\.label, "started"\)/);
});

test("frontend updates stage UI on completed status", () => {
  assert.match(js, /updateStageInUI\(stagesContainer, data\.id, data\)/);
});

test("frontend displays final answer on done event", () => {
  assert.match(js, /finalAnswer\.hidden = false/);
  assert.match(js, /finalAnswer\.querySelector\("\.final-answer-text"\)/);
});

test("frontend shows toast on error event", () => {
  assert.match(js, /showToast\("خطأ في المرحلة/);
});

test("frontend cancels session by closing event source", () => {
  assert.match(js, /councilEventSource\.close\(\)/);
  assert.match(js, /councilEventSource = null/);
});

test("frontend disables start button during session", () => {
  assert.match(js, /startButton\.disabled = true/);
});

test("frontend re-enables start button after session ends", () => {
  assert.match(js, /startButton\.disabled = false/);
});

test("frontend council HTML has start and cancel buttons", () => {
  assert.match(html, /id="start-council"/);
  assert.match(html, /id="cancel-council"/);
});

test("frontend council HTML has status badge", () => {
  assert.match(html, /id="council-status-badge"/);
});

test("frontend council HTML has stages container", () => {
  assert.match(html, /id="council-stages"/);
});

test("frontend council HTML has final answer container", () => {
  assert.match(html, /id="council-final-answer"/);
});

test("frontend council HTML has final answer text element", () => {
  assert.match(html, /class="final-answer-text"/);
});

test("frontend handles malformed JSON in SSE data gracefully", () => {
  // The handleSSEFrame function should handle JSON.parse errors
  assert.match(js, /JSON\.parse\(dataMatch\[1\]\)/);
});

test("frontend uses try-catch for stream processing", () => {
  assert.match(js, /try \{/);
  assert.match(js, /catch \(error\)/);
});

test("frontend shows error toast on connection failure", () => {
  assert.match(js, /showToast\("فشل بدء الجلسة:/);
});

test("frontend uses POST method for SSE request", () => {
  assert.match(js, /method: "POST"/);
});

test("frontend sets content-type header for SSE request", () => {
  assert.match(js, /"content-type": "application\/json"/);
});

test("frontend sends dataClassification in request body", () => {
  assert.match(js, /dataClassification: "PUBLIC"/);
});

test("frontend has getStageNumber helper", () => {
  assert.match(js, /function getStageNumber\(stageId\)/);
});

test("frontend has getStatusText helper", () => {
  assert.match(js, /function getStatusText\(status\)/);
});

test("frontend stage number mapping covers all 4 stages", () => {
  assert.match(js, /\["analysis", "critique", "alternative", "answer"\]/);
});

test("frontend uses window.aiCouncilAuthTokenProvider for OIDC token", () => {
  assert.match(js, /window\.aiCouncilAuthTokenProvider/);
});

test("frontend checks getToken function existence before calling", () => {
  assert.match(js, /typeof window\.aiCouncilAuthTokenProvider\.getToken === "function"/);
});

test("frontend adds Authorization header when token is present", () => {
  assert.match(js, /headers\.authorization = "Bearer " \+ token/);
});

test("frontend does not hardcode tokens in source", () => {
  assert.doesNotMatch(js, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
});
