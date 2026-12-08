import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestDatabase, createBrief, makeAdmin, seedProfile, seedVerifiedProvider } from "./neon-db.js";
import { validBrief, validContact, validProvider } from "./helpers.js";

const migrationUrl = new URL("../neon/migrations/0001_matchbrief_schema.sql", import.meta.url);

const secondProvider = {
  ...validProvider,
  name: "Second Studio",
  slug: "second-studio",
  contactEmail: "hello@second.example",
  website: "https://second-studio.example",
};

function uniqueBrief(index) {
  return {
    ...validBrief,
    projectTitle: `Database test brief ${index}`,
    projectSummary: `Database test brief number ${index} with enough detail to pass the server-side checks and create matches.`,
  };
}

test("migration is idempotent, isolated to the matchbrief schema and enables RLS", async () => {
  const t = await createTestDatabase();
  try {
    const sql = await readFile(migrationUrl, "utf8");
    await t.db.exec(sql);
    const tables = await t.db.query(
      "select tablename, rowsecurity from pg_tables where schemaname = 'matchbrief' order by tablename",
    );
    assert.ok(tables.rows.length >= 13);
    for (const table of tables.rows) assert.equal(table.rowsecurity, true, `${table.tablename} RLS`);
    const schemas = await t.db.query("select nspname from pg_namespace where nspname in ('matchbrief','neon_auth')");
    assert.ok(schemas.rows.some((row) => row.nspname === "matchbrief"));
    const policies = await t.db.query("select policyname from pg_policies where schemaname = 'matchbrief'");
    const names = policies.rows.map((row) => row.policyname);
    for (const name of ["profiles_select_own", "buyer_requests_select_own", "request_contacts_select_own", "opportunities_select_own", "intro_shares_select_participant"]) {
      assert.ok(names.includes(name), `missing policy ${name}`);
    }
  } finally {
    await t.close();
  }
});

test("buyer briefs and contact records are private to the owning buyer", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedProfile(t, "buyer2", "buyer", "Buyer Two");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await createBrief(t, "buyer1", validBrief, validContact);

    await t.asUser("buyer1");
    assert.equal((await t.db.query("select * from matchbrief.buyer_requests")).rows.length, 1);
    assert.equal((await t.db.query("select * from matchbrief.request_contacts")).rows.length, 1);
    assert.equal((await t.db.query("select * from matchbrief.matches")).rows.length, 1);

    await t.asUser("buyer2");
    assert.equal((await t.db.query("select * from matchbrief.buyer_requests")).rows.length, 0);
    assert.equal((await t.db.query("select * from matchbrief.request_contacts")).rows.length, 0);
    assert.equal((await t.db.query("select * from matchbrief.matches")).rows.length, 0);
  } finally {
    await t.close();
  }
});

