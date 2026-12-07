import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFile(join(root, p), "utf8");

test("MainActivity extends BridgeActivity", async () => {
  const activity = await read("android/app/src/main/java/com/salattime/aicouncil/MainActivity.java");
  assert.match(activity, /public class MainActivity extends BridgeActivity/);
});

test("MainActivity handles onNewIntent for session recovery", async () => {
  const activity = await read("android/app/src/main/java/com/salattime/aicouncil/MainActivity.java");
  assert.match(activity, /public void onNewIntent\(Intent intent\)/);
  assert.match(activity, /super\.onNewIntent\(intent\)/);
  assert.match(activity, /getBridge\(\)\.onNewIntent\(intent\)/);
});

test("MainActivity sets intent to prevent duplicate processing", async () => {
  const activity = await read("android/app/src/main/java/com/salattime/aicouncil/MainActivity.java");
  assert.match(activity, /setIntent\(intent\)/);
});

test("Android manifest uses singleTask launch mode", async () => {
  const manifest = await read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:launchMode="singleTask"/);
});

test("Android manifest blocks cleartext traffic", async () => {
  const manifest = await read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
});

test("Android manifest has configChanges for lifecycle handling", async () => {
  const manifest = await read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /configChanges/);
  assert.match(manifest, /orientation/);
  assert.match(manifest, /screenSize/);
});

test("Capacitor config uses HTTPS scheme", async () => {
  const config = await read("capacitor.config.json");
  assert.match(config, /"androidScheme": "https"/);
});

test("Capacitor config disables mixed content", async () => {
  const config = await read("capacitor.config.json");
  assert.match(config, /"allowMixedContent": false/);
});

test("config.xml restricts access origin", async () => {
  const config = await read("android/app/src/main/res/xml/config.xml");
  assert.doesNotMatch(config, /origin="\*"/);
});

test("web/app.js uses AbortController for SSE cancellation", async () => {
  const js = await read("web/app.js");
  assert.match(js, /AbortController/);
  assert.match(js, /councilAbortController/);
  assert.match(js, /\.abort\(\)/);
});

test("web/app.js handles AbortError gracefully", async () => {
  const js = await read("web/app.js");
  assert.match(js, /AbortError/);
});

test("web/app.js has stale session guard", async () => {
  const js = await read("web/app.js");
  assert.match(js, /councilSessionId/);
  assert.match(js, /currentSessionId === councilSessionId/);
});

test("web/app.js uses DOM API not innerHTML for server data", async () => {
  const js = await read("web/app.js");
  // Should not use innerHTML with server-provided data
  assert.doesNotMatch(js, /\.innerHTML\s*=\s*`[^`]*\$\{data/);
  assert.doesNotMatch(js, /\.innerHTML\s*=\s*`[^`]*\$\{label/);
  assert.doesNotMatch(js, /\.innerHTML\s*=\s*`[^`]*\$\{.*answer/);
});

test("web/app.js uses textContent for server-provided data", async () => {
  const js = await read("web/app.js");
  assert.match(js, /textContent = label/);
  assert.match(js, /textContent = data\.answer/);
});

test("web/index.html has CSP meta tag", async () => {
  const html = await read("web/index.html");
  assert.match(html, /Content-Security-Policy/);
});

test("web/app.js integrates OIDC auth token provider", async () => {
  const js = await read("web/app.js");
  assert.match(js, /window\.aiCouncilAuthTokenProvider/);
  assert.match(js, /headers\.authorization = "Bearer " \+ token/);
});

test("web/app.js does not hardcode tokens", async () => {
  const js = await read("web/app.js");
  assert.doesNotMatch(js, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
});

test("sse-auth-token.js exists and exports required functions", async () => {
  const src = await read("src/sse-auth-token.js");
  assert.match(src, /export function createAuthTokenProvider/);
  assert.match(src, /export function buildAuthHeaders/);
  assert.match(src, /export function isValidJwtFormat/);
  assert.match(src, /export function redactToken/);
});

test("sse-auth-token.js does not hardcode tokens", async () => {
  const src = await read("src/sse-auth-token.js");
  assert.doesNotMatch(src, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
});

test("sse-auth-token.js redacts token properly", async () => {
  const src = await read("src/sse-auth-token.js");
  assert.match(src, /slice\(0, 8\)/);
  assert.match(src, /slice\(-4\)/);
});
