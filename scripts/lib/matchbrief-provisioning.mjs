/**
 * Pure planning helpers for the optional Appwrite provisioning script. The
 * plan is deliberately additive: it never deletes or updates an existing
 * collection and refuses any database other than "matchbrief".
 */

export const REQUIRED_ACK = "create-separate-matchbrief-db-only";

export function permissionString(action, role) {
  if (!["create", "read", "update", "delete"].includes(action)) throw new Error(`Unknown permission action: ${action}`);
  if (!["any", "users", "guests"].includes(role) && !role.startsWith("user:") && !role.startsWith("team:")) {
    throw new Error(`Unknown permission role: ${role}`);
  }
  return `${action}("${role}")`;
}

export function collectionPermissions(permissions) {
  const result = [];
  for (const action of ["create", "read", "update", "delete"]) {
    for (const role of permissions[action] || []) result.push(permissionString(action, role));
  }
  return result;
}

export function buildProvisioningPlan(schema) {
  if (!schema || schema.databaseId !== "matchbrief") {
    throw new Error("Refusing to provision: the database must be exactly 'matchbrief'.");
  }
  const steps = [{ type: "database", databaseId: "matchbrief", name: schema.name || "MatchBrief" }];
  for (const collection of schema.collections) {
    if (!/^mb_[a-z0-9_]+$/.test(collection.id)) throw new Error(`Refusing non-MatchBrief collection id: ${collection.id}`);
    if (/council|core|scope|vendor/i.test(collection.id)) throw new Error(`Refusing legacy collection id: ${collection.id}`);
    steps.push({
      type: "collection",
      databaseId: "matchbrief",
      collectionId: collection.id,
      name: collection.name,
      documentSecurity: collection.documentSecurity === true,
      permissions: collectionPermissions(collection.permissions),
    });
    for (const attribute of collection.attributes || []) {
      steps.push({
        type: "attribute",
        databaseId: "matchbrief",
        collectionId: collection.id,
        attribute: { ...attribute },
      });
    }
    for (const index of collection.indexes || []) {
      steps.push({
        type: "index",
        databaseId: "matchbrief",
        collectionId: collection.id,
        index: { ...index },
      });
    }
  }
  return {
    databaseId: "matchbrief",
    destructive: false,
    collections: schema.collections.length,
    attributes: schema.collections.reduce((sum, collection) => sum + (collection.attributes?.length || 0), 0),
    indexes: schema.collections.reduce((sum, collection) => sum + (collection.indexes?.length || 0), 0),
    steps,
  };
}
