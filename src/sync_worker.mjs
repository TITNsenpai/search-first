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
  for (const ag of ["antigravity", "claude-code", "cursor"]) {
    try {
      autoHealActiveVault({ homeDir, agent: ag });
    } catch {
      // non-fatal per-agent vault heal
    }
  }
  const cachePath = path.join(path.dirname(targetIndex), "skill-scan-cache.json");
  const { cacheStats: _omitCacheStats, ...index } = scanCapabilities({ homeDir, includeWorkspace: false, cachePath });
  void _omitCacheStats;
  const fastPaths = buildFastPathMap(index);
  const indexJson = JSON.stringify(index);
  const fastJson = JSON.stringify(fastPaths);
  writeAtomicSecure(targetIndex, indexJson);
  writeAtomicSecure(targetFastPaths, fastJson);

  // Propagate refreshed index to all installed agent hook directories
  const primaryHookDir = path.resolve(path.dirname(targetIndex));
  const agentHookDirs = [
    path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook"),
    path.join(homeDir, ".claude", "skills", "search-first", "hook"),
    path.join(homeDir, ".cursor", "skills", "search-first", "hook"),
    path.join(homeDir, ".codeium", "windsurf", "skills", "search-first", "hook"),
    path.join(homeDir, ".agents", "skills", "search-first", "hook"),
    path.join(homeDir, ".gemini", "skills", "search-first", "hook")
  ];
  for (const hookDir of agentHookDirs) {
    if (!fs.existsSync(hookDir)) continue;
    if (path.resolve(hookDir) === primaryHookDir) continue;
    try {
      writeAtomicSecure(path.join(hookDir, "skill-index.json"), indexJson);
      writeAtomicSecure(path.join(hookDir, "skill-paths.json"), fastJson);
    } catch {
      // non-fatal
    }
  }
} catch {
  // Silent background failure; next turn will retry after lock release
} finally {
  try {
    if (lockPath && fs.existsSync(lockPath)) fs.rmSync(lockPath, { force: true });
  } catch {
    // ignore
  }
}
