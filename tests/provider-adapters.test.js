import test from "node:test";
import assert from "node:assert/strict";
import {
  createAdapterRegistry,
  createDisabledAdapter,
  createDisabledAdapters,
} from "../src/provider-adapters.js";

test("disabled adapter refuses every call before any network work", async () => {
  const adapter = createDisabledAdapter();
  await assert.rejects(adapter.complete({ prompt: "Hello" }), (error) => {
    assert.equal(error.message, "LIVE_CONNECTORS_DISABLED");
    assert.equal(error.dispatchState, "not_sent");
    return true;
  });
});

test("disabled adapter factory is frozen and returns null for invalid ids", () => {
  const adapters = createDisabledAdapters();
  assert.equal(Object.isFrozen(adapters), true);
  assert.equal(adapters.get(""), null);
  assert.equal(adapters.get(undefined), null);
  assert.equal(adapters.get(42), null);
  assert.notEqual(adapters.get("openai-compatible"), null);
});

test("adapter registry returns only explicitly registered adapters", () => {
  const registered = createDisabledAdapter();
  const registry = createAdapterRegistry([
    { adapterId: "openai-compatible", adapter: registered },
  ]);

  assert.equal(registry.get("openai-compatible"), registered);
  assert.equal(registry.get("cloudflare-workers-ai"), null);
  assert.equal(registry.get(""), null);
  assert.equal(registry.get(null), null);
});

test("adapter registry rejects duplicate ids", () => {
  assert.throws(
    () => createAdapterRegistry([
      { adapterId: "openai-compatible", adapter: createDisabledAdapter() },
      { adapterId: "openai-compatible", adapter: createDisabledAdapter() },
    ]),
    /Duplicate adapter id/,
  );
});

test("adapter registry rejects invalid ids and missing complete()", () => {
  assert.throws(() => createAdapterRegistry([{ adapterId: "Bad Id", adapter: createDisabledAdapter() }]), /Invalid adapter id/);
  assert.throws(() => createAdapterRegistry([{ adapterId: "ok-id", adapter: {} }]), /complete\(\)/);
  assert.throws(() => createAdapterRegistry([{ adapterId: "ok-id" }]), /complete\(\)/);
  assert.throws(() => createAdapterRegistry([null]), /Adapter entry must be an object/);
  assert.throws(() => createAdapterRegistry("not-an-array"), /must be an array/);
});
