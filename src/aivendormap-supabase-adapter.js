// Dedicated Supabase adapter for AIVendorMap.
//
// The caller supplies an authenticated Supabase client created with the
// public anon key. This module never creates a service-role client and never
// trusts a caller-supplied workspace id: it derives the active workspace from
// the user's membership and checks it before every tenant query. Row Level
// Security and the SECURITY DEFINER RPCs remain the authoritative controls.

import { sanitizePublicRequest } from "../supabase/functions/public-request/validate.js";

export const ROLES = Object.freeze(["owner", "admin", "reviewer", "member"]);
export const REVIEWER_ROLES = Object.freeze(["owner", "admin", "reviewer"]);
export const ADMIN_ROLES = Object.freeze(["owner", "admin"]);

export function canAccessWorkspace(member, workspaceId, allowedRoles = ROLES) {
  return Boolean(member && member.workspaceId === workspaceId && allowedRoles.includes(member.role));
}

export const DECISION_KINDS = Object.freeze([
  "approve",
  "approve_with_conditions",
  "request_more_info",
  "reject",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function assertUuid(value, label) {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new Error(`${label}_INVALID`);
  }
  return value;
}

function assertText(value, label, min, max) {
  if (typeof value !== "string") throw new Error(`${label}_REQUIRED`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw new Error(`${label}_INVALID`);
  return trimmed;
}

export function mapAccountToDb(accountType) {
  if (accountType === "managed_business") return "managed";
  if (accountType === "free_personal") return "personal";
  return "unknown";
}

export function mapAccountFromDb(accountType) {
  if (accountType === "managed") return "managed_business";
  if (accountType === "personal") return "free_personal";
  return "unknown";
}

export function mapStatusFromDb(status) {
  if (status === "pending") return "submitted";
  if (status === "more_info") return "more_info_requested";
  return status;
}

export function mapDecisionKindFromDb(status) {
  if (status === "approved") return "approve";
  if (status === "approved_with_conditions") return "approve_with_conditions";
  if (status === "rejected") return "reject";
  if (status === "more_info") return "request_more_info";
  return null;
}

export function mapRequestRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    requesterName: row.requester_name ?? "",
    requesterEmail: row.requester_email ?? "",
    department: row.department ?? "",
    toolName: row.product_name,
    vendor: row.vendor_name,
    website: row.website ?? "",
    intendedUse: row.intended_use ?? row.business_purpose ?? "",
    businessPurpose: row.business_purpose ?? "",
    dataClasses: row.expected_data_classes ?? [],
    integrations: row.connectors ?? [],
    accessMode: row.access_mode ?? (row.autonomous_actions ? "autonomous_agent" : "read"),
    externalSharing: Boolean(row.external_sharing),
    accountType: mapAccountFromDb(row.account_type),
    vendorTerms: row.vendor_terms_clarity ?? (row.vendor_terms_reviewed ? "clear" : "unknown"),
    ownerName: row.business_owner ?? "",
    budgetKnown: row.monthly_cost !== null && row.monthly_cost !== undefined,
    budgetMonthly:
      row.monthly_cost === null || row.monthly_cost === undefined ? null : Number(row.monthly_cost),
    currency: row.currency ?? "GBP",
    status: mapStatusFromDb(row.status),
    submittedAt: row.created_at,
    updatedAt: row.updated_at,
    reviewDueAt: row.approval_expires_at ?? null,
    decision: row.decided_at
      ? {
          kind: mapDecisionKindFromDb(row.status),
          decidedBy: row.decided_by ?? null,
          decidedAt: row.decided_at,
          reason: row.decision_reason ?? "",
          conditions: row.approval_conditions ?? "",
          allowedDataClasses: row.approved_data_classes ?? [],
          allowedUseCases: row.approved_use ?? "",
          reviewDueAt: row.approval_expires_at ?? null,
        }
      : null,
    revokedAt: row.revoked_at ?? null,
    revokedBy: row.revoked_by ?? null,
    revocationReason: row.revocation_reason ?? null,
    requestLinkId: row.request_link_id ?? null,
  };
}

