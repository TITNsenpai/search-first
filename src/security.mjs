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
    return { trusted: false, skillCount: 0, reason: "No valid .agents/skills/*/SKILL.md files in workspace" };
  }
  data.workspaces[key] = {
    hash: current.hash,
    skillCount: current.files.length,
    trustedAt: new Date().toISOString()
  };
  writeAtomicSecure(trustFilePath, JSON.stringify(data, null, 2) + "\n");
  return { trusted: true, skillCount: current.files.length, hash: current.hash };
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
