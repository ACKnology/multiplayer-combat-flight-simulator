#!/usr/bin/env node
// Testes do modelo de voo (src/sim/__tests__). Mesmo padrão dos outros runners.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "sbvs-flight-"));
const entries = (await readdir("src/sim/__tests__"))
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => join("src/sim/__tests__", f));
await build({ entryPoints: entries, outdir: dir, bundle: true, format: "esm", platform: "node", logLevel: "warning" });
const out = entries.map((e) => join(dir, e.split("/").pop().replace(/\.ts$/, ".js")));
const child = spawn(process.execPath, ["--test", ...out], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
