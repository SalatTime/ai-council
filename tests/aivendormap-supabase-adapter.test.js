import test from "node:test";
import assert from "node:assert/strict";
import {
  createSupabaseAdapter,
  mapAccountFromDb,
  mapDecisionKindFromDb,
  mapRequestRow,
  mapStatusFromDb,
} from "../src/aivendormap-supabase-adapter.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const R1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const L1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function createQuery(result, calls) {
  const query = {
    calls,
    select(columns) {
      calls.push(["select", columns]);
      return query;
    },
    insert(row) {
      calls.push(["insert", row]);
      return query;
    },
    update(row) {
      calls.push(["update", row]);
      return query;
    },
    delete() {
      calls.push(["delete"]);
      return query;
    },
    eq(column, value) {
      calls.push(["eq", column, value]);
      return query;
    },
    order(column, options) {
      calls.push(["order", column, options]);
      return query;
    },
    limit(count) {
      calls.push(["limit", count]);
      return query;
    },
    maybeSingle() {
      calls.push(["maybeSingle"]);
      return Promise.resolve(result);
    },
    single() {
      calls.push(["single"]);
      return Promise.resolve(result);
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
}

function fakeClient({ session = null, tableResults = {}, rpcResults = {} } = {}) {
  const calls = { from: [], rpc: [] };
  const indices = {};
  return {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
    },
    from(table) {
      const configured = tableResults[table];
      const index = indices[table] ?? 0;
      const result = Array.isArray(configured)
        ? configured[Math.min(index, configured.length - 1)]
        : configured ?? { data: [], error: null };
      indices[table] = index + 1;
      const query = createQuery(result, []);
      calls.from.push({ table, query });
      return query;
    },
    rpc(name, args) {
      calls.rpc.push({ name, args });
      return Promise.resolve(rpcResults[name] ?? { data: null, error: null });
    },
    calls,
  };
}

function session(role = "owner") {
  return {
    user: { id: U1, email: "amina@northwind.example", user_metadata: { full_name: "Amina Haddad" } },
    role,
  };
}

function membership(role = "owner", workspaceId = W1) {
  return { data: { workspace_id: workspaceId, role }, error: null };
}

