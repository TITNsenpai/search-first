/**
 * Skill Version Pinning & Byte-for-Byte Rollback (Phase 6).
 *
 * Outcome statistics and contract checks lose meaning if a SKILL.md silently
 * mutates underneath them. This module pins raw file bytes by SHA-256 hash,
 * stores a binary snapshot locally, detects drift, and supports preview-first
 * byte-for-byte rollback.
 *
 * Zero external dependencies (Node.js stdlib only). Local state only.
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { writeAtomicSecure, redactSecretsAndPII } from "./security.mjs";
import { parseSkillContract } from "./contracts.mjs";

const MANIFEST_NAME = "pins-manifest.json";
const SNAPSHOTS_REL = path.join("pins", "snapshots");

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function safePinFilename(skillId, sha) {
  const safe = String(skillId || "skill")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/\.{2,}/g, "-")
    .slice(0, 60) || "skill";
  return `${safe}-${sha.slice(0, 16)}.bin`;
}

function getManifestPath(dataDir) {
  return path.join(dataDir, MANIFEST_NAME);
}

function loadManifest(dataDir) {
  const manifestPath = getManifestPath(dataDir);
  if (!fs.existsSync(manifestPath)) {
    return { version: "15.0.0", pins: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return {
      version: "15.0.0",
      pins: parsed?.pins && typeof parsed.pins === "object" ? parsed.pins : {}
    };
  } catch {
    return { version: "15.0.0", pins: {} };
  }
}

function saveManifest(dataDir, manifest) {
  writeAtomicSecure(getManifestPath(dataDir), JSON.stringify(manifest, null, 2) + "\n");
}

/**
 * Pins the exact raw bytes of `filePath` under `skillId`.
 */
export function pinSkillVersion(dataDir, { skillId, filePath } = {}) {
  if (!dataDir || !filePath) {
    return { ok: false, error: "dataDir and filePath are required" };
  }
  const absFile = path.resolve(filePath);
  if (!fs.existsSync(absFile)) {
    return { ok: false, error: `File not found: ${absFile}` };
  }
  const resolvedId = String(skillId || path.basename(path.dirname(absFile))).trim();
  const rawBuf = fs.readFileSync(absFile);
  const sha256 = sha256Buffer(rawBuf);
  const snapDir = path.join(dataDir, SNAPSHOTS_REL);
  fs.mkdirSync(snapDir, { recursive: true, mode: 0o700 });
  const snapFile = path.join(snapDir, safePinFilename(resolvedId, sha256));
  fs.writeFileSync(snapFile, rawBuf, { mode: 0o600 });

  let contractHash = null;
  let contractVersion = null;
  try {
    const parsed = parseSkillContract(rawBuf.toString("utf8"), { skillId: resolvedId, filePath: absFile });
    contractHash = parsed.contractHash || null;
    contractVersion = parsed.contractVersion || null;
  } catch {
    // non-fatal — contract-less skills can still be byte-pinned
  }

  const manifest = loadManifest(dataDir);
  const entry = {
    skillId: redactSecretsAndPII(resolvedId).slice(0, 80),
    filePath: absFile,
    sha256,
    byteLength: rawBuf.length,
    snapshotRelPath: path.relative(dataDir, snapFile).replace(/\\/g, "/"),
    contractVersion,
    contractHash,
    pinnedAt: new Date().toISOString()
  };
  manifest.pins[resolvedId] = entry;
  saveManifest(dataDir, manifest);
  return { ok: true, pin: entry };
}

/**
 * Checks pinned skills against live files on disk.
 */
