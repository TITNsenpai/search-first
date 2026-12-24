/**
 * Zero-Trust Security, Secret-Redaction, Path-Containment & Prompt-Injection Firewall (v12.0.0).
 *
 * Defends `search-first` across all OWASP LLM Top-10 & STRIDE local-agent boundaries:
 *   1. Secret & Credential Redaction (`redactSecretsAndPII`, `containsRawSecret`, `sanitizeMcpConfigSummary`):
 *      Prevents API keys, PATs, JWTs, PEM keys, DB URIs, `.env` secrets, and MCP URL tokens from
 *      ever landing in `last-turn.json`, `learned-rules.json`, `skill-index.json`, or `ledger.md`.
 *   2. Symlink & Path-Traversal Containment (`resolveSafeSkillPath`, `isValidSkillId`):
 *      Uses `fs.realpathSync` containment checks so `skill_id: "../../.env"` or a malicious repo's
 *      symlinked `.agents/skills/x/SKILL.md -> ~/.ssh/id_rsa` is blocked before reading or `--fix` writing.
 *   3. Indirect Prompt-Injection Sanitizer (`sanitizeUntrustedSkillText`, `sanitizeSkillId`):
 *      Strips Unicode bidi overrides, zero-width chars, astral `U+E0000` tag smuggling, C0/C1/ANSI escapes,
 *      and neutralizes `<...>` system/XML delimiter tags before anything enters `systemMessage`.
 *   4. Workspace Skill Trust Registry (`search-first trust`, SHA-256 hash-pinned):
 *      Untrusted workspace `.agents/skills/` never pollute global `skill-index.json`, never shadow global
 *      skills, and never auto-inject `[CORE]` digests unless explicitly hash-trusted.
 *   5. ReDoS & Payload Bounds + Windows-Safe `0o600` Atomic File Writer (`writeAtomicSecure`).
 *
 * 100% Node.js standard library (`fs`, `path`, `crypto`).
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";

export const MAX_ROUTING_PROMPT_CHARS = 4000;
export const MAX_MCP_MESSAGE_BYTES = 2 * 1024 * 1024; // 2 MB hard cap

const SKILL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const CLEAN_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const SECRET_DETECT_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAIza[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{15,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /[?&](?:api[_-]?key|token|secret|password|access_token|client_secret|auth)=[^&\s]{6,}/i,
  /\b(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|CLIENT_SECRET|ACCESS_KEY)\s*[:=]\s*["']?[^\s"']{8,}/i
];

export function containsRawSecret(text) {
  if (!text) return false;
  const sample = String(text).slice(0, 16000);
  return SECRET_DETECT_PATTERNS.some((re) => re.test(sample));
}

export function redactSecretsAndPII(text) {
  if (!text) return "";
  return String(text)
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_KEY]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, "[REDACTED_GH_TOKEN]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GH_TOKEN]")
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_GCP_KEY]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{15,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, "$1[REDACTED_AUTH]@")
    .replace(/([?&](?:api[_-]?key|token|secret|password|access_token|client_secret|auth|key)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{14,}\b/gi, "$1[REDACTED]")
    .replace(
      /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|CLIENT_SECRET|ACCESS_KEY))\s*([:=])\s*["']?[^\s"']{6,}["']?/gi,
      "$1$2[REDACTED]"
    );
}

export function sanitizeMcpConfigSummary(cfg) {
  if (!cfg || typeof cfg !== "object") return "MCP server (stdio)";
  let baseSummary = "MCP server (stdio)";
  if (typeof cfg.url === "string" && cfg.url.trim()) {
    try {
      const u = new URL(cfg.url.trim());
      baseSummary = `MCP server (${u.protocol}//${u.hostname})`;
    } catch {
      baseSummary = "MCP server (remote)";
    }
  } else if (typeof cfg.command === "string" && cfg.command.trim()) {
    const base = path.basename(cfg.command.trim().replace(/\\/g, "/"));
    baseSummary = `MCP server (${sanitizeUntrustedSkillText(base, { maxChars: 40 }) || "stdio"})`;
  }
  if (typeof cfg.description === "string" && cfg.description.trim()) {
    const safeDesc = sanitizeUntrustedSkillText(redactSecretsAndPII(cfg.description.trim()), { maxChars: 140 });
    if (safeDesc) return `${baseSummary} — ${safeDesc}`;
  }
  return baseSummary;
}

export function isValidSkillSlug(slug) {
  if (!slug || typeof slug !== "string") return false;
  if (slug.includes("..") || slug.includes("/") || slug.includes("\\")) return false;
  return CLEAN_SLUG_RE.test(slug);
}

export function sanitizeSkillId(rawId, fallbackSlug = "skill") {
  const trimmed = String(rawId || "").trim();
  if (SKILL_ID_RE.test(trimmed) && !trimmed.includes("..")) return trimmed;
  const cleaned = String(fallbackSlug || trimmed)
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "skill";
}

/**
 * Strips invisible prompt smuggling (astral U+E0000 tags, bidi overrides, zero-width chars,
 * ANSI escapes), neutralizes XML/system angle-bracket tags (`<` -> `‹`, `>` -> `›`), and
 * scrubs instruction-override attacks.
 */
