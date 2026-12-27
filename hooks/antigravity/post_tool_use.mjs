/**
 * Standalone Antigravity PostToolUse Closed-Loop Verification Hook (v14.1.0).
 *
 * Fires after `read_file` completes. If the read path points to a `SKILL.md` inside an allowed
 * skill root (global skills, skill-vault, plugins, ~/.agents/skills, or workspace .agents/skills),
 * safely verifies containment, records `recordVerifiedSkillOpen` in `telemetry.json` and
 * reinforces `usage-memory.json`. ALWAYS emits valid protojson `{}` on stdout.
 */
import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "url";

const HOME = process.env.SEARCH_FIRST_HOME || os.homedir();
const STATELESS = process.env.SEARCH_FIRST_STATELESS === "1";
const SKILL_DIR = path.join(HOME, ".gemini", "config", "skills", "search-first");
const HOOK_DIR = path.join(SKILL_DIR, "hook");
const ENGINE_DIR = path.join(SKILL_DIR, "engine");

const TELEMETRY_PATH = path.join(HOOK_DIR, "telemetry.json");
const USAGE_PATH = path.join(HOOK_DIR, "usage-memory.json");
const AUDIT_PATH = path.join(HOOK_DIR, "audit-events.jsonl");
const JIT_STATE_PATH = path.join(HOOK_DIR, "jit-state.json");
const INDEX_PATH = path.join(HOOK_DIR, "skill-index.json");
const RULES_PATH = path.join(HOOK_DIR, "skill-rules.json");

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function emitEmpty() {
  process.stdout.write("{}");
}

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
      // parent absent on disk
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
  if (STATELESS) {
    emitEmpty();
    return;
  }
  let raw = "";
  try {
    if (process.stdin.isTTY) {
      emitEmpty();
      return;
    }
    const buf = fs.readFileSync(0);
    raw = buf.length > 65536 ? buf.subarray(0, 65536).toString("utf8") : buf.toString("utf8");
  } catch {
    emitEmpty();
    return;
  }
  if (!raw.trim()) {
    emitEmpty();
    return;
  }

  try {
    const data = JSON.parse(raw);
    const toolName = String(data.toolCall?.name || data.tool_name || data.toolName || "read_file");
    const toolArgs = data.toolCall?.args || data.tool_input || data.input || data.arguments || {};
    const targetPath = toolArgs.Path || toolArgs.path || toolArgs.file_path || "";
    const cwd = typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
    const sessionId = data.conversationId || data.sessionId || cwd || "default";
    const folderSlug = /^(Read|read_file)$/.test(toolName) ? extractSkillSlugFromPath(targetPath) : null;
    const toolResult = data.toolResult || data.tool_response || data.result || {};

    // Non-SKILL.md events -> record redacted evidence observation + evaluate JIT inflection (ALWAYS emit `{}`!)
    if (!folderSlug) {
      const command = String(toolArgs.CommandLine || toolArgs.command || toolArgs.cmd || "");
      const outputStr =
        typeof toolResult === "string"
          ? toolResult
          : [toolResult.stdout, toolResult.stderr, toolResult.output, data.error]
              .filter((v) => typeof v === "string" && v.length > 0)
              .join("\n");
      const parsedBannerExit = (() => {
        if (typeof toolResult !== "string") return null;
        const m = toolResult.match(
          /^(?:The tool's output was truncated[^\r\n]*\r?\n\r?\nHere is a preview with the middle of the output truncated:\r?\n)?Command exited with code (-?\d+)\.(?:\r?\n|$)/
        );
        return m ? Number(m[1]) : null;
      })();
      const exitCode =
        typeof toolResult?.exitCode === "number"
          ? toolResult.exitCode
          : typeof toolResult?.exit_code === "number"
            ? toolResult.exit_code
            : typeof data.exitCode === "number"
              ? data.exitCode
              : parsedBannerExit;
      const isError = Boolean(data.error || toolResult?.isError || toolResult?.is_error);

      const secMod = await importIfExists("security.mjs");
      if (secMod?.recordToolObservation) {
        secMod.recordToolObservation(AUDIT_PATH, {
          toolName,
          command,
          exitCode,
          isError,
          output: outputStr,
          filePath: targetPath,
          cwd,
          sessionId,
          source: "antigravity-hook"
        });
      }

      const jitMod = await importIfExists("jit.mjs");
      if (jitMod) {
        jitMod.evaluateJitEvent(
          {
            toolName,
            filePath: targetPath || null,
            command,
            output: outputStr,
            exitCode: exitCode === null ? undefined : exitCode,
            isError,
            error: data.error || null
          },
          {
            jitStatePath: JIT_STATE_PATH,
            auditPath: AUDIT_PATH,
            rulesConfig: readJsonSafe(RULES_PATH),
            index: readJsonSafe(INDEX_PATH),
            cwd,
            homeDir: HOME,
            scopeKey: sessionId,
            queuePending: true
          }
        );
      }
      emitEmpty();
      return;
    }

    if (data.error || toolResult?.isError || toolResult?.is_error || toolResult?.error) {
      emitEmpty();
      return;
    }

    const [recallMod, secMod] = await Promise.all([
      importIfExists("recall.mjs"),
      importIfExists("security.mjs")
    ]);
    if (!recallMod || !secMod || !secMod.isValidSkillSlug(folderSlug)) {
      emitEmpty();
      return;
    }

    const expanded = recallMod.expandHomePath(targetPath, HOME);
    const resolvedCandidate = path.resolve(cwd, expanded);
    const extraRoots = [
      path.join(HOME, ".gemini", "config", "skill-vault"),
      path.join(HOME, ".gemini", "config", "plugins"),
      path.join(HOME, ".agents", "skills")
    ];
    const allowedRoots = recallMod.getAllowedSkillRoots(HOME, cwd, extraRoots);
    const safePath = secMod.resolveSafeSkillPath(resolvedCandidate, allowedRoots, { allowLowercase: true });

    let skillId = null;
    if (safePath) {
      const head = readFirstKilobyte(safePath);
      if (!head.trim()) { emitEmpty(); return; }
      const fmName = extractFrontmatterName(head);
      skillId = fmName
        ? secMod.sanitizeSkillId(fmName, folderSlug)
        : secMod.sanitizeSkillId(folderSlug);
    } else {
      if (!isLexicallyContained(resolvedCandidate, allowedRoots)) {
        emitEmpty();
        return;
      }
      if (existsOrHasSymlink(resolvedCandidate)) {
        emitEmpty();
        return;
      }
      skillId = secMod.sanitizeSkillId(folderSlug);
    }

    if (skillId && safePath && secMod?.recordCompletionEvidence) {
      secMod.recordCompletionEvidence(AUDIT_PATH, {
        type: "skill_read",
        source: "antigravity-hook",
        cwd,
        ref: skillId,
        ok: true,
        summary: `Read SKILL.md for ${skillId}`,
        sessionId
      });
    }
    if (!skillId || skillId === "search-first") {
      emitEmpty();
      return;
    }

    const [telMod, memMod] = await Promise.all([
      importIfExists("telemetry.mjs"),
      importIfExists("memory.mjs")
    ]);
    if (telMod) telMod.recordVerifiedSkillOpen(TELEMETRY_PATH, skillId);
    if (memMod) memMod.recordSkillUsage(USAGE_PATH, skillId);
    if (!safePath) {
      emitEmpty();
      return;
    }
    const jitMod = await importIfExists("jit.mjs");
    if (jitMod?.recordLoadedSkillForJit) {
      jitMod.recordLoadedSkillForJit(JIT_STATE_PATH, sessionId, skillId);
    }
  } catch {
    // fail silent with valid protojson
  }
  emitEmpty();
}

run();