export function mapToolRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.product_name,
    vendor: row.vendor_name,
    website: row.website ?? "",
    category: row.plan_tier ?? "",
    ownerName: row.business_owner ?? "",
    vendorPlan: row.plan_tier ?? "",
    costMonthly:
      row.monthly_cost === null || row.monthly_cost === undefined ? null : Number(row.monthly_cost),
    currency: row.currency ?? "GBP",
    dataClasses: row.allowed_data_classes ?? [],
    permittedUse: row.approved_use ?? "",
    conditions: row.approval_conditions ?? "",
    integrations: [],
    accessMode: "read",
    status: row.status,
    approvedAt: row.approved_at ?? null,
    approvedBy: row.approved_by ?? null,
    reviewDueAt: row.review_at ?? null,
    revokedAt: row.revoked_at ?? null,
    sourceRequestId: row.request_id ?? null,
    notes: "",
  };
}

export function mapPolicyRow(row) {
  if (!row) return null;
  const policy = row.policy_json ?? {};
  return {
    workspaceId: row.workspace_id,
    allowedDataClasses: policy.allowedDataClasses ?? [],
    dataClassExamples: policy.dataClassExamples ?? {},
    requireOwner: policy.requireOwner !== false,
    requireBusinessPurpose: policy.requireBusinessPurpose !== false,
    maxReviewDays: Number(policy.maxReviewDays ?? 180),
    bannedVendors: policy.bannedVendors ?? [],
    version: row.version ?? 1,
    updatedAt: row.updated_at,
  };
}

export function mapAuditRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    workspaceId: row.workspace_id,
    at: row.created_at,
    actorId: row.actor_id ?? null,
    action: row.event_type,
    entityType: row.entity_type,
    entityId: row.entity_id ?? null,
    details: row.details ?? {},
  };
}

export function mapLinkRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspaceId ?? row.workspace_id,
    label: row.label ?? "",
    tokenPrefix: row.tokenPrefix ?? row.token_prefix ?? "",
    expiresAt: row.expiresAt ?? row.expires_at ?? null,
    revokedAt: row.revokedAt ?? row.revoked_at ?? null,
    maxRequests: Number(row.maxRequests ?? row.max_requests ?? 0),
    requestCount: Number(row.requestCount ?? row.request_count ?? 0),
  };
}

export function mapWorkspaceRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    defaultReviewDays: Number(row.default_review_days ?? 90),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMemberRow(row) {
  if (!row) return null;
  return {
    workspaceId: row.workspace_id,
    userId: row.user_id,
    role: row.role,
    joinedAt: row.created_at,
  };
}

function assertRequestInput(input) {
  if (!input || typeof input !== "object") throw new Error("REQUEST_INPUT_REQUIRED");
  assertText(input.toolName, "TOOL_NAME", 2, 120);
  assertText(input.vendor, "VENDOR", 2, 120);
  assertText(input.intendedUse, "INTENDED_USE", 10, 2000);
  assertText(input.businessPurpose, "BUSINESS_PURPOSE", 8, 2000);
  assertText(input.requesterName, "REQUESTER_NAME", 2, 120);
  if (typeof input.requesterEmail !== "string" || !EMAIL_RE.test(input.requesterEmail.trim())) {
    throw new Error("REQUESTER_EMAIL_INVALID");
  }
  if (!Array.isArray(input.dataClasses) || input.dataClasses.length === 0) {
    throw new Error("DATA_CLASSES_REQUIRED");
  }
  if (input.website && !/^https:\/\/[^\s]+$/i.test(input.website)) {
    throw new Error("WEBSITE_HTTPS_REQUIRED");
  }
  if (input.budgetKnown && (typeof input.budgetMonthly !== "number" || input.budgetMonthly < 0)) {
    throw new Error("BUDGET_INVALID");
  }
  return input;
}

function toRequestInsert(workspaceId, userId, input) {
  return {
    workspace_id: workspaceId,
    requester_id: userId,
    requester_name: input.requesterName.trim(),
    requester_email: input.requesterEmail.trim().toLowerCase(),
    department: input.department ? input.department.trim() : null,
    vendor_name: input.vendor.trim(),
    product_name: input.toolName.trim(),
    plan_tier: null,
    website: input.website ? input.website.trim() : null,
    intended_use: input.intendedUse.trim(),
    business_purpose: input.businessPurpose.trim(),
    business_owner: input.ownerName ? input.ownerName.trim() : null,
    expected_data_classes: input.dataClasses,
    connectors: input.integrations ?? [],
    autonomous_actions: input.accessMode === "autonomous_agent",
    external_sharing: Boolean(input.externalSharing),
    account_type: mapAccountToDb(input.accountType),
    vendor_terms_reviewed: input.vendorTerms === "clear",
    monthly_cost: input.budgetKnown ? input.budgetMonthly : null,
    currency: input.currency || "GBP",
    status: "pending",
    access_mode: input.accessMode || "read",
    vendor_terms_clarity: input.vendorTerms || "unknown",
  };
}

