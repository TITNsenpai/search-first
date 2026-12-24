/**
 * Standalone Claude Code PostToolUse Closed-Loop Verification Hook (v13.3.0).
 *
 * When the agent reads a `SKILL.md` file (via `Read` / `read_file`), safely resolves the file
 * within allowed skill roots via `expandHomePath` + `resolveSafeSkillPath`, extracts canonical
 * frontmatter `name:` from the first 1 KB (falling back to folder slug ONLY when the slug is
 * valid, the resolved path is lexically inside an allowed skill root, and no file/symlink exists
 * on disk), records the verified skill open in `telemetry.json`, and reinforces `usage-memory.json`.
 */
import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "url";

const HOME = process.env.SEARCH_FIRST_HOME || os.homedir();
const STATELESS = process.env.SEARCH_FIRST_STATELESS === "1";
const SKILL_DIR = path.join(HOME, ".claude", "skills", "search-first");
const HOOK_DIR = path.join(SKILL_DIR, "hook");
const ENGINE_DIR = path.join(SKILL_DIR, "engine");

const TELEMETRY_PATH = path.join(HOOK_DIR, "telemetry.json");
const USAGE_PATH = path.join(HOOK_DIR, "usage-memory.json");
const AUDIT_PATH = path.join(HOOK_DIR, "audit-events.jsonl");

function extractSkillSlugFromPath(filePath) {
  if (!filePath || typeof filePath !== "string") return null;
  const norm = filePath.replace(/\\/g, "/");
  if (!norm.toLowerCase().endsWith("/skill.md")) return null;
  const parts = norm.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return parts[parts.length - 2];
}

function isLexicallyContained(candidatePath, allowedRoots) {
  const resolvedCand = path.resolve(candidatePath);
  const normCand = process.platform === "win32" ? resolvedCand.toLowerCase() : resolvedCand;
  for (const root of allowedRoots) {
    if (!root) continue;
    const resolvedRoot = path.resolve(root);
    const normRoot = (process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot).replace(/[\\/]+$/, "");
    if (normCand.startsWith(normRoot + path.sep)) return true;
  }
  return false;
}

function existsOrHasSymlink(filePath) {
  try {
    if (fs.existsSync(filePath)) return true;
    fs.lstatSync(filePath);
    return true;
  } catch {
    try {
      const parentStat = fs.lstatSync(path.dirname(filePath));
      if (parentStat.isSymbolicLink()) return true;
    } catch {
      // parent absent on disk (valid offline fallback)
    }
    return false;
  }
}

function readFirstKilobyte(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, 1024, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function extractFrontmatterName(head) {
  const match = String(head || "").match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return "";
  const nameMatch = match[1].match(/^name:\s*["']?([^"'\r\n]+)["']?/m);
  return nameMatch ? nameMatch[1].trim() : "";
}

async function importIfExists(file) {
  const full = path.join(ENGINE_DIR, file);
  return fs.existsSync(full) ? import(pathToFileURL(full).href) : null;
}

async function run() {
  if (STATELESS) return;
  let raw = "";
  try {
    if (process.stdin.isTTY) return;
    const buf = fs.readFileSync(0);
    raw = buf.length > 65536 ? buf.subarray(0, 65536).toString("utf8") : buf.toString("utf8");
  } catch {
    return;
  }
  if (!raw.trim()) return;

  try {
    const data = JSON.parse(raw);
    const toolInput = data.tool_input || data.input || data.arguments || {};
    const targetPath = toolInput.file_path || toolInput.path || toolInput.Path || "";
    const cwd = typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
    const folderSlug = extractSkillSlugFromPath(targetPath);
    if (!folderSlug || folderSlug === "search-first") return;

    const [recallMod, secMod] = await Promise.all([
      importIfExists("recall.mjs"),
      importIfExists("security.mjs")
    ]);
    if (!recallMod || !secMod) return;
    if (!secMod.isValidSkillSlug(folderSlug)) return;

    const expanded = recallMod.expandHomePath(targetPath, HOME);
    const resolvedCandidate = path.resolve(cwd, expanded);
    const extraRoots = [
      path.join(HOME, ".claude", "skill-vault"),
      path.join(HOME, ".cursor", "skill-vault")
    ];
    const allowedRoots = recallMod.getAllowedSkillRoots(HOME, cwd, extraRoots);
    const safePath = secMod.resolveSafeSkillPath(resolvedCandidate, allowedRoots, { allowLowercase: true });

    let skillId = null;
    if (safePath) {
      const fmName = extractFrontmatterName(readFirstKilobyte(safePath));
      skillId = fmName
        ? secMod.sanitizeSkillId(fmName, folderSlug)
        : secMod.sanitizeSkillId(folderSlug);
    } else {
      // Fail-closed containment: only allow folderSlug fallback when lexically inside allowedRoots
      // AND absent from disk (neither file nor symlink exists). Any existing external file, traversal,
      // or symlink escape returns silently with zero telemetry/usage writes.
      if (!isLexicallyContained(resolvedCandidate, allowedRoots)) return;
      if (existsOrHasSymlink(resolvedCandidate)) return;
      skillId = secMod.sanitizeSkillId(folderSlug);
    }

    if (!skillId || skillId === "search-first") return;

    const [telMod, memMod] = await Promise.all([
      importIfExists("telemetry.mjs"),
      importIfExists("memory.mjs")
    ]);
    if (telMod) {
      telMod.recordVerifiedSkillOpen(TELEMETRY_PATH, skillId);
    }
    if (memMod) {
      memMod.recordSkillUsage(USAGE_PATH, skillId);
    }
    if (secMod?.recordCompletionEvidence) {
      secMod.recordCompletionEvidence(AUDIT_PATH, {
        type: "skill_read",
        ref: skillId,
        ok: true,
        summary: `Read SKILL.md for ${skillId}`
      });
    }
  } catch {
    // fail silent
  }
}

run();
