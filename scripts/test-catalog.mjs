// Runner dos testes do catálogo persistente (PRD 03). Executar: node scripts/test-catalog.mjs
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = join(mkdtempSync(join(tmpdir(), "catalog-tests-")), "catalog.test.mjs");

await build({
  entryPoints: [join(root, "src/lib/aircraft/catalog/__tests__/catalog.test.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  outfile: out,
  external: ["node:test", "node:assert", "node:assert/strict"],
  alias: { "@": join(root, "src") },
  logLevel: "warning",
});

const r = spawnSync(process.execPath, ["--test", out], { stdio: "inherit" });
process.exit(r.status ?? 1);
