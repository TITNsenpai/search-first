/**
 * Standalone Claude Code PreToolUse Deterministic Safety Gate (v14.3.0 — NOCA Exact-Call Approvals).
 *
 * Runs deterministically outside the model before `Bash` tool execution:
 *   - Safe commands exit silently (`0` tokens!).
 *   - High-risk commands (publish, destructive git/db/rm, raw secrets) check `approvals.json`
 *     for a single-use SHA-256 exact-call approval bound to the exact tool name & command string.
 *   - Unapproved calls are deterministically DENIED and logged to redacted `audit-events.jsonl`.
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

const APPROVALS_PATH = path.join(HOOK_DIR, "approvals.json");
const AUDIT_PATH = path.join(HOOK_DIR, "audit-events.jsonl");
const T2_STATE_PATH = path.join(HOOK_DIR, "t2-state.json");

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
    const toolName = String(data.tool_name || data.toolName || "Bash");
    const toolInput = data.tool_input || data.input || data.arguments || {};
    const cwd = typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
    const sessionId = data.session_id || data.sessionId || null;

    const secPath = path.join(ENGINE_DIR, "security.mjs");
    if (!fs.existsSync(secPath)) return;
    const secMod = await import(pathToFileURL(secPath).href);

    // 1. NOCA destructive/secret exact-call gate (Bash only — never block normal Write/Edit text!)
    if (toolName.toLowerCase() === "bash") {
      const evalRes = secMod.evaluateDestructiveToolCall(toolName, toolInput);
      if (evalRes.blocked) {
        const argsKey = evalRes.command || toolInput;
        const approval = secMod.consumeExactCallApproval(APPROVALS_PATH, {
          toolName,
          argsOrCommand: argsKey
        });

        if (approval.approved) {
          secMod.appendAuditEvent(AUDIT_PATH, {
            event: "approval_consumed",
            toolName,
            ruleId: evalRes.ruleId,
            callHash: evalRes.callHash,
            approvalId: approval.approvalId,
            sessionId
          });
          return;
        }

        secMod.appendAuditEvent(AUDIT_PATH, {
          event: "pre_tool_blocked",
          toolName,
          ruleId: evalRes.ruleId,
          callHash: evalRes.callHash,
          command: evalRes.command,
          reason: approval.reason,
          sessionId
        });

        const safePreview = secMod.redactSecretsAndPII(evalRes.command || "").slice(0, 140);
        const out = {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: `[SF-GATE BLOCK] ${evalRes.ruleId}: ${evalRes.reason} Single-use exact-call approval required: search-first approve --tool ${toolName} --command "${safePreview}" (hash=${evalRes.callHash.slice(0, 12)})`
          }
        };
        process.stdout.write(JSON.stringify(out));
        return;
      }
    }

    // 2. Tier 2 Gated State Machine (blocks Write/Edit/MultiEdit/NotebookEdit/write-Task/file-writing Bash until workflow completes)
    if (fs.existsSync(T2_STATE_PATH)) {
      const clarifierPath = path.join(ENGINE_DIR, "clarifier.mjs");
      if (fs.existsSync(clarifierPath)) {
        const clarifierMod = await import(pathToFileURL(clarifierPath).href);
        const session = clarifierMod.getT2Session(T2_STATE_PATH, sessionId || cwd, { fallbackCwd: cwd });
        const t2Gate = clarifierMod.evaluateT2PreToolGate(toolName, toolInput, session);
        if (t2Gate.blocked) {
          secMod.appendAuditEvent(AUDIT_PATH, {
            event: "t2_gate_blocked",
            toolName,
            state: t2Gate.state || session?.status || null,
            code: t2Gate.code || "t2-incomplete",
            sessionId
          });
          process.stdout.write(
            JSON.stringify({
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: t2Gate.reason
              }
            })
          );
          return;
        }
      }
    }
  } catch {
    // fail silent on malformed stdin
  }
}

run();
