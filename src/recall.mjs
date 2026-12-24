/**
 * Section-Aware Token-Miser Auto-Recall Extractor & Macro Path Decoder (v10.0.0).
 *
 * Improvements over v9.0:
 *   1. Decodes privacy-safe macro paths (`~/$g/<id>` -> `~/.gemini/config/skills/<id>/SKILL.md`)
 *      transparently for both filesystem resolution and readable capsule display.
 *   2. Section-Aware Smart Extraction: skips trigger/meta sections (`Overview`, `When to Use`,
 *      `When to Create`, `Background`, `Prerequisites`, `Related`) and boilerplate preambles
 *      (`REQUIRED BACKGROUND`) so `[CORE]` packs 100% pure execution rules in <= 220 chars (~45 tokens)!
 */

import fs from "fs";
import path from "path";
import os from "os";
import { isValidSkillSlug, resolveSafeSkillPath, sanitizeUntrustedSkillText } from "./security.mjs";

const MACRO_DECODE = [
  ["~/$g/", "~/.gemini/config/skills/", true],
  ["~/$v/", "~/.gemini/config/skill-vault/", true],
  ["~/$p/", "~/.gemini/config/plugins/", true],
  ["~/$c/", "~/.claude/skills/", true],
  ["~/$a/", "~/.agents/skills/", true],
  ["~/$u/", "~/.cursor/skills/", true],
  ["~/$m/", "~/.gemini/antigravity/mcp/", false]
];

const ACTIONABLE_BULLET_RE =
  /^(?:[-*•]\s+|\d+\.\s+)|(\b(MUST|ALWAYS|NEVER|CRITICAL|IMPORTANT|PREFER|AVOID|DO NOT)\b)/i;

const STRONG_DIRECTIVE_RE =
  /\b(MUST|ALWAYS|NEVER|CRITICAL|IMPORTANT|PREFER|AVOID|DO NOT|use|run|write|verify|check|test|keep|start|read|ask|ensure|prefer|avoid)\b/i;

const META_HEADING_RE =
  /^(overview|when to (use|create|invoke|apply)|what is\b|why (use|this)|background|prerequisites?|related|see also|license|author|credits|installation|quick cli)/i;

