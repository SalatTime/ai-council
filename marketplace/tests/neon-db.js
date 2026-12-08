import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migrationUrl = new URL("../neon/migrations/0001_matchbrief_schema.sql", import.meta.url);

const AUTH_STUB = `
create schema if not exists auth;
create or replace function auth.user_id()
returns text
language sql
stable
as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub', '');
$$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;
`;

export async function createTestDatabase() {
  const db = new PGlite();
  await db.exec(AUTH_STUB);
  const sql = await readFile(migrationUrl, "utf8");
  await db.exec(sql);

  async function reset() {
    await db.exec("reset role;");
  }

  return {
    db,
    async asUser(userId) {
      await reset();
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
      await db.exec("set role authenticated;");
    },
    async asAnon() {
      await reset();
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "anon" })]);
      await db.exec("set role anon;");
    },
    async asOwner() {
      await reset();
      await db.query("select set_config('request.jwt.claims', '', false)");
    },
    async close() {
      await db.close();
    },
  };
}

export async function seedProfile(t, userId, role, displayName = userId) {
  await t.asUser(userId);
  await t.db.query("select matchbrief.upsert_profile($1, $2)", [role, displayName]);
}

export async function makeAdmin(t, userId) {
  await t.asOwner();
  await t.db.query(
    "insert into matchbrief.profiles (user_id, role, display_name, is_admin) values ($1, 'buyer', 'Admin', true) on conflict (user_id) do update set is_admin = true",
    [userId],
  );
}

export async function seedVerifiedProvider(t, { userId, slug, profile, adminId = "admin1" }) {
  await seedProfile(t, userId, "provider", userId);
  const submitted = (
    await t.db.query("select matchbrief.submit_provider_profile($1::jsonb) as result", [
      JSON.stringify({ ...profile, slug }),
    ])
  ).rows[0].result;
  await makeAdmin(t, adminId);
  await t.asUser(adminId);
  await t.db.query("select matchbrief.admin_set_provider_status($1::uuid, 'verified')", [submitted.profile.id]);
  return submitted.profile.id;
}

export async function createBrief(t, userId, brief, contact, consent) {
  await t.asUser(userId);
  return (
    await t.db.query("select matchbrief.create_buyer_request($1::jsonb, $2::jsonb, $3::jsonb) as result", [
      JSON.stringify(brief),
      JSON.stringify(contact),
      JSON.stringify(consent || { contactShare: true, privacy: true, terms: true, consentVersion: "2026-12-pilot" }),
    ])
  ).rows[0].result;
}
