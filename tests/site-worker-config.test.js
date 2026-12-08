import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const read = (relativePath) => readFile(join(rootDir, relativePath), "utf8");

async function exists(relativePath) {
  try {
    await stat(join(rootDir, relativePath));
    return true;
  } catch {
    return false;
  }
}

const siteConfig = await read("wrangler.site.toml");
const siteWorker = await read("worker/site.js");
const html = await read("web/index.html");
const appJs = await read("web/app.js");
const capacitorConfig = JSON.parse(await read("capacitor.config.json"));
const webManifest = JSON.parse(await read("web/manifest.webmanifest"));
const siteDoc = await read("docs/PUBLIC_SITE_STATUS_AR.md");
const packageJson = JSON.parse(await read("package.json"));

function parseHeadersFile(content) {
  const rules = new Map();
  let currentRule = null;
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      currentRule = new Map();
      rules.set(line.trim(), currentRule);
      continue;
    }
    const separator = line.indexOf(":");
    assert.ok(currentRule, "Header line without a path rule: " + line);
    assert.ok(separator > 0, "Malformed header line: " + line);
    currentRule.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
  }
  return rules;
}

test("static site config targets ai-council-site on workers.dev", () => {
  assert.match(siteConfig, /^name\s*=\s*"ai-council-site"\s*$/m);
  assert.match(siteConfig, /^main\s*=\s*"worker\/site\.js"\s*$/m);
  assert.match(siteConfig, /^compatibility_date\s*=\s*"2026-12-08"\s*$/m);
  assert.match(siteConfig, /^workers_dev\s*=\s*true\s*$/m);
  assert.doesNotMatch(siteConfig, /^workers_dev\s*=\s*false\s*$/m);
  assert.doesNotMatch(siteConfig, /^\s*routes?\s*=/m);
  assert.doesNotMatch(siteConfig, /^\s*custom_domain\s*=/m);
});

test("static site config serves only ./web with explicit asset handling", () => {
  assert.match(siteConfig, /^\[assets\]\s*$/m);
  assert.match(siteConfig, /^directory\s*=\s*"\.\/web"\s*$/m);
  assert.match(siteConfig, /^html_handling\s*=\s*"auto-trailing-slash"\s*$/m);
  assert.match(siteConfig, /^not_found_handling\s*=\s*"none"\s*$/m);
  assert.match(siteConfig, /^run_worker_first\s*=\s*false\s*$/m);
  assert.doesNotMatch(siteConfig, /^\s*(?:include|exclude)\s*=/m);
});

