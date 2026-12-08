import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestDatabase, seedProfile, seedVerifiedProvider } from "./neon-db.js";
import { validBrief, validContact, validProvider } from "./helpers.js";

/*
 * Security acceptance checks against the real migration in PGlite.
 *
 * These assert properties of the database objects themselves (function
 * configuration, grants, policies) and that hostile user strings are stored or
 * ignored as literal data. No row is read outside the transaction that created
 * it, and nothing touches a remote project.
 */

const migrationUrl = new URL("../neon/migrations/0001_matchbrief_schema.sql", import.meta.url);

const TABLES = [
  "abuse_reports",
  "audit_log",
  "buyer_requests",
  "contact_messages",
  "intro_requests",
  "intro_shares",
  "matches",
  "memberships",
  "profiles",
  "provider_opportunities",
  "providers",
  "rate_limits",
  "request_contacts",
];

const ANON_FUNCTIONS = ["public_provider_by_slug", "public_provider_directory", "submit_contact_message"];

const AUTHENTICATED_FUNCTIONS = [
  "admin_contact_messages",
  "admin_dashboard",
  "admin_resolve_abuse",
  "admin_resolve_contact_message",
  "admin_set_provider_status",
  "approve_intro",
  "buyer_intros",
  "buyer_requests",
  "create_buyer_request",
  "current_profile",
  "decline_intro",
  "delete_my_data",
  "export_my_data",
  "express_interest",
  "provider_membership",
  "provider_opportunities_feed",
  "provider_profile",
  "submit_abuse_report",
  "submit_provider_profile",
  "upsert_profile",
];

const AUTHENTICATED_SELECT_TABLES = [
  "abuse_reports",
  "buyer_requests",
  "intro_shares",
  "matches",
  "memberships",
  "profiles",
  "provider_opportunities",
  "providers",
  "request_contacts",
];

const INTRO_REQUEST_COLUMNS = ["created_at", "id", "opportunity_id", "provider_user_id", "request_id", "status", "updated_at"];

async function executableFunctions(t, role) {
  const result = await t.db.query(
    `select p.proname
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'matchbrief' and has_function_privilege($1, p.oid, 'EXECUTE')
      order by p.proname`,
    [role],
  );
  return result.rows.map((row) => row.proname);
}

async function tablePrivileges(t, role, privilege) {
  const result = await t.db.query(
    `select c.relname
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'matchbrief' and c.relkind = 'r'
        and has_table_privilege($1, c.oid, $2)
      order by c.relname`,
    [role, privilege],
  );
  return result.rows.map((row) => row.relname);
}

