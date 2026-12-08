#!/usr/bin/env node
/**
 * Optional, additive Appwrite provisioning for MatchBrief.
 *
 * Safety:
 * - dry-run by default
 * - requires --apply AND MATCHBRIEF_PROVISION_ACK=create-separate-matchbrief-db-only
 * - only creates the "matchbrief" database and mb_* collections
 * - never deletes, never updates an existing collection, never touches council-core
 * - requires a server-side Management API key in the environment; never prints it
 *
 * This script is not run by CI and must not be run until the Appwrite project,
 * free-tier quotas and permissions have been verified by the owner.
 */
import { readFile } from "node:fs/promises";
import { buildProvisioningPlan, REQUIRED_ACK, collectionPermissions } from "./lib/matchbrief-provisioning.mjs";

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const endpoint = (process.env.APPWRITE_ENDPOINT || "https://cloud.appwrite.io/v1").replace(/\/+$/, "");
const projectId = process.env.APPWRITE_PROJECT_ID || "";
const apiKey = process.env.APPWRITE_API_KEY || "";
const ack = process.env.MATCHBRIEF_PROVISION_ACK || "";

const schema = JSON.parse(await readFile(new URL("../marketplace/appwrite/schema.json", import.meta.url), "utf8"));
const plan = buildProvisioningPlan(schema);

console.log(`MatchBrief provisioning plan: ${plan.collections} collections, ${plan.attributes} attributes, ${plan.indexes} indexes.`);
console.log(`Target database: ${plan.databaseId}. Destructive operations: ${plan.destructive ? "YES" : "none"}.`);
console.log(apply ? "Mode: APPLY" : "Mode: DRY RUN (pass --apply to write; still requires the acknowledgement variable).");

if (!apply) {
  for (const step of plan.steps.slice(0, 8)) console.log(`  would ensure ${step.type} ${step.collectionId || step.databaseId}${step.attribute ? `.${step.attribute.key}` : ""}${step.index ? `.${step.index.key}` : ""}`);
  console.log("Dry run complete. Nothing was written.");
  process.exit(0);
}

if (ack !== REQUIRED_ACK) {
  console.error(`Refusing to write: set MATCHBRIEF_PROVISION_ACK=${REQUIRED_ACK} after verifying the separate MatchBrief database.`);
  process.exit(2);
}
if (!projectId || !apiKey) {
  console.error("Refusing to write: APPWRITE_PROJECT_ID and APPWRITE_API_KEY are required.");
  process.exit(2);
}

async function request(path, { method = "GET", body } = {}) {
  const response = await fetch(`${endpoint}${path}`, {
    method,
    headers: {
      "X-Appwrite-Project": projectId,
      "X-Appwrite-Key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { message: text }; }
  }
  if (response.status === 404) return { missing: true, status: 404, payload };
  if (!response.ok) {
    const message = payload?.message || "Appwrite Management API request failed.";
    throw new Error(`${method} ${path} failed (${response.status}): ${message}`);
  }
  return { missing: false, status: response.status, payload };
}

function attributeBody(attribute) {
  switch (attribute.type) {
    case "string":
      return { key: attribute.key, size: attribute.size, required: attribute.required, array: attribute.array === true };
    case "email":
      return { key: attribute.key, required: attribute.required };
    case "url":
      return { key: attribute.key, required: attribute.required };
    case "integer":
      return { key: attribute.key, required: attribute.required, min: attribute.min, max: attribute.max };
    case "boolean":
      return { key: attribute.key, required: attribute.required };
    case "datetime":
      return { key: attribute.key, required: attribute.required };
    case "enum":
      return { key: attribute.key, elements: attribute.elements, required: attribute.required };
    default:
      throw new Error(`Unsupported attribute type: ${attribute.type}`);
  }
}

async function ensureDatabase() {
  const path = `/projects/${projectId}/databases/${schema.databaseId}`;
  const existing = await request(path);
  if (!existing.missing) {
    console.log(`Database ${schema.databaseId} already exists; leaving it unchanged.`);
    return;
  }
  await request(`/projects/${projectId}/databases`, {
    method: "POST",
    body: { databaseId: schema.databaseId, name: schema.name || "MatchBrief" },
  });
  console.log(`Created database ${schema.databaseId}.`);
}

async function ensureCollection(collection) {
  const base = `/projects/${projectId}/databases/${schema.databaseId}/collections`;
  const path = `${base}/${collection.id}`;
  const existing = await request(path);
  if (existing.missing) {
    await request(base, {
      method: "POST",
      body: {
        collectionId: collection.id,
        name: collection.name,
        permissions: collectionPermissions(collection.permissions),
        documentSecurity: collection.documentSecurity === true,
        enabled: true,
      },
    });
    console.log(`Created collection ${collection.id}.`);
  } else {
    console.log(`Collection ${collection.id} already exists; leaving it unchanged.`);
  }
  let current = existing.missing ? null : existing.payload;
  if (!current) {
    const fetched = await request(path);
    current = fetched.payload;
  }
  const attributeKeys = new Set((current?.attributes || []).map((attribute) => attribute.key));
  for (const attribute of collection.attributes || []) {
    if (attributeKeys.has(attribute.key)) {
      console.log(`  attribute ${collection.id}.${attribute.key} exists; skipping.`);
      continue;
    }
    await request(`${path}/attributes/${attribute.type}`, { method: "POST", body: attributeBody(attribute) });
    console.log(`  created attribute ${collection.id}.${attribute.key}.`);
    await waitForAttribute(path, attribute.key);
  }
  const indexKeys = new Set((current?.indexes || []).map((index) => index.key));
  for (const index of collection.indexes || []) {
    if (indexKeys.has(index.key)) {
      console.log(`  index ${collection.id}.${index.key} exists; skipping.`);
      continue;
    }
    const body = { key: index.key, type: index.type, attributes: index.attributes };
    if (index.type === "key") body.orders = index.attributes.map(() => "ASC");
    await request(`${path}/indexes`, { method: "POST", body });
    console.log(`  created index ${collection.id}.${index.key}.`);
  }
}

async function waitForAttribute(collectionPath, key) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await request(collectionPath);
    const attribute = (result.payload?.attributes || []).find((item) => item.key === key);
    if (attribute?.status === "available" || attribute?.status === "failed") return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for attribute ${key}.`);
}

await ensureDatabase();
for (const collection of schema.collections) await ensureCollection(collection);
console.log("MatchBrief provisioning complete. No existing collection was deleted or modified.");