const META_BOILERPLATE_RE =
  /^\*{0,2}(required background|official guidance|skills are not|skills are:|create when|don't create for|personal skills live)/i;

export function decodeCompactPath(p) {
  if (!p) return "";
  for (const [macro, full, isSkillRoot] of MACRO_DECODE) {
    if (p.startsWith(macro)) {
      let rest = p.slice(macro.length);
      if (isSkillRoot && !rest.endsWith(".md") && !rest.endsWith(".json")) {
        rest += "/SKILL.md";
      }
      return full + rest;
    }
  }
  return p;
}

export function expandHomePath(p, homeDir = os.homedir()) {
  if (!p) return "";
  const decoded = decodeCompactPath(p);
  if (decoded === "~") return homeDir;
  if (decoded.startsWith("~/") || decoded.startsWith("~\\")) {
    return path.join(homeDir, decoded.slice(2));
  }
  return decoded;
}

export function getAllowedSkillRoots(homeDir = os.homedir(), cwd = process.cwd(), extraRoots = []) {
  const roots = [
    path.join(homeDir, ".gemini", "config", "skills"),
    path.join(homeDir, ".gemini", "config", "skill-vault"),
    path.join(homeDir, ".gemini", "config", "plugins"),
    path.join(homeDir, ".claude", "skills"),
    path.join(homeDir, ".claude", "skill-vault"),
    path.join(homeDir, ".cursor", "skills"),
    path.join(homeDir, ".cursor", "skill-vault"),
    path.join(homeDir, ".agents", "skills"),
    path.join(homeDir, ".agents", "skill-vault"),
    path.join(homeDir, ".codeium", "windsurf", "skills"),
    path.join(homeDir, ".gemini", "skills"),
    path.join(homeDir, ".noca-agent", "skills"),
    ...extraRoots
  ];
  if (process.env.NOCA_SKILLS_DIR && process.env.NOCA_SKILLS_DIR.trim()) {
    roots.push(path.resolve(process.env.NOCA_SKILLS_DIR.trim()));
  }
  if (cwd) roots.push(path.join(cwd, ".agents", "skills"));
  return roots;
}

export function resolveSkillFile(
  skillId,
  { docPath = null, homeDir = os.homedir(), cwd = process.cwd(), extraRoots = [] } = {}
) {
  const allowedRoots = getAllowedSkillRoots(homeDir, cwd, extraRoots);
  const wsSkillsRoot = cwd ? path.join(cwd, ".agents", "skills") : null;
  const candidates = [];

  if (docPath) {
    if (docPath.startsWith(".agents/skills/") && cwd) {
      candidates.push({ file: path.join(cwd, docPath), roots: [wsSkillsRoot] });
    } else {
      candidates.push({ file: expandHomePath(docPath, homeDir), roots: allowedRoots });
    }
  }

  if (skillId) {
    const isWsScoped = String(skillId).startsWith("workspace:");
    const cleanId = String(skillId).replace(/^[a-z0-9_-]+:/i, "");
    // Block path traversal (`../../.env`, slashes, drive letters) strictly!
    if (isValidSkillSlug(cleanId)) {
      if (!isWsScoped) {
        const basePrefix = cleanId.split("-")[0];
        candidates.push(
          { file: path.join(homeDir, ".gemini", "config", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".gemini", "config", "skill-vault", cleanId, "SKILL.md"), roots: allowedRoots },
          // Seamless fallback into consolidated `*-suite/references/<cleanId>/SKILL.md` after `search-first merge`!
          {
            file: path.join(homeDir, ".gemini", "config", "skills", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          {
            file: path.join(homeDir, ".gemini", "config", "skill-vault", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          { file: path.join(homeDir, ".claude", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".claude", "skill-vault", cleanId, "SKILL.md"), roots: allowedRoots },
          {
            file: path.join(homeDir, ".claude", "skills", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          {
            file: path.join(homeDir, ".claude", "skill-vault", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          { file: path.join(homeDir, ".cursor", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".cursor", "skill-vault", cleanId, "SKILL.md"), roots: allowedRoots },
          {
            file: path.join(homeDir, ".cursor", "skills", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          { file: path.join(homeDir, ".agents", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".agents", "skill-vault", cleanId, "SKILL.md"), roots: allowedRoots },
          {
            file: path.join(homeDir, ".agents", "skills", `${basePrefix}-suite`, "references", cleanId, "SKILL.md"),
            roots: allowedRoots
          },
          { file: path.join(homeDir, ".codeium", "windsurf", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".gemini", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".noca-agent", "skills", cleanId, "SKILL.md"), roots: allowedRoots }
        );
        if (process.env.NOCA_SKILLS_DIR && process.env.NOCA_SKILLS_DIR.trim()) {
          candidates.push({
            file: path.join(path.resolve(process.env.NOCA_SKILLS_DIR.trim()), cleanId, "SKILL.md"),
            roots: allowedRoots
          });
        }
      }
      if (wsSkillsRoot) {
        candidates.push({ file: path.join(wsSkillsRoot, cleanId, "SKILL.md"), roots: [wsSkillsRoot] });
      }
    }
  }

  for (const item of candidates) {
    const safe = resolveSafeSkillPath(item.file, item.roots);
    if (safe) return safe;
  }
  return null;
}

export function extractSkillCore(skillFilePath, { maxChars = 220, compact = false } = {}) {
  if (!skillFilePath || !fs.existsSync(skillFilePath)) return "";
  let raw = "";
  try {
    raw = fs.readFileSync(skillFilePath, "utf8");
  } catch {
    return "";
  }

  const body = raw
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!body) return "";

  const lines = body.split(/\r?\n/);
  const execBullets = [];
  const metaBullets = [];
  const execProse = [];
  const metaProse = [];

  let inCodeBlock = false;
  let inMetaSection = false;
  let execLen = 0;
  let metaLen = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || !trimmed) continue;

    // Track current Markdown section heading (and never emit bare headings)
    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)/);
    if (headingMatch) {
      const hText = headingMatch[1].replace(/[*_`]/g, "").trim();
      // H1 title stays neutral; H2+ classifies meta vs execution section
      if (!trimmed.startsWith("# ")) {
        inMetaSection = META_HEADING_RE.test(hText);
      }
      continue;
    }

    // Skip Markdown table dividers & meta boilerplate lines
    if (/^\|[\s:-]+\|/.test(trimmed) || /^\|.*\|$/.test(trimmed)) continue;
    let clean = sanitizeUntrustedSkillText(trimmed, { maxChars: 0 });
    if (compact) {
      clean = clean.replace(/\*\*([^*]+)\*\*/g, "$1");
    }
    if (clean.length < 18 || META_BOILERPLATE_RE.test(clean)) continue;
    // Skip 2-3 word orphan list fragments (e.g. "- Everything else") that lack a verb/directive
    if (clean.length < 32 && !STRONG_DIRECTIVE_RE.test(clean)) continue;

    if (ACTIONABLE_BULLET_RE.test(clean)) {
      if (!inMetaSection) {
        if (execLen + clean.length + 1 <= maxChars) {
          execBullets.push(clean);
          execLen += clean.length + 1;
        }
      } else if (metaLen + clean.length + 1 <= maxChars) {
        metaBullets.push(clean);
        metaLen += clean.length + 1;
      }
    } else if (!inMetaSection && execProse.length < 2) {
      execProse.push(clean);
    } else if (inMetaSection && metaProse.length < 2) {
      metaProse.push(clean);
    }
  }

  if (execBullets.length > 0) return execBullets.join("\n");
  if (execProse.length > 0) return execProse.join("\n").slice(0, maxChars);
  if (metaBullets.length > 0) return metaBullets.join("\n");
  return metaProse.join("\n").slice(0, maxChars);
}

const VERIFICATION_HEADING_RE =
  /^(?:verification|verify|verifying|acceptance\s+criteria|validation|checklist|definition\s+of\s+done)\b/i;

export function extractSkillVerification(skillFilePath, { maxChars = 2500 } = {}) {
  if (!skillFilePath || !fs.existsSync(skillFilePath)) return "";
  let raw = "";
  try {
    raw = fs.readFileSync(skillFilePath, "utf8");
  } catch {
    return "";
  }
  const body = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = body.split(/\r?\n/);
  const captured = [];
  let inSection = false;
  let sectionLevel = 0;
  let inCodeBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      if (inSection) captured.push(line);
      continue;
    }
    if (!inCodeBlock) {
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)/);
      if (hMatch) {
        const level = hMatch[1].length;
        const hText = hMatch[2].replace(/[*_`]/g, "").trim();
        if (inSection && level <= sectionLevel) {
          inSection = false;
        }
        if (!inSection && VERIFICATION_HEADING_RE.test(hText)) {
          inSection = true;
          sectionLevel = level;
          captured.push(line);
          continue;
        }
      }
    }
    if (inSection) captured.push(line);
  }
  const text = captured.join("\n").trim();
  if (!text) return "";
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

export function readSkillPage(skillFilePath, { offset = 0, maxChars = 6000 } = {}) {
  if (!skillFilePath || !fs.existsSync(skillFilePath)) {
    return { text: "", totalChars: 0, offset: 0, nextOffset: 0, hasMore: false };
  }
  const raw = fs.readFileSync(skillFilePath, "utf8");
  const safeOffset = Math.max(0, Math.min(raw.length, Number(offset) || 0));
  const safeLimit = Math.min(32000, Math.max(200, Number(maxChars) || 6000));
  const slice = raw.slice(safeOffset, safeOffset + safeLimit);
  const nextOffset = safeOffset + slice.length;
  return {
    text: slice,
    totalChars: raw.length,
    offset: safeOffset,
    nextOffset,
    hasMore: nextOffset < raw.length
  };
}
