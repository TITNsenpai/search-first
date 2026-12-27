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
import { workspaceDigest } from "./integrity.mjs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "child_process";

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
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bwhsec_[A-Za-z0-9]{16,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{14,}\b/i,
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
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "[REDACTED_STRIPE_KEY]")
    .replace(/\bwhsec_[A-Za-z0-9]{16,}\b/g, "[REDACTED_WEBHOOK_SECRET]")
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, "[REDACTED_NPM_TOKEN]")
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

export function canonicalWorkspacePath(rawCwd) {
  if (!rawCwd) return "";
  const resolved = path.resolve(String(rawCwd));
  try {
    const real = fs.realpathSync(resolved);
    return process.platform === "win32" ? real.replace(/^\\\\\?\\/, "") : real;
  } catch {
    return resolved;
  }
}

export function isWorkspaceTrusted(trustFilePath, cwd) {
  if (!trustFilePath || !cwd) return false;
  try {
    if (!fs.existsSync(trustFilePath)) return false;
    const data = JSON.parse(fs.readFileSync(trustFilePath, "utf8"));
    const canonicalKey = hashScopeKey(canonicalWorkspacePath(cwd));
    const rawKey = hashScopeKey(path.resolve(cwd));
    const entry = data?.workspaces?.[canonicalKey] || data?.workspaces?.[rawKey];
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
  const key = hashScopeKey(canonicalWorkspacePath(cwd));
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
    let removed = false;
    for (const key of new Set([hashScopeKey(canonicalWorkspacePath(cwd)), hashScopeKey(path.resolve(cwd))])) {
      if (data?.workspaces?.[key]) {
        delete data.workspaces[key];
        removed = true;
      }
    }
    if (removed) {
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

function canonicalAuditJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalAuditJson).join(",") + "]";
  const keys = Object.keys(value).filter((k) => k !== "_sig").sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalAuditJson(value[k])).join(",") + "}";
}

function getAuditKeyFilePath(auditPath) {
  return path.join(path.dirname(path.resolve(auditPath)), "audit.key");
}

function isValidAuditHmacKey(key) {
  return typeof key === "string" && /^[0-9a-f]{64}$/.test(key);
}

function backfillLegacyAuditSignatures(auditPath, freshKey) {
  try {
    if (!auditPath || !fs.existsSync(auditPath) || !isValidAuditHmacKey(freshKey)) return;
    const raw = fs.readFileSync(auditPath, "utf8");
    if (!raw.trim()) return;
    const lines = raw.split(/\r?\n/);
    const parsedRecords = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return; // Do not rewrite malformed logs
      }
      if (!parsed || typeof parsed !== "object" || Object.prototype.hasOwnProperty.call(parsed, "_sig")) {
        // If any record already has `_sig`, `audit.key` was previously present and deleted — NEVER re-sign!
        return;
      }
      parsedRecords.push(parsed);
    }
    if (parsedRecords.length === 0) return;
    const sealedLines = parsedRecords.map((rec) => {
      const copy = { ...rec };
      copy._sig = computeAuditRecordHmac(copy, freshKey);
      return JSON.stringify(copy);
    });
    writeAtomicSecure(auditPath, sealedLines.join("\n") + "\n");
  } catch {
    // non-fatal migration skip
  }
}