test("providers see only anonymised eligible opportunities and the public directory hides contact data", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await seedProfile(t, "prov2", "provider", "Second Studio");
    await t.db.query("select matchbrief.submit_provider_profile($1::jsonb)", [JSON.stringify(secondProvider)]);
    const sensitiveBrief = {
      ...validBrief,
      projectTitle: "Acme Holdings confidential acquisition",
      projectSummary: "Jane Doe at Acme Holdings is planning a confidential platform. Contact jane.doe@example.com or +1 415 555 0199. Internal portal: https://acme.example/private.",
    };
    await createBrief(t, "buyer1", sensitiveBrief, validContact);

    await t.asUser("prov1");
    const feed = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(feed.length, 1);
    assert.equal(feed[0].contactUnlocked, false);
    assert.equal(feed[0].contact, null);
    const serialised = JSON.stringify(feed);
    assert.equal(serialised.includes(validContact.contactEmail), false);
    assert.equal(serialised.includes(validContact.contactName), false);
    assert.equal(serialised.includes(validContact.companyName), false);
    for (const secret of ["Jane Doe", "Acme Holdings", "jane.doe@example.com", "+1 415 555 0199", "acme.example/private"]) {
      assert.equal(serialised.includes(secret), false, `provider projection leaked buyer free text: ${secret}`);
    }
    assert.equal("companyName" in feed[0].brief, false);
    assert.equal("website" in feed[0].brief, false);
    assert.equal("notes" in feed[0].brief, false);
    assert.equal("projectTitle" in feed[0].brief, false);
    assert.equal("projectSummary" in feed[0].brief, false);

    await t.asUser("buyer1");
    const owned = (await t.db.query("select matchbrief.buyer_requests() as result")).rows[0].result;
    assert.equal(owned[0].projectTitle, sensitiveBrief.projectTitle);
    assert.equal(owned[0].projectSummary, sensitiveBrief.projectSummary);

    await t.asOwner();
    await assert.rejects(
      () => t.db.query("update matchbrief.provider_opportunities set brief = brief || '{\"projectTitle\":\"Acme\"}'::jsonb where id = $1", [feed[0].id]),
      (error) => /provider_opportunities_brief_anon_check/.test(error.message),
    );

    await t.asUser("prov2");
    const otherFeed = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(otherFeed.length, 0, "pending providers receive no opportunities");

    await t.asAnon();
    const directory = (await t.db.query("select matchbrief.public_provider_directory() as result")).rows[0].result;
    assert.equal(directory.length, 1);
    assert.equal(JSON.stringify(directory).includes(validProvider.contactEmail), false);
    await assert.rejects(() => t.db.query("select * from matchbrief.providers"), (error) => /permission denied/i.test(error.message));
  } finally {
    await t.close();
  }
});

test("buyer approval is the only path that unlocks contact details for a provider", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await createBrief(t, "buyer1", validBrief, validContact);

    await t.asUser("prov1");
    const before = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(before[0].contactUnlocked, false);
    const opportunityId = before[0].id;
    await t.db.query("select matchbrief.express_interest($1::uuid)", [opportunityId]);

    await t.asUser("buyer1");
    const intros = (await t.db.query("select matchbrief.buyer_intros() as result")).rows[0].result;
    assert.equal(intros.length, 1);
    assert.equal(intros[0].status, "requested");
    assert.equal(JSON.stringify(intros).includes("buyer_user_id"), false);

    await t.asUser("prov1");
    const stillLocked = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(stillLocked[0].contactUnlocked, false);
    assert.equal(stillLocked[0].contact, null);

    await t.asUser("buyer1");
    const approved = (await t.db.query("select matchbrief.approve_intro($1::uuid) as result", [intros[0].id])).rows[0].result;
    assert.equal(approved.ok, true);
    assert.equal(approved.share.contactEmail, validContact.contactEmail);

    await t.asUser("prov1");
    const unlocked = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(unlocked[0].contactUnlocked, true);
    assert.equal(unlocked[0].contact.contactEmail, validContact.contactEmail);
    assert.equal(unlocked[0].contact.consentVersion, "2026-12-pilot");
  } finally {
    await t.close();
  }
});

test("declining an intro never reveals contact details", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await createBrief(t, "buyer1", validBrief, validContact);
    await t.asUser("prov1");
    const opportunity = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.express_interest($1::uuid)", [opportunity.id]);
    await t.asUser("buyer1");
    const intro = (await t.db.query("select matchbrief.buyer_intros() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.decline_intro($1::uuid)", [intro.id]);
    await t.asUser("prov1");
    const after = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result[0];
    assert.equal(after.contactUnlocked, false);
    assert.equal(after.contact, null);
    assert.equal(JSON.stringify(after).includes(validContact.contactEmail), false);
  } finally {
    await t.close();
  }
});

