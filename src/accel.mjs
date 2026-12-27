/**
 * Optional Zero-Crate Native Rust Accelerator Bridge (`search-first-accel`).
 *
 * Non-negotiable architecture principle:
 *   - Pure Node.js remains the default 0-dependency baseline on every machine.
 *   - When `search-first-accel[.exe]` is compiled (or `SEARCH_FIRST_ACCEL_BIN` is set)
 *     and `SEARCH_FIRST_ACCEL !== "0"`, CPU/I/O-heavy hashing (`workspaceDigest` & batch SHA-256)
 *     offloads to multi-threaded native Rust with 100% bit-for-bit output parity.
 *   - Any missing binary, spawn error, or `SEARCH_FIRST_ACCEL=0` falls back seamlessly to pure Node.js.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
const BIN_NAME = process.platform === "win32" ? "search-first-accel.exe" : "search-first-accel";

let cachedProbeKey = "";
let cachedBinPath = null;

function candidateBinaryPaths({ repoRoot = DEFAULT_REPO_ROOT, homeDir = os.homedir() } = {}) {
  const explicit = process.env.SEARCH_FIRST_ACCEL_BIN;
  if (explicit && explicit.trim()) {
    return [path.resolve(explicit.trim())];
  }
  return [
    path.join(repoRoot, "rust", "search-first-accel", "target", "release", BIN_NAME),
    path.join(homeDir, ".local", "bin", BIN_NAME)
  ];
}

export function resolveRustAcceleratorBin({ repoRoot = DEFAULT_REPO_ROOT, homeDir = os.homedir() } = {}) {
  const toggle = String(process.env.SEARCH_FIRST_ACCEL || "").trim().toLowerCase();
  if (toggle === "0" || toggle === "off" || toggle === "false" || toggle === "node") {
    return null;
  }
  const candidates = candidateBinaryPaths({ repoRoot, homeDir });
  const key = `${toggle}|${candidates.join("|")}`;
  if (key === cachedProbeKey && cachedBinPath && fs.existsSync(cachedBinPath)) {
    return cachedBinPath;
  }
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        cachedProbeKey = key;
        cachedBinPath = c;
        return c;
      }
    } catch {
      // ignore unreadable candidate
    }
  }
  cachedProbeKey = key;
  cachedBinPath = null;
  return null;
}

export function getAcceleratorStatus({ repoRoot = DEFAULT_REPO_ROOT, homeDir = os.homedir() } = {}) {
  const binPath = resolveRustAcceleratorBin({ repoRoot, homeDir });
  const cargoCheck = spawnSync("cargo", ["--version"], { encoding: "utf8", timeout: 3000 });
  const cargoAvailable = cargoCheck.status === 0;
  if (!binPath) {
    return {
      available: false,
      active: false,
      binaryPath: null,
      cargoAvailable,
      version: null,
      threads: null,
      fallback: "node-js"
    };
  }
  const ping = spawnSync(binPath, ["ping"], { encoding: "utf8", timeout: 2000 });
  if (ping.status !== 0) {
    return {
      available: true,
      active: false,
      binaryPath: binPath,
      cargoAvailable,
      version: null,
      threads: null,
      fallback: "node-js"
    };
  }
  let meta = {};
  try {
    meta = JSON.parse(ping.stdout.trim());
  } catch {
    meta = {};
  }
  return {
    available: true,
    active: Boolean(meta.ok),
    binaryPath: binPath,
    cargoAvailable,
    version: meta.version || null,
    threads: typeof meta.threads === "number" ? meta.threads : null,
    fallback: "node-js"
  };
}

export function buildRustAccelerator({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const crateDir = path.join(repoRoot, "rust", "search-first-accel");
  const cargoToml = path.join(crateDir, "Cargo.toml");
  if (!fs.existsSync(cargoToml)) {
    return { ok: false, binaryPath: null, durationMs: 0, error: `Rust crate not found at ${crateDir}` };
  }
  const started = performance.now();
  const res = spawnSync("cargo", ["build", "--release"], {
    cwd: crateDir,
    encoding: "utf8",
    timeout: 180_000
  });
  const durationMs = Number((performance.now() - started).toFixed(1));
  const outBin = path.join(crateDir, "target", "release", BIN_NAME);
  if (res.status !== 0 || !fs.existsSync(outBin)) {
    return {
      ok: false,
      binaryPath: null,
      durationMs,
      error: (res.stderr || res.stdout || res.error?.message || "cargo build failed").trim()
    };
  }
  cachedProbeKey = "";
  cachedBinPath = null;
  return { ok: true, binaryPath: outBin, durationMs };
}

/**
 * Attempts multi-threaded native Rust `workspaceDigest`.
 * Returns `{ handled: true, digest: string | null }` when handled natively,
 * or `{ handled: false, digest: null }` when pure Node.js should run instead.
 */
export function accelWorkspaceDigest(cwd, dataDir = null, { repoRoot = DEFAULT_REPO_ROOT, homeDir = os.homedir() } = {}) {
  const binPath = resolveRustAcceleratorBin({ repoRoot, homeDir });
  if (!binPath) return { handled: false, digest: null };
  const args = ["digest", path.resolve(cwd)];
  if (dataDir) args.push(path.resolve(dataDir));
  const res = spawnSync(binPath, args, {
    cwd: path.resolve(cwd),
    encoding: "utf8",
    timeout: 3200,
    stdio: ["ignore", "pipe", "ignore"]
  });
  if (res.error) return { handled: false, digest: null };
  if (res.status === 0) {
    const hex = String(res.stdout || "").trim();
    if (/^[0-9a-f]{64}$/.test(hex)) {
      return { handled: true, digest: hex };
    }
  }
  if (res.status === 2) {
    return { handled: true, digest: null };
  }
  return { handled: false, digest: null };
}

export async function benchmarkAccelerators({
  cwd = process.cwd(),
  dataDir = null,
  repoRoot = DEFAULT_REPO_ROOT,
  homeDir = os.homedir()
} = {}) {
  const { workspaceDigestNode } = await import("./integrity.mjs");
  const status = getAcceleratorStatus({ repoRoot, homeDir });

  // Warm OS file cache once before measuring median of 3 runs
  workspaceDigestNode(cwd, dataDir);
  if (status.active) accelWorkspaceDigest(cwd, dataDir, { repoRoot, homeDir });

  const nodeSamples = [];
  let nodeDigest = null;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    nodeDigest = workspaceDigestNode(cwd, dataDir);
    nodeSamples.push(performance.now() - t0);
  }
  nodeSamples.sort((a, b) => a - b);
  const nodeDigestMs = Number(nodeSamples[1].toFixed(2));

  let rustDigest = null;
  let rustDigestMs = null;
  let exactParity = null;
  if (status.active) {
    const rustSamples = [];
    let handled = false;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const r = accelWorkspaceDigest(cwd, dataDir, { repoRoot, homeDir });
      rustSamples.push(performance.now() - t0);
      rustDigest = r.digest;
      handled = r.handled;
    }
    rustSamples.sort((a, b) => a - b);
    rustDigestMs = Number(rustSamples[1].toFixed(2));
    exactParity = handled && rustDigest === nodeDigest;
  }

  return {
    status,
    workspaceDigest: {
      nodeMs: nodeDigestMs,
      rustMs: rustDigestMs,
      exactParity,
      speedupFactor: rustDigestMs && rustDigestMs > 0 ? Number((nodeDigestMs / rustDigestMs).toFixed(2)) : null
    }
  };
}