export function createSupabaseAdapter(client, options = {}) {
  if (!client || typeof client.from !== "function" || typeof client.rpc !== "function") {
    throw new Error("SUPABASE_CLIENT_REQUIRED");
  }
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  let session = null;

  async function loadSession() {
    const { data, error } = await client.auth.getSession();
    if (error) throw new Error(error.message ?? "AUTH_ERROR");
    const authSession = data?.session;
    if (!authSession?.user) return null;
    const user = authSession.user;
    const { data: membership, error: membershipError } = await client
      .from("workspace_members")
      .select("workspace_id, role")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();
    if (membershipError) throw new Error(membershipError.message ?? "MEMBERSHIP_ERROR");
    return {
      userId: user.id,
      email: user.email ?? "",
      name: user.user_metadata?.full_name ?? user.email ?? "User",
      workspaceId: membership?.workspace_id ?? "",
      role: membership?.role ?? "member",
      mode: "supabase",
    };
  }

  function requireSession(workspaceId, roles = ROLES) {
    assertUuid(workspaceId, "WORKSPACE_ID");
    if (!session) throw new Error("AUTH_REQUIRED");
    if (!canAccessWorkspace({ workspaceId: session.workspaceId, role: session.role }, workspaceId, roles)) {
      throw new Error("TENANT_ACCESS_DENIED");
    }
    return session;
  }

  async function getSession() {
    session = await loadSession();
    return session;
  }

  async function getWorkspace(workspaceId) {
    requireSession(workspaceId);
    const { data, error } = await client
      .from("workspaces")
      .select("*")
      .eq("id", workspaceId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return mapWorkspaceRow(data);
  }

  async function listMembers(workspaceId) {
    requireSession(workspaceId, REVIEWER_ROLES);
    const { data, error } = await client
      .from("workspace_members")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at");
    if (error) throw new Error(error.message);
    return (data ?? []).map(mapMemberRow);
  }

  async function listRequests(workspaceId) {
    requireSession(workspaceId);
    const { data, error } = await client
      .from("tool_requests")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map(mapRequestRow);
  }

  async function getRequest(workspaceId, requestId) {
    requireSession(workspaceId);
    assertUuid(requestId, "REQUEST_ID");
    const { data, error } = await client
      .from("tool_requests")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("id", requestId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return mapRequestRow(data);
  }

  async function createRequest(workspaceId, input) {
    const active = requireSession(workspaceId);
    assertRequestInput(input);
    const { data, error } = await client
      .from("tool_requests")
      .insert(toRequestInsert(workspaceId, active.userId, input))
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return mapRequestRow(data);
  }

  async function decideRequest(workspaceId, requestId, decision) {
    requireSession(workspaceId, REVIEWER_ROLES);
    assertUuid(requestId, "REQUEST_ID");
    if (!decision || !DECISION_KINDS.includes(decision.kind)) {
      throw new Error("DECISION_KIND_INVALID");
    }
    assertText(decision.reason, "DECISION_REASON", 3, 2000);
    const isApproval = decision.kind === "approve" || decision.kind === "approve_with_conditions";
    if (decision.kind === "approve_with_conditions") {
      assertText(decision.conditions, "CONDITIONS", 3, 2000);
    }
    if (isApproval && (!Array.isArray(decision.allowedDataClasses) || decision.allowedDataClasses.length === 0)) {
      throw new Error("APPROVED_DATA_CLASSES_REQUIRED");
    }
    const { data, error } = await client.rpc("decide_request", {
      p_request_id: requestId,
      p_kind: decision.kind,
      p_reason: decision.reason,
      p_conditions: decision.conditions ?? "",
      p_allowed_data_classes: isApproval ? decision.allowedDataClasses : [],
      p_allowed_use_cases: decision.allowedUseCases ?? "",
      p_review_due_days: isApproval ? decision.reviewDueDays ?? 90 : 0,
    });
    if (error) throw new Error(error.message);
    return mapRequestRow(data);
  }

  async function revokeApproval(workspaceId, requestId, reason) {
    requireSession(workspaceId, REVIEWER_ROLES);
    assertUuid(requestId, "REQUEST_ID");
    assertText(reason, "REVOCATION_REASON", 3, 2000);
    const { data, error } = await client.rpc("revoke_approval", {
      p_request_id: requestId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    return mapRequestRow(data);
  }

  async function listTools(workspaceId) {
    requireSession(workspaceId);
    const { data, error } = await client
      .from("ai_tools")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("product_name");
    if (error) throw new Error(error.message);
    return (data ?? []).map(mapToolRow);
  }

  async function getTool(workspaceId, toolId) {
    requireSession(workspaceId);
    assertUuid(toolId, "TOOL_ID");
    const { data, error } = await client
      .from("ai_tools")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("id", toolId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return mapToolRow(data);
  }

  async function getPolicy(workspaceId) {
    requireSession(workspaceId);
    const { data, error } = await client
      .from("policies")
      .select("*")
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return mapPolicyRow(data);
  }

  async function updatePolicy(workspaceId, patch) {
    const active = requireSession(workspaceId, ADMIN_ROLES);
    if (!patch || typeof patch !== "object") throw new Error("POLICY_PATCH_REQUIRED");
    const { data: current, error: readError } = await client
      .from("policies")
      .select("policy_json, version")
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    const merged = { ...(current?.policy_json ?? {}), ...patch };
    const { data, error } = await client
      .from("policies")
      .update({
        policy_json: merged,
        version: Number(current?.version ?? 0) + 1,
        updated_by: active.userId,
        updated_at: now(),
      })
      .eq("workspace_id", workspaceId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return mapPolicyRow(data);
  }

  async function listAudit(workspaceId) {
    requireSession(workspaceId, REVIEWER_ROLES);
    const { data, error } = await client
      .from("audit_events")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return (data ?? []).map(mapAuditRow);
  }

  async function listRequestLinks(workspaceId) {
    requireSession(workspaceId, ADMIN_ROLES);
    const { data, error } = await client
      .from("request_links")
      .select(
        "id, workspace_id, token_prefix, label, expires_at, revoked_at, max_requests, request_count, rate_limit_window_start, rate_limit_count, rate_limit_max, rate_limit_window_seconds, last_used_at, created_by, created_at",
      )
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map(mapLinkRow);
  }

  async function createRequestLink(workspaceId, optionsInput = {}) {
    requireSession(workspaceId, ADMIN_ROLES);
    const { data, error } = await client.rpc("create_request_link", {
      p_workspace_id: workspaceId,
      p_label: optionsInput.label ?? "Employee request link",
      p_expires_in_days: optionsInput.expiresInDays ?? 14,
      p_max_requests: optionsInput.maxRequests ?? 20,
      p_rate_limit_max: optionsInput.rateLimitMax ?? 5,
      p_rate_limit_window_seconds: optionsInput.rateLimitWindowSeconds ?? 3600,
    });
    if (error) throw new Error(error.message);
    if (!data?.token) throw new Error("LINK_TOKEN_MISSING");
    return { token: data.token, link: mapLinkRow(data.link) };
  }

  async function revokeRequestLink(workspaceId, linkId) {
    requireSession(workspaceId, ADMIN_ROLES);
    assertUuid(linkId, "LINK_ID");
    const { error } = await client.rpc("revoke_request_link", {
      p_workspace_id: workspaceId,
      p_link_id: linkId,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  async function submitPublicRequest(token, payload) {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) {
      throw new Error("INVALID_LINK");
    }
    const sanitized = sanitizePublicRequest(payload);
    if (!sanitized.ok) throw new Error(sanitized.error);
    const { error } = await client.rpc("submit_public_request", {
      p_token: token,
      p_payload: sanitized.value,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  return {
    mode: "supabase",
    getSession,
    getWorkspace,
    listMembers,
    listRequests,
    getRequest,
    createRequest,
    decideRequest,
    revokeApproval,
    listTools,
    getTool,
    getPolicy,
    updatePolicy,
    listAudit,
    listRequestLinks,
    createRequestLink,
    revokeRequestLink,
    submitPublicRequest,
  };
}