test("spoofed ids, cross-account actions and direct writes are rejected", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedProfile(t, "buyer2", "buyer", "Buyer Two");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await seedVerifiedProvider(t, { userId: "prov2", slug: "second-studio", profile: secondProvider });
    await createBrief(t, "buyer1", { ...validBrief, buyerUserId: "buyer2" }, validContact);

    await t.asUser("prov1");
    const ownOpp = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result[0];
    assert.ok(ownOpp, "provider one should receive an opportunity");

    await t.asUser("prov2");
    await assert.rejects(
      () => t.db.query("select matchbrief.express_interest($1::uuid)", [ownOpp.id]),
      (error) => error.message === "FORBIDDEN",
    );

    await t.asUser("prov1");
    await t.db.query("select matchbrief.express_interest($1::uuid)", [ownOpp.id]);
    await t.asUser("buyer1");
    const intro = (await t.db.query("select matchbrief.buyer_intros() as result")).rows[0].result[0];

    await t.asUser("buyer2");
    await assert.rejects(
      () => t.db.query("select matchbrief.approve_intro($1::uuid)", [intro.id]),
      (error) => error.message === "FORBIDDEN",
    );
    await assert.rejects(
      () => t.db.query(
        "insert into matchbrief.buyer_requests (buyer_user_id, category, capabilities, budget_band, timeline, coverage, region, language, availability, project_title, project_summary, consent_version) values ('buyer2','web_development',array['frontend_development'],'15k_50k','1_2m','remote_global','global','en','2_4w','Spoof','This direct insert must be rejected by grants.', 'v1')",
      ),
      (error) => /permission denied/i.test(error.message),
    );
    await assert.rejects(
      () => t.db.query("select matchbrief.admin_dashboard()"),
      (error) => error.message === "ADMIN_REQUIRED",
    );

    await t.asOwner();
    const stored = await t.db.query("select buyer_user_id from matchbrief.buyer_requests");
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].buyer_user_id, "buyer1", "server ignores a browser-supplied buyer id");
  } finally {
    await t.close();
  }
});

test("server-side rate limits block brief and contact-message floods", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    for (let index = 0; index < 5; index += 1) {
      await createBrief(t, "buyer1", uniqueBrief(index), validContact);
    }
    await assert.rejects(
      () => createBrief(t, "buyer1", uniqueBrief(99), validContact),
      (error) => error.message === "RATE_LIMITED",
    );

    await t.asAnon();
    const message = { name: "Alex", email: "alex@example.com", topic: "privacy", message: "Please explain how contact sharing consent is recorded in this pilot." };
    for (let index = 0; index < 3; index += 1) {
      await t.db.query("select matchbrief.submit_contact_message($1,$2,$3,$4)", [message.name, message.email, message.topic, message.message]);
    }
    await assert.rejects(
      () => t.db.query("select matchbrief.submit_contact_message($1,$2,$3,$4)", [message.name, message.email, message.topic, message.message]),
      (error) => error.message === "RATE_LIMITED",
    );
  } finally {
    await t.close();
  }
});

test("a provider allowance of zero records the match but creates no opportunity", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    const providerId = await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await t.asOwner();
    await t.db.query("update matchbrief.memberships set opportunities_limit = 0 where provider_user_id = 'prov1'");
    await createBrief(t, "buyer1", validBrief, validContact);

    await t.asUser("buyer1");
    const requests = (await t.db.query("select matchbrief.buyer_requests() as result")).rows[0].result;
    assert.equal(requests[0].matches.length, 1);
    assert.equal(requests[0].matches[0].providerId, providerId);
    await t.asUser("prov1");
    const feed = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result;
    assert.equal(feed.length, 0);
  } finally {
    await t.close();
  }
});