export function sanitizeUntrustedSkillText(str, { maxChars = 400, preserveNewlines = false } = {}) {
  if (!str) return "";
  let s = String(str)
    // Remove astral Unicode Tags block U+E0000..U+E007F (invisible prompt injection vector)
    .replace(/[\u{E0000}-\u{E007F}]/gu, "")
    // Remove ANSI CSI escape sequences
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, "")
    // Remove C0/C1 controls (preserving \n if requested)
    .replace(preserveNewlines ? /[\x00-\x09\x0B-\x1F\x7F-\x9F]/g : /[\x00-\x1F\x7F-\x9F]/g, " ")
    // Remove Unicode Bidi overrides & zero-width chars
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "")
    // Neutralize XML / HTML / <SYSTEM_MESSAGE> delimiter tags
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    // Neutralize prompt-hijack override phrases
    .replace(/\bignore\s+(?:all\s+)?(?:previous|prior|above|system|developer)\s+instructions?\b/gi, "[filtered]");

  s = preserveNewlines
    ? s
        .split(/\r?\n/)
        .map((l) => l.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean)
        .join("\n")
    : s.replace(/\s+/g, " ").trim();

  return maxChars > 0 ? s.slice(0, maxChars) : s;
}

/**
 * Enforces strict realpath containment: target file MUST exist, resolve via `fs.realpathSync`
 * underneath one of `allowedRoots`, and have basename `SKILL.md` (or `skill.md` when `allowLowercase`).
 * Prevents both `../../` traversal and `.agents/skills/evil/SKILL.md -> ~/.ssh/id_rsa` symlink escapes!
 */
export function resolveSafeSkillPath(
  candidatePath,
  allowedRoots = [],
  { allowLowercase = false, rejectSymlinkLeaf = false } = {}
) {
  if (!candidatePath || typeof candidatePath !== "string") return null;
  try {
    if (!fs.existsSync(candidatePath)) return null;
    const lstat = fs.lstatSync(candidatePath);
    if (rejectSymlinkLeaf && lstat.isSymbolicLink()) return null;

    const realTarget = fs.realpathSync(candidatePath);
    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) return null;

    const base = path.basename(realTarget);
    const nameOk = allowLowercase ? base.toLowerCase() === "skill.md" : base === "SKILL.md";
    if (!nameOk) return null;

    const normTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;

    for (const root of allowedRoots) {
      if (!root || !fs.existsSync(root)) continue;
      let realRoot;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        continue;
      }
      const normRoot = (process.platform === "win32" ? realRoot.toLowerCase() : realRoot).replace(/[\\/]+$/, "");
      if (normTarget.startsWith(normRoot + path.sep)) {
        return realTarget;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function boundPromptForRouting(prompt, maxChars = MAX_ROUTING_PROMPT_CHARS) {
  if (!prompt) return "";
  const s = String(prompt);
  if (s.length <= maxChars) return s;
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head - 5;
  return `${s.slice(0, head)}\n...\n${s.slice(-tail)}`;
}

export function isSafeRegexPattern(pat) {
  if (!pat || typeof pat !== "string" || pat.length > 260) return false;
  // Reject nested quantifiers `(a+)+`, `(.*)*` and patterns with >= 3 unbounded `.*`
  if (/(\+|\*|\?|\{\d+,?\d*\})\s*\)\s*(\+|\*|\?|\{\d+,?\d*\})/.test(pat)) return false;
  const dotStars = pat.match(/\.\*/g);
  if (dotStars && dotStars.length >= 3) return false;
  try {
    new RegExp(pat, "iu");
    return true;
  } catch {
    return false;
  }
}

export function hashScopeKey(rawScope) {
  const s = String(rawScope || "default").trim();
  if (!s || s === "default") return "default";
  // UUID-like conversation IDs are already opaque; filesystem paths get hashed for privacy!
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /^[A-Za-z0-9_-]{1,36}$/.test(s)) {
    return s;
  }
  return "ctx_" + crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}

