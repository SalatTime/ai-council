import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const stagingConfigUrl = new URL("../wrangler.staging.toml", import.meta.url);
const workerUrl = new URL("../worker/index.js", import.meta.url);

test("staging Worker config is pinned to the isolated staging database", async () => {
  const config = await readFile(stagingConfigUrl, "utf8");
  assert.match(config, /^name\s*=\s*"ai-council-staging"\s*$/m);
  assert.match(config, /^main\s*=\s*"worker\/index\.js"\s*$/m);
  assert.match(config, /^workers_dev\s*=\s*true\s*$/m);
  assert.match(config, /^database_name\s*=\s*"ai-council-staging"\s*$/m);
  assert.match(config, /^database_id\s*=\s*"d707fc82-baf8-4be4-85ae-69d403043ef8"\s*$/m);
  assert.match(config, /^migrations_dir\s*=\s*"migrations"\s*$/m);
  assert.doesNotMatch(config, /ccabdf85-ba45-45ef-9ac5-293a672d10bb/);
  assert.doesNotMatch(config, /database_name\s*=\s*"ai-council-db"/);
});

test("staging Worker config has no scheduled trigger before migrations are verified", async () => {
  const config = await readFile(stagingConfigUrl, "utf8");
  assert.doesNotMatch(config, /^\s*\[\[triggers\.crons\]\]/m);
  assert.doesNotMatch(config, /^\s*crons\s*=/m);
});

test("staging config references the actual Worker entrypoint", async () => {
  const [config, worker] = await Promise.all([
    readFile(stagingConfigUrl, "utf8"),
    readFile(workerUrl, "utf8"),
  ]);
  assert.match(config, /^main\s*=\s*"worker\/index\.js"\s*$/m);
  assert.match(worker, /export default\s*\{/);
  assert.match(worker, /liveProviderCalls:\s*"disabled"/);
  assert.match(worker, /SERVER_NOT_CONFIGURED_FAIL_CLOSED/);
});