function requestRow(overrides = {}) {
  return {
    id: R1,
    workspace_id: W1,
    requester_id: U1,
    requester_name: "Jonas Weber",
    requester_email: "jonas@northwind.example",
    department: "Design",
    vendor_name: "Figma",
    product_name: "Figma AI",
    website: "https://figma.com",
    intended_use: "Generate layout variations from internal wireframes.",
    business_purpose: "Speed up early design exploration.",
    business_owner: "Tom Becker",
    expected_data_classes: ["internal", "confidential"],
    connectors: [],
    autonomous_actions: false,
    external_sharing: false,
    account_type: "personal",
    vendor_terms_reviewed: false,
    monthly_cost: null,
    currency: "GBP",
    status: "pending",
    decision_reason: null,
    approval_conditions: null,
    approved_data_classes: [],
    approved_use: null,
    decided_by: null,
    decided_at: null,
    approval_expires_at: null,
    access_mode: "read",
    vendor_terms_clarity: "unclear",
    request_link_id: L1,
    revoked_at: null,
    revoked_by: null,
    revocation_reason: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const validPublicPayload = {
  toolName: "Figma AI",
  vendor: "Figma",
  website: "https://figma.com",
  intendedUse: "Generate layout variations from internal wireframes.",
  businessPurpose: "Speed up early design exploration.",
  dataClasses: ["internal"],
  integrations: [],
  accessMode: "read",
  externalSharing: false,
  accountType: "unknown",
  vendorTerms: "unknown",
  ownerName: "",
  budgetKnown: false,
  budgetMonthly: null,
  requesterName: "Jonas Weber",
  requesterEmail: "jonas@northwind.example",
  department: "Design",
};

test("adapter requires a client with from and rpc", () => {
  assert.throws(() => createSupabaseAdapter(null), /SUPABASE_CLIENT_REQUIRED/);
  assert.throws(() => createSupabaseAdapter({}), /SUPABASE_CLIENT_REQUIRED/);
});

test("getSession derives the active workspace and role from membership", async () => {
  const client = fakeClient({ session: session("owner"), tableResults: { workspace_members: membership("owner") } });
  const adapter = createSupabaseAdapter(client);
  const active = await adapter.getSession();
  assert.equal(active.workspaceId, W1);
  assert.equal(active.role, "owner");
  assert.equal(active.mode, "supabase");
});

test("listRequests scopes every query to the active workspace and maps rows", async () => {
  const client = fakeClient({
    session: session("reviewer"),
    tableResults: {
      workspace_members: membership("reviewer"),
      tool_requests: { data: [requestRow()], error: null },
    },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  const rows = await adapter.listRequests(W1);
  assert.equal(rows[0].toolName, "Figma AI");
  assert.equal(rows[0].status, "submitted");
  assert.equal(rows[0].accountType, "free_personal");
  const query = client.calls.from.find((entry) => entry.table === "tool_requests").query;
  assert.deepEqual(query.calls.find((call) => call[0] === "eq"), ["eq", "workspace_id", W1]);
});

test("cross-tenant workspace access is rejected before any query", async () => {
  const client = fakeClient({
    session: session("owner"),
    tableResults: { workspace_members: membership("owner") },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await assert.rejects(() => adapter.listRequests(W2), /TENANT_ACCESS_DENIED/);
});

test("members cannot decide requests", async () => {
  const client = fakeClient({
    session: session("member"),
    tableResults: { workspace_members: membership("member") },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await assert.rejects(
    () =>
      adapter.decideRequest(W1, R1, {
        kind: "approve",
        reason: "Looks fine",
        allowedDataClasses: ["internal"],
      }),
    /TENANT_ACCESS_DENIED/,
  );
});

test("reviewers decide through the audited RPC with explicit reason and data classes", async () => {
  const client = fakeClient({
    session: session("reviewer"),
    tableResults: { workspace_members: membership("reviewer") },
    rpcResults: {
      decide_request: { data: requestRow({ status: "approved", decided_at: "2026-12-02T10:00:00.000Z" }), error: null },
    },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  const updated = await adapter.decideRequest(W1, R1, {
    kind: "approve",
    reason: "Managed plan and named owner",
    allowedDataClasses: ["internal"],
    allowedUseCases: "Internal drafting",
    reviewDueDays: 90,
  });
  assert.equal(updated.status, "approved");
  assert.equal(client.calls.rpc.length, 1);
  assert.equal(client.calls.rpc[0].name, "decide_request");
  assert.equal(client.calls.rpc[0].args.p_request_id, R1);
  assert.equal(client.calls.rpc[0].args.p_kind, "approve");
  assert.deepEqual(client.calls.rpc[0].args.p_allowed_data_classes, ["internal"]);
});

test("decision validation rejects missing reasons and conditions", async () => {
  const client = fakeClient({
    session: session("reviewer"),
    tableResults: { workspace_members: membership("reviewer") },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await assert.rejects(
    () => adapter.decideRequest(W1, R1, { kind: "approve", reason: "", allowedDataClasses: ["internal"] }),
    /DECISION_REASON_INVALID/,
  );
  await assert.rejects(
    () =>
      adapter.decideRequest(W1, R1, {
        kind: "approve_with_conditions",
        reason: "Conditional",
        conditions: "",
        allowedDataClasses: ["internal"],
      }),
    /CONDITIONS_INVALID/,
  );
});

test("createRequest stamps workspace, requester and pending status", async () => {
  const client = fakeClient({
    session: session("member"),
    tableResults: {
      workspace_members: membership("member"),
      tool_requests: { data: requestRow(), error: null },
    },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await adapter.createRequest(W1, validPublicPayload);
  const query = client.calls.from.find((entry) => entry.table === "tool_requests").query;
  const insert = query.calls.find((call) => call[0] === "insert")[1];
  assert.equal(insert.workspace_id, W1);
  assert.equal(insert.requester_id, U1);
  assert.equal(insert.status, "pending");
  assert.equal(insert.account_type, "unknown");
});

test("createRequest rejects invalid email and non-HTTPS website", async () => {
  const client = fakeClient({
    session: session("member"),
    tableResults: { workspace_members: membership("member") },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await assert.rejects(
    () => adapter.createRequest(W1, { ...validPublicPayload, requesterEmail: "not-an-email" }),
    /REQUESTER_EMAIL_INVALID/,
  );
  await assert.rejects(
    () => adapter.createRequest(W1, { ...validPublicPayload, website: "http://example.com" }),
    /WEBSITE_HTTPS_REQUIRED/,
  );
});

test("request links are created only through the RPC and return the token once", async () => {
  const token = "a".repeat(64);
  const client = fakeClient({
    session: session("admin"),
    tableResults: { workspace_members: membership("admin") },
    rpcResults: {
      create_request_link: {
        data: {
          token,
          link: {
            id: L1,
            workspaceId: W1,
            label: "Design intake",
            tokenPrefix: "abcd1234",
            expiresAt: "2026-12-20T10:00:00.000Z",
            revokedAt: null,
            maxRequests: 20,
            requestCount: 0,
          },
        },
        error: null,
      },
    },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  const created = await adapter.createRequestLink(W1, { label: "Design intake", expiresInDays: 14 });
  assert.equal(created.token, token);
  assert.equal(created.link.id, L1);
  assert.equal(client.calls.rpc[0].name, "create_request_link");
  assert.equal(client.calls.rpc[0].args.p_workspace_id, W1);
});

test("members cannot create request links", async () => {
  const client = fakeClient({
    session: session("member"),
    tableResults: { workspace_members: membership("member") },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  await assert.rejects(() => adapter.createRequestLink(W1, { label: "x" }), /TENANT_ACCESS_DENIED/);
});

test("public submission needs no session and sends only sanitized fields", async () => {
  const client = fakeClient({
    session: null,
    rpcResults: { submit_public_request: { data: { ok: true }, error: null } },
  });
  const adapter = createSupabaseAdapter(client);
  const result = await adapter.submitPublicRequest("b".repeat(64), {
    ...validPublicPayload,
    status: "approved",
    requester_id: U1,
  });
  assert.deepEqual(result, { ok: true });
  const payload = client.calls.rpc[0].args.p_payload;
  assert.equal(payload.toolName, "Figma AI");
  assert.equal(payload.status, undefined);
  assert.equal(payload.requester_id, undefined);
});

test("public submission rejects forbidden secret-shaped keys", async () => {
  const client = fakeClient({ session: null });
  const adapter = createSupabaseAdapter(client);
  await assert.rejects(
    () => adapter.submitPublicRequest("b".repeat(64), { ...validPublicPayload, password: "hunter2" }),
    /FORBIDDEN_FIELD/,
  );
});

test("public submission rejects short tokens", async () => {
  const client = fakeClient({ session: null });
  const adapter = createSupabaseAdapter(client);
  await assert.rejects(() => adapter.submitPublicRequest("short", validPublicPayload), /INVALID_LINK/);
});

test("policy updates require admin and merge the existing policy JSON", async () => {
  const client = fakeClient({
    session: session("admin"),
    tableResults: {
      workspace_members: membership("admin"),
      policies: [
        { data: { policy_json: { requireOwner: true }, version: 2 }, error: null },
        { data: { workspace_id: W1, policy_json: { requireOwner: false }, version: 3, updated_at: "2026-12-03T00:00:00.000Z" }, error: null },
      ],
    },
  });
  const adapter = createSupabaseAdapter(client);
  await adapter.getSession();
  const updated = await adapter.updatePolicy(W1, { requireOwner: false });
  assert.equal(updated.requireOwner, false);
  assert.equal(updated.version, 3);
  const updateCall = client.calls.from
    .filter((entry) => entry.table === "policies")[1]
    .query.calls.find((call) => call[0] === "update");
  assert.equal(updateCall[1].version, 3);
  assert.equal(updateCall[1].updated_by, U1);
});

test("audit history is reviewer-only", async () => {
  const memberClient = fakeClient({
    session: session("member"),
    tableResults: { workspace_members: membership("member") },
  });
  const memberAdapter = createSupabaseAdapter(memberClient);
  await memberAdapter.getSession();
  await assert.rejects(() => memberAdapter.listAudit(W1), /TENANT_ACCESS_DENIED/);

  const reviewerClient = fakeClient({
    session: session("reviewer"),
    tableResults: {
      workspace_members: membership("reviewer"),
      audit_events: { data: [{ id: 1, workspace_id: W1, event_type: "request.created", entity_type: "tool_request", created_at: "2026-12-01T00:00:00.000Z" }], error: null },
    },
  });
  const reviewerAdapter = createSupabaseAdapter(reviewerClient);
  await reviewerAdapter.getSession();
  const events = await reviewerAdapter.listAudit(W1);
  assert.equal(events[0].action, "request.created");
});

test("row mappers normalise statuses, decisions and account types", () => {
  assert.equal(mapStatusFromDb("pending"), "submitted");
  assert.equal(mapStatusFromDb("more_info"), "more_info_requested");
  assert.equal(mapStatusFromDb("approved_with_conditions"), "approved_with_conditions");
  assert.equal(mapDecisionKindFromDb("approved"), "approve");
  assert.equal(mapDecisionKindFromDb("more_info"), "request_more_info");
  assert.equal(mapAccountFromDb("managed"), "managed_business");
  assert.equal(mapAccountFromDb("personal"), "free_personal");
  const mapped = mapRequestRow(requestRow({ status: "more_info", decision_reason: "Need data flow", decided_at: "2026-12-02T00:00:00.000Z" }));
  assert.equal(mapped.status, "more_info_requested");
  assert.equal(mapped.decision.reason, "Need data flow");
});
