import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRequest, transitionRequest, isApprovalActive, canAccessWorkspace, validateRequest } from "../src/aivendormap-core.js";

test("restricted data creates a blocker and never auto-approves", () => {
  const result = evaluateRequest({ dataClasses:["restricted"] });
  assert.equal(result.blockerCount, 1);
  assert.equal(result.requiresHumanDecision, true);
  assert.match(result.summary, /Do not approve/);
});

test("connectors and autonomous actions return explicit review reasons", () => {
  const result = evaluateRequest({ connectors:["Google Drive"], autonomousActions:true, owner:"IT Lead", businessPurpose:"Research", monthlyCost:10, vendorTermsKnown:true, accountType:"managed" });
  assert.deepEqual(result.flags.map(f => f.key), ["autonomousAction", "connectorAccess"]);
});

test("clean request still requires a human decision", () => {
  const result = evaluateRequest({
    dataClasses:["public"], owner:"IT Lead", businessPurpose:"Draft internal release notes",
    monthlyCost:12, vendorTermsKnown:true, accountType:"managed", connectors:[]
  });
  assert.equal(result.flags.length, 0);
  assert.equal(result.requiresHumanDecision, true);
});

test("approval requires a reviewer identity and reason", () => {
  const request = { id:"r1", status:"pending" };
  assert.throws(() => transitionRequest(request, "approved", { role:"member", userId:"u1", reason:"ok" }), /REVIEWER_ROLE_REQUIRED/);
  assert.throws(() => transitionRequest(request, "approved", { role:"reviewer", userId:"u1" }), /DECISION_REASON_REQUIRED/);
  assert.equal(transitionRequest(request, "approved", { role:"reviewer", userId:"u1", reason:"Reviewed terms", now:"2026-12-08T10:00:00Z" }).status, "approved");
});

test("conditional approval requires explicit conditions", () => {
  assert.throws(() => transitionRequest({status:"pending"}, "approved_with_conditions", {role:"admin",userId:"a1",reason:"limited use"}), /CONDITIONS_REQUIRED/);
  const next = transitionRequest({status:"pending"}, "approved_with_conditions", {role:"admin",userId:"a1",reason:"limited use",conditions:"Public data only"});
  assert.equal(next.lastDecision.conditions, "Public data only");
});

test("expired approval is not active and approved item can be revoked", () => {
  const request = { status:"approved", expiresAt:"2026-12-01T00:00:00Z" };
  assert.equal(isApprovalActive(request, new Date("2026-12-08T00:00:00Z")), false);
  assert.equal(isApprovalActive({...request,expiresAt:"2027-01-01T00:00:00Z"},new Date("2026-12-08T00:00:00Z")),true);
  assert.equal(transitionRequest({status:"approved"}, "revoked", {role:"owner",userId:"o1",reason:"Vendor terms changed"}).status,"revoked");
});

test("workspace access is tenant and role scoped", () => {
  assert.equal(canAccessWorkspace({workspaceId:"w1",role:"reviewer"},"w1"),true);
  assert.equal(canAccessWorkspace({workspaceId:"w2",role:"owner"},"w1"),false);
  assert.equal(canAccessWorkspace({workspaceId:"w1",role:"member"},"w1",["owner","admin"]),false);
});

test("request validation catches missing owner, unsafe website and invalid cost", () => {
  const errors=validateRequest({toolName:"Tool",vendor:"Vendor",businessPurpose:"Draft reports",owner:"Admin",website:"http://bad",monthlyCost:-1,dataClasses:["restricted"]});
  assert.ok(errors.some(e=>e.includes("HTTPS")));
  assert.ok(errors.some(e=>e.includes("non-negative")));
});