test("every SECURITY DEFINER function pins a safe search_path and no user input reaches dynamic SQL", async () => {
  const t = await createTestDatabase();
  try {
    const functions = await t.db.query(
      `select p.proname, p.proconfig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'matchbrief' and p.prosecdef
        order by p.proname`,
    );
    assert.ok(functions.rows.length >= 20);
    for (const row of functions.rows) {
      const config = row.proconfig || [];
      assert.ok(
        config.includes("search_path=matchbrief, pg_temp"),
        `${row.proname} must pin search_path=matchbrief, pg_temp (got ${JSON.stringify(config)})`,
      );
    }

    const sql = await readFile(migrationUrl, "utf8");
    assert.equal(/execute\s+format\s*\(/i.test(sql), false, "no EXECUTE FORMAT");
    assert.equal(/\bformat\s*\(/i.test(sql), false, "no format() string building");
    const executes = [...sql.matchAll(/\bexecute\s+'([^']*)'/gi)].map((match) => match[1].trim());
    assert.deepEqual(executes, ["create role authenticated nologin", "create role anon nologin"], "only fixed role DDL may be executed");
    assert.equal(/execute\s+[a-z_"]+\s*(?:\|\||;)/i.test(sql), false, "no EXECUTE of a variable");
  } finally {
    await t.close();
  }
});

test("function and table grants are allowlisted for anon and authenticated", async () => {
  const t = await createTestDatabase();
  try {
    assert.deepEqual(await executableFunctions(t, "anon"), ANON_FUNCTIONS);
    assert.deepEqual(await executableFunctions(t, "authenticated"), [...ANON_FUNCTIONS, ...AUTHENTICATED_FUNCTIONS].sort());

    assert.deepEqual(await tablePrivileges(t, "anon", "SELECT"), [], "anon can read no matchbrief table");
    assert.deepEqual(await tablePrivileges(t, "authenticated", "SELECT"), AUTHENTICATED_SELECT_TABLES);

    for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      assert.deepEqual(await tablePrivileges(t, "anon", privilege), [], `anon must not have ${privilege}`);
      assert.deepEqual(await tablePrivileges(t, "authenticated", privilege), [], `authenticated must not have ${privilege}`);
    }

    const columns = await t.db.query(
      `select column_name
         from information_schema.column_privileges
        where table_schema = 'matchbrief' and table_name = 'intro_requests'
          and grantee = 'authenticated' and privilege_type = 'SELECT'
        order by column_name`,
    );
    assert.deepEqual(columns.rows.map((row) => row.column_name), INTRO_REQUEST_COLUMNS);
  } finally {
    await t.close();
  }
});

test("RLS is default deny: only owner or participant SELECT policies exist", async () => {
  const t = await createTestDatabase();
  try {
    const rls = await t.db.query("select tablename, rowsecurity from pg_tables where schemaname = 'matchbrief' order by tablename");
    assert.deepEqual(rls.rows.map((row) => row.tablename), TABLES);
    for (const row of rls.rows) assert.equal(row.rowsecurity, true, `${row.tablename} must have RLS enabled`);

    const policies = await t.db.query(
      "select tablename, policyname, cmd, roles, qual from pg_policies where schemaname = 'matchbrief' order by tablename",
    );
    assert.equal(policies.rows.length, 10, "exactly the ten owner/participant read policies exist");
    const covered = new Set();
    for (const policy of policies.rows) {
      assert.equal(policy.cmd, "SELECT", `${policy.policyname} must be a SELECT policy`);
      assert.deepEqual(policy.roles, ["authenticated"], `${policy.policyname} must target authenticated only`);
      assert.match(policy.qual, /auth\.user_id\(\)/, `${policy.policyname} must scope to the JWT identity`);
      covered.add(policy.tablename);
    }
    for (const table of ["audit_log", "contact_messages", "rate_limits"]) {
      assert.equal(covered.has(table), false, `${table} must stay default-deny with no policy`);
    }
  } finally {
    await t.close();
  }
});

test("anon cannot read buyer or contact rows, or call protected write functions", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await t.asUser("buyer1");
    await t.db.query("select matchbrief.create_buyer_request($1::jsonb, $2::jsonb, $3::jsonb)", [
      JSON.stringify(validBrief),
      JSON.stringify(validContact),
      JSON.stringify({ contactShare: true, privacy: true, terms: true, consentVersion: "2026-12-pilot" }),
    ]);

    await t.asAnon();
    for (const table of ["buyer_requests", "request_contacts", "intro_shares", "profiles", "matches"]) {
      await assert.rejects(() => t.db.query(`select * from matchbrief.${table}`), /permission denied/i, table);
    }
    for (const call of [
      "select matchbrief.buyer_requests()",
      "select matchbrief.create_buyer_request('{}'::jsonb, '{}'::jsonb, '{}'::jsonb)",
      "select matchbrief.approve_intro('00000000-0000-0000-0000-000000000000'::uuid)",
      "select matchbrief.current_profile()",
      "select matchbrief.admin_dashboard()",
    ]) {
      await assert.rejects(() => t.db.query(call), /permission denied/i, call);
    }

    const publicRead = await t.db.query("select matchbrief.public_provider_directory() as result");
    assert.deepEqual(publicRead.rows[0].result, [], "the public directory is the only anonymous read path");
  } finally {
    await t.close();
  }
});

test("authenticated users cannot write tables directly and only see their own rows", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedProfile(t, "buyer2", "buyer", "Buyer Two");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await t.asUser("buyer1");
    const created = (
      await t.db.query("select matchbrief.create_buyer_request($1::jsonb, $2::jsonb, $3::jsonb) as result", [
        JSON.stringify(validBrief),
        JSON.stringify(validContact),
        JSON.stringify({ contactShare: true, privacy: true, terms: true, consentVersion: "2026-12-pilot" }),
      ])
    ).rows[0].result;

    await t.asUser("buyer1");
    await assert.rejects(() => t.db.query("insert into matchbrief.buyer_requests (buyer_user_id, category, capabilities) values ('buyer1','web_development','{}')"), /permission denied/i);
    await assert.rejects(() => t.db.query("update matchbrief.buyer_requests set status = 'closed'"), /permission denied/i);
    await assert.rejects(() => t.db.query("delete from matchbrief.request_contacts"), /permission denied/i);
    await assert.rejects(() => t.db.query("select * from matchbrief.audit_log"), /permission denied/i);
    await assert.rejects(() => t.db.query("select * from matchbrief.rate_limits"), /permission denied/i);

    assert.equal((await t.db.query("select * from matchbrief.buyer_requests")).rows.length, 1);
    await t.asUser("buyer2");
    assert.equal((await t.db.query("select * from matchbrief.buyer_requests")).rows.length, 0);
    assert.equal((await t.db.query("select * from matchbrief.request_contacts")).rows.length, 0);
    assert.ok(created.request.id, "the owner still holds the created brief");
  } finally {
    await t.close();
  }
});