test("account deletion removes profiles and linked data while retaining no user identifier", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer-delete", "buyer", "Delete Me");
    await seedVerifiedProvider(t, { userId: "provider-for-delete", slug: "delete-test-studio", profile: validProvider });
    await createBrief(t, "buyer-delete", validBrief, validContact);

    await t.asUser("buyer-delete");
    const deleted = (await t.db.query("select matchbrief.delete_my_data() as result")).rows[0].result;
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deletedRequests, 1);

    await t.asOwner();
    for (const [table, column] of [
      ["profiles", "user_id"],
      ["buyer_requests", "buyer_user_id"],
      ["request_contacts", "buyer_user_id"],
      ["memberships", "provider_user_id"],
      ["abuse_reports", "reporter_user_id"],
    ]) {
      const rows = await t.db.query(`select 1 from matchbrief.${table} where ${column} = 'buyer-delete'`);
      assert.equal(rows.rows.length, 0, `${table} retained deleted account data`);
    }
    const linkedAudit = await t.db.query(
      "select 1 from matchbrief.audit_log where actor_user_id = 'buyer-delete' or target_id = 'buyer-delete'",
    );
    assert.equal(linkedAudit.rows.length, 0, "audit log retained a direct account identifier");
    const marker = await t.db.query(
      "select 1 from matchbrief.audit_log where action = 'account.data_deleted' and actor_user_id is null and target_id is null",
    );
    assert.equal(marker.rows.length, 1, "minimal non-identifying deletion audit event should remain");
  } finally {
    await t.close();
  }
});

test("admin actions require the database-owned admin flag", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await t.asUser("buyer1");
    await assert.rejects(
      () => t.db.query("select matchbrief.admin_dashboard()"),
      (error) => error.message === "ADMIN_REQUIRED",
    );
    await makeAdmin(t, "admin1");
    await t.asUser("admin1");
    const dashboard = (await t.db.query("select matchbrief.admin_dashboard() as result")).rows[0].result;
    assert.ok(Array.isArray(dashboard.pendingProviders));
    assert.ok(Array.isArray(dashboard.auditLog));
    assert.equal(JSON.stringify(dashboard).includes("contactEmail"), false);
  } finally {
    await t.close();
  }
});

test("support messages are account-linked, admin-only, exportable and resolvable", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await t.asUser("buyer1");
    const submitted = (await t.db.query(
      "select matchbrief.submit_contact_message($1,$2,$3,$4) as result",
      ["Buyer One", "buyer.one@example.com", "privacy", "Please help me exercise my privacy request."],
    )).rows[0].result;
    assert.equal(submitted.ok, true);

    await assert.rejects(
      () => t.db.query("select matchbrief.admin_contact_messages()"),
      (error) => error.message === "ADMIN_REQUIRED",
    );

    const exported = (await t.db.query("select matchbrief.export_my_data() as result")).rows[0].result;
    assert.equal(exported.contactMessages.length, 1);
    assert.equal(exported.contactMessages[0].email, "buyer.one@example.com");

    await makeAdmin(t, "admin1");
    await t.asUser("admin1");
    const inbox = (await t.db.query("select matchbrief.admin_contact_messages() as result")).rows[0].result;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].id, submitted.message.id);
    assert.equal(inbox[0].status, "new");

    const resolved = (await t.db.query(
      "select matchbrief.admin_resolve_contact_message($1::uuid, 'resolved') as result",
      [submitted.message.id],
    )).rows[0].result;
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status, "resolved");

    const refreshed = (await t.db.query("select matchbrief.admin_contact_messages() as result")).rows[0].result;
    assert.equal(refreshed[0].status, "resolved");
    await t.asAnon();
    await assert.rejects(
      () => t.db.query("select matchbrief.admin_contact_messages()"),
      /permission denied/i,
    );
  } finally {
    await t.close();
  }
});

