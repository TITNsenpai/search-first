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
const JIT_STATE_PATH = path.join(HOOK_DIR, "jit-state.json");
const T2_STATE_PATH = path.join(HOOK_DIR, "t2-state.json");
const INDEX_PATH = path.join(HOOK_DIR, "skill-index.json");
const RULES_PATH = path.join(HOOK_DIR, "skill-rules.json");

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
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
    const toolName = String(data.tool_name || data.toolName || "Read");
    const toolInput = data.tool_input || data.input || data.arguments || {};
    const toolResponse = data.tool_response || data.toolResponse || data.output || {};
    const targetPath = toolInput.file_path || toolInput.path || toolInput.Path || "";
    const cwd = typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
    const sessionId = data.session_id || data.sessionId || cwd || "default";
    const folderSlug = /^(Read|read_file)$/.test(toolName) ? extractSkillSlugFromPath(targetPath) : null;

    // 0. AskUserQuestion -> advance Tier 2 state machine from SCOUTED -> AWAITING_ANSWERS (requires 2-4 Qs)
    if (toolName === "AskUserQuestion" || toolName === "ask_question") {
      if (fs.existsSync(T2_STATE_PATH)) {
        const clarifierMod = await importIfExists("clarifier.mjs");
        if (clarifierMod?.recordT2QuestionsAsked) {
          const qCount = Array.isArray(toolInput.questions)
            ? toolInput.questions.length
            : toolInput.question
              ? 1
              : 0;
          const qRes = clarifierMod.recordT2QuestionsAsked(T2_STATE_PATH, {
            scopeKey: sessionId,
            cwd,
            count: qCount,
            source: toolName,
            auditPath: AUDIT_PATH
          });
          if (qRes?.invalidCount !== undefined) {
            process.stdout.write(
              JSON.stringify({
                hookSpecificOutput: {
                  hookEventName: "PostToolUse",
                  additionalContext: `[SF-T2 GATE] Tier 2 requires 2-4 scoping questions (received ${qCount}). Ask 2-4 high-impact questions to advance state to AWAITING_ANSWERS.`
                }
              })
            );
          }
        }
      }
      return;
    }

    // 1. Non-SKILL.md tool events -> record redacted evidence observation + rate-limited JIT detector
    if (!folderSlug) {
      const command = String(toolInput.command || toolInput.cmd || "");
      const fileTarget = String(toolInput.file_path || toolInput.path || toolInput.Path || toolInput.notebook_path || "");
      const outputStr =
        typeof toolResponse === "string"
          ? toolResponse
          : [toolResponse.stdout, toolResponse.stderr, toolResponse.output, toolResponse.error, data.error]
              .filter((v) => typeof v === "string" && v.length > 0)
              .join("\n");
      const exitCode =
        typeof toolResponse?.exit_code === "number"
          ? toolResponse.exit_code
          : typeof toolResponse?.exitCode === "number"
            ? toolResponse.exitCode
            : typeof data.exit_code === "number"
              ? data.exit_code
              : null;
      const isError = Boolean(toolResponse?.is_error || toolResponse?.isError || data.error);

      const secMod = await importIfExists("security.mjs");
      if (secMod?.recordToolObservation) {
        secMod.recordToolObservation(AUDIT_PATH, {
          toolName,
          command,
          exitCode,
          isError,
          output: outputStr,
          filePath: fileTarget,
          cwd,
          sessionId,
          source: "claude-code-hook"
        });
      }

      const jitMod = await importIfExists("jit.mjs");
      if (!jitMod) return;
      const jitRes = jitMod.evaluateJitEvent(
        {
          toolName,
          filePath: fileTarget || null,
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
          scopeKey: sessionId
        }
      );
      if (jitRes.triggered && jitRes.message) {
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PostToolUse",
              additionalContext: jitRes.message
            }
          })
        );
      }
      return;
    }

    if (data.error || toolResponse?.is_error || toolResponse?.isError || toolResponse?.error) return;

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
      const head = readFirstKilobyte(safePath);
      if (!head.trim()) return;
      const fmName = extractFrontmatterName(head);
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

    if (skillId && safePath && secMod?.recordCompletionEvidence) {
      secMod.recordCompletionEvidence(AUDIT_PATH, {
        type: "skill_read",
        source: "claude-code-hook",
        cwd,
        ref: skillId,
        ok: true,
        summary: `Read SKILL.md for ${skillId}`,
        sessionId
      });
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
    // The offline folder fallback is useful for telemetry only.
    if (!safePath) return;
    const jitMod = await importIfExists("jit.mjs");
    if (jitMod?.recordLoadedSkillForJit) {
      jitMod.recordLoadedSkillForJit(JIT_STATE_PATH, sessionId, skillId);
    }
    if (fs.existsSync(T2_STATE_PATH)) {
      const clarifierMod = await importIfExists("clarifier.mjs");
      if (clarifierMod?.recordT2PruneAndLoad) {
        clarifierMod.recordT2PruneAndLoad(T2_STATE_PATH, {
          scopeKey: sessionId,
          cwd,
          loadedSkillIds: [skillId],
          auditPath: AUDIT_PATH
        });
      }
    }
  } catch {
    // fail silent
  }
}

run();