test("intro shares are readable only by the two participants", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "buyer1", "buyer", "Buyer One");
    await seedVerifiedProvider(t, { userId: "prov1", slug: "test-studio", profile: validProvider });
    await seedProfile(t, "prov2", "provider", "Second Studio");
    await t.db.query("select matchbrief.submit_provider_profile($1::jsonb)", [JSON.stringify({ ...validProvider, name: "Second Studio", slug: "second-studio", contactEmail: "hello@second.example", website: "https://second-studio.example" })]);

    await t.asUser("buyer1");
    await t.db.query("select matchbrief.create_buyer_request($1::jsonb, $2::jsonb, $3::jsonb)", [
      JSON.stringify(validBrief),
      JSON.stringify(validContact),
      JSON.stringify({ contactShare: true, privacy: true, terms: true, consentVersion: "2026-12-pilot" }),
    ]);
    await t.asUser("prov1");
    const opportunity = (await t.db.query("select id from matchbrief.provider_opportunities limit 1")).rows[0];
    const intro = (await t.db.query("select matchbrief.express_interest($1::uuid) as result", [opportunity.id])).rows[0].result;
    await t.asUser("buyer1");
    await t.db.query("select matchbrief.approve_intro($1::uuid)", [intro.intro.id]);

    assert.equal((await t.db.query("select * from matchbrief.intro_shares")).rows.length, 1, "the buyer sees the approved share");
    await t.asUser("prov1");
    assert.equal((await t.db.query("select * from matchbrief.intro_shares")).rows.length, 1, "the approved provider sees it");
    await t.asUser("prov2");
    assert.equal((await t.db.query("select * from matchbrief.intro_shares")).rows.length, 0, "another provider sees nothing");
    await t.asUser("buyer2");
    assert.equal((await t.db.query("select * from matchbrief.intro_shares")).rows.length, 0, "another buyer sees nothing");
  } finally {
    await t.close();
  }
});

test("the self-service profile RPC cannot grant admin or smuggle extra fields", async () => {
  const t = await createTestDatabase();
  try {
    await t.asUser("user1");
    await t.db.query("select matchbrief.upsert_profile('buyer', 'Normal User')");
    let profile = (await t.db.query("select user_id, role, display_name, is_admin from matchbrief.profiles where user_id = 'user1'")).rows[0];
    assert.equal(profile.is_admin, false);

    await assert.rejects(
      () => t.db.query("select matchbrief.upsert_profile('admin', 'Escalate')"),
      /VALIDATION/,
      "an unknown role must be rejected",
    );

    await t.db.query("select matchbrief.upsert_profile('buyer', $1)", ['{"is_admin": true}']);
    profile = (await t.db.query("select display_name, is_admin from matchbrief.profiles where user_id = 'user1'")).rows[0];
    assert.equal(profile.is_admin, false, "a JSON payload in a text field cannot set is_admin");
    assert.equal(profile.display_name, '{"is_admin": true}', "the payload is stored as literal text");

    await t.asUser("user1");
    await assert.rejects(() => t.db.query("update matchbrief.profiles set is_admin = true where user_id = 'user1'"), /permission denied/i);
  } finally {
    await t.close();
  }
});

