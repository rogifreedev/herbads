import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = process.env.SUPABASE_PROJECT_REF;
if (!project || !/^[a-z]{20}$/.test(project)) throw new Error("Set SUPABASE_PROJECT_REF explicitly");
const directory = await mkdtemp(path.join(tmpdir(), "herbads-variant-sql-"));
try {
  const migration = process.argv.includes("--with-migration")
    ? await readFile(path.join(root, "supabase/migrations/20261123100915_add_batch_launch_variants.sql"), "utf8") : "";
  const variants = await readFile(path.join(root, "tests/batch-variants.sql"), "utf8");
  const retries = await readFile(path.join(root, "tests/batch-launch-retry.sql"), "utf8");
  const file = path.join(directory, "rollback-test.sql");
  await writeFile(file, `begin; set local lock_timeout='5s'; set local statement_timeout='30s';\n${migration}\n${retries}\n${variants}\nrollback;`);
  execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["--yes", "supabase@latest", "db", "query", `--remote=${project}`, "--file", file, "--yes"], {
    cwd: root, stdio: "inherit", windowsHide: true, shell: process.platform === "win32"
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
