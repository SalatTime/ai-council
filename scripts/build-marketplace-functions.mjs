import { copyFile, mkdir, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const source = new URL("../marketplace/js/", import.meta.url);
const target = new URL("../marketplace/functions/matchbrief-api/src/core/", import.meta.url);
const files = ["schemas.js", "validation.js", "matching.js"];

await mkdir(target, { recursive: true });
for (const file of files) {
  await copyFile(new URL(file, source), new URL(file, target));
}

const entries = await readdir(new URL("../marketplace/functions/matchbrief-api/src/", import.meta.url), { recursive: true });
const jsFiles = entries.filter((entry) => entry.endsWith(".js"));
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ["--check", new URL(file, new URL("../marketplace/functions/matchbrief-api/src/", import.meta.url)).pathname], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`MatchBrief function core synced (${files.length} files) and syntax-checked (${jsFiles.length} files).`);