const PAYLOADS = [
  "'; drop table matchbrief.profiles; --",
  "$$; do $$ begin execute 'drop table matchbrief.matches'; end $$; $$",
  "%'; select pg_sleep(1); --",
  "\\'; truncate matchbrief.audit_log; --",
];

test("hostile strings in JSON RPC arguments stay literal data and cannot change the schema", async () => {
  const t = await createTestDatabase();
  try {
    const before = await t.db.query("select count(*)::int as count from pg_tables where schemaname = 'matchbrief'");

    for (const [index, payload] of PAYLOADS.entries()) {
      const userId = `buyer_payload_${index}`;
      await seedProfile(t, userId, "buyer", `Buyer ${index}`);
      await t.asUser(userId);
      await t.db.query("select matchbrief.upsert_profile('buyer', $1)", [payload]);
      const stored = (await t.db.query("select display_name from matchbrief.profiles where user_id = $1", [userId])).rows[0];
      assert.equal(stored.display_name, payload, "profile text is stored verbatim, not executed");

      const brief = { ...validBrief, projectTitle: `Payload brief ${index}`, projectSummary: `${payload} ${validBrief.projectSummary}`.slice(0, 2000), notes: payload };
      const result = (
        await t.db.query("select matchbrief.create_buyer_request($1::jsonb, $2::jsonb, $3::jsonb) as result", [
          JSON.stringify(brief),
          JSON.stringify({ ...validContact, contactRole: payload.slice(0, 60) }),
          JSON.stringify({ contactShare: true, privacy: true, terms: true, consentVersion: "2026-12-pilot" }),
        ])
      ).rows[0].result;
      assert.equal(result.ok, true);

      const saved = (await t.db.query("select notes from matchbrief.buyer_requests where id = $1::uuid", [result.request.id])).rows[0];
      assert.equal(saved.notes, payload, "brief text is stored verbatim, not executed");
    }

    await t.asAnon();
    for (const payload of PAYLOADS) {
      const search = await t.db.query("select matchbrief.public_provider_directory($1) as result", [payload]);
      assert.deepEqual(search.rows[0].result, [], "a hostile search term is a literal parameter");
    }
    const message = await t.db.query(
      "select matchbrief.submit_contact_message($1, $2, $3, $4) as result",
      ["Payload Sender", "sender@example.test", "security", `${PAYLOADS[0]} this is a long enough message body`],
    );
    assert.equal(message.rows[0].result.ok, true);

    await t.asOwner();
    const after = await t.db.query("select count(*)::int as count from pg_tables where schemaname = 'matchbrief'");
    assert.equal(after.rows[0].count, before.rows[0].count, "no table was created or dropped");
    for (const table of TABLES) {
      const exists = await t.db.query("select to_regclass($1) is not null as present", [`matchbrief.${table}`]);
      assert.equal(exists.rows[0].present, true, `${table} still exists`);
    }
    const storedMessage = (await t.db.query("select message from matchbrief.contact_messages order by created_at desc limit 1")).rows[0];
    assert.equal(storedMessage.message, `${PAYLOADS[0]} this is a long enough message body`);
  } finally {
    await t.close();
  }
});

test("uuid-typed RPC arguments reject hostile text without touching data", async () => {
  const t = await createTestDatabase();
  try {
    await seedProfile(t, "prov1", "provider", "Provider One");
    await t.asUser("prov1");
    await assert.rejects(
      () => t.db.query("select matchbrief.express_interest($1::uuid)", ["00000000-0000-0000-0000-000000000000' or '1'='1"]),
      /invalid input syntax for type uuid/i,
    );
    await assert.rejects(
      () => t.db.query("select matchbrief.approve_intro($1::uuid)", ["1; drop table matchbrief.intro_shares; --"]),
      /invalid input syntax for type uuid/i,
    );
    const tables = await t.db.query("select count(*)::int as count from pg_tables where schemaname = 'matchbrief'");
    assert.equal(tables.rows[0].count, 13);
  } finally {
    await t.close();
  }
});