export function getOrCreateAuditKey(auditPath, { create = false } = {}) {
  if (!auditPath) return null;
  const keyFile = getAuditKeyFilePath(auditPath);
  if (fs.existsSync(keyFile)) {
    try {
      const existing = fs.readFileSync(keyFile, "utf8").trim();
      return isValidAuditHmacKey(existing) ? existing : "corrupt";
    } catch {
      return "corrupt";
    }
  }
  if (!create) return null;
  const dir = path.dirname(keyFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const freshKey = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(keyFile, freshKey + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    backfillLegacyAuditSignatures(auditPath, freshKey);
    return freshKey;
  } catch (err) {
    if (err && err.code === "EEXIST") {
      try {
        const winner = fs.readFileSync(keyFile, "utf8").trim();
        return isValidAuditHmacKey(winner) ? winner : "corrupt";
      } catch {
        return "corrupt";
      }
    }
    return null;
  }
}

export function computeAuditRecordHmac(record, key) {
  return crypto.createHmac("sha256", key).update(canonicalAuditJson(record)).digest("hex");
}

function checkAuditRecordSeal(record, key) {
  if (key === "corrupt") return "tampered";
  const hasSigProp = Boolean(record && typeof record === "object" && Object.prototype.hasOwnProperty.call(record, "_sig"));
  if (!key) {
    return hasSigProp ? "tampered" : "no-key";
  }
  if (!hasSigProp || typeof record._sig !== "string" || !/^[0-9a-f]{64}$/.test(record._sig)) return "unsealed";
  const expected = computeAuditRecordHmac(record, key);
  return crypto.timingSafeEqual(Buffer.from(record._sig, "hex"), Buffer.from(expected, "hex"))
    ? "valid"
    : "tampered";
}

export function verifyAuditLogIntegrity(auditPath) {
  if (!auditPath || !fs.existsSync(auditPath)) {
    return { ok: true, status: "empty", sealed: false, validCount: 0, unsealedCount: 0, tamperedCount: 0, malformedCount: 0 };
  }
  const key = getOrCreateAuditKey(auditPath, { create: false });
  const hasValidKey = isValidAuditHmacKey(key);
  let validCount = 0;
  let unsealedCount = 0;
  let tamperedCount = 0;
  let malformedCount = 0;
  const lines = fs.readFileSync(auditPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      malformedCount++;
      continue;
    }
    const verdict = checkAuditRecordSeal(parsed, key);
    if (verdict === "valid" || verdict === "no-key") validCount++;
    else if (verdict === "unsealed") unsealedCount++;
    else tamperedCount++;
  }
  const ok = key !== "corrupt" && tamperedCount === 0 && malformedCount === 0 && (hasValidKey ? unsealedCount === 0 : true);
  const status = !ok
    ? key === "corrupt" || tamperedCount > 0 || malformedCount > 0
      ? "tampered"
      : "unsealed"
    : hasValidKey
      ? "sealed"
      : "legacy-unsigned";
  return { ok, status, sealed: hasValidKey, validCount, unsealedCount, tamperedCount, malformedCount };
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
  const key = getOrCreateAuditKey(auditPath, { create: true });
  if (isValidAuditHmacKey(key)) {
    record._sig = computeAuditRecordHmac(record, key);
  }
  fs.appendFileSync(auditPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
  return record;
}

export function readAuditEvents(auditPath, { limit = 50, sessionId = null, eventType = null } = {}) {
  if (!auditPath || !fs.existsSync(auditPath)) return [];
  try {
    const key = getOrCreateAuditKey(auditPath, { create: false });
    const lines = fs.readFileSync(auditPath, "utf8").split(/\r?\n/);
    const matched = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (sessionId && parsed.sessionId !== sessionId) continue;
        if (eventType && parsed.event !== eventType) continue;
        const verdict = checkAuditRecordSeal(parsed, key);
        if (verdict === "tampered") Object.defineProperty(parsed, "_tampered", { value: true, enumerable: false });
        else if (verdict === "unsealed") Object.defineProperty(parsed, "_unsealed", { value: true, enumerable: false });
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

const HOST_HOOK_SOURCES = new Set(["claude-code-hook", "antigravity-hook"]);

function normalizeResolvedCwdKey(rawCwd) {
  if (!rawCwd) return null;
  const clean = redactSecretsAndPII(canonicalWorkspacePath(rawCwd).replace(/\\/g, "/")).replace(/\/+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

function normalizeRawResolvedCwdKey(rawCwd) {
  if (!rawCwd) return null;
  const clean = redactSecretsAndPII(path.resolve(String(rawCwd)).replace(/\\/g, "/")).replace(/\/+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

function normalizeStoredPathKey(rawPath) {
  if (!rawPath) return null;
  const clean = redactSecretsAndPII(String(rawPath).replace(/\\/g, "/")).replace(/\/+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

function matchesWorkspaceKeySet(storedPath, rootKeys, canonicalRootKey) {
  if (!storedPath) return false;
  const raw = String(storedPath);
  const direct = normalizeStoredPathKey(raw);
  if (direct && rootKeys.has(direct)) return true;
  if (!canonicalRootKey || !path.isAbsolute(raw) || raw.includes("[REDACTED")) return false;
  return normalizeResolvedCwdKey(raw) === canonicalRootKey;
}

// Use one time window and workspace for skill discovery, contracts and receipts.
export function readVerificationEvents(auditPath, { sessionId = null, sinceMs = 3_600_000, cwd = null } = {}) {
  const cutoff = Date.now() - Math.max(0, Number(sinceMs) || 3_600_000);
  const canonicalRootKey = normalizeResolvedCwdKey(cwd);
  const rootKeys = new Set([canonicalRootKey, normalizeRawResolvedCwdKey(cwd)].filter(Boolean));
  const scoped = readAuditEvents(auditPath, { limit: 1000, sessionId }).filter((ev) => {
    if (!(Date.parse(ev.ts) >= cutoff)) return false;
    return rootKeys.size === 0 || !ev.cwd || matchesWorkspaceKeySet(ev.cwd, rootKeys, canonicalRootKey);
  });
  let events = scoped;
  if (!sessionId) {
    // For unscoped Tier A checks (MCP/CLI without host UUID), auto-scope to the latest
    // host-hook session in this workspace while still excluding named CLI sessions and older tabs.
    let latestHookSessionId = null;
    for (let i = scoped.length - 1; i >= 0; i--) {
      const ev = scoped[i];
      if (HOST_HOOK_SOURCES.has(ev.source) && ev.sessionId) {
        latestHookSessionId = ev.sessionId;
        break;
      }
    }
    events = scoped.filter((ev) => {
      if (!ev.sessionId) return true;
      if (rootKeys.size > 0 && matchesWorkspaceKeySet(ev.sessionId, rootKeys, canonicalRootKey)) return true;
      return Boolean(
        HOST_HOOK_SOURCES.has(ev.source) &&
        latestHookSessionId &&
        ev.sessionId === latestHookSessionId
      );
    });
  }
  if (cwd && events.some((e) => e.snapshot)) {
    const current = workspaceDigest(cwd, path.dirname(auditPath));
    for (const ev of events) {
      if (ev.snapshot && ev.snapshot !== current) ev.stale = true;
    }
  }
  return events;
}

const SKILL_READ_SOURCES = new Set(["skill-loader", "claude-code-hook", "antigravity-hook"]);

function firstSkillReads(events) {
  const reads = new Map();
  events.forEach((ev, index) => {
    if (!ev?._tampered && !ev?._unsealed && ev.event === "evidence" && ev.type === "skill_read" && ev.ok === true &&
        ev.ref && SKILL_READ_SOURCES.has(ev.source) && !reads.has(ev.ref)) reads.set(ev.ref, index);
  });
  return reads;
}

export function observedSkillIds(events) {
  return [...firstSkillReads(events).keys()];
}

export function recordCompletionEvidence(
  auditPath,
  { type, ref, ok = true, summary = "", sessionId = null, source = "manual", cwd = null, contractHash = null } = {}
) {
  const safeType = String(type || "check");
  const safeRef = String(ref || "");
  const evidenceId = `ev_${sha256Text(`${Date.now()}:${safeType}:${safeRef}:${Math.random()}`).slice(0, 12)}`;
  appendAuditEvent(auditPath, {
    event: "evidence",
    evidenceId,
    source,
    ...(cwd ? { cwd: canonicalWorkspacePath(cwd).replace(/\\/g, "/") } : {}),
    ...(contractHash ? { contractHash } : {}),
    ...(ok && cwd && source === "contract-engine" && type === "command_exec"
      ? { snapshot: workspaceDigest(cwd, path.dirname(auditPath)) || "unknown" } : {}),
    type: safeType,
    ref: safeRef,
    ok: Boolean(ok),
    summary: String(summary || "").slice(0, 240),
    sessionId
  });
  return { evidenceId, type: safeType, ref: safeRef, ok: Boolean(ok) };
}

const TEST_RUNNER_CMD_RE =
  /(?:^|[;&|]\s*|\bnpx\s+)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[a-z0-9_-]+)?|deno\s+test|node\s+(?:--[a-z-]+(?:=\S+)?\s+)*--test|vitest|jest|mocha|pytest|python3?\s+-m\s+(?:pytest|unittest)|go\s+test|cargo\s+test|flutter\s+test|dart\s+test|mvn\s+test|\.?\/?gradlew?\s+test|dotnet\s+test|rspec|phpunit|ctest)\b/i;

const FILE_MUTATION_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "create_file",
  "apply_patch"
]);
const COMMAND_EXEC_TOOLS = new Set(["Bash", "run_command", "execute_command", "shell", "cli_run"]);
const WRITE_CREATE_TOOLS = new Set(["Write", "write_file", "write_to_file", "create_file"]);

function detectGitChangedFiles(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  try {
    const out = execFileSync("git", ["status", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"]
    });
    const files = [];
    for (const rawLine of String(out || "").split(/\r?\n/)) {
      if (rawLine.length < 4) continue;
      let rel = rawLine.slice(3).trim();
      const arrowIdx = rel.lastIndexOf(" -> ");
      if (arrowIdx >= 0) rel = rel.slice(arrowIdx + 4).trim();
      if (rel.startsWith('"') && rel.endsWith('"') && rel.length >= 2) {
        rel = rel.slice(1, -1);
      }
      const clean = redactSecretsAndPII(rel.replace(/\\/g, "/"));
      if (clean && !files.includes(clean)) files.push(clean);
    }
    return files;
  } catch {
    return [];
  }
}

function normalizeCommandText(cmd) {
  return String(cmd || "").trim().replace(/\s+/g, " ");
}

function toDisplayFilePath(filePath, cwd) {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const safeRaw = redactSecretsAndPII(raw);
  if (!cwd) return safeRaw.replace(/\\/g, "/");
  try {
    const absRoot = canonicalWorkspacePath(cwd);
    const rawTarget = path.resolve(cwd, raw);
    const absTarget = fs.existsSync(rawTarget)
      ? canonicalWorkspacePath(rawTarget)
      : fs.existsSync(path.dirname(rawTarget))
        ? path.join(canonicalWorkspacePath(path.dirname(rawTarget)), path.basename(rawTarget))
        : rawTarget;
    const normTarget = process.platform === "win32" ? absTarget.toLowerCase() : absTarget;
    const normRoot = (process.platform === "win32" ? absRoot.toLowerCase() : absRoot).replace(/[\\/]+$/, "");
    if (normTarget === normRoot || normTarget.startsWith(normRoot + path.sep)) {
      return redactSecretsAndPII(path.relative(absRoot, absTarget).replace(/\\/g, "/"));
    }
  } catch {
    // fall back to normalized raw path
  }
  return safeRaw.replace(/\\/g, "/");
}

export function isTestRunnerCommand(command) {
  return TEST_RUNNER_CMD_RE.test(normalizeCommandText(command));
}

/**
 * Records a host-agnostic tool command or file-change observation into `audit-events.jsonl`
 * (supports Claude Code PostToolUse, Antigravity PostToolUse, and universal `search-first run`).
 * Secrets in command, output, and file path are redacted BEFORE persisting to disk.
 * Missing exit codes stay `null` (never coerced to `0`).
 */
export function recordToolObservation(
  auditPath,
  {
    toolName = "",
    command = "",
    exitCode = null,
    isError = false,
    output = "",
    filePath = "",
    cwd = "",
    sessionId = null,
    source = "tool-log"
  } = {}
) {
  if (!auditPath) return null;
  const tName = String(toolName || "").trim();
  const safeCwd = cwd ? redactSecretsAndPII(canonicalWorkspacePath(cwd).replace(/\\/g, "/")).slice(0, 240) : "";
  const safeSource = String(source || "tool-log").slice(0, 48);

  if (COMMAND_EXEC_TOOLS.has(tName) || (command && !FILE_MUTATION_TOOLS.has(tName))) {
    const rawCmd = String(command || "");
    if (!rawCmd.trim()) return null;
    const rawOut = String(output || "");
    const secretsRedacted = containsRawSecret(rawCmd) || containsRawSecret(rawOut);
    const safeCmd = redactSecretsAndPII(normalizeCommandText(rawCmd)).slice(0, 320);
    const safeOut = redactSecretsAndPII(rawOut).slice(0, 320);
    const cleanExit = typeof exitCode === "number" && Number.isFinite(exitCode) ? exitCode : null;
    const errFlag = Boolean(isError);
    const ok = cleanExit === 0 && !errFlag ? true : (cleanExit !== null && cleanExit !== 0) || errFlag ? false : null;
    return appendAuditEvent(auditPath, {
      event: "tool_command",
      source: safeSource,
      toolName: tName || "Bash",
      command: safeCmd,
      exitCode: cleanExit,
      isError: errFlag,
      ok,
      isTestCommand: isTestRunnerCommand(rawCmd),
      ...(ok !== null && cwd && (source === "cli-runner" || isTestRunnerCommand(rawCmd))
        ? { snapshot: workspaceDigest(cwd, path.dirname(auditPath)) || "unknown" } : {}),
      outputSnippet: safeOut,
      secretsRedacted,
      cwd: safeCwd,
      sessionId
    });
  }

  if (FILE_MUTATION_TOOLS.has(tName) && filePath) {
    const rawPath = String(filePath);
    const rawOut = String(output || "");
    const secretsRedacted = containsRawSecret(rawPath) || containsRawSecret(rawOut);
    return appendAuditEvent(auditPath, {
      event: "tool_file_change",
      source: safeSource,
      toolName: tName,
      filePath: toDisplayFilePath(rawPath, cwd).slice(0, 260),
      operation: WRITE_CREATE_TOOLS.has(tName) ? "write" : "edit",
      isError: Boolean(isError),
      secretsRedacted,
      cwd: safeCwd,
      sessionId
    });
  }

  return null;
}

/**
 * Deterministically verifies RED -> mutation -> GREEN reproduction proof from tool logs:
 *   1. Failing command observation (RED, excluding 126/127 command-not-found)
 *   2. Workspace digest change or file-mutation observation after RED
 *   3. Subsequent non-stale passing run (GREEN) of the exact command
 */
export function evaluateRedGreenProof(events, command, { afterIndex = -1, outputPattern = null } = {}) {
  const normTarget = normalizeCommandText(command);
  if (!normTarget) return { status: "unverified", reason: "Empty command for RED->GREEN check" };
  if (outputPattern && !isSafeRegexPattern(String(outputPattern))) {
    return { status: "fail", reason: `Unsafe regex pattern in RED->GREEN check for ${redactSecretsAndPII(normTarget)}` };
  }
  const rawEvents = Array.isArray(events) ? events : [];
  const cmdRuns = [];
  const fileMutations = [];
  rawEvents.forEach((ev, idx) => {
    if (!ev || ev._tampered || ev._unsealed) return;
    if (idx <= afterIndex) return;
    if (ev?.event === "tool_file_change" && !ev.isError) {
      fileMutations.push(idx);
    } else if (ev?.event === "tool_command" && normalizeCommandText(ev.command || "") === normTarget) {
      const cleanExit = typeof ev.exitCode === "number" && Number.isFinite(ev.exitCode) ? ev.exitCode : null;
      const errFlag = Boolean(ev.isError);
      const ok = cleanExit === 0 && !errFlag ? true : (cleanExit !== null && cleanExit !== 0) || errFlag ? false : null;
      cmdRuns.push({ ev, idx, ok, exitCode: cleanExit });
    }
  });
  if (cmdRuns.length === 0) {
    return { status: "unverified", reason: `No observed run for ${redactSecretsAndPII(normTarget)}` };
  }
  const latest = cmdRuns[cmdRuns.length - 1];
  if (latest.ok === false) {
    return { status: "fail", reason: `Latest run failed (exit=${latest.exitCode ?? "err"}) for ${redactSecretsAndPII(normTarget)}` };
  }
  if (latest.ok !== true) {
    return { status: "unverified", reason: `Missing exit code for ${redactSecretsAndPII(normTarget)}` };
  }
  if (latest.ev.stale) {
    return { status: "unverified", reason: `Workspace changed after passing (GREEN) run; rerun ${redactSecretsAndPII(normTarget)}` };
  }
  if (outputPattern && !new RegExp(outputPattern, "im").test(String(latest.ev.outputSnippet || ""))) {
    return { status: "fail", reason: `Passing (GREEN) output did not match /${outputPattern}/ for ${redactSecretsAndPII(normTarget)}` };
  }
  const reds = cmdRuns.filter((r) => r.idx < latest.idx && r.ok === false && r.exitCode !== 126 && r.exitCode !== 127);
  if (reds.length === 0) {
    return {
      status: "unverified",
      reason: `No prior failing reproduction (RED) observed before passing run for ${redactSecretsAndPII(normTarget)}`
    };
  }
  const provenRed = reds.find((r) => {
    const hasHookEditBetween = fileMutations.some((mIdx) => mIdx > r.idx && mIdx < latest.idx);
    const hasSnapshotDelta =
      Boolean(r.ev.snapshot && latest.ev.snapshot) &&
      r.ev.snapshot !== "unknown" &&
      latest.ev.snapshot !== "unknown" &&
      r.ev.snapshot !== latest.ev.snapshot;
    return hasHookEditBetween || hasSnapshotDelta;
  });
  if (!provenRed) {
    return {
      status: "unverified",
      reason: `No workspace or file mutation observed between failing (RED) and passing (GREEN) runs for ${redactSecretsAndPII(normTarget)}`
    };
  }
  return {
    status: "pass",
    redExitCode: provenRed.exitCode,
    greenExitCode: 0,
    reason: `Verified RED (exit=${provenRed.exitCode ?? "err"}) -> mutation -> GREEN (exit=0) for ${redactSecretsAndPII(normTarget)}`
  };
}

/**
 * Builds a host-agnostic Evidence Receipt strictly from recorded hook/CLI tool logs (`audit-events.jsonl`),
 * never from agent prose claims. Missing data always resolves to `"unverified"`, never `"pass"`.
 */
export function buildEvidenceReceipt(
  auditPath,
  {
    sessionId = null,
    sinceMs = 3_600_000,
    cwd = null,
    contractResults = [],
    requirements = [],
    requiredSkills = [],
    unresolvedConflicts = [],
    overrideReason = "",
    expectedChecks = [],
    requiredRedGreen = [],
    detectGitFiles = false,
    preloadedEvents = null,
    unresolvedActions = null,
    missingRequirements = null
  } = {}
) {
  const auditExists = Boolean(auditPath && fs.existsSync(auditPath));
  const rawEvents = Array.isArray(preloadedEvents)
    ? preloadedEvents
    : readVerificationEvents(auditPath, { sessionId, sinceMs, cwd });
  const tamperedEvents = rawEvents.filter((ev) => ev?._tampered);
  const unsealedEvents = rawEvents.filter((ev) => ev?._unsealed);
  const events = rawEvents.filter((ev) => !ev?._tampered && !ev?._unsealed);
  const reads = firstSkillReads(events);
  const skillsRead = [...reads.keys()];
  const missingSkills = [...new Set(requiredSkills)].filter((id) => !reads.has(id)).map(redactSecretsAndPII);
  const loadedAt = requiredSkills.reduce((idx, id) => Math.max(idx, reads.get(id) ?? -1), -1);

  const commands = [];
  const latestCmdByNorm = new Map();
  const fileMap = new Map();
  const failedFileChanges = [];
  const sourceSet = new Set([...reads.values()].map((idx) => events[idx].source));
  let secretsRedactedCount = 0;
  let lastPassingTestIdx = -1;

  events.forEach((ev, idx) => {
    if (ev?.secretsRedacted === true) secretsRedactedCount++;
    if (ev?.event === "tool_command") {
      if (ev.source) sourceSet.add(String(ev.source));
      const cmdText = String(ev.command || "");
      const norm = normalizeCommandText(cmdText);
      const cleanExit = typeof ev.exitCode === "number" && Number.isFinite(ev.exitCode) ? ev.exitCode : null;
      const errFlag = Boolean(ev.isError);
      const ok = cleanExit === 0 && !errFlag ? true : (cleanExit !== null && cleanExit !== 0) || errFlag ? false : null;
      const isTestCommand = Boolean(ev.isTestCommand || isTestRunnerCommand(cmdText));
      const entry = {
        command: redactSecretsAndPII(cmdText),
        exitCode: cleanExit,
        isError: errFlag,
        ok,
        isTestCommand,
        ...(ev.stale ? { stale: true } : {}),
        outputSnippet: redactSecretsAndPII(String(ev.outputSnippet || "")).slice(0, 320),
        secretsRedacted: Boolean(ev.secretsRedacted),
        ts: ev.ts || null,
        idx
      };
      commands.push(entry);
      if (norm) latestCmdByNorm.set(norm, entry);
      if (isTestCommand && ok === true) lastPassingTestIdx = idx;
    } else if (ev?.event === "tool_file_change") {
      if (ev.source) sourceSet.add(String(ev.source));
      const rel = toDisplayFilePath(ev.filePath || "", cwd || ev.cwd || "");
      const fEntry = {
        path: rel,
        tool: String(ev.toolName || "Edit"),
        operation: String(ev.operation || "edit"),
        isError: Boolean(ev.isError),
        ts: ev.ts || null,
        idx
      };
      if (rel) fileMap.set(rel, fEntry);
      if (fEntry.isError) failedFileChanges.push(fEntry);
    }
  });

  if (detectGitFiles && fileMap.size === 0 && cwd) {
    const gitFiles = detectGitChangedFiles(cwd);
    for (const rel of gitFiles) {
      fileMap.set(rel, {
        path: rel,
        tool: "git-status",
        operation: "modified",
        isError: false,
        ts: null,
        idx: -1
      });
    }
    if (gitFiles.length > 0) sourceSet.add("git-status");
  }

  const failedCommands = [...latestCmdByNorm.values()]
    .filter((c) => c.ok === false)
    .map(({ idx, ...rest }) => rest);
  const missingExitCodeCommands = [...latestCmdByNorm.values()]
    .filter((c) => c.exitCode === null && !c.isError)
    .map(({ idx, ...rest }) => rest);
  const testsRun = commands.filter((c) => c.isTestCommand).map(({ idx, ...rest }) => rest);
  const cleanCommands = commands.map(({ idx, ...rest }) => rest);
  const filesChanged = [...fileMap.values()].map(({ idx, ...rest }) => rest);
  const filesChangedAfterLastTest =
    lastPassingTestIdx >= 0
      ? [...fileMap.values()].filter((f) => !f.isError && f.idx > lastPassingTestIdx).map((f) => f.path)
      : [];

  const contractSummaries = Array.isArray(contractResults)
    ? contractResults.filter(Boolean).map((c) => ({
        skillId: c.skillId,
        status: c.status,
        summary: c.summary || "",
        pendingVerifyItems: Array.isArray(c.pendingVerifyItems) ? c.pendingVerifyItems : []
      }))
    : [];

  const cleanOverride = String(overrideReason || "").trim();
  const hasValidOverride = cleanOverride.length >= 8;
  const failedContracts = contractSummaries.filter((c) => c.status === "fail");
  const failedContractsUnoverridden = hasValidOverride ? [] : failedContracts;
  const unverifiableContracts = contractSummaries.filter((c) => c.status === "unverifiable");
  const activeUnresolvedConflicts = Array.isArray(unresolvedConflicts) ? unresolvedConflicts : [];
  const activeUnresolvedActions = Array.isArray(unresolvedActions) ? unresolvedActions : [];

  const missingReqs = Array.isArray(missingRequirements) ? [...missingRequirements] : [];
  if (!Array.isArray(missingRequirements) && Array.isArray(requirements) && requirements.length > 0) {
    const okEvidence = events.filter((ev) => ev.event === "evidence" && ev.ok === true);
    for (const rawReq of requirements) {
      const req = String(rawReq || "").trim();
      if (!req) continue;
      const reqLower = req.toLowerCase();
      const hitEv = okEvidence.some((ev) => {
        const evRef = String(ev.ref || "").toLowerCase();
        return ev.evidenceId === req || evRef === reqLower || (evRef && evRef.includes(reqLower)) || String(ev.type || "").toLowerCase() === reqLower;
      });
      const hitCmd = latestCmdByNorm.get(normalizeCommandText(req))?.ok === true;
      if (!hitEv && !hitCmd) missingReqs.push(req);
    }
  }
  const notTested = [];
  if (tamperedEvents.length > 0) {
    notTested.push(`Tampered audit log entry detected (${tamperedEvents.length} HMAC mismatch)`);
  }
  if (unsealedEvents.length > 0) {
    notTested.push(`Unsealed audit log entry ignored (${unsealedEvents.length} unsigned event)`);
  }
  const staleChecks = [...latestCmdByNorm.values()].filter(c => c.ok === true && c.stale && (c.isTestCommand || expectedChecks.map(normalizeCommandText).includes(normalizeCommandText(c.command))));
  for (const c of staleChecks) notTested.push("Workspace changed or snapshot unavailable. Rerun " + c.command);
  const missingCommands = [];
  for (const command of new Set(expectedChecks.map(normalizeCommandText).filter(Boolean))) {
    const last = latestCmdByNorm.get(command);
    if (!last?.ok || last.stale || last.idx <= loadedAt) {
      const safe = redactSecretsAndPII(command);
      missingCommands.push(safe);
      notTested.push(`No successful run${loadedAt >= 0 ? " after loading required skills" : ""} for ${safe}`);
    }
  }
  const redGreenProofs = [];
  const missingRedGreen = [];
  for (const command of new Set(requiredRedGreen.map(normalizeCommandText).filter(Boolean))) {
    const rg = evaluateRedGreenProof(events, command, { afterIndex: loadedAt });
    const safe = redactSecretsAndPII(command);
    redGreenProofs.push({ command: safe, ...rg });
    if (rg.status !== "pass") {
      missingRedGreen.push(safe);
      notTested.push(rg.reason);
    }
  }
  for (const id of missingSkills) notTested.push("No observed skill read for " + id);
  if ((!auditExists && filesChanged.length === 0) || (cleanCommands.length === 0 && filesChanged.length === 0 && contractSummaries.length === 0)) {
    notTested.push("No hook/tool observations found in audit log");
  }
  if (filesChanged.length > 0 && testsRun.length === 0) {
    notTested.push(`No test command observed after modifying file(s): ${filesChanged.map((f) => f.path).join(", ")}`);
  }
  if (filesChangedAfterLastTest.length > 0) {
    notTested.push(`File(s) modified after last passing test run: ${filesChangedAfterLastTest.join(", ")}`);
  }
  for (const mc of missingExitCodeCommands) {
    notTested.push(`Command exit code missing in hook payload: ${mc.command}`);
  }
  for (const c of contractSummaries) {
    if (c.status === "unverifiable" && c.pendingVerifyItems.length === 0) {
      notTested.push(`Contract ${c.skillId} (unverifiable)`);
    }
    for (const p of c.pendingVerifyItems) {
      notTested.push(`Contract ${c.skillId} check ${p.id} (${p.status})`);
    }
  }
  for (const req of missingReqs) {
    notTested.push(`Missing required evidence: ${req}`);
  }

  const hasPassingCommand = [...latestCmdByNorm.values()].some((c) => c.ok === true);
  const hasPassingContract = contractSummaries.some((c) => c.status === "pass");

  let status = "pass";
  if (
    tamperedEvents.length > 0 ||
    failedCommands.length > 0 ||
    failedFileChanges.length > 0 ||
    failedContractsUnoverridden.length > 0 ||
    activeUnresolvedActions.length > 0 ||
    activeUnresolvedConflicts.length > 0
  ) {
    status = "fail";
  } else if (
    !auditExists ||
    unsealedEvents.length > 0 ||
    (cleanCommands.length === 0 && filesChanged.length === 0 && contractSummaries.length === 0) ||
    (filesChanged.length > 0 && testsRun.length === 0) ||
    filesChangedAfterLastTest.length > 0 ||
    missingExitCodeCommands.length > 0 ||
    unverifiableContracts.length > 0 ||
    missingSkills.length > 0 ||
    missingCommands.length > 0 ||
    missingRedGreen.length > 0 ||
    staleChecks.length > 0 ||
    missingReqs.length > 0 ||
    (filesChanged.length === 0 && !hasPassingCommand && !hasPassingContract)
  ) {
    status = "unverified";
  }

  const summary =
    `status=${status} | commands=${cleanCommands.length} (failed=${failedCommands.length}, tests=${testsRun.length}) | ` +
    `files=${filesChanged.length} | contracts=${contractSummaries.length} | notTested=${notTested.length}` +
    (secretsRedactedCount > 0 ? ` | secretsRedacted=${secretsRedactedCount}` : "");

  return {
    version: "1.0.0",
    source: "tool-logs",
    sources: [...sourceSet],
    status,
    verified: status === "pass",
    sessionId,
    generatedAt: new Date().toISOString(),
    commands: cleanCommands,
    skillsRead,
    missingSkills,
    missingCommands,
    ...(redGreenProofs.length > 0 ? { redGreenProofs, missingRedGreen } : {}),
    failedCommands,
    testsRun,
    filesChanged,
    contracts: contractSummaries,
    notTested,
    secretsRedactedCount,
    summary
  };
}

export function formatEvidenceReceiptMarkdown(receipt) {
  if (!receipt || typeof receipt !== "object") {
    return "## Evidence Receipt\n- **Status:** `unverified` (no receipt data)\n";
  }
  const srcDetail =
    Array.isArray(receipt.sources) && receipt.sources.length > 0
      ? `${receipt.source || "tool-logs"}: ${receipt.sources.join(", ")}`
      : receipt.source || "tool-logs";
  const lines = [
    "## Evidence Receipt",
    `- **Status:** \`${receipt.status}\` (source: \`${srcDetail}\`)`,
    `- **Summary:** ${redactSecretsAndPII(String(receipt.summary || ""))}`
  ];
  if (receipt.skillsRead?.length) {
    lines.push("", "### Skills read", ...receipt.skillsRead.map((id) => "- " + redactSecretsAndPII(id)));
  }
  if (receipt.commands?.length) {
    lines.push("", "### Commands");
    for (const c of receipt.commands) {
      const exitLabel = c.exitCode === null || c.exitCode === undefined ? "missing" : String(c.exitCode);
      lines.push(`- \`${redactSecretsAndPII(c.command)}\` — exit \`${exitLabel}\`${c.isTestCommand ? " (test)" : ""}`);
    }
  }
  if (receipt.filesChanged?.length) {
    lines.push("", "### Files Changed");
    for (const f of receipt.filesChanged) {
      lines.push(`- \`${redactSecretsAndPII(f.path)}\` (${f.operation}, ${f.tool})`);
    }
  }
  if (receipt.contracts?.length) {
    lines.push("", "### Contracts");
    for (const c of receipt.contracts) {
      lines.push(`- \`${c.skillId}\`: \`${c.status}\`${c.summary ? ` — ${redactSecretsAndPII(c.summary)}` : ""}`);
    }
  }
  lines.push("", "### Not Tested");
  if (receipt.notTested?.length) {
    for (const n of receipt.notTested) {
      lines.push(`- ${redactSecretsAndPII(n)}`);
    }
  } else {
    lines.push("- None");
  }
  if (receipt.secretsRedactedCount > 0) {
    lines.push("", `> Redacted secrets in ${receipt.secretsRedactedCount} logged event(s).`);
  }
  return lines.join("\n") + "\n";
}

export function verifyCompletionEvidence(
  auditPath,
  {
    requirements = [],
    requiredSkills = [],
    sessionId = null,
    sinceMs = 3_600_000,
    cwd = null,
    contractResults = [],
    unresolvedConflicts = [],
    overrideReason = "",
    includeReceipt = false,
    requireReceipt = includeReceipt,
    detectGitFiles = false,
    expectedChecks = [],
    requiredRedGreen = []
  } = {}
) {
  const rawEvents = readVerificationEvents(auditPath, { sessionId, sinceMs, cwd });
  const tamperedEvents = rawEvents.filter((ev) => ev?._tampered);
  const events = rawEvents.filter((ev) => !ev?._tampered && !ev?._unsealed);

  const okEvidence = events.filter((ev) => ev.event === "evidence" && ev.ok === true);
  const resolvedRefs = new Set();
  for (const ev of events) {
    if (ev.event === "approval_consumed" && ev.callHash) resolvedRefs.add(ev.callHash);
    if (ev.event === "evidence" && ev.ok === true && ev.ref) resolvedRefs.add(String(ev.ref));
  }

  const latestToolCmds = new Map();
  let hasToolObservations = false;
  for (const ev of events) {
    if (ev.event === "tool_command") {
      hasToolObservations = true;
      const norm = normalizeCommandText(ev.command || "");
      if (norm) latestToolCmds.set(norm, ev);
    } else if (ev.event === "tool_file_change") {
      hasToolObservations = true;
    }
  }

  const unresolvedActions = [];
  for (const tev of tamperedEvents) {
    unresolvedActions.push({
      event: "audit_tampered",
      ts: tev.ts || null
    });
  }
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
  for (const ev of latestToolCmds.values()) {
    const cleanExit = typeof ev.exitCode === "number" && Number.isFinite(ev.exitCode) ? ev.exitCode : null;
    if ((cleanExit !== null && cleanExit !== 0) || ev.isError === true || ev.ok === false) {
      unresolvedActions.push({
        event: "tool_command_failed",
        command: redactSecretsAndPII(String(ev.command || "")),
        exitCode: cleanExit,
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
    } else if (latestToolCmds.get(normalizeCommandText(req))?.ok === true && !latestToolCmds.get(normalizeCommandText(req)).stale) {
      satisfied.push({ requirement: req, type: "tool_command", ref: req });
    } else {
      missing.push(req);
    }
  }

  const failedContracts = Array.isArray(contractResults)
    ? contractResults.filter((c) => c && c.status === "fail")
    : [];
  const unverifiableContracts = Array.isArray(contractResults)
    ? contractResults.filter((c) => c && c.status === "unverifiable")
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
  const checksPassed =
    missing.length === 0 &&
    unresolvedActions.length === 0 &&
    !contractsBlocking &&
    !conflictsBlocking &&
    unverifiableContracts.length === 0;

  const useReceipt =
    requireReceipt ||
    hasToolObservations ||
    tamperedEvents.length > 0 ||
    rawEvents.some((ev) => ev?._unsealed) ||
    detectGitFiles ||
    requiredSkills.length > 0 ||
    expectedChecks.length > 0 ||
    requiredRedGreen.length > 0;
  const receipt =
    includeReceipt || useReceipt
      ? buildEvidenceReceipt(auditPath, {
          sessionId,
          sinceMs,
          cwd,
          contractResults,
          requirements,
          requiredSkills,
          unresolvedConflicts: activeUnresolvedConflicts,
          overrideReason,
          expectedChecks,
          requiredRedGreen,
          detectGitFiles,
          preloadedEvents: rawEvents,
          unresolvedActions,
          missingRequirements: missing
        })
      : null;

  // A successful runner observation is evidence even without a manual record.
  // Keep legacy manual checks available outside the tool-logged receipt flow.
  const complete = checksPassed && (useReceipt ? receipt.verified : hasAnyCheck || okEvidence.some((ev) => ev.type !== "skill_read"));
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
    ...(contractOverride ? { contractOverride } : {}),
    ...(receipt ? { receipt } : {})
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
