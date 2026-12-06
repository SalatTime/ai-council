import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (relativePath) => readFile(join(root, relativePath), "utf8");

async function exists(relativePath) {
  try {
    await stat(join(root, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function listFiles(relativeDir, extensions) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        if (["assets", "build", ".gradle", "node_modules"].includes(entry.name)) continue;
        await walk(fullPath);
      } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
        files.push(fullPath);
      }
    }
  }
  await walk(join(root, relativeDir));
  return files;
}

const capacitorConfig = JSON.parse(await read("capacitor.config.json"));
const packageJson = JSON.parse(await read("package.json"));
const packageLock = JSON.parse(await read("package-lock.json"));
const manifest = await read("android/app/src/main/AndroidManifest.xml");
const appGradle = await read("android/app/build.gradle");
const rootGradle = await read("android/build.gradle");
const variablesGradle = await read("android/variables.gradle");
const androidGitignore = await read("android/.gitignore");
const webHtml = await read("web/index.html");
const webJs = await read("web/app.js");
const telemetryJs = await read("web/telemetry.js");
const posthogConfigJs = await read("web/posthog-config.js");
const posthogConfigGenerator = await read("scripts/write-posthog-config.js");
const councilConfigJs = await read("web/council-config.js");
const councilConfigGenerator = await read("scripts/write-council-config.js");
const councilStreamJs = await read("web/council-stream.js");
const authConfigJs = await read("web/auth-config.js");
const authBridgeJs = await read("web/auth-bridge.js");
const authConfigGenerator = await read("scripts/write-auth0-config.js");
const auth0Resources = await read("android/app/src/main/res/values/auth0.xml");
const auth0GeneratedGradle = await read("android/app/auth0.generated.gradle");
const authPluginJava = await read("android/app/src/main/java/com/salattime/aicouncil/CouncilAuthPlugin.java");
const mainActivityJava = await read("android/app/src/main/java/com/salattime/aicouncil/MainActivity.java");
const workflow = await read(".github/workflows/android-debug-apk.yml");

test("Capacitor config wraps the existing static web directory without remote content", () => {
  assert.equal(capacitorConfig.appId, "com.salattime.aicouncil");
  assert.equal(capacitorConfig.appName, "AI Council");
  assert.equal(capacitorConfig.webDir, "web");
  assert.equal(capacitorConfig.android.allowMixedContent, false);
  assert.equal(capacitorConfig.android.webContentsDebuggingEnabled, false);
  assert.equal(capacitorConfig.server.androidScheme, "https");
  assert.equal(capacitorConfig.server.url, undefined);
  assert.equal(capacitorConfig.server.hostname, undefined);
  assert.equal(capacitorConfig.plugins, undefined);
});

test("web entry point remains the Arabic right-to-left prototype", async () => {
  assert.equal(await exists("web/index.html"), true);
  assert.match(webHtml, /<html lang="ar" dir="rtl"/);
  assert.match(webHtml, /<link rel="stylesheet" href="\.\/styles\.css">/);
  assert.match(webHtml, /<script src="\.\/auth-config\.js" defer><\/script>[\s\S]*?<script src="\.\/auth-bridge\.js" defer><\/script>[\s\S]*?<script src="\.\/council-config\.js" defer><\/script>[\s\S]*?<script src="\.\/council-stream\.js" defer><\/script>[\s\S]*?<script src="\.\/app\.js" defer><\/script>/);
  assert.match(webHtml, /name="viewport"[^>]*viewport-fit=cover/);
});

