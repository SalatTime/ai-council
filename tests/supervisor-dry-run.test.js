import test from "node:test";
import assert from "node:assert/strict";

const moduleUnderTest = await import("../src/supervisor-dry-run.js").catch(() => ({}));
const planSupervisorDryRun = moduleUnderTest.planSupervisorDryRun;

function plan(snapshot, options) {
  assert.equal(
    typeof planSupervisorDryRun,
    "function",
    "src/supervisor-dry-run.js must export planSupervisorDryRun",
  );
  return planSupervisorDryRun(snapshot, options);
}

const NOW = "2026-12-07T14:00:00.000Z";

function eligibleEngine(overrides = {}) {
  return {
    freeStatus: "VERIFIED_FREE",
    quota: {
      state: "available",
      evidenceSource: "provider_dashboard",
      checkedAt: "2026-12-07T13:55:00.000Z",
      validUntil: "2026-12-07T14:05:00.000Z",
      remainingRequests: 10,
      remainingUnits: 5000,
    },
    billing: {
      verification: "no_paid_path_confirmed",
      paidPathEnabled: false,
      overageEnabled: false,
      autoRechargeEnabled: false,
      cardRequired: false,
      cardPresent: false,
    },
    ...overrides,
  };
}

function task(id, kind, overrides = {}) {
  return {
    id,
    kind,
    engineId: "engine-free",
    dependsOn: [],
    ownedPaths: kind === "implementation" ? [`src/${id}.js`] : [],
    estimatedUnits: 100,
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    now: NOW,
    currentEpoch: 7,
    engines: {
      "engine-free": eligibleEngine(),
    },
    tasks: [],
    completedTaskIds: [],
    dispatchLedger: [],
    activeLeases: [],
    ...overrides,
  };
}

test("plans independent read-only tasks in parallel", () => {
  const result = plan(snapshot({
    tasks: [
      task("research-a", "analysis"),
      task("review-b", "review"),
      task("test-c", "test"),
    ],
  }));

  assert.equal(result.mode, "DRY_RUN");
  assert.equal(result.noExternalCalls, true);
  assert.deepEqual(result.actions.map((action) => action.taskId), [
    "research-a",
    "review-b",
    "test-c",
  ]);
  assert.ok(result.actions.every((action) => action.type === "WOULD_DISPATCH"));
  assert.equal(new Set(result.actions.map((action) => action.parallelGroup)).size, 1);
});

test("blocks an engine with unknown quota evidence", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        quota: { ...eligibleEngine().quota, state: "unknown" },
      }),
    },
    tasks: [task("analysis-a", "analysis")],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "QUOTA_UNKNOWN");
});

test("blocks an exhausted engine without attempting a fallback", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        quota: { ...eligibleEngine().quota, state: "exhausted" },
      }),
      "engine-other": eligibleEngine(),
    },
    tasks: [task("analysis-a", "analysis")],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "QUOTA_EXHAUSTED");
  assert.equal(result.blocked[0].engineId, "engine-free");
});

test("blocks stale quota evidence instead of assuming a reset", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        quota: {
          ...eligibleEngine().quota,
          validUntil: "2026-12-07T13:59:59.999Z",
        },
      }),
    },
    tasks: [task("analysis-a", "analysis")],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "QUOTA_EVIDENCE_STALE");
});

test("blocks zero or missing request/unit balances", () => {
  for (const quota of [
    { ...eligibleEngine().quota, remainingRequests: 0 },
    { ...eligibleEngine().quota, remainingUnits: 0 },
    { ...eligibleEngine().quota, remainingRequests: undefined },
  ]) {
    const result = plan(snapshot({
      engines: { "engine-free": eligibleEngine({ quota }) },
      tasks: [task("analysis-a", "analysis")],
    }));
    assert.equal(result.actions.length, 0);
    assert.ok(["QUOTA_EXHAUSTED", "QUOTA_UNKNOWN"].includes(result.blocked[0].reason));
  }
});

test("blocks billing state when paid path or overage is not explicitly disabled", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        billing: {
          ...eligibleEngine().billing,
          overageEnabled: true,
        },
      }),
    },
    tasks: [task("analysis-a", "analysis")],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "BILLING_UNSAFE");
});

test("requires authoritative verified-free status even when quota counters look available", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({ freeStatus: "UNKNOWN" }),
    },
    tasks: [task("analysis-a", "analysis")],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "QUOTA_UNKNOWN");
});

