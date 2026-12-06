import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const generator = resolve("scripts/write-auth0-config.js");
const audience = "https://ai-council-api.example";
const clientId = "1234567890abcdef1234567890abcdef";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "ai-council-auth0-"));
  await mkdir(join(directory, "web"), { recursive: true });
  return directory;
}

function runGenerator(cwd, variables = {}) {
  return spawnSync(process.execPath, [generator], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      AUTH0_ENABLED: "",
      AUTH0_DOMAIN: "",
      AUTH0_CLIENT_ID: "",
      AUTH0_AUDIENCE: "",
      ...variables
    }
  });
}

test("Auth0 config generator writes a disabled, sentinel-only default without account variables", async () => {
  const directory = await fixture();
  try {
    const result = runGenerator(directory);
    assert.equal(result.status, 0, result.stderr);

    const web = await readFile(join(directory, "web/auth-config.js"), "utf8");
    const xml = await readFile(join(directory, "android/app/src/main/res/values/auth0.xml"), "utf8");
    const gradle = await readFile(join(directory, "android/app/auth0.generated.gradle"), "utf8");

    assert.match(web, /"enabled":false/);
    assert.match(xml, /auth0-disabled\.invalid/);
    assert.match(xml, /name="auth0_client_id"><\/string>/);
    assert.match(xml, /name="auth0_audience"><\/string>/);
    assert.match(gradle, /auth0ManifestDomain = "auth0-disabled\.invalid"/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Auth0 config generator injects only public Native identifiers and the real HTTPS App Link host", async () => {
  const directory = await fixture();
  try {
    const result = runGenerator(directory, {
      AUTH0_ENABLED: "true",
      AUTH0_DOMAIN: "tenant.eu.auth0.com",
      AUTH0_CLIENT_ID: clientId,
      AUTH0_AUDIENCE: audience
    });
    assert.equal(result.status, 0, result.stderr);

    const web = await readFile(join(directory, "web/auth-config.js"), "utf8");
    const xml = await readFile(join(directory, "android/app/src/main/res/values/auth0.xml"), "utf8");
    const gradle = await readFile(join(directory, "android/app/auth0.generated.gradle"), "utf8");

    assert.match(web, /"enabled":true/);
    assert.match(xml, new RegExp(clientId));
    assert.match(xml, /tenant\.eu\.auth0\.com/);
    assert.match(xml, /https:\/\/ai-council-api\.example/);
    assert.match(gradle, /auth0ManifestDomain = "tenant\.eu\.auth0\.com"/);
    assert.equal(gradle.includes("\\\\n"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Auth0 config generator rejects a missing public Native client ID", async () => {
  const directory = await fixture();
  try {
    const result = runGenerator(directory, {
      AUTH0_ENABLED: "true",
      AUTH0_DOMAIN: "tenant.eu.auth0.com",
      AUTH0_CLIENT_ID: "",
      AUTH0_AUDIENCE: audience
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /AUTH0_CLIENT_ID/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Auth0 config generator rejects non-Auth0 domains and changed API audiences", async () => {
  const directory = await fixture();
  try {
    const badDomain = runGenerator(directory, {
      AUTH0_ENABLED: "true",
      AUTH0_DOMAIN: "attacker.example",
      AUTH0_CLIENT_ID: clientId,
      AUTH0_AUDIENCE: audience
    });
    assert.notEqual(badDomain.status, 0);
    assert.match(badDomain.stderr, /AUTH0_DOMAIN/);

    const badAudience = runGenerator(directory, {
      AUTH0_ENABLED: "true",
      AUTH0_DOMAIN: "tenant.eu.auth0.com",
      AUTH0_CLIENT_ID: clientId,
      AUTH0_AUDIENCE: "https://other-api.example"
    });
    assert.notEqual(badAudience.status, 0);
    assert.match(badAudience.stderr, /AUTH0_AUDIENCE/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
