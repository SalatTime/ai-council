import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const script = resolve(new URL("../scripts/write-posthog-config.js", import.meta.url));
const token = "phc_testpublicprojecttoken123456";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "ai-council-posthog-"));
  await mkdir(join(directory, "web"), { recursive: true });
  return directory;
}

function run(directory, values = {}) {
  return spawnSync(process.execPath, [script], {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      POSTHOG_TELEMETRY_ENABLED: "false",
      POSTHOG_PROJECT_TOKEN: "",
      POSTHOG_API_HOST: "",
      POSTHOG_BUILD_MODE: "debug",
      ...values
    }
  });
}

test("PostHog config is disabled and carries no token by default", async () => {
  const directory = await fixture();
  try {
    const result = run(directory);
    assert.equal(result.status, 0, result.stderr);
    const generated = await readFile(join(directory, "web/posthog-config.js"), "utf8");
    assert.match(generated, /"enabled": false/);
    assert.match(generated, /"projectToken": ""/);
    assert.match(generated, /"apiHost": ""/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("PostHog config requires the explicit EU host and a public project token when enabled", async () => {
  const directory = await fixture();
  try {
    const missingHost = run(directory, {
      POSTHOG_TELEMETRY_ENABLED: "true",
      POSTHOG_PROJECT_TOKEN: token
    });
    assert.notEqual(missingHost.status, 0);
    assert.match(missingHost.stderr, /POSTHOG_API_HOST/);

    const wrongRegion = run(directory, {
      POSTHOG_TELEMETRY_ENABLED: "true",
      POSTHOG_PROJECT_TOKEN: token,
      POSTHOG_API_HOST: "https://us.i.posthog.com"
    });
    assert.notEqual(wrongRegion.status, 0);
    assert.match(wrongRegion.stderr, /EU ingestion host/);

    const missingToken = run(directory, {
      POSTHOG_TELEMETRY_ENABLED: "true",
      POSTHOG_PROJECT_TOKEN: "",
      POSTHOG_API_HOST: "https://eu.i.posthog.com"
    });
    assert.notEqual(missingToken.status, 0);
    assert.match(missingToken.stderr, /POSTHOG_PROJECT_TOKEN/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("PostHog config accepts the project token only with the approved EU ingestion host", async () => {
  const directory = await fixture();
  try {
    const result = run(directory, {
      POSTHOG_TELEMETRY_ENABLED: "true",
      POSTHOG_PROJECT_TOKEN: token,
      POSTHOG_API_HOST: "https://eu.i.posthog.com",
      POSTHOG_BUILD_MODE: "production"
    });
    assert.equal(result.status, 0, result.stderr);
    const generated = await readFile(join(directory, "web/posthog-config.js"), "utf8");
    assert.match(generated, /"enabled": true/);
    assert.match(generated, new RegExp(token));
    assert.match(generated, /"apiHost": "https:\/\/eu\.i\.posthog\.com"/);
    assert.match(generated, /"buildMode": "production"/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