test("static site config has no runtime bindings, secrets, or API-first settings", () => {
  const forbidden = [
    /^\s*\[\[d1_databases\]\]/m,
    /^\s*\[ai\]/m,
    /^\s*\[\[services\]\]/m,
    /^\s*\[\[kv_namespaces\]\]/m,
    /^\s*\[\[r2_buckets\]\]/m,
    /^\s*\[\[queues\]\]/m,
    /^\s*\[vars\]/m,
    /^\s*\[secrets\]/m,
    /^\s*\[env\./m,
    /^\s*binding\s*=/m,
    /^\s*database_id\s*=/m,
    /^\s*crons\s*=/m,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(siteConfig, pattern);
  assert.doesNotMatch(siteConfig, /(?:api[_-]?key|client[_-]?secret|access[_-]?token)\s*=\s*["'][^"']+["']/i);
});

test("site Worker only returns a static 404 for non-asset requests", () => {
  assert.doesNotMatch(siteWorker, /^\s*import\s/m);
  assert.doesNotMatch(siteWorker, /\benv\b/);
  assert.doesNotMatch(siteWorker, /\b(?:D1|ASSETS)\b/);
  assert.doesNotMatch(siteWorker, /\b(?:fetch|Request|Response)\s*\(\s*["'`]/);
  assert.doesNotMatch(siteWorker, /\b(?:await|return)\s+fetch\b/);
  assert.doesNotMatch(siteWorker, /\bglobalThis\.fetch\b|\bself\.fetch\b/);
  assert.doesNotMatch(siteWorker, /\b(?:WebSocket|EventSource|XMLHttpRequest|sendBeacon)\b/);
  assert.doesNotMatch(siteWorker, /https?:\/\//);
  assert.equal((siteWorker.match(/\bfetch\b/g) || []).length, 1);
  assert.match(siteWorker, /async\s+fetch\s*\(\s*\)/);
  assert.match(siteWorker, /status:\s*404/);
  assert.match(siteWorker, /export default/);
});

test("static asset directory includes every referenced local asset", async () => {
  const references = [...html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)].map((match) => match[1]);
  const localReferences = references.filter((value) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value));
  const assetPaths = localReferences
    .map((value) => value.split(/[?#]/)[0])
    .filter(Boolean)
    .map((value) => value.replace(/^\.\//, ""));

  for (const assetPath of ["index.html", "styles.css", "app.js", "favicon.svg", "manifest.webmanifest"]) {
    assert.ok(await exists(join("web", assetPath)), "Missing static asset web/" + assetPath);
  }
  assert.ok(assetPaths.includes("app.js"), "index.html must reference ./app.js");
  assert.ok(assetPaths.includes("styles.css"), "index.html must reference ./styles.css");
  assert.ok(assetPaths.includes("favicon.svg"), "index.html must reference ./favicon.svg");
  assert.ok(assetPaths.includes("manifest.webmanifest"), "index.html must reference ./manifest.webmanifest");

  for (const assetPath of assetPaths) {
    const resolved = join(rootDir, "web", assetPath);
    assert.ok(
      !relative(join(rootDir, "web"), resolved).startsWith(".."),
      "Referenced asset escapes the static directory: " + assetPath,
    );
    assert.ok(await exists(join("web", assetPath)), "Referenced asset is not uploaded from ./web: " + assetPath);
  }

  for (const icon of webManifest.icons) {
    const iconPath = icon.src.replace(/^\.\//, "");
    assert.ok(await exists(join("web", iconPath)), "Manifest icon is not in ./web: " + icon.src);
  }

  assert.ok(!assetPaths.includes("_headers"), "Deployment metadata must not be linked as a served asset");
});

test("web/_headers exists and overrides the manifest content type", async () => {
  assert.equal(await exists("web/_headers"), true, "Missing web/_headers metadata file");
  const headersFile = await read("web/_headers");
  const rules = parseHeadersFile(headersFile);

  assert.deepEqual([...rules.keys()], ["/manifest.webmanifest"]);
  const manifestHeaders = rules.get("/manifest.webmanifest");
  assert.equal(manifestHeaders.get("content-type"), "application/manifest+json");
  assert.equal(manifestHeaders.get("x-content-type-options"), "nosniff");
});

test("web/_headers is deployment metadata, not a browser-served link", async () => {
  assert.equal(await exists("web/_headers"), true, "Missing web/_headers metadata file");
  const references = [...html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)].map((match) => match[1]);
  const localReferences = references
    .filter((value) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value))
    .map((value) => value.split(/[?#]/)[0].replace(/^\.\//, ""));

  assert.ok(!localReferences.includes("_headers"), "index.html must not link _headers");
  assert.doesNotMatch(html, /_headers/);
  assert.doesNotMatch(appJs, /_headers/);
  assert.doesNotMatch(webManifest.icons.map((icon) => icon.src).join("\n"), /_headers/);
});

test("no asset ignore file can drop a referenced site asset", async () => {
  const ignorePath = join("web", ".assetsignore");
  if (!(await exists(ignorePath))) return;
  const ignore = await read(ignorePath);
  assert.doesNotMatch(ignore, /^\s*(?:\*\*?\/?\*|\*)\s*$/m);
  for (const asset of ["index.html", "styles.css", "app.js", "favicon.svg", "manifest.webmanifest"]) {
    assert.doesNotMatch(ignore, new RegExp("^\\s*" + asset.replace(/\./g, "\\.") + "\\s*$", "m"));
  }
});

test("public metadata is static and points at the workers.dev site", () => {
  assert.match(html, /<link rel="canonical" href="https:\/\/ai-council-site\.scriblith\.workers\.dev\/">/);
  assert.match(html, /<meta property="og:type" content="website">/);
  assert.match(html, /<meta property="og:title" content="AI Council \| مجلس النماذج الذكي">/);
  assert.match(html, /<meta property="og:description"/);
  assert.match(html, /<meta property="og:url" content="https:\/\/ai-council-site\.scriblith\.workers\.dev\/">/);
  assert.match(html, /<meta name="description"/);
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg">/);
  assert.match(html, /<link rel="manifest" href="\.\/manifest\.webmanifest">/);
  assert.equal(webManifest.name, "AI Council | مجلس النماذج الذكي");
  assert.equal(webManifest.start_url, "./");
  assert.equal(webManifest.display, "standalone");
  assert.equal(webManifest.icons[0].src, "./favicon.svg");
  assert.doesNotMatch(html, /serviceWorker/);
  assert.doesNotMatch(html, /\bsrc=["']https?:\/\//i);
  const absoluteHrefs = [...html.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)].map((match) => match[1]);
  assert.deepEqual(absoluteHrefs, ["https://ai-council-site.scriblith.workers.dev/"]);
});

test("web client and Android packaging keep the no-network invariant", () => {
  assert.doesNotMatch(appJs, /\bfetch\s*\(/);
  assert.doesNotMatch(appJs, /\bXMLHttpRequest\b/);
  assert.doesNotMatch(appJs, /\bWebSocket\b/);
  assert.doesNotMatch(appJs, /\bEventSource\b/);
  assert.doesNotMatch(appJs, /\bsendBeacon\b/);
  assert.doesNotMatch(appJs, /https?:\/\//);
  assert.match(appJs, /siteStatusNode\.textContent/);
  assert.doesNotMatch(appJs, /site-status\.json/);
  assert.match(html, /id="site-status" type="application\/json"/);
  assert.equal(capacitorConfig.webDir, "web");
  assert.equal(capacitorConfig.server.url, undefined);
  assert.equal(capacitorConfig.server.hostname, undefined);
  assert.equal(capacitorConfig.android.allowMixedContent, false);
  assert.equal(capacitorConfig.plugins, undefined);
});

test("site status doc records the public URL, scope, and safe redeploy command", () => {
  assert.match(siteDoc, /https:\/\/ai-council-site\.scriblith\.workers\.dev/);
  assert.match(siteDoc, /wrangler\.site\.toml/);
  assert.match(siteDoc, /npx wrangler@4\.171\.0 deploy --config wrangler\.site\.toml/);
  assert.match(siteDoc, /npm run site:check/);
  assert.match(siteDoc, /OIDC/);
  assert.match(siteDoc, /D1/);
  assert.match(siteDoc, /غير منشور/);
  assert.match(siteDoc, /الإصدار النشط:\s*\*\*5\*\*/);
  assert.match(siteDoc, /a4ae77d9-dd89-4be8-b4c3-070d0f445bd5/);
  assert.match(siteDoc, /91ba8914-ffa9-4fe0-9934-178d12545eaf/);
  assert.match(siteDoc, /100% من الحركة/);
  assert.match(siteDoc, /web\/_headers/);
  assert.match(siteDoc, /application\/manifest\+json/);
  assert.match(siteDoc, /فحص الإصدار الخامس — HTTP ومتصفح حقيقي/);
  assert.match(siteDoc, /X-Content-Type-Options: nosniff/);
  assert.match(siteDoc, /مطابق تمامًا لملف المصدر/);
  assert.match(siteDoc, /المسار غير الموجود أعاد \\*\\*404\\*\\*/);
});

test("npm check and site:check cover the static site entry point", () => {
  assert.match(packageJson.scripts.check, /node --check worker\/site\.js/);
  assert.equal(packageJson.scripts["site:check"], "node --test tests/site-worker-config.test.js");
});
