/**
 * Standalone background auto-sync worker (v13.0.0).
 * Scans GLOBAL roots only (`includeWorkspace: false`), writes BOTH `skill-index.json` AND
 * the ultra-fast ~28 KB `skill-paths.json` lookup map atomically with guaranteed cleanup.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { scanCapabilities, buildFastPathMap } from "./indexer.mjs";
import { autoHealActiveVault } from "./vault.mjs";
import { writeAtomicSecure } from "./security.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const homeDir = process.env.SEARCH_FIRST_HOME || os.homedir();
const targetIndex =
  process.env.SEARCH_FIRST_INDEX_PATH || path.resolve(__dirname, "..", "hook", "skill-index.json");
const targetFastPaths = path.join(path.dirname(targetIndex), "skill-paths.json");
const lockPath = process.env.SEARCH_FIRST_LOCK_PATH || path.resolve(__dirname, "..", "hook", "sync.lock");

try {
  try {
    autoHealActiveVault({ homeDir, agent: "antigravity" });
  } catch {
    // non-fatal
  }
  const index = scanCapabilities({ homeDir, includeWorkspace: false });
  const fastPaths = buildFastPathMap(index);
  writeAtomicSecure(targetIndex, JSON.stringify(index));
  writeAtomicSecure(targetFastPaths, JSON.stringify(fastPaths));
} catch {
  // Silent background failure; next turn will retry after lock release
} finally {
  try {
    if (lockPath && fs.existsSync(lockPath)) fs.rmSync(lockPath, { force: true });
  } catch {
    // ignore
  }
}
