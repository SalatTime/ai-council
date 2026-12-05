import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";

const retiredScript = new URL(
  "../scripts/run-d1-staging-concurrency.js",
  import.meta.url,
);

test("account-wide D1 API-token staging runner remains removed", async () => {
  await assert.rejects(access(retiredScript), { code: "ENOENT" });
});

test("package scripts do not restore the account-wide D1 API-token runner", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.ok(
    !Object.values(packageJson.scripts || {}).some((command) =>
      command.includes("run-d1-staging-concurrency.js")
    ),
  );
});

test("staging test plan requires the isolated OIDC Worker and prohibits D1 Write tokens", async () => {
  const plan = await readFile(
    new URL("../docs/D1_STAGING_TEST_PLAN_AR.md", import.meta.url),
    "utf8",
  );
  assert.match(plan, /إلغاء مسار D1 API Token/);
  assert.match(plan, /لا تنشئ Cloudflare API Token بصلاحية D1 Write/);
  assert.match(plan, /Worker معزول/);
  assert.match(plan, /لا D1 Write token/);
});
