export const DATA_CLASSES = Object.freeze(["public", "internal", "confidential", "restricted"]);
export const ROLES = Object.freeze(["owner", "admin", "reviewer", "member"]);

const LABELS = {
  restrictedData: "Restricted or secret data may be processed",
  confidentialData: "Confidential, personal or customer data may be processed",
  autonomousAction: "The tool may take autonomous actions",
  connectorAccess: "The tool connects to other company systems",
  externalSharing: "The tool may share data externally",
  personalPlan: "A personal or unmanaged account is proposed",
  unclearTerms: "Vendor data retention, training or residency terms are unknown",
  missingOwner: "No internal business owner is assigned",
  missingPurpose: "The business purpose is unclear",
  missingBudget: "Expected cost or budget is unknown"
};

export function evaluateRequest(input = {}) {
  const flags = [];
  const dataClasses = Array.isArray(input.dataClasses) ? input.dataClasses : [];
  const connectors = Array.isArray(input.connectors) ? input.connectors : [];
  const add = (key, level, detail) => flags.push({ key, level, label: LABELS[key], detail });
  if (dataClasses.includes("restricted")) add("restrictedData", "blocker", "Do not approve until secrets are excluded and the proposed workflow is redesigned.");
  if (dataClasses.includes("confidential")) add("confidentialData", "high", "Confirm vendor retention, training use, contractual terms and data minimisation.");
  if (input.autonomousActions) add("autonomousAction", "high", "Review the actions, permissions, human checkpoints and rollback path.");
  if (connectors.length) add("connectorAccess", "medium", "Review connector scopes and whether access is read-only or can modify data.");
  if (input.externalSharing) add("externalSharing", "high", "Confirm recipients, sharing defaults and customer disclosure requirements.");
  if (input.accountType === "personal") add("personalPlan", "medium", "Prefer an organisation-managed plan with central ownership and controls.");
  if (!input.vendorTermsKnown) add("unclearTerms", "medium", "Verify current vendor terms and document the source reviewed.");
  if (!String(input.owner || "").trim()) add("missingOwner", "medium", "Assign an accountable internal owner.");
  if (!String(input.businessPurpose || "").trim()) add("missingPurpose", "medium", "Describe the business task and expected outcome.");
  if (input.monthlyCost == null || input.monthlyCost === "" || !Number.isFinite(Number(input.monthlyCost))) add("missingBudget", "medium", "Record an estimate or explicitly state that cost is unknown.");
  const blockerCount = flags.filter(f => f.level === "blocker").length;
  const highCount = flags.filter(f => f.level === "high").length;
  const summary = blockerCount ? "Do not approve as submitted" : highCount ? "Reviewer attention required" : flags.length ? "Review recommended" : "No obvious review prompts";
  return Object.freeze({ flags, blockerCount, highCount, summary, requiresHumanDecision: true });
}

const TRANSITIONS = Object.freeze({
  pending: new Set(["more_info", "approved", "approved_with_conditions", "rejected"]),
  more_info: new Set(["pending", "rejected"]),
  approved: new Set(["revoked", "expired"]),
  approved_with_conditions: new Set(["revoked", "expired"]),
  rejected: new Set([]),
  revoked: new Set([]),
  expired: new Set([])
});

export function transitionRequest(request, action, actor = {}) {
  if (!request || !request.status || !TRANSITIONS[request.status]) throw new Error("INVALID_REQUEST_STATE");
  if (!["owner", "admin", "reviewer"].includes(actor.role)) throw new Error("REVIEWER_ROLE_REQUIRED");
  if (!TRANSITIONS[request.status].has(action)) throw new Error("INVALID_STATE_TRANSITION");
  if (!String(actor.userId || "").trim()) throw new Error("ACTOR_REQUIRED");
  if (action === "approved_with_conditions" && !String(actor.conditions || "").trim()) throw new Error("CONDITIONS_REQUIRED");
  if (["approved", "approved_with_conditions", "rejected", "revoked"].includes(action) && !String(actor.reason || "").trim()) throw new Error("DECISION_REASON_REQUIRED");
  const now = actor.now || new Date().toISOString();
  const next = {
    ...request,
    status: action,
    updatedAt: now,
    lastDecision: {
      action,
      actorId: actor.userId,
      actorRole: actor.role,
      reason: actor.reason || "",
      conditions: actor.conditions || "",
      at: now
    }
  };
  return Object.freeze(next);
}

export function isApprovalActive(request, now = new Date()) {
  if (!request || !["approved", "approved_with_conditions"].includes(request.status)) return false;
  if (!request.expiresAt) return true;
  const expiry = new Date(request.expiresAt);
  return Number.isFinite(expiry.getTime()) && expiry.getTime() > now.getTime();
}

export function canAccessWorkspace(member, workspaceId, allowedRoles = ROLES) {
  return Boolean(member && member.workspaceId === workspaceId && allowedRoles.includes(member.role));
}

export function validateRequest(input = {}) {
  const errors = [];
  const required = ["toolName", "vendor", "businessPurpose", "owner"];
  for (const key of required) if (!String(input[key] || "").trim()) errors.push(key + " is required");
  if (input.website && !/^https:\/\/[^\s]+$/i.test(input.website)) errors.push("website must use HTTPS");
  if (input.monthlyCost !== "" && input.monthlyCost != null && (!Number.isFinite(Number(input.monthlyCost)) || Number(input.monthlyCost) < 0)) errors.push("monthlyCost must be a non-negative number");
  if (!Array.isArray(input.dataClasses) || input.dataClasses.length === 0) errors.push("select at least one data class");
  if (input.dataClasses?.some(v => !DATA_CLASSES.includes(v))) errors.push("unknown data class");
  return errors;
}
