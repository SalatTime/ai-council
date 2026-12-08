#!/usr/bin/env node
/**
 * Static guard for the public browser bundle.
 *
 * The marketplace is a static site, so every file under `marketplace/` ships to
 * visitors. This check fails the build if a server-side credential shape or a
 * non-public key appears in the public configuration or the browser modules.
 * It reports the file and the rule only: it never prints a matched value.
 */
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const root = new URL("../marketplace/", import.meta.url);

export const RULES = [
  { id: "postgres-url-with-credentials", pattern: /postgres(?:ql)?:\/\/[^\s"'`]*@/i },
  { id: "service-role-value", pattern: /service_role["']?\s*[:=]\s*["'][A-Za-z0-9._-]{10,}["']/i },
  { id: "api-key-assignment", pattern: /(NEON_API_KEY|APPWRITE_API_KEY|PGPASSWORD)\s*[:=]\s*["'`][^"'`]+["'`]/ },
  { id: "database-url-assignment", pattern: /DATABASE_URL\s*[:=]\s*["'`][^"'`]+["'`]/ },
  { id: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: "openai-style-key", pattern: /sk-[A-Za-z0-9]{20,}/ },
  { id: "github-token", pattern: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: "long-bearer-token", pattern: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/ },
];

export const PUBLIC_CONFIG_KEYS = new Set([
  "mode",
  "neon",
  "authUrl",
  "dataApiUrl",
  "providerDirectoryPageSize",
  "flags",
  "PAYMENT_ENABLED",
  "CONTACT_UNLOCK_ENABLED",
  "DEMO_SANDBOX_ENABLED",
  "appwrite",
  "endpoint",
  "projectId",
  "databaseId",
]);

function stripLiterals(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
    .replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""')
    .replace(/'(?:\\[\s\S]|[^'\\])*'/g, '""');
}

export function isPublicConfigFile(pathname) {
  return pathname.endsWith("/runtime-config.js") || pathname.endsWith("runtime-config.example.js");
}

export function scanSource(pathname, source) {
  const problems = [];
  for (const rule of RULES) {
    if (rule.pattern.test(source)) problems.push(`${pathname}: ${rule.id}`);
  }
  if (!isPublicConfigFile(pathname)) return problems;

  for (const match of stripLiterals(source).matchAll(/([A-Za-z_$][\w$]*)\s*:/g)) {
    const key = match[1];
    if (!PUBLIC_CONFIG_KEYS.has(key) && !/^[A-Z_]+$/.test(key)) {
      problems.push(`${pathname}: unexpected public config key "${key}"`);
    }
  }
  for (const match of source.matchAll(/(?:authUrl|dataApiUrl)\s*:\s*"([^"]*)"/g)) {
    if (match[1] && !/^https:\/\/[^@?#\s]+$/i.test(match[1])) {
      problems.push(`${pathname}: public Neon URL must be a clean https URL`);
    }
  }
  return problems;
}

async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) {
      if (["tests", "neon", "functions", "data", "assets"].includes(entry.name)) continue;
      files.push(...(await collect(url)));
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".html")) {
      files.push(url);
    }
  }
  return files;
}

async function main() {
  const files = [
    ...(await collect(root)),
    new URL("runtime-config.js", root),
    new URL("neon/runtime-config.example.js", root),
  ];
  const problems = [];
  for (const file of files) problems.push(...scanSource(file.pathname, await readFile(file, "utf8")));

  if (problems.length) {
    for (const problem of problems) console.error("PUBLIC_CONFIG_REJECTED:", problem);
    console.error("Refusing to publish a public bundle that contains a credential shape or an unexpected config key.");
    process.exit(1);
  }
  console.log(`Public config guard passed (${files.length} browser files checked).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
