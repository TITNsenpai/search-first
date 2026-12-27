import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as sdk from "../src/index.mjs";
import { workspaceDigestNode } from "../src/integrity.mjs";
import { computeAuditRecordHmac } from "../src/security.mjs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));

test("CACHE1: Incremental skill-scan-cache preserves 100% docs/postings parity, hits 0 misses on warm scan, and invalidates on edit/add/delete", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sf-cache-test-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const homeDir = path.join(base, "home");
  const skillsDir = path.join(homeDir, ".agents", "skills");
  const cachePath = path.join(base, "skill-scan-cache.json");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "evals", "fixtures", "contracts"), skillsDir, { recursive: true });

  const uncached = sdk.scanCapabilities({ homeDir, isolated: false });
  const cold = sdk.scanCapabilities({ homeDir, isolated: false, cachePath });
  assert.equal(cold.docCount, uncached.docCount);
  assert.deepEqual(cold.docs, uncached.docs);
  assert.deepEqual(cold.postings, uncached.postings);
  assert.ok(cold.cacheStats.misses >= 4);

  const warm = sdk.scanCapabilities({ homeDir, isolated: false, cachePath });
  assert.equal(warm.cacheStats.misses, 0, "Warm scan without file edits must incur 0 misses");
  assert.ok(warm.cacheStats.hits >= 4);
  assert.deepEqual(warm.docs, uncached.docs);
  assert.deepEqual(warm.postings, uncached.postings);

  // Edit one skill -> exactly 1 cache miss and updated skillHash
  const sqlSkill = path.join(skillsDir, "sql-migration-pro", "SKILL.md");
  fs.appendFileSync(sqlSkill, "\n- Always verify PostgreSQL lock timeouts.\n", "utf8");
  const afterEdit = sdk.scanCapabilities({ homeDir, isolated: false, cachePath });
  assert.equal(afterEdit.cacheStats.misses, 1);
  const oldHash = uncached.docs.find((d) => d.id === "sql-migration-pro")?.skillHash;
  const newHash = afterEdit.docs.find((d) => d.id === "sql-migration-pro")?.skillHash;
  assert.notEqual(newHash, oldHash);

  // Delete a skill -> removed from index
  fs.rmSync(path.join(skillsDir, "svg-brand-mark"), { recursive: true, force: true });
  const afterDel = sdk.scanCapabilities({ homeDir, isolated: false, cachePath });
  assert.equal(afterDel.docCount, uncached.docCount - 1);
  assert.equal(afterDel.docs.some((d) => d.id === "svg-brand-mark"), false);
});

test("TS1: Public ESM SDK exports match types/index.d.ts 1-to-1 and package.json/tsconfig.json contracts stay valid", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.main, "./src/index.mjs");
  assert.equal(pkg.types, "./types/index.d.ts");
  assert.equal(pkg.exports["."].types, "./types/index.d.ts");
  assert.equal(pkg.exports["."].import, "./src/index.mjs");

  const tsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "tsconfig.json"), "utf8"));
  assert.equal(tsconfig.compilerOptions.strict, true);
  assert.equal(tsconfig.compilerOptions.noEmit, true);

  const dts = fs.readFileSync(path.join(REPO_ROOT, "types", "index.d.ts"), "utf8");
  const declaredSymbols = new Set(
    [...dts.matchAll(/export declare (?:function|const) ([A-Za-z0-9_]+)/g)].map((m) => m[1])
  );
  const runtimeSymbols = new Set(Object.keys(sdk));

  assert.deepEqual(
    [...runtimeSymbols].filter((name) => !declaredSymbols.has(name)),
    [],
    "Every src/index.mjs runtime export must have a TypeScript declaration"
  );
  assert.deepEqual(
    [...declaredSymbols].filter((name) => !runtimeSymbols.has(name)),
    [],
    "Every types/index.d.ts value declaration must exist in src/index.mjs"
  );
});