test("does not re-dispatch a running task", () => {
  const result = plan(snapshot({
    tasks: [task("analysis-a", "analysis")],
    dispatchLedger: [{ taskId: "analysis-a", status: "running", epoch: 7 }],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "DISPATCH_RECONCILIATION_REQUIRED");
});

test("does not re-dispatch a task with an ambiguous outcome", () => {
  const result = plan(snapshot({
    tasks: [task("analysis-a", "analysis")],
    dispatchLedger: [{ taskId: "analysis-a", status: "unknown", epoch: 7 }],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "DISPATCH_RECONCILIATION_REQUIRED");
});

test("blocks an old-epoch dispatch result until it is reconciled", () => {
  const result = plan(snapshot({
    tasks: [task("analysis-a", "analysis")],
    dispatchLedger: [{ taskId: "analysis-a", status: "completed", epoch: 6 }],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "STALE_EPOCH");
});

test("blocks implementation while any live writer lease exists", () => {
  const result = plan(snapshot({
    tasks: [task("writer-a", "implementation", { ownedPaths: ["src/other.js"] })],
    activeLeases: [{
      taskId: "another-writer",
      epoch: 7,
      ownedPaths: ["docs/other.md"],
      expiresAt: "2026-12-07T14:01:00.000Z",
    }],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "WRITER_LEASE_ACTIVE");
});

test("selects at most one writer while allowing independent read-only tasks in parallel", () => {
  const result = plan(snapshot({
    tasks: [
      task("research-a", "analysis"),
      task("writer-a", "implementation"),
      task("writer-b", "implementation"),
      task("review-a", "review"),
    ],
  }));

  assert.deepEqual(result.actions.map((action) => action.taskId), [
    "research-a",
    "writer-a",
    "review-a",
  ]);
  assert.equal(result.actions.filter((action) => action.kind === "implementation").length, 1);
  assert.ok(result.blocked.some((item) =>
    item.taskId === "writer-b" && item.reason === "WRITER_ALREADY_SELECTED"
  ));
});

test("blocks a task until all dependencies are reconciled complete", () => {
  const result = plan(snapshot({
    tasks: [task("review-a", "review", { dependsOn: ["analysis-a"] })],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "DEPENDENCY_INCOMPLETE");
});

test("does not block a dependent task after its dependency is completed", () => {
  const result = plan(snapshot({
    tasks: [task("review-a", "review", { dependsOn: ["analysis-a"] })],
    completedTaskIds: ["analysis-a"],
  }));

  assert.deepEqual(result.actions.map((action) => action.taskId), ["review-a"]);
});

test("does not treat a completed dispatch record as complete without reconciliation", () => {
  const result = plan(snapshot({
    tasks: [task("analysis-a", "analysis")],
    dispatchLedger: [{ taskId: "analysis-a", status: "completed", epoch: 7 }],
  }));

  assert.equal(result.actions.length, 0);
  assert.equal(result.blocked[0].reason, "DISPATCH_RECONCILIATION_REQUIRED");
});

test("enforces the remaining request count when planning parallel tasks", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        quota: { ...eligibleEngine().quota, remainingRequests: 1 },
      }),
    },
    tasks: [
      task("analysis-a", "analysis"),
      task("review-a", "review"),
    ],
  }));

  assert.deepEqual(result.actions.map((action) => action.taskId), ["analysis-a"]);
  assert.ok(result.blocked.some((item) =>
    item.taskId === "review-a" && item.reason === "QUOTA_EXHAUSTED"
  ));
});

test("rejects duplicate task IDs", () => {
  assert.throws(
    () => plan(snapshot({
      tasks: [
        task("duplicate", "analysis"),
        task("duplicate", "review"),
      ],
    })),
    /duplicate task id/i,
  );
});

test("rejects unsupported task kinds and unsafe writer paths", () => {
  assert.throws(
    () => plan(snapshot({ tasks: [task("bad-kind", "deploy")] })),
    /unsupported task kind/i,
  );
  assert.throws(
    () => plan(snapshot({
      tasks: [task("bad-path", "implementation", { ownedPaths: ["../main.js"] })],
    })),
    /unsafe owned path/i,
  );
});

test("uses a bounded read-only parallelism limit", () => {
  const result = plan(snapshot({
    tasks: [
      task("analysis-a", "analysis"),
      task("analysis-b", "analysis"),
      task("review-a", "review"),
    ],
  }), { maxParallelReadOnly: 2 });

  assert.deepEqual(result.actions.map((action) => action.taskId), [
    "analysis-a",
    "analysis-b",
  ]);
  assert.ok(result.blocked.some((item) =>
    item.taskId === "review-a" && item.reason === "READ_ONLY_CAPACITY_REACHED"
  ));
});


test("reports writer lease path overlap on path-segment boundaries", () => {
  const overlapping = plan(snapshot({
    tasks: [task("writer-child", "implementation", { ownedPaths: ["src/module/file.js"] })],
    activeLeases: [{
      taskId: "active-writer",
      epoch: 7,
      ownedPaths: ["src/module"],
      expiresAt: "2026-12-07T14:01:00.000Z",
    }],
  }));
  assert.equal(overlapping.blocked[0].reason, "WRITER_LEASE_ACTIVE");
  assert.equal(overlapping.blocked[0].overlapsActiveLease, true);

  const samePrefixButDifferentPath = plan(snapshot({
    tasks: [task("writer-sibling", "implementation", { ownedPaths: ["src/module-old/file.js"] })],
    activeLeases: [{
      taskId: "active-writer",
      epoch: 7,
      ownedPaths: ["src/module"],
      expiresAt: "2026-12-07T14:01:00.000Z",
    }],
  }));
  assert.equal(samePrefixButDifferentPath.blocked[0].reason, "WRITER_LEASE_ACTIVE");
  assert.equal(samePrefixButDifferentPath.blocked[0].overlapsActiveLease, false);
});

test("ignores expired writer leases when planning a new writer", () => {
  const result = plan(snapshot({
    tasks: [task("writer-after-expiry", "implementation")],
    activeLeases: [{
      taskId: "expired-writer",
      epoch: 6,
      ownedPaths: ["src/old.js"],
      expiresAt: "2026-12-07T13:59:59.999Z",
    }],
  }));

  assert.deepEqual(result.actions.map((action) => action.taskId), ["writer-after-expiry"]);
});

test("accounts for estimated units when planning tasks against one engine", () => {
  const result = plan(snapshot({
    engines: {
      "engine-free": eligibleEngine({
        quota: { ...eligibleEngine().quota, remainingUnits: 150 },
      }),
    },
    tasks: [
      task("analysis-a", "analysis", { estimatedUnits: 100 }),
      task("review-a", "review", { estimatedUnits: 100 }),
    ],
  }));

  assert.deepEqual(result.actions.map((action) => action.taskId), ["analysis-a"]);
  assert.ok(result.blocked.some((item) =>
    item.taskId === "review-a" && item.reason === "QUOTA_EXHAUSTED"
  ));
});
