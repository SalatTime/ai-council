import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AVAILABILITY_IDS,
  BUDGET_BAND_IDS,
  CATEGORY_IDS,
  COVERAGE_IDS,
  LANGUAGE_IDS,
  REGION_IDS,
  TEAM_SIZE_IDS,
  TIMELINE_IDS,
  getCategory,
} from "../js/schemas.js";
import { seed } from "./helpers.js";
import { buildProvisioningPlan, collectionPermissions, REQUIRED_ACK } from "../../scripts/lib/matchbrief-provisioning.mjs";

const schema = JSON.parse(await readFile(new URL("../appwrite/schema.json", import.meta.url), "utf8"));
const byId = new Map(schema.collections.map((collection) => [collection.id, collection]));

test("schema targets a separate MatchBrief database only", () => {
  assert.equal(schema.databaseId, "matchbrief");
  assert.ok(schema.collections.length >= 13);
  for (const collection of schema.collections) {
    assert.match(collection.id, /^mb_/);
    assert.doesNotMatch(collection.id, /council|core|scope|vendor/i);
    assert.equal(collection.documentSecurity, true);
  }
});

test("every collection has explicit permissions and no implicit client admin path", () => {
  for (const collection of schema.collections) {
    assert.ok(collection.permissions, `${collection.id} permissions`);
    for (const key of ["create", "read", "update", "delete"]) {
      assert.ok(Array.isArray(collection.permissions[key]), `${collection.id} ${key}`);
    }
  }
  const directory = byId.get("mb_provider_directory");
  assert.deepEqual(directory.permissions, { create: [], read: ["any"], update: [], delete: [] });
  const audit = byId.get("mb_audit_log");
  assert.deepEqual(audit.permissions, { create: [], read: [], update: [], delete: [] });
  const shares = byId.get("mb_intro_shares");
  assert.deepEqual(shares.permissions.create, []);
  const memberships = byId.get("mb_memberships");
  assert.deepEqual(memberships.permissions.create, []);
  const matches = byId.get("mb_matches");
  assert.deepEqual(matches.permissions.create, []);
});

test("contact fields never appear in public or provider-readable brief collections", () => {
  const contactKeys = ["contactName", "contactEmail", "contactPhone", "contactRole", "email", "phone"];
  for (const id of ["mb_provider_directory", "mb_buyer_requests", "mb_matches", "mb_provider_opportunities"]) {
    const keys = byId.get(id).attributes.map((attribute) => attribute.key);
    for (const contactKey of contactKeys) assert.equal(keys.includes(contactKey), false, `${id} must not contain ${contactKey}`);
  }
  const contactKeysInRequest = byId.get("mb_request_contacts").attributes.map((attribute) => attribute.key);
  assert.ok(contactKeysInRequest.includes("contactEmail"));
  assert.ok(contactKeysInRequest.includes("contactPhone"));
});

test("request contacts are private and not publicly readable", () => {
  const collection = byId.get("mb_request_contacts");
  assert.equal(collection.permissions.read.includes("any"), false);
  assert.equal(collection.permissions.read.includes("users"), true);
  assert.equal(collection.documentSecurity, true);
});

test("indexes reference existing attributes and slugs are unique", () => {
  for (const collection of schema.collections) {
    const keys = new Set(collection.attributes.map((attribute) => attribute.key));
    for (const index of collection.indexes || []) {
      for (const attribute of index.attributes) assert.ok(keys.has(attribute), `${collection.id} index ${index.key} references ${attribute}`);
    }
  }
  assert.equal(byId.get("mb_provider_directory").indexes.find((index) => index.attributes.includes("slug")).type, "unique");
  assert.equal(byId.get("mb_request_contacts").indexes.find((index) => index.attributes.includes("requestId")).type, "unique");
});