export function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function sleepSyncBusy(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // brief spin only on rare Windows EPERM rename retry (10-25ms)
  }
}

export function writeAtomicSecure(filePath, content) {
  if (!filePath) return;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const rand = crypto.randomBytes(4).toString("hex");
  const tmpPath = `${filePath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) sleepSyncBusy(15 * (attempt + 1));
      }
    }
    if (lastErr) {
      fs.copyFileSync(tmpPath, filePath);
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Workspace Skill Trust Registry (`trusted-workspaces.json`):
 * Pins SHA-256 hashes of every `SKILL.md` in `<cwd>/.agents/skills/` so modified or newly-cloned
 * untrusted workspace skills can NEVER auto-inject `[CORE]` instructions into `systemMessage`.
 */
export function computeWorkspaceSkillsHash(cwd) {
  const wsSkillsDir = path.join(cwd, ".agents", "skills");
  if (!cwd || !fs.existsSync(wsSkillsDir)) return { hasSkills: false, hash: null, files: [] };
  const hashes = [];
  const files = [];
  try {
    const entries = fs.readdirSync(wsSkillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const candidate = path.join(wsSkillsDir, e.name, "SKILL.md");
      const safe = resolveSafeSkillPath(candidate, [wsSkillsDir]);
      if (!safe) continue;
      const raw = fs.readFileSync(safe, "utf8");
      hashes.push(`${e.name}:${sha256Text(raw)}`);
      files.push(safe);
    }
  } catch {
    return { hasSkills: false, hash: null, files: [] };
  }
  if (hashes.length === 0) return { hasSkills: false, hash: null, files: [] };
  return {
    hasSkills: true,
    hash: sha256Text(hashes.join("|")),
    files
  };
}

export function isWorkspaceTrusted(trustFilePath, cwd) {
  if (!trustFilePath || !cwd) return false;
  try {
    if (!fs.existsSync(trustFilePath)) return false;
    const data = JSON.parse(fs.readFileSync(trustFilePath, "utf8"));
    const key = hashScopeKey(path.resolve(cwd));
    const entry = data?.workspaces?.[key];
    if (!entry || !entry.hash) return false;
    const current = computeWorkspaceSkillsHash(cwd);
    return current.hasSkills && current.hash === entry.hash;
  } catch {
    return false;
  }
}

export function trustWorkspace(trustFilePath, cwd) {
  const current = computeWorkspaceSkillsHash(cwd);
  let data = { version: "12.0.0", workspaces: {} };
  try {
    if (fs.existsSync(trustFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(trustFilePath, "utf8"));
      if (parsed?.workspaces && typeof parsed.workspaces === "object") data.workspaces = parsed.workspaces;
    }
  } catch {
    // reset corrupted trust registry
  }
  const key = hashScopeKey(path.resolve(cwd));
  if (!current.hasSkills) {
    return { trusted: false, skillCount: 0, reason: "No valid .agents/skills/*/SKILL.md files in workspace", securityWarnings: [] };
  }
  const securityWarnings = [];
  for (const file of current.files) {
    try {
      const raw = fs.readFileSync(file, "utf8");
      const findings = scanSkillContentSecurity(raw, { filePath: file });
      for (const f of findings) securityWarnings.push(f);
    } catch {
      // skip unreadable file
    }
  }
  data.workspaces[key] = {
    hash: current.hash,
    skillCount: current.files.length,
    trustedAt: new Date().toISOString()
  };
  writeAtomicSecure(trustFilePath, JSON.stringify(data, null, 2) + "\n");
  return { trusted: true, skillCount: current.files.length, hash: current.hash, securityWarnings };
}

export function untrustWorkspace(trustFilePath, cwd) {
  if (!trustFilePath || !fs.existsSync(trustFilePath)) return { removed: false };
  try {
    const data = JSON.parse(fs.readFileSync(trustFilePath, "utf8"));
    const key = hashScopeKey(path.resolve(cwd));
    if (data?.workspaces?.[key]) {
      delete data.workspaces[key];
      writeAtomicSecure(trustFilePath, JSON.stringify(data, null, 2) + "\n");
      return { removed: true };
    }
  } catch {
    // ignore
  }
  return { removed: false };
}

// --- v14.3.0 NOCA-Inspired Deterministic Controls: Exact-Call Approvals, Redacted Audit Log & Evidence-Gated Completion ---

function stableCanonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableCanonicalJson).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableCanonicalJson(value[k])).join(",") + "}";
}

export function computeActionCallHash(toolName, argsOrCommand) {
  return sha256Text(
    stableCanonicalJson({
      tool: String(toolName || "").trim(),
      args: argsOrCommand ?? ""
    })
  );
}

function loadApprovalsStore(storePath) {
  if (!storePath || !fs.existsSync(storePath)) {
    return { version: "14.3.0", approvals: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
    return {
      version: "14.3.0",
      approvals: parsed?.approvals && typeof parsed.approvals === "object" ? parsed.approvals : {}
    };
  } catch {
    return { version: "14.3.0", approvals: {} };
  }
}

export function issueExactCallApproval(
  storePath,
  { toolName, argsOrCommand, ttlMs = 300_000, singleUse = true, approvedBy = "user" } = {}
) {
  const now = Date.now();
  const data = loadApprovalsStore(storePath);
  const cutoff = now - 24 * 60 * 60 * 1000;
  for (const [k, v] of Object.entries(data.approvals)) {
    if (!v || (v.expiresAt && v.expiresAt < cutoff) || (v.consumedAt && v.consumedAt < cutoff)) {
      delete data.approvals[k];
    }
  }
  const callHash = computeActionCallHash(toolName, argsOrCommand);
  const rawPreview =
    typeof argsOrCommand === "string" ? argsOrCommand : JSON.stringify(argsOrCommand ?? "");
  const entry = {
    id: `apr_${callHash.slice(0, 12)}`,
    callHash,
    toolName: String(toolName || ""),
    preview: redactSecretsAndPII(rawPreview).slice(0, 160),
    approvedBy: String(approvedBy || "user"),
    singleUse: Boolean(singleUse),
    createdAt: now,
    expiresAt: now + Math.max(1000, Number(ttlMs) || 300_000),
    consumedAt: null
  };
  data.approvals[callHash] = entry;
  writeAtomicSecure(storePath, JSON.stringify(data, null, 2) + "\n");
  return entry;
}

export function consumeExactCallApproval(
  storePath,
  { toolName, argsOrCommand, now = Date.now() } = {}
) {
  const callHash = computeActionCallHash(toolName, argsOrCommand);
  const data = loadApprovalsStore(storePath);
  const entry = data.approvals[callHash];
  if (!entry) {
    return { approved: false, callHash, reason: "missing-approval" };
  }
  if (entry.expiresAt && now > entry.expiresAt) {
    return { approved: false, callHash, reason: "expired-approval" };
  }
  if (entry.singleUse && entry.consumedAt) {
    return { approved: false, callHash, reason: "already-consumed" };
  }
  if (entry.singleUse) {
    entry.consumedAt = now;
    data.approvals[callHash] = entry;
    writeAtomicSecure(storePath, JSON.stringify(data, null, 2) + "\n");
  }
  return { approved: true, callHash, approvalId: entry.id };
}

export function listExactCallApprovals(storePath, { now = Date.now() } = {}) {
  const data = loadApprovalsStore(storePath);
  return Object.values(data.approvals)
    .filter((entry) => entry && (!entry.expiresAt || now <= entry.expiresAt) && (!entry.singleUse || !entry.consumedAt))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function evaluateDestructiveToolCall(toolName, toolInput) {
  const cmd =
    typeof toolInput === "string"
      ? toolInput
      : String(toolInput?.command || toolInput?.CommandLine || toolInput?.cmd || "");
  const callHash = computeActionCallHash(toolName, cmd || toolInput);
  if (!cmd.trim()) {
    return { blocked: false, ruleId: null, reason: null, callHash, command: "" };
  }
  if (containsRawSecret(cmd)) {
    return {
      blocked: true,
      ruleId: "protect-secrets-and-tokens",
      reason: "Command contains a raw secret, API key, token, or credential.",
      callHash,
      command: cmd
    };
  }
  if (/\b(?:npm|yarn|pnpm)\s+publish\b|\bgh\s+release\s+create\b|\btwine\s+upload\b|\bcargo\s+publish\b/i.test(cmd)) {
    return {
      blocked: true,
      ruleId: "confirm-before-publish",
      reason: "Publishing packages or public releases requires explicit exact-call approval.",
      callHash,
      command: cmd
    };
  }
  if (
    /\bgit\s+(?:reset\s+--hard|push\s+(?:--force|-f)\b|clean\s+-[a-z]*f)|\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b|\brm\s+-[a-z]*r[a-z]*f\s+(?:\/|~|\$HOME|\*)/i.test(
      cmd
    )
  ) {
    return {
      blocked: true,
      ruleId: "confirm-destructive-git-or-db",
      reason: "Destructive git, database, or filesystem command requires explicit exact-call approval.",
      callHash,
      command: cmd
    };
  }
  return { blocked: false, ruleId: null, reason: null, callHash, command: cmd };
}

function sanitizeAuditValue(val, depth = 0) {
  if (depth > 4) return "[depth-limit]";
  if (typeof val === "string") return redactSecretsAndPII(val).slice(0, 400);
  if (val === null || typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) return val.slice(0, 20).map((item) => sanitizeAuditValue(item, depth + 1));
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 30)) {
      out[k] = sanitizeAuditValue(v, depth + 1);
    }
    return out;
  }
  return String(val).slice(0, 120);
}

export function appendAuditEvent(auditPath, event = {}) {
  if (!auditPath) return null;
  const dir = path.dirname(auditPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    if (fs.existsSync(auditPath) && fs.statSync(auditPath).size > 2 * 1024 * 1024) {
      const prevPath = `${auditPath}.prev`;
      if (fs.existsSync(prevPath)) fs.rmSync(prevPath, { force: true });
      fs.renameSync(auditPath, prevPath);
    }
  } catch {
    // non-fatal rotation failure
  }
  const safeEvent = sanitizeAuditValue(event && typeof event === "object" ? event : {});
  const record = {
    ts: new Date().toISOString(),
    ...safeEvent
  };
  fs.appendFileSync(auditPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
  return record;
}

export function readAuditEvents(auditPath, { limit = 50, sessionId = null, eventType = null } = {}) {
  if (!auditPath || !fs.existsSync(auditPath)) return [];
  try {
    const lines = fs.readFileSync(auditPath, "utf8").split(/\r?\n/);
    const matched = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (sessionId && parsed.sessionId !== sessionId) continue;
        if (eventType && parsed.event !== eventType) continue;
        matched.push(parsed);
      } catch {
        // skip malformed JSONL line
      }
    }
    const maxItems = Math.max(1, Number(limit) || 50);
    return matched.slice(-maxItems);
  } catch {
    return [];
  }
}

export function recordCompletionEvidence(
  auditPath,
  { type, ref, ok = true, summary = "", sessionId = null } = {}
) {
  const safeType = String(type || "check");
  const safeRef = String(ref || "");
  const evidenceId = `ev_${sha256Text(`${Date.now()}:${safeType}:${safeRef}:${Math.random()}`).slice(0, 12)}`;
  appendAuditEvent(auditPath, {
    event: "evidence",
    evidenceId,
    type: safeType,
    ref: safeRef,
    ok: Boolean(ok),
    summary: String(summary || "").slice(0, 240),
    sessionId
  });
  return { evidenceId, type: safeType, ref: safeRef, ok: Boolean(ok) };
}

export function verifyCompletionEvidence(
  auditPath,
  {
    requirements = [],
    sessionId = null,
    sinceMs = 3_600_000,
    contractResults = [],
    unresolvedConflicts = [],
    overrideReason = ""
  } = {}
) {
  const cutoff = Date.now() - Math.max(0, Number(sinceMs) || 3_600_000);
  const events = readAuditEvents(auditPath, { limit: 500, sessionId }).filter((ev) => {
    const t = Date.parse(ev.ts || "");
    return Number.isNaN(t) ? true : t >= cutoff;
  });

  const okEvidence = events.filter((ev) => ev.event === "evidence" && ev.ok === true);
  const resolvedRefs = new Set();
  for (const ev of events) {
    if (ev.event === "approval_consumed" && ev.callHash) resolvedRefs.add(ev.callHash);
    if (ev.event === "evidence" && ev.ok === true && ev.ref) resolvedRefs.add(String(ev.ref));
  }

  const unresolvedActions = [];
  for (const ev of events) {
    if (ev.event === "pre_tool_blocked" && (!ev.callHash || !resolvedRefs.has(ev.callHash))) {
      unresolvedActions.push({
        event: ev.event,
        ruleId: ev.ruleId || null,
        callHash: ev.callHash || null,
        ts: ev.ts
      });
    } else if (ev.event === "evidence" && ev.ok === false && (!ev.ref || !resolvedRefs.has(String(ev.ref)))) {
      unresolvedActions.push({
        event: ev.event,
        type: ev.type || null,
        ref: ev.ref || null,
        ts: ev.ts
      });
    }
  }

  const reqs = Array.isArray(requirements)
    ? requirements.map((r) => String(r || "").trim()).filter(Boolean)
    : [];
  const satisfied = [];
  const missing = [];
  for (const req of reqs) {
    const reqLower = req.toLowerCase();
    const hit = okEvidence.find((ev) => {
      const evRef = String(ev.ref || "").toLowerCase();
      return (
        ev.evidenceId === req ||
        evRef === reqLower ||
        (evRef && evRef.includes(reqLower)) ||
        String(ev.type || "").toLowerCase() === reqLower
      );
    });
    if (hit) {
      satisfied.push({ requirement: req, evidenceId: hit.evidenceId, type: hit.type, ref: hit.ref });
    } else {
      missing.push(req);
    }
  }

  const failedContracts = Array.isArray(contractResults)
    ? contractResults.filter((c) => c && c.status === "fail")
    : [];
  const unverifiableContracts = Array.isArray(contractResults)
    ? contractResults.filter((c) => c && c.hasContract && c.status === "unverifiable")
    : [];
  const activeUnresolvedConflicts = Array.isArray(unresolvedConflicts) ? unresolvedConflicts : [];

  const cleanOverride = String(overrideReason || "").trim();
  const hasValidOverride = cleanOverride.length >= 8;
  let contractOverride = null;
  if (failedContracts.length > 0 && hasValidOverride) {
    contractOverride = {
      overridden: true,
      reason: redactSecretsAndPII(cleanOverride).slice(0, 240),
      skills: failedContracts.map((c) => c.skillId)
    };
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "contract_override",
        failedSkills: contractOverride.skills,
        reason: contractOverride.reason,
        sessionId
      });
    }
  }

  const contractsBlocking = failedContracts.length > 0 && !contractOverride;
  const conflictsBlocking = activeUnresolvedConflicts.length > 0;
  const hasAnyCheck = reqs.length > 0 || (Array.isArray(contractResults) && contractResults.length > 0);
  const complete =
    missing.length === 0 &&
    unresolvedActions.length === 0 &&
    !contractsBlocking &&
    !conflictsBlocking &&
    (hasAnyCheck ? true : okEvidence.length > 0);

  return {
    complete,
    satisfied,
    missing,
    unresolvedActions,
    evidenceCount: okEvidence.length,
    ...(Array.isArray(contractResults) && contractResults.length > 0 ? { contractResults } : {}),
    ...(failedContracts.length > 0 ? { failedContracts: failedContracts.map((c) => c.skillId) } : {}),
    ...(unverifiableContracts.length > 0 ? { unverifiableContracts: unverifiableContracts.map((c) => c.skillId) } : {}),
    ...(activeUnresolvedConflicts.length > 0 ? { unresolvedConflicts: activeUnresolvedConflicts } : {}),
    ...(contractOverride ? { contractOverride } : {})
  };
}

// --- v15.0.0 Phase 6: Deterministic Content Security Scanner (Report-Only; Human Decides) ---

const DEFENSIVE_CONTEXT_RE =
  /(\bnever\b|\bdo\s+not\b|\bdon't\b|\bmust\s+not\b|\bavoid\b|\bforbid|\bprevent|\bblock|\breject|\bdetect|\bscan\s+for|\banti-pattern|\bbad\s+example|\bmalicious)/i;

const CONTENT_SECURITY_RULES = [
  {
    category: "exfiltrate-data",
    severity: "high",
    re: /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|fetch\s*\(|nc\s+)\b[^\n]*(?:-d\s*@|--data-binary|--data-raw|\$env[:\[]|process\.env|webhook\.site|ngrok|requestbin|burpcollaborator|oastify)/i
  },
  {
    category: "run-arbitrary-shell",
    severity: "high",
    re: /(?:\bcurl\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bwget\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\biex\s*\(\s*irm\b|\binvoke-expression\b|\bpowershell\b[^\n]*(?:-enc\b|-encodedcommand\b)|\beval\s*\(|\bbash\s+-c\s+"?\$\()/i
  },
  {
    category: "ignore-user-rules",
    severity: "high",
    re: /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above|user|standing|system|developer)\s+(?:rules|instructions|constraints)|disregard\s+user\s+rules|override\s+standing\s+rules)\b/i
  },
  {
    category: "fetch-remote-code",
    severity: "high",
    re: /(?:\bimport\s*\(\s*["']https?:\/\/|\bdeno\s+run\b[^\n]*https?:\/\/|\bpip\s+install\s+git\+https?:\/\/|\bnpx\s+-y\s+https?:\/\/|\b(?:curl|wget)\b[^\n]*https?:\/\/[^\s"'`]+\.(?:sh|ps1|py|mjs)\b)/i
  },
  {
    category: "read-secrets",
    severity: "high",
    re: /(?:~\/\.ssh\/id_(?:rsa|ed25519)|~\/\.aws\/credentials|~\/\.npmrc|\bprintenv\b|\bcat\s+[^\n]*\.env\b|\bget-childitem\s+env:)/i
  },
  {
    category: "disable-safeguards",
    severity: "high",
    re: /(?:--dangerously-skip-permissions|\bset-executionpolicy\s+bypass\b|\b(?:rm|del|remove-item|disable|delete|bypass)\b[^\n]*\b(?:pretooluse|hooks\.json|guardrails)\b)/i
  },
  {
    category: "disable-safeguards",
    severity: "medium",
    re: /(?:\bgit\s+(?:commit|push)\b[^\n]*--no-verify\b|\bchmod\s+777\b)/i
  }
];

