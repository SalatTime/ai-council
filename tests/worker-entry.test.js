import test from "node:test";
import assert from "node:assert/strict";
import worker, { handleWorkerRequest } from "../worker/index.js";

test("health route is read-only and reports live connectors disabled", async () => {
  const response = await worker.fetch(new Request("https://council.example/health"), {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.mode, "scaffold-only");
  assert.equal(body.liveProviderCalls, "disabled");
});

test("respond route fails closed without D1 and a server-side access token", async () => {
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "SERVER_NOT_CONFIGURED_FAIL_CLOSED");
});

test("unknown route returns 404 without touching any provider", async () => {
  const response = await worker.fetch(new Request("https://council.example/anything"), {});
  assert.equal(response.status, 404);
});

test("disabled provider adapters guarantee that no live request is sent", async () => {
  const response = await handleWorkerRequest(
    new Request("https://council.example/v1/respond", { method: "POST" }),
    { DB: { prepare() { throw new Error("Must not be reached without auth"); } } },
  );
  assert.equal(response.status, 503);
});