test("all required collections exist with the expected names", () => {
  for (const id of [
    "mb_profiles",
    "mb_providers",
    "mb_provider_directory",
    "mb_buyer_requests",
    "mb_request_contacts",
    "mb_matches",
    "mb_provider_opportunities",
    "mb_intro_requests",
    "mb_intro_shares",
    "mb_memberships",
    "mb_abuse_reports",
    "mb_contact_messages",
    "mb_audit_log",
    "mb_rate_limits",
  ]) {
    assert.ok(byId.has(id), `missing ${id}`);
  }
});

test("seed providers use only known categories, capabilities and enums", () => {
  const ids = new Set();
  const slugs = new Set();
  for (const provider of seed.providers) {
    assert.equal(ids.has(provider.id), false, `duplicate id ${provider.id}`);
    assert.equal(slugs.has(provider.slug), false, `duplicate slug ${provider.slug}`);
    ids.add(provider.id);
    slugs.add(provider.slug);
    assert.equal(provider.verificationStatus, "verified");
    for (const category of provider.categories) assert.ok(CATEGORY_IDS.includes(category), category);
    const allowedCapabilities = provider.categories.flatMap((category) => getCategory(category)?.capabilities || []);
    for (const capability of provider.capabilities) assert.ok(allowedCapabilities.includes(capability), `${provider.name} capability ${capability}`);
    for (const band of provider.budgetBands) assert.ok(BUDGET_BAND_IDS.includes(band));
    for (const timeline of provider.timelines) assert.ok(TIMELINE_IDS.includes(timeline));
    for (const coverage of provider.coverage) assert.ok(COVERAGE_IDS.includes(coverage));
    for (const region of provider.regions) assert.ok(REGION_IDS.includes(region));
    for (const language of provider.languages) assert.ok(LANGUAGE_IDS.includes(language));
    assert.ok(AVAILABILITY_IDS.includes(provider.availability));
    assert.ok(TEAM_SIZE_IDS.includes(provider.teamSize));
    assert.match(provider.website, /^https:\/\//);
  }
});

test("seed data covers all categories and multiple regions and languages", () => {
  const categories = new Set(seed.providers.flatMap((provider) => provider.categories));
  for (const category of CATEGORY_IDS) assert.ok(categories.has(category), `missing seed coverage for ${category}`);
  const regions = new Set(seed.providers.flatMap((provider) => provider.regions));
  assert.ok(regions.size >= 5);
  const languages = new Set(seed.providers.flatMap((provider) => provider.languages));
  assert.ok(languages.has("en"));
  assert.ok(languages.has("ar"));
  assert.ok(languages.has("es"));
});

test("provisioning plan is additive and restricted to MatchBrief collections", () => {
  const plan = buildProvisioningPlan(schema);
  assert.equal(plan.databaseId, "matchbrief");
  assert.equal(plan.destructive, false);
  assert.equal(plan.collections, schema.collections.length);
  assert.ok(plan.steps.some((step) => step.type === "database"));
  assert.ok(plan.steps.some((step) => step.type === "collection" && step.collectionId === "mb_provider_directory"));
  assert.ok(plan.steps.every((step) => step.type === "database" || /^mb_/.test(step.collectionId || "")));
  assert.equal(REQUIRED_ACK, "create-separate-matchbrief-db-only");
});

test("provisioning refuses a non-MatchBrief database or legacy collection id", () => {
  assert.throws(() => buildProvisioningPlan({ databaseId: "council-core", collections: [] }));
  assert.throws(() => buildProvisioningPlan({ databaseId: "matchbrief", collections: [{ id: "council_core_tools", permissions: { create: [], read: [], update: [], delete: [] }, attributes: [], indexes: [] }] }));
});

test("permission strings are explicit and validated", () => {
  assert.deepEqual(collectionPermissions({ create: ["users"], read: ["any"], update: [], delete: [] }), ['create("users")', 'read("any")']);
  assert.throws(() => collectionPermissions({ create: ["unknown-role"], read: [], update: [], delete: [] }));
});