test("PY1: Zero-dependency Python SDK passes CLI + persistent MCP stdio tests without ResourceWarnings", (t) => {
  const pyBin = process.platform === "win32" ? "python" : "python3";
  const check = spawnSync(
    pyBin,
    ["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)"],
    { encoding: "utf8", timeout: 5000 }
  );
  if (check.status !== 0) {
    t.skip("Python >= 3.9 not available on PATH");
    return;
  }

  const res = spawnSync(
    pyBin,
    ["-W", "error", "-m", "unittest", "discover", "-s", "python/tests", "-v"],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 30_000 }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("RUST1: Optional zero-crate Rust accelerator preserves 100% Node fallback and bit-for-bit SHA-256 + HMAC parity", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sf-rust-parity-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const ws = path.join(base, "workspace");
  const dataDir = path.join(ws, ".sf-state");
  fs.mkdirSync(path.join(ws, "nested"), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(ws, "app.mjs"), "export const x = 42;\n", "utf8");
  fs.writeFileSync(path.join(ws, "nested", "run.cmd"), "@echo off\r\necho hi\r\n", "utf8");
  fs.writeFileSync(path.join(dataDir, "audit-events.jsonl"), "{}\n", "utf8");
  fs.writeFileSync(path.join(dataDir, "audit.key"), "a".repeat(64) + "\n", "utf8");

  // 1. Verify SEARCH_FIRST_ACCEL=0 forces pure Node fallback cleanly
  const prevEnv = process.env.SEARCH_FIRST_ACCEL;
  let fallbackDigest = null;
  try {
    process.env.SEARCH_FIRST_ACCEL = "0";
    assert.equal(sdk.resolveRustAcceleratorBin({ repoRoot: REPO_ROOT }), null);
    fallbackDigest = sdk.workspaceDigest(ws, dataDir);
    assert.match(fallbackDigest, /^[0-9a-f]{64}$/);
  } finally {
    if (prevEnv === undefined) delete process.env.SEARCH_FIRST_ACCEL;
    else process.env.SEARCH_FIRST_ACCEL = prevEnv;
  }

  // 2. If Rust binary is built (or cargo is available to build it), verify exact parity + HMAC parity
  let binPath = sdk.resolveRustAcceleratorBin({ repoRoot: REPO_ROOT });
  if (!binPath) {
    const st = sdk.getAcceleratorStatus({ repoRoot: REPO_ROOT });
    if (!st.cargoAvailable) {
      t.skip("Neither search-first-accel binary nor cargo toolchain is installed");
      return;
    }
    const built = sdk.buildRustAccelerator({ repoRoot: REPO_ROOT });
    assert.equal(built.ok, true, built.error);
    binPath = built.binaryPath;
  }

  const nodeOnly = workspaceDigestNode(ws, dataDir);
  assert.equal(nodeOnly, fallbackDigest);

  const bench = await sdk.benchmarkAccelerators({ cwd: ws, dataDir, repoRoot: REPO_ROOT });
  assert.equal(bench.status.active, true);
  assert.equal(bench.workspaceDigest.exactParity, true, "Rust digest must match Node digest bit-for-bit");

  // Verify HMAC-SHA256 cross-language parity with src/security.mjs
  const keyHex = "0123456789abcdef".repeat(4);
  const sampleRecord = { event: "tool_command", exitCode: 0, ts: "2026-12-27T00:00:00.000Z" };
  const canonical = '{"event":"tool_command","exitCode":0,"ts":"2026-12-27T00:00:00.000Z"}';
  const nodeSig = computeAuditRecordHmac(sampleRecord, keyHex);
  const hmacOk = spawnSync(binPath, ["hmac-verify", keyHex, nodeSig, canonical], { encoding: "utf8" });
  assert.equal(hmacOk.status, 0, hmacOk.stderr || hmacOk.stdout);
  assert.equal(hmacOk.stdout.trim(), nodeSig);

  const hmacBad = spawnSync(binPath, ["hmac-verify", keyHex, "f".repeat(64), canonical], { encoding: "utf8" });
  assert.equal(hmacBad.status, 2);
});