test("delete_my_data removes the buyer profile and cascades owned contacts and shares", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    const created = await createBrief(t, "buyer1", validBrief, validContact);
    const requestId = created.request.id;

    await t.asUser("buyer1");
    const supportMessage = (await t.db.query(
      "select matchbrief.submit_contact_message($1,$2,$3,$4) as result",
      ["Buyer One", "buyer.one@example.com", "privacy", "Please help export and remove my marketplace data."],
    )).rows[0].result;
    assert.equal(supportMessage.ok, true);

    await t.asUser("prov1");
    const opportunity = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.express_interest($1::uuid)", [opportunity.id]);
    await t.asUser("buyer1");
    const intro = (await t.db.query("select matchbrief.buyer_intros() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.approve_intro($1::uuid)", [intro.id]);

    const deleted = (await t.db.query("select matchbrief.delete_my_data() as result")).rows[0].result;
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deletedProfile, true);
    assert.equal(deleted.deletedRequests, 1);
    assert.equal(deleted.deletedContactMessages, 1);
    assert.ok(deleted.deletedIntros >= 1);
    assert.ok(deleted.deletedRateLimits >= 1);

    await t.asOwner();
    const counts = async (sql, params = []) => (await t.db.query(sql, params)).rows[0].count;
    assert.equal(await counts("select count(*)::int as count from matchbrief.profiles where user_id = 'buyer1'"), 0, "profile removed");
    assert.equal(await counts("select count(*)::int as count from matchbrief.buyer_requests where buyer_user_id = 'buyer1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.request_contacts where buyer_user_id = 'buyer1'"), 0, "owned contacts cascade");
    assert.equal(await counts("select count(*)::int as count from matchbrief.matches where buyer_user_id = 'buyer1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.provider_opportunities where request_id = $1", [requestId]), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.intro_requests where buyer_user_id = 'buyer1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.intro_shares where buyer_user_id = 'buyer1'"), 0, "owned shares cascade");
    assert.equal(await counts("select count(*)::int as count from matchbrief.contact_messages where sender_user_id = 'buyer1'"), 0, "owned support messages are deleted");

    const audit = await t.db.query("select action, actor_user_id, target_id from matchbrief.audit_log where action = 'account.data_deleted'");
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].actor_user_id, null, "deletion audit has no actor identifier");
    assert.equal(audit.rows[0].target_id, null, "deletion audit has no target identifier");
    assert.equal(await counts("select count(*)::int as count from matchbrief.audit_log where actor_user_id = 'buyer1' or target_id = 'buyer1'"), 0);
  } finally {
    await t.close();
  }
});

test("delete_my_data removes the provider profile, membership, opportunities and shares", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await createBrief(t, "buyer1", validBrief, validContact);

    await t.asUser("prov1");
    const opportunity = (await t.db.query("select matchbrief.provider_opportunities_feed() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.express_interest($1::uuid)", [opportunity.id]);
    await t.asUser("buyer1");
    const intro = (await t.db.query("select matchbrief.buyer_intros() as result")).rows[0].result[0];
    await t.db.query("select matchbrief.approve_intro($1::uuid)", [intro.id]);

    await t.asUser("prov1");
    const deleted = (await t.db.query("select matchbrief.delete_my_data() as result")).rows[0].result;
    assert.equal(deleted.deletedProfile, true);
    assert.equal(deleted.deletedProviders, 1);
    assert.equal(deleted.deletedOpportunities, 1);
    assert.ok(deleted.deletedIntros >= 1);

    await t.asOwner();
    const counts = async (sql) => (await t.db.query(sql)).rows[0].count;
    assert.equal(await counts("select count(*)::int as count from matchbrief.profiles where user_id = 'prov1'"), 0, "profile removed");
    assert.equal(await counts("select count(*)::int as count from matchbrief.providers where owner_user_id = 'prov1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.memberships where provider_user_id = 'prov1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.provider_opportunities where provider_user_id = 'prov1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.intro_requests where provider_user_id = 'prov1'"), 0);
    assert.equal(await counts("select count(*)::int as count from matchbrief.intro_shares where provider_user_id = 'prov1'"), 0, "owned shares cascade");
    assert.equal(await counts("select count(*)::int as count from matchbrief.audit_log where actor_user_id = 'prov1' or target_id = 'prov1'"), 0);

    const audit = await t.db.query("select actor_user_id, target_id from matchbrief.audit_log where action = 'account.data_deleted'");
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].actor_user_id, null);
    assert.equal(audit.rows[0].target_id, null);
  } finally {
    await t.close();
  }
});
