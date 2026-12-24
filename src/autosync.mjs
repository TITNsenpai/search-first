/**
 * Zero-Maintenance Auto-Sync with Atomic `wx` Lock Acquisition (v13.3.0).
 * Watches GLOBAL skill roots, installed plugins, skill-vault, and Antigravity MCP schemas
 * (never polluting the global index with transient untrusted `cwd/.agents/skills`!).
 */

import fs from "fs";
import path from "path";
import os from "os";
import { spawn } from "child_process";

const LOCK_TTL_MS = 30_000;
export const DEFAULT_SYNC_THROTTLE_MS = 60_000;

export function getWatchedRoots(homeDir = os.homedir()) {
  return [
    path.join(homeDir, ".gemini", "config", "skills"),
    path.join(homeDir, ".gemini", "config", "skill-vault"),
    path.join(homeDir, ".gemini", "config", "plugins"),
    path.join(homeDir, ".gemini", "config", "config.json"),
    path.join(homeDir, ".gemini", "antigravity", "mcp"),
    path.join(homeDir, ".gemini", "config", "mcp_config.json"),
    path.join(homeDir, ".claude", "skills"),
    path.join(homeDir, ".claude", "skill-vault"),
    path.join(homeDir, ".claude.json"),
    path.join(homeDir, ".cursor", "skills"),
    path.join(homeDir, ".cursor", "skill-vault"),
    path.join(homeDir, ".cursor", "mcp.json"),
    path.join(homeDir, ".agents", "skills"),
    path.join(homeDir, ".agents", "skill-vault"),
    path.join(homeDir, ".codeium", "windsurf", "skills"),
    path.join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
    path.join(homeDir, ".gemini", "skills")
  ];
}

export function isSyncCheckFresh(
  indexPath,
  { stampPath = null, throttleMs = DEFAULT_SYNC_THROTTLE_MS, nowMs = Date.now() } = {}
) {
  if (!indexPath || throttleMs <= 0) return false;
  try {
    const idxStat = fs.statSync(indexPath);
    if (nowMs - idxStat.mtimeMs < throttleMs) return true;
  } catch {
    return false;
  }
  if (stampPath) {
    try {
      const stampStat = fs.statSync(stampPath);
      if (nowMs - stampStat.mtimeMs < throttleMs) return true;
    } catch {
      // ignore missing stamp
    }
  }
  return false;
}

export function touchSyncCheckStamp(stampPath) {
  if (!stampPath) return false;
  try {
    fs.mkdirSync(path.dirname(stampPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(stampPath, String(Date.now()), "utf8");
    return true;
  } catch {
    return false;
  }
}

export function isIndexStale(
  indexPath,
  { homeDir = os.homedir(), maxChildChecks = 80, throttleMs = 0, stampPath = null } = {}
) {
  if (!indexPath || !fs.existsSync(indexPath)) return true;
  if (throttleMs > 0 && isSyncCheckFresh(indexPath, { stampPath, throttleMs })) return false;
  let indexMtime = 0;
  try {
    indexMtime = fs.statSync(indexPath).mtimeMs;
  } catch {
    return true;
  }

  let childBudget = maxChildChecks;
  for (const target of getWatchedRoots(homeDir)) {
    try {
      if (!fs.existsSync(target)) continue;
      const st = fs.statSync(target);
      if (st.mtimeMs > indexMtime) return true;

      if (st.isDirectory() && childBudget > 0) {
        const entries = fs.readdirSync(target, { withFileTypes: true });
        const slice = entries.length <= 40 ? entries : entries.slice(0, 25);
        for (const e of slice) {
          if (!e.isDirectory()) continue;
          childBudget--;
          const skillMd = path.join(target, e.name, "SKILL.md");
          if (fs.existsSync(skillMd) && fs.statSync(skillMd).mtimeMs > indexMtime) return true;
          const pluginJson = path.join(target, e.name, "plugin.json");
          if (fs.existsSync(pluginJson) && fs.statSync(pluginJson).mtimeMs > indexMtime) return true;
          if (path.basename(target) === "plugins") {
            const pluginSkillsDir = path.join(target, e.name, "skills");
            if (fs.existsSync(pluginSkillsDir) && fs.statSync(pluginSkillsDir).mtimeMs > indexMtime) return true;
          }
          if (childBudget <= 0) break;
        }
      }
    } catch {
      // ignore stat errors
    }
  }
  return false;
}

function acquireLockAtomic(lockPath) {
  if (!lockPath) return true;
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (fs.existsSync(lockPath)) {
      const age = Date.now() - fs.statSync(lockPath).mtimeMs;
      if (age < LOCK_TTL_MS) return false;
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        return false;
      }
    }
    const fd = fs.openSync(lockPath, "wx", 0o600);
    fs.writeFileSync(fd, String(Date.now()), "utf8");
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

export function triggerBackgroundSync(workerScriptPath, { lockPath, env = {} } = {}) {
  if (!workerScriptPath || !fs.existsSync(workerScriptPath)) return false;
  if (!acquireLockAtomic(lockPath)) return false;

  try {
    const child = spawn(process.execPath, [workerScriptPath], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        ...env,
        ...(lockPath ? { SEARCH_FIRST_LOCK_PATH: lockPath } : {})
      }
    });
    child.unref();
    return true;
  } catch {
    try {
      if (lockPath && fs.existsSync(lockPath)) fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore
    }
    return false;
  }
}