test("network access is isolated in the explicit authenticated Council SSE adapter", () => {
  assert.doesNotMatch(webJs, /\bfetch\s*\(/);
  assert.doesNotMatch(webJs, /\bXMLHttpRequest\b/);
  assert.doesNotMatch(webJs, /\bWebSocket\b/);
  assert.doesNotMatch(webJs, /\bEventSource\b/);
  assert.doesNotMatch(webJs, /\bsendBeacon\b/);
  assert.doesNotMatch(webJs, /https?:\/\//);
  assert.doesNotMatch(webHtml, /(?:src|href)=["']https?:\/\//i);
  assert.match(councilStreamJs, /fetchImpl\(baseUrl \+ "\/v1\/council\/stream"/);
  assert.match(councilStreamJs, /Authorization/);
  assert.match(councilStreamJs, /confirmedPublic !== true/);
  assert.match(councilConfigJs, /["']?enabled["']?\s*:\s*false/);
  assert.match(webJs, /localStorage\.setItem\(draftStorageKey/);
});
test("PostHog telemetry is a separate, EU-only, privacy-minimal opt-in module", () => {
  assert.match(webHtml, /posthog-config\.js[\s\S]*?telemetry\.js[\s\S]*?app\.js/);
  assert.match(posthogConfigJs, /["']?enabled["']?\s*:\s*(?:true|false)/);
  assert.match(posthogConfigGenerator, /POSTHOG_TELEMETRY_ENABLED === "true"/);
  assert.match(posthogConfigGenerator, /if \(enabledRequested\)/);
  assert.match(posthogConfigGenerator, /POSTHOG_PROJECT_TOKEN/);
  assert.match(telemetryJs, /https:\/\/eu\.i\.posthog\.com/);
  assert.match(telemetryJs, /"\/i\/v1\/analytics\/events"/);
  assert.match(telemetryJs, /process_person_profile: false/);
  assert.match(telemetryJs, /const QUOTA_LOCK_KEY/);
  assert.match(telemetryJs, /disableForCurrentMonth/);
  assert.match(telemetryJs, /status === 402/);
  assert.match(telemetryJs, /randomUuidV7/);
  assert.doesNotMatch(telemetryJs, /\$process_person_profile/);
  assert.match(telemetryJs, /const EVENT_PROPERTIES/);
  assert.doesNotMatch(telemetryJs, /autocapture|session.?replay|sendBeacon|EventSource|XMLHttpRequest/i);
  assert.doesNotMatch(telemetryJs, /draft-prompt|draftInput|\.stack|\.message|prompt|completion/i);
  assert.doesNotMatch(telemetryJs, /https:\/\/(?!eu\.i\.posthog\.com)/);
  assert.match(webJs, /capture\("draft saved locally"\)/);
  assert.doesNotMatch(webJs, /capture\([^\n]*(?:draftInput\.value|prompt|completion)/i);
});

test("Council API client is default-disabled and fails closed without Auth0", () => {
  assert.match(councilConfigJs, /["']?enabled["']?\s*:\s*false/);
  assert.match(councilConfigJs, /["']?baseUrl["']?\s*:\s*""/);
  assert.match(councilConfigGenerator, /AICOUNCIL_STREAM_ENABLED === "true"/);
  assert.match(councilConfigGenerator, /parsed\.protocol !== "https:"/);
  assert.match(councilStreamJs, /\/v1\/council\/stream/);
  assert.match(councilStreamJs, /window\.AICouncilAuth/);
  assert.match(councilStreamJs, /confirmedPublic !== true/);
  assert.match(councilStreamJs, /credentials: "omit"/);
  assert.match(councilStreamJs, /redirect: "error"/);
  assert.match(councilStreamJs, /dataClassification: "PUBLIC"/);
  assert.match(councilStreamJs, /SSE_STAGE_OUT_OF_SEQUENCE/);
  assert.match(councilStreamJs, /COUNCIL_STREAM_INCOMPLETE/);
  assert.doesNotMatch(councilStreamJs, /localStorage|sessionStorage|providerId:|modelId:/);
});

test("Auth0 Native uses secure storage, PKCE, HTTPS callback, and remains disabled by default", () => {
  assert.match(authConfigJs, /["']?enabled["']?\s*:\s*false/);
  assert.match(authConfigGenerator, /AUTH0_ENABLED === "true"/);
  assert.match(authConfigGenerator, /default Auth0 tenant host/);
  assert.match(authConfigGenerator, /REQUIRED_AUDIENCE/);
  assert.match(auth0Resources, /auth0-disabled\.invalid/);
  assert.match(auth0Resources, /name="auth0_client_id"><\/string>/);
  assert.match(appGradle, /com\.auth0\.android:auth0:3\.21\.3/);
  assert.match(appGradle, /auth0Scheme: "https"/);
  assert.ok(appGradle.includes("auth0Domain: project.ext.auth0ManifestDomain"));
  assert.ok(auth0GeneratedGradle.includes("auth0ManifestDomain = \"auth0-disabled.invalid\""));
  assert.ok(authConfigGenerator.includes("android/app/auth0.generated.gradle"));
  assert.match(mainActivityJava, /registerPlugin\(CouncilAuthPlugin\.class\)/);
  assert.match(authPluginJava, /SecureCredentialsManager/);
  assert.match(authPluginJava, /SharedPreferencesStorage/);
  assert.match(authPluginJava, /withAudience\(REQUIRED_AUDIENCE\)/);
  assert.match(authPluginJava, /withScope\("openid"\)/);
  assert.match(authPluginJava, /getRefreshToken\(\)/);
  assert.match(authPluginJava, /getRefreshToken\(\) != null/);
  assert.match(authPluginJava, /getCredentials\([\s\S]*MIN_TOKEN_TTL_SECONDS/);
  assert.match(authPluginJava, /protected void handleOnResume\(\)/);
  assert.match(authPluginJava, /hasValidCredentials\(\(long\) MIN_TOKEN_TTL_SECONDS\)/);
  assert.match(authPluginJava, /clearCredentials\(\)/);
  assert.doesNotMatch(authPluginJava, /withScope\([^)]*offline_access|client_secret\s*=|Log\.(?:d|i|w|e)\(/i);
  assert.match(authBridgeJs, /window\.Capacitor\.Plugins\.CouncilAuth/);
  assert.match(authBridgeJs, /isAuthenticated\(\)/);
  assert.doesNotMatch(authBridgeJs, /localStorage|sessionStorage|client_secret|refresh_token/);
  assert.match(workflow, /AUTH0_ENABLED: \${{ vars\.AUTH0_ENABLED }}/);
  assert.match(workflow, /AUTH0_DOMAIN: \${{ vars\.AUTH0_DOMAIN }}/);
  assert.match(workflow, /AUTH0_CLIENT_ID: \${{ vars\.AUTH0_CLIENT_ID }}/);
  assert.match(workflow, /AUTH0_AUDIENCE: \${{ vars\.AUTH0_AUDIENCE }}/);
});

test("Android manifest preserves RTL and blocks cleartext and backup", () => {
  assert.match(manifest, /android:supportsRtl="true"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:exported="true"/);
  assert.match(manifest, /android:name="\.MainActivity"/);
  assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/);
  assert.doesNotMatch(manifest, /android:debuggable="true"/);

  const permissions = [...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(permissions, ["android.permission.INTERNET"]);
  for (const permission of permissions) {
    assert.doesNotMatch(permission, /CAMERA|RECORD_AUDIO|READ_CONTACTS|ACCESS_FINE_LOCATION|READ_EXTERNAL_STORAGE/);
  }
});

test("Android build metadata is pinned and reproducible", () => {
  assert.match(appGradle, /namespace = "com\.salattime\.aicouncil"/);
  assert.match(appGradle, /applicationId "com\.salattime\.aicouncil"/);
  assert.match(appGradle, /versionCode 1/);
  assert.match(appGradle, /versionName "0\.6\.0"/);
  assert.match(variablesGradle, /minSdkVersion = 24/);
  assert.match(variablesGradle, /compileSdkVersion = 36/);
  assert.match(variablesGradle, /targetSdkVersion = 36/);
  assert.match(rootGradle, /com\.android\.tools\.build:gradle:8\.13\.0/);
});

test("Android project ships no Firebase, Google services, billing, or paid SDK", () => {
  for (const gradle of [appGradle, rootGradle]) {
    assert.doesNotMatch(gradle, /google-services|com\.google\.gms|firebase/i);
    assert.doesNotMatch(gradle, /billingclient|play-services|revenuecat|stripe|admob/i);
  }
});

test("no credentials or secret-shaped values are embedded in the packaged project", async () => {
  const files = [
    ...(await listFiles("android/app/src/main", [".java", ".xml", ".gradle", ".properties", ".pro"])),
    ...(await listFiles("web", [".html", ".css", ".js"])),
    join(root, "capacitor.config.json"),
    join(root, "package.json"),
  ];

  const secretPatterns = [
    /sk-[A-Za-z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /gh[pousr]_[A-Za-z0-9]{20,}/,
    /AIza[0-9A-Za-z_-]{30,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(?:api[_-]?key|client[_-]?secret|access[_-]?token)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/i,
  ];

  for (const file of files) {
    const content = await readFile(file, "utf8");
    for (const pattern of secretPatterns) {
      assert.doesNotMatch(content, pattern, `Secret-shaped value found in ${file}`);
    }
  }
});

test("generated web assets and local Android files stay out of version control", () => {
  assert.match(androidGitignore, /app\/src\/main\/assets\/public/);
  assert.match(androidGitignore, /app\/src\/main\/assets\/capacitor\.config\.json/);
  assert.match(androidGitignore, /local\.properties/);
  assert.match(androidGitignore, /\*\.apk/);
});

test("package scripts and lockfile make the APK build reproducible", () => {
  assert.equal(packageJson.scripts["android:sync"], "cap sync android");
  assert.match(packageJson.scripts["android:build:debug"], /gradlew assembleDebug/);
  assert.equal(packageJson.dependencies["@capacitor/core"], "8.6.3");
  assert.equal(packageJson.devDependencies["@capacitor/android"], "8.6.3");
  assert.equal(packageJson.devDependencies["@capacitor/cli"], "8.6.3");
  assert.equal(packageJson.overrides.tar, "8.1.3");
  assert.equal(packageLock.lockfileVersion, 3);
  assert.equal(packageLock.packages["node_modules/@capacitor/android"].version, "8.6.3");
  assert.equal(packageLock.packages["node_modules/@capacitor/cli"].version, "8.6.3");
  assert.equal(packageLock.packages["node_modules/@capacitor/core"].version, "8.6.3");
  assert.equal(packageLock.packages["node_modules/tar"].version, "8.1.3");
});

test("Android activity delegates to the Capacitor bridge", async () => {
  const activity = await read("android/app/src/main/java/com/salattime/aicouncil/MainActivity.java");
  assert.match(activity, /public class MainActivity extends BridgeActivity/);
  assert.match(activity, /package com\.salattime\.aicouncil;/);
});

test("CI workflow builds a debug APK on a free GitHub-hosted runner with only optional PostHog project config", () => {
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  assert.match(workflow, /actions\/setup-node@/);
  assert.match(workflow, /actions\/setup-java@/);
  assert.match(workflow, /java-version: ['"]?21['"]?/);
  assert.match(workflow, /npm ci/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /actions\/upload-artifact@/);
  assert.match(workflow, /app-debug\.apk/);
  const workflowSecretRefs = [...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]);
  assert.deepEqual(workflowSecretRefs, ["POSTHOG_PROJECT_TOKEN"]);
  assert.ok(workflow.includes("POSTHOG_TELEMETRY_ENABLED: ${{ vars.POSTHOG_TELEMETRY_ENABLED }}"));
  assert.ok(workflow.includes("AICOUNCIL_STREAM_ENABLED: ${{ vars.AICOUNCIL_STREAM_ENABLED }}"));
  assert.ok(workflow.includes("AICOUNCIL_API_BASE_URL: ${{ vars.AICOUNCIL_API_BASE_URL }}"));
  assert.ok(workflow.includes("AUTH0_ENABLED: ${{ vars.AUTH0_ENABLED }}"));
  assert.ok(workflow.includes("AUTH0_DOMAIN: ${{ vars.AUTH0_DOMAIN }}"));
  assert.ok(workflow.includes("AUTH0_CLIENT_ID: ${{ vars.AUTH0_CLIENT_ID }}"));
  assert.ok(workflow.includes("AUTH0_AUDIENCE: ${{ vars.AUTH0_AUDIENCE }}"));
  assert.ok(workflow.includes('"worker/**"'));
  assert.ok(workflow.includes('"tests/**"'));
  assert.ok(workflow.includes('"migrations/**"'));
  assert.doesNotMatch(workflow, /cloudflare|wrangler|\bnpx\s+.*deploy\b|wrangler\s+deploy/i);
});
