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

test("staging Worker config runs the five-minute stale-reservation cron", async () => {
  const config = await readFile(stagingConfigUrl, "utf8");
  assert.match(config, /^\[triggers\]$/m);
  assert.match(config, /^crons\s*=\s*\["\*\/5 \* \* \* \*"\]$/m);
  assert.doesNotMatch(config, /^\s*\[\[triggers\.crons\]\]/m);
});

test("staging Worker entrypoint implements scheduled reconciliation for the cron", async () => {
  const worker = await readFile(workerUrl, "utf8");
  assert.match(worker, /scheduled\(controller, env, ctx\)/);
  assert.match(worker, /handleScheduledReconciliation/);
});

test("staging config references the actual Worker entrypoint", async () => {
  const [config, worker] = await Promise.all([
    readFile(stagingConfigUrl, "utf8"),
    readFile(workerUrl, "utf8"),
  ]);
  assert.match(config, /^main\s*=\s*"worker\/index\.js"\s*$/m);
  assert.match(worker, /export default\s*\{/);
  assert.match(worker, /"disabled-until-configured"/);
  assert.match(worker, /SERVER_NOT_CONFIGURED_FAIL_CLOSED/);
});


test("staging migrator has a deployable config pinned only to the staging D1 database", async () => {
  const config = await readFile(new URL("../wrangler.staging-migrator.toml", import.meta.url), "utf8");
  assert.match(config, /^name\s*=\s*"ai-council-staging-migrator"\s*$/m);
  assert.match(config, /^main\s*=\s*"worker\/staging-migrator\.js"\s*$/m);
  assert.match(config, /^binding\s*=\s*"STAGING_DB"\s*$/m);
  assert.match(config, /^database_name\s*=\s*"ai-council-staging"\s*$/m);
  assert.match(config, /^database_id\s*=\s*"d707fc82-baf8-4be4-85ae-69d403043ef8"\s*$/m);
  assert.doesNotMatch(config, /\[ai\]/);
  assert.doesNotMatch(config, /ccabdf85-ba45-45ef-9ac5-293a672d10bb|ai-council-db/);
});

test("runtime health is honest and diagnoses bindings and schema without provider calls", async () => {
  const worker = await readFile(workerUrl, "utf8");
  assert.match(worker, /apiReady/);
  assert.match(worker, /disabled-until-configured/);
  assert.match(worker, /SELECT auth_mode FROM provider_models LIMIT 0/);
  assert.match(worker, /SELECT privacy_exception_acknowledged FROM provider_controls LIMIT 0/);
  assert.match(worker, /SELECT privacy_mode FROM provider_models LIMIT 0/);
  assert.match(worker, /quota-and-approval-gated/);
});


test("staging deployment workflow is main-only and gated against paid paths", async () => {
  const workflow = await readFile(new URL("../.github/workflows/deploy-staging-workers.yml", import.meta.url), "utf8");
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^\s{2}(push|pull_request):/m);
  assert.match(workflow, /workflow_dispatch/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment:\s*staging-worker-deploy/);
  assert.match(workflow, /STAGING_BILLING_NO_PAID_PATH_ACK/);
  assert.match(workflow, /test "\$STAGING_BILLING_NO_PAID_PATH_ACK" = "\$BILLING_ACK_EXPECTED"/);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN/);
  assert.match(workflow, /wrangler@4\.171\.0/);
  assert.match(workflow, /staging-migrate\.yml/);
  assert.match(workflow, /wrangler\.staging-migrator\.toml/);
  assert.match(workflow, /wrangler\.staging\.toml/);
  assert.match(workflow, /GROQ_API_KEY/);
  assert.match(workflow, /secret put GROQ_API_KEY/);
  assert.doesNotMatch(workflow, /wrangler d1 execute/i);
  assert.doesNotMatch(workflow, /ai-council-db|ccabdf85-ba45-45ef-9ac5-293a672d10bb/);
});