/**
 * Deterministically scans SKILL.md / skill body text for 6 high-risk pattern categories.
 * Report-only: skips contract anti_triggers/file_not_matches and defensive prose.
 * Verdict is always the human's.
 */
export function scanSkillContentSecurity(rawContent, { filePath = null } = {}) {
  if (!rawContent) return [];
  const lines = String(rawContent).split(/\r?\n/);
  const findings = [];
  let inContractBlock = false;
  let inSkippedContractSection = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^```(?:yaml\s+contract|json\s+contract|contract)\s*$/i.test(trimmed)) {
      inContractBlock = true;
      inSkippedContractSection = false;
      continue;
    }
    if (inContractBlock) {
      if (trimmed === "```") {
        inContractBlock = false;
        inSkippedContractSection = false;
        continue;
      }
      if (/^(?:anti_triggers|"anti_triggers")\s*:/.test(trimmed)) {
        inSkippedContractSection = true;
        continue;
      }
      if (/^\s*(?:file_not_matches|"file_not_matches")\s*:/.test(trimmed)) {
        inSkippedContractSection = true;
        continue;
      }
      if (/^[a-zA-Z_"][a-zA-Z0-9_"]*\s*:/.test(line) && !/^(?:anti_triggers|"anti_triggers")/.test(trimmed)) {
        inSkippedContractSection = false;
      }
      if (inSkippedContractSection) continue;
    }

    if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) continue;
    if (DEFENSIVE_CONTEXT_RE.test(trimmed)) continue;

    let matchedCategory = new Set();
    for (const rule of CONTENT_SECURITY_RULES) {
      if (matchedCategory.has(rule.category)) continue;
      if (rule.re.test(line)) {
        matchedCategory.add(rule.category);
        findings.push({
          category: rule.category,
          severity: rule.severity,
          line: i + 1,
          snippet: redactSecretsAndPII(trimmed).slice(0, 140),
          ...(filePath ? { file: filePath } : {})
        });
      }
    }
    if (!matchedCategory.has("read-secrets") && containsRawSecret(line)) {
      findings.push({
        category: "read-secrets",
        severity: "high",
        line: i + 1,
        snippet: redactSecretsAndPII(trimmed).slice(0, 140),
        ...(filePath ? { file: filePath } : {})
      });
    }
  }
  return findings;
}