export function verifyPinnedSkills(dataDir, { skillId = null } = {}) {
  const manifest = loadManifest(dataDir);
  const ids = skillId ? (manifest.pins[skillId] ? [skillId] : []) : Object.keys(manifest.pins).sort();
  const pins = [];
  for (const id of ids) {
    const entry = manifest.pins[id];
    if (!entry) continue;
    if (!entry.filePath || !fs.existsSync(entry.filePath)) {
      pins.push({
        skillId: id,
        status: "missing",
        pinnedSha256: entry.sha256,
        currentSha256: null,
        filePath: entry.filePath,
        contractVersion: entry.contractVersion || null
      });
      continue;
    }
    const currentSha256 = sha256Buffer(fs.readFileSync(entry.filePath));
    pins.push({
      skillId: id,
      status: currentSha256 === entry.sha256 ? "intact" : "drifted",
      pinnedSha256: entry.sha256,
      currentSha256,
      filePath: entry.filePath,
      contractVersion: entry.contractVersion || null
    });
  }
  const driftedCount = pins.filter((p) => p.status === "drifted").length;
  const missingCount = pins.filter((p) => p.status === "missing").length;
  return {
    ok: driftedCount === 0 && missingCount === 0,
    checkedCount: pins.length,
    intactCount: pins.filter((p) => p.status === "intact").length,
    driftedCount,
    missingCount,
    pins
  };
}

/**
 * Rolls back a pinned skill file byte-for-byte from its stored snapshot.
 * Preview-only by default (`dryRun = true`).
 */
export function rollbackPinnedSkill(dataDir, { skillId, dryRun = true } = {}) {
  const manifest = loadManifest(dataDir);
  const entry = manifest.pins[skillId];
  if (!entry) {
    return { ok: false, error: `No pin found for skill "${skillId}"` };
  }
  const snapPath = path.join(dataDir, entry.snapshotRelPath);
  if (!fs.existsSync(snapPath)) {
    return { ok: false, error: `Snapshot missing for skill "${skillId}": ${snapPath}` };
  }
  const snapBuf = fs.readFileSync(snapPath);
  const snapSha = sha256Buffer(snapBuf);
  if (snapSha !== entry.sha256) {
    return { ok: false, error: `Snapshot integrity check failed for "${skillId}" (expected ${entry.sha256}, got ${snapSha})` };
  }
  const currentSha = fs.existsSync(entry.filePath) ? sha256Buffer(fs.readFileSync(entry.filePath)) : null;
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      skillId,
      filePath: entry.filePath,
      pinnedSha256: entry.sha256,
      currentSha256: currentSha,
      wouldChange: currentSha !== entry.sha256,
      byteLength: snapBuf.length
    };
  }
  fs.mkdirSync(path.dirname(entry.filePath), { recursive: true });
  const tmp = `${entry.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, snapBuf, { mode: 0o600 });
  fs.renameSync(tmp, entry.filePath);
  const restoredSha = sha256Buffer(fs.readFileSync(entry.filePath));
  if (restoredSha !== entry.sha256) {
    return { ok: false, error: `Post-restore verification failed for "${skillId}"` };
  }
  return {
    ok: true,
    dryRun: false,
    skillId,
    filePath: entry.filePath,
    pinnedSha256: entry.sha256,
    restoredSha256: restoredSha,
    previousSha256: currentSha,
    byteLength: snapBuf.length
  };
}

export function listPinnedSkills(dataDir) {
  const manifest = loadManifest(dataDir);
  return Object.values(manifest.pins).sort((a, b) => String(a.skillId).localeCompare(String(b.skillId)));
}

export function unpinSkill(dataDir, { skillId } = {}) {
  const manifest = loadManifest(dataDir);
  const entry = manifest.pins[skillId];
  if (!entry) return { ok: false, removed: false, skillId };
  const snapPath = path.join(dataDir, entry.snapshotRelPath);
  delete manifest.pins[skillId];
  saveManifest(dataDir, manifest);
  const stillReferenced = Object.values(manifest.pins).some((p) => p.snapshotRelPath === entry.snapshotRelPath);
  if (!stillReferenced && fs.existsSync(snapPath)) {
    fs.rmSync(snapPath, { force: true });
  }
  return { ok: true, removed: true, skillId };
}
