/**
 * Ultra-Compact Macro-Compressed Inverted-Index Builder & Deduplicator (v13.3.0).
 *
 * Major v13.3 upgrades:
 *   1. UTF-8 BOM-safe YAML frontmatter parser + indented multi-line plain YAML descriptions + tags/categories extraction.
 *   2. Vault-Slimmed Description Recovery: reads `vault-manifest.json` `originalFrontmatters`
 *      across agent vault roots ONLY for `textForIndex` / `tokens` / `concepts`, keeping
 *      `doc.description` compact <= 92 chars.
 *   3. Richer Bounded Body & Full-File Heading Extraction: scans up to 2400 non-code, non-comment
 *      chars of `SKILL.md` plus all H1-H3 headings across the full non-code document (up to 16
 *      surface keywords, 14 with recovered description) without stem-emission crowding.
 *   4. Clean `idTokens` & plugin category/folder tokens: excludes generic ecosystem words (`plugin`,
 *      `mcp`, `skill`, `skills`, `server`) from single-word ID matching while keeping full hyphenated
 *      IDs searchable and indexing surface + algorithmic stem postings.
 *
 * Zero external dependencies.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { normalizeText, tokenize, tokenizeStructured } from "./normalize.mjs";
import { computeConceptProfile, computeLatinSimHash } from "./semantic.mjs";
import {
  sanitizeSkillId,
  sanitizeUntrustedSkillText,
  sanitizeMcpConfigSummary,
  resolveSafeSkillPath,
  sha256Text,
  writeAtomicSecure
} from "./security.mjs";
import { parseSkillContract } from "./contracts.mjs";
import { SEARCH_FIRST_VERSION } from "./capsule.mjs";
import { discoverDynamicSkillDirs } from "./recall.mjs";

const SCAN_CACHE_SCHEMA = `sf-scan-cache-v1:${SEARCH_FIRST_VERSION}`;

export const GENERIC_ID_TOKENS = new Set(["plugin", "mcp", "skill", "skills", "server"]);

const BODY_EXTRACTION_STOP = new Set([
  "skill", "skills", "plugin", "plugins", "mcp", "server", "servers",
  "when", "use", "used", "using", "activate", "activates", "question", "questions",
  "ask", "asks", "prerequisite", "prerequisites", "overview", "core", "rule", "rules",
  "step", "steps", "always", "never", "must", "prefer", "avoid", "note", "notes",
  "important", "section", "read", "follow", "instruction", "instructions", "output",
  "file", "files", "directory", "workspace", "root", "ensure", "installed", "path",
  "user", "users", "notification", "notify", "check", "terms", "license", "licenses",
  "required", "background", "general", "workflow", "guide", "guidelines", "detail", "details"
]);

export const PATH_MACROS = [
  ["~/.gemini/config/skills/", "~/$g/"],
  ["~/.gemini/config/skill-vault/", "~/$v/"],
  ["~/.gemini/config/plugins/", "~/$p/"],
  ["~/.claude/skills/", "~/$c/"],
  ["~/.agents/skills/", "~/$a/"],
  ["~/.cursor/skills/", "~/$u/"],
  ["~/.gemini/antigravity/mcp/", "~/$m/"]
];

export function encodeHomePath(filePath, homeDir = os.homedir()) {
  if (!filePath) return "";
  const normFile = filePath.replace(/\\/g, "/");
  const normHome = homeDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normHome && normFile.toLowerCase().startsWith(normHome.toLowerCase() + "/")) {
    return "~" + normFile.slice(normHome.length);
  }
  return normFile;
}

export function encodeCompactPath(filePath, homeDir = os.homedir(), { isSkill = false } = {}) {
  let encoded = encodeHomePath(filePath, homeDir);
  if (!encoded) return "";
  let matchedSkillMacro = false;
  for (const [prefix, macro] of PATH_MACROS) {
    if (encoded.startsWith(prefix)) {
      encoded = macro + encoded.slice(prefix.length);
      if (macro !== "~/$m/") matchedSkillMacro = true;
      break;
    }
  }
  if (isSkill && matchedSkillMacro && encoded.endsWith("/SKILL.md")) {
    encoded = encoded.slice(0, -9);
  }
  return encoded;
}

export function compactSummary(desc, maxChars = 92) {
  if (!desc) return "";
  const oneLine = String(desc).replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxChars) return oneLine;
  const firstDot = oneLine.indexOf(". ");
  if (firstDot >= 40 && firstDot <= maxChars) {
    return oneLine.slice(0, firstDot + 1);
  }
  return oneLine.slice(0, maxChars - 1).replace(/\s+\S*$/, "") + "…";
}

function fingerprintDesc(baseName, description) {
  const normDesc = normalizeText(description).slice(0, 140);
  if (normDesc.length < 30) return "";
  return `${normalizeText(baseName)}::${normDesc}`;
}

export function parseFrontmatter(content) {
  const match = String(content || "").match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { name: "", description: "", tags: [] };
  const block = match[1];
  const nameMatch = block.match(/^name:\s*["']?([^"'\r\n]+)["']?/m);
  let desc = "";
  const descLine = block.match(/^description:\s*(.*)$/m);
  if (descLine) {
    const val = descLine[1].trim();
    const isFoldedOrLiteral = val === ">" || val === ">-" || val === "|" || val === "|-";
    const isQuoted =
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2);
    if (isFoldedOrLiteral || val === "") {
      const start = descLine.index + descLine[0].length;
      const rest = block.slice(start).split(/\r?\n/);
      const collected = [];
      for (const line of rest) {
        if (!line.trim()) continue;
        if (/^\s+/.test(line)) collected.push(line.trim());
        else break;
      }
      desc = collected.join(" ");
    } else if (!isQuoted) {
      const start = descLine.index + descLine[0].length;
      const rest = block.slice(start).split(/\r?\n/);
      const collected = [val];
      for (const line of rest) {
        if (!line.trim()) continue;
        if (/^\s+/.test(line)) collected.push(line.trim());
        else break;
      }
      desc = collected.join(" ");
    } else {
      desc = val.replace(/^["']|["']$/g, "").replace(/\\"/g, '"');
    }
  }

  const tags = [];
  const seenTags = new Set();
  const pushTag = (rawTag) => {
    const cleaned = String(rawTag || "").trim().replace(/^["']|["']$/g, "").trim();
    if (!cleaned || seenTags.has(cleaned.toLowerCase())) return;
    seenTags.add(cleaned.toLowerCase());
    tags.push(cleaned);
  };
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const tm = lines[i].match(/^([ \t]*)(?:tags|categories|category):\s*(.*)$/i);
    if (!tm) continue;
    const baseIndent = tm[1].length;
    const inlineVal = tm[2].trim();
    if (inlineVal) {
      const unwrapped =
        inlineVal.startsWith("[") && inlineVal.endsWith("]")
          ? inlineVal.slice(1, -1)
          : inlineVal;
      for (const part of unwrapped.split(",")) {
        pushTag(part);
      }
    } else {
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (!nextLine.trim()) {
          i++;
          continue;
        }
        const itemMatch = nextLine.match(/^([ \t]+)-\s+(.+)$/);
        if (itemMatch && itemMatch[1].length >= baseIndent) {
          pushTag(itemMatch[2]);
          i++;
        } else {
          break;
        }
      }
    }
  }

  const skillKindMatch = block.match(/^kind:\s*["']?(planning|execution)["']?\s*$/im);
  const skillKind = skillKindMatch ? skillKindMatch[1].toLowerCase() : "";

  const profiles = [];
  const seenProfiles = new Set();
  const pushProfile = (rawProf) => {
    const cleaned = String(rawProf || "").trim().replace(/^["']|["']$/g, "").trim().toLowerCase();
    if (!cleaned || seenProfiles.has(cleaned)) return;
    seenProfiles.add(cleaned);
    profiles.push(cleaned);
  };
  for (let i = 0; i < lines.length; i++) {
    const pm = lines[i].match(/^([ \t]*)profiles:\s*(.*)$/i);
    if (!pm) continue;
    const baseIndent = pm[1].length;
    const inlineVal = pm[2].trim();
    if (inlineVal) {
      const unwrapped =
        inlineVal.startsWith("[") && inlineVal.endsWith("]")
          ? inlineVal.slice(1, -1)
          : inlineVal;
      for (const part of unwrapped.split(",")) pushProfile(part);
    } else {
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (!nextLine.trim()) {
          i++;
          continue;
        }
        const itemMatch = nextLine.match(/^([ \t]+)-\s+(.+)$/);
        if (itemMatch && itemMatch[1].length >= baseIndent) {
          pushProfile(itemMatch[2]);
          i++;
        } else {
          break;
        }
      }
    }
  }

  return {
    name: nameMatch ? nameMatch[1].trim() : "",
    description: desc.trim(),
    tags,
    skillKind,
    profiles
  };
}

/**
 * Extracts clean ID tokens for matching, excluding generic ecosystem suffixes
 * (`plugin`, `mcp`, `skill`, `skills`, `server`) while preserving the full
 * hyphenated ID (e.g. `context7-mcp`, `mcp-builder`, `skill-creator`) for explicit lookups.
 */
export function extractCleanIdTokens(id) {
  const clean = String(id || "").replace(/^(plugin|mcp):/, "").toLowerCase();
  const rawParts = clean.split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
  const filtered = [];
  const seen = new Set();
  if (clean.includes("-") && rawParts.some((p) => GENERIC_ID_TOKENS.has(p))) {
    seen.add(clean);
    filtered.push(clean);
  }
  for (const p of rawParts) {
    if (GENERIC_ID_TOKENS.has(p) || seen.has(p)) continue;
    seen.add(p);
    filtered.push(p);
  }
  return filtered;
}

function normalizeLookupKey(filePath) {
  const norm = String(filePath || "").replace(/\\/g, "/");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

function loadVaultOriginalFrontmatters(homeDir, extraDirs = []) {
  const map = new Map();
  const manifestCandidates = [
    path.join(homeDir, ".gemini", "config", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".claude", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".cursor", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".muse", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".codex", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".goose", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".config", "goose", "skill-vault", "vault-manifest.json"),
    path.join(homeDir, ".agents", "skill-vault", "vault-manifest.json")
  ];
  for (const dir of extraDirs) {
    if (!dir) continue;
    manifestCandidates.push(
      path.join(dir, "vault-manifest.json"),
      path.join(dir, "skill-vault", "vault-manifest.json"),
      path.join(path.dirname(dir), "skill-vault", "vault-manifest.json")
    );
  }

  const visited = new Set();
  for (const mPath of manifestCandidates) {
    const normM = normalizeLookupKey(mPath);
    if (visited.has(normM)) continue;
    visited.add(normM);
    try {
      if (!fs.existsSync(mPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(mPath, "utf8"));
      const origMap = parsed?.originalFrontmatters;
      if (!origMap || typeof origMap !== "object") continue;
      for (const [rawKey, origFm] of Object.entries(origMap)) {
        if (typeof origFm !== "string" || !origFm) continue;
        map.set(normalizeLookupKey(rawKey), origFm);
        if (rawKey.startsWith("~/") || rawKey.startsWith("~\\")) {
          const expanded = path.join(homeDir, rawKey.slice(2));
          map.set(normalizeLookupKey(expanded), origFm);
        }
      }
    } catch {
      // ignore malformed vault manifest
    }
  }
  return map;
}

/**
 * Bounded body keyword extractor: scans up to `maxChars` (default 2400) non-code,
 * non-comment characters of `SKILL.md` for H1-H3 headings, intro overview lines,
 * and When-to-Use/overview bullets, PLUS H1-H3 headings across the full non-code
 * document, returning up to `maxKeywords` (16) unique surface non-boilerplate tokens
 * not already covered by `existingTokens`.
 */
export function extractBodyKeywords(
  rawContent,
  { maxChars = 1400, maxKeywords = 8, existingTokens = new Set() } = {}
) {
  if (!rawContent) return [];
  const body = String(rawContent)
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .trim();
  if (!body) return [];

  const isMergedSuite = /Unified Super-Skill|Sub-Skill Router/i.test(body);
  const effectiveMaxChars = isMergedSuite ? Math.max(maxChars, 3200) : maxChars;
  const effectiveMaxKeywords = isMergedSuite ? Math.max(maxKeywords, 32) : maxKeywords;

  const window = body.slice(0, effectiveMaxChars);
  const lines = window.split(/\r?\n/);
  const snippets = [];
  const suiteTableSnippets = [];
  let inWhenOrOverview = true; // Capture top intro paragraph + H1 before first unrelated section

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^\|\s*[-:]+[\s|:-]*$/.test(trimmed)) continue;
    if (/^\|\s*(?:sub-skill|skill|name|method|metric|feature)\s*\|/i.test(trimmed)) continue;
    if (/^\|.*\|$/.test(trimmed)) {
      if (isMergedSuite || inWhenOrOverview) {
        const cleanedRow = trimmed
          .replace(/\[SKILL\.md\]\([^)]+\)/gi, " ")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/\b\d+\/10\b/g, " ")
          .replace(/https?:\/\/\S+/g, " ")
          .replace(/[|`*_]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        if (cleanedRow.length >= 12) {
          if (isMergedSuite) suiteTableSnippets.push(cleanedRow);
          else snippets.push(cleanedRow);
        }
      }
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const headingText = hMatch[2].replace(/[*_`]/g, "").trim();
      if (!isMergedSuite || !/Unified Super-Skill|Sub-Skill Router|Full Reference/i.test(headingText)) {
        snippets.push(headingText);
      }
      if (level >= 2) {
        inWhenOrOverview = /^(overview|summary|when to use|what it does|capabilities|features|purpose|about|usage)/i.test(headingText);
      }
      continue;
    }

    const isBullet = /^(?:[-*•]\s+|\d+\.\s+)/.test(trimmed);
    if (inWhenOrOverview || isBullet) {
      const cleaned = trimmed
        .replace(/^(?:[-*•]\s+|\d+\.\s+)/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/[*_`]/g, " ");
      if (cleaned.length >= 6) snippets.push(cleaned);
    }
  }

  // Extract deeper H1-H3 headings beyond `maxChars` without scanning huge prose/code bodies
  // Prioritize H1-H2 section headings before H3 subheadings so major later sections are always captured.
  const tail = body.slice(effectiveMaxChars);
  const deepH12 = [];
  const deepH3 = [];
  if (tail) {
    for (const hm of tail.matchAll(/^(#{1,3})\s+(.+)$/gm)) {
      const headingText = hm[2].replace(/[*_`]/g, "").trim();
      if (!headingText) continue;
      if (hm[1].length <= 2) deepH12.push(headingText);
      else deepH3.push(headingText);
    }
  }
  const deepHeadingSnippets = [...deepH12, ...deepH3];

  if (snippets.length === 0 && suiteTableSnippets.length === 0 && deepHeadingSnippets.length === 0) return [];

  const extractSurface = (text, budget, limit) => {
    if (!text) return [];
    const safeText = sanitizeUntrustedSkillText(text, { maxChars: budget });
    const structured = tokenizeStructured(safeText, { forIndex: true });
    const picked = [];
    const localSeen = new Set();
    for (const item of structured) {
      // Keep surface words & direct hyphenated parts primary so stems never crowd out distinct keywords
      if (item.kind !== "surface" && item.weight !== 0.9) continue;
      const tok = item.term;
      if (tok.length < 3 || /^\d+$/.test(tok) || tok.includes("-")) continue;
      if (BODY_EXTRACTION_STOP.has(tok) || GENERIC_ID_TOKENS.has(tok)) continue;
      if (existingTokens.has(tok) || localSeen.has(tok)) continue;
      localSeen.add(tok);
      picked.push(tok);
      if (picked.length >= limit) break;
    }
    return picked;
  };

  const windowText = (suiteTableSnippets.length > 0 ? [...suiteTableSnippets, ...snippets] : snippets).join(" ");
  const windowKws = extractSurface(windowText, effectiveMaxChars, effectiveMaxKeywords);
  const deepKws = extractSurface(deepHeadingSnippets.join(" "), 1600, effectiveMaxKeywords);

  if (deepKws.length === 0) return windowKws.slice(0, effectiveMaxKeywords);

  const deepReserve = Math.min(deepKws.length, Math.max(4, Math.floor(effectiveMaxKeywords * 0.35)));
  const windowPrimary = Math.max(0, effectiveMaxKeywords - deepReserve);
  const out = [];
  const seen = new Set();

  for (const tok of windowKws.slice(0, windowPrimary)) {
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  for (const tok of deepKws) {
    if (out.length >= effectiveMaxKeywords) break;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  for (const tok of windowKws.slice(windowPrimary)) {
    if (out.length >= effectiveMaxKeywords) break;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

const NESTED_CATEGORY_SKIP = new Set([
  ".git", "node_modules", "references", "scripts", "assets",
  "engine", "hook", "evals", "tests", "__pycache__", ".venv", "dist", "build"
]);

export function defaultPluginRoots(homeDir = os.homedir()) {
  return [
    path.join(homeDir, ".gemini", "config", "plugins"),
    path.join(homeDir, ".claude", "plugins"),
    path.join(homeDir, ".muse", "plugins"),
    path.join(homeDir, ".cursor", "plugins"),
    path.join(homeDir, ".agents", "plugins")
  ];
}

function findSkillMdInDir(dirPath) {
  for (const name of ["SKILL.md", "skill.md"]) {
    const candidate = path.join(dirPath, name);
    const lst = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (lst) return { name, candidate, lst };
  }
  return null;
}

function resolveContainedDir(candidateDir, allowedRoots) {
  if (!candidateDir || !Array.isArray(allowedRoots) || allowedRoots.length === 0) return null;
  let realTarget = "";
  try {
    realTarget = fs.realpathSync(candidateDir);
    if (!fs.statSync(realTarget).isDirectory()) return null;
  } catch {
    return null;
  }
  const cmpTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
  for (const root of allowedRoots) {
    if (!root) continue;
    const normRoot = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
    const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
    if (cmpTarget === normRoot || cmpTarget.startsWith(rootWithSep)) {
      return realTarget;
    }
  }
  return null;
}

export function defaultScanRoots(homeDir = os.homedir(), cwd = process.cwd(), { includeWorkspace = false } = {}) {
  const roots = [
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".gemini", "config", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".gemini", "config", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".claude", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".claude", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".cursor", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".cursor", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".agents", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".agents", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".codeium", "windsurf", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".gemini", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".muse", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".muse", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".muse", "custom-skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".config", "muse", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".config", "agents", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".config", "opencode", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".config", "claude", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".config", "goose", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".config", "goose", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".codex", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".codex", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".cline", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".roo", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".kilocode", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".opencode", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".copilot", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".goose", "skills") },
    { kind: "skill", scope: "vault", dir: path.join(homeDir, ".goose", "skill-vault") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".kiro", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".trae", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".continue", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".junie", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".openhands", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".aider-desk", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".openclaw", "skills") },
    { kind: "skill", scope: "global", dir: path.join(homeDir, ".noca-agent", "skills") }
  ];
  const seenKeys = new Set(
    roots.map((r) => (process.platform === "win32" ? path.resolve(r.dir).toLowerCase() : path.resolve(r.dir)))
  );
  for (const dynDir of discoverDynamicSkillDirs(homeDir)) {
    const k = process.platform === "win32" ? dynDir.toLowerCase() : dynDir;
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      roots.push({ kind: "skill", scope: "global", dir: dynDir });
    }
  }
  if (includeWorkspace && cwd) {
    roots.push({ kind: "skill", scope: "workspace", dir: path.join(cwd, ".agents", "skills") });
  }
  return roots;
}

export function computeSkillQualityScore(rawContent, fm, skillDir) {
  let score = 4;
  const body = String(rawContent || "")
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .trim();
  if (body.length < 180) return 2; // tiny stub penalty

  const headings = (body.match(/^#{2,3}\s+/gm) || []).length;
  const bullets = (body.match(/^(?:[-*•]\s+|\d+\.\s+)/gm) || []).length;
  if (headings >= 3 || bullets >= 5) score += 2;
  else if (headings >= 1 || bullets >= 2) score += 1;

  if (/```[\s\S]{20,}?```/.test(body)) score += 1;
  if (/\b(MUST|ALWAYS|NEVER|CRITICAL|Verify|Checklist|Pitfall|Gotcha)\b/i.test(body)) score += 1;
  if (fm.description && fm.description.length >= 25 && fm.description.length <= 240) score += 1;

  try {
    if (
      skillDir &&
      (fs.existsSync(path.join(skillDir, "references")) ||
        fs.existsSync(path.join(skillDir, "scripts")) ||
        fs.existsSync(path.join(skillDir, "assets")))
    ) {
      score += 1;
    }
  } catch {
    // ignore
  }
  return Math.max(1, Math.min(10, score));
}

function loadScanCacheEntries(cachePath) {
  if (!cachePath || !fs.existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (parsed && parsed.schema === SCAN_CACHE_SCHEMA && parsed.entries && typeof parsed.entries === "object") {
      return parsed.entries;
    }
  } catch {
    // ignore corrupt or outdated cache
  }
  return null;
}

function addSkillDir(
  dirPath,
  scope,
  seen,
  seenFingerprints,
  homeDir,
  prefix = "",
  vaultOriginals = null,
  pluginMetaText = "",
  cacheCtx = null,
  allowedGlobalRealRoots = [],
  { maxDepth = null, diag = null } = {}
) {
  if (!fs.existsSync(dirPath)) return [];
  let realDirPath = "";
  try {
    realDirPath = fs.realpathSync(dirPath);
  } catch {
    if (diag) diag.unreadable++;
    return [];
  }
  const effectiveMaxDepth = maxDepth ?? (scope === "workspace" ? 2 : 3);
  // Strictly isolate workspace symlink containment to `realDirPath`;
  // allow global skill roots to symlink to other genuine configured global skill roots.
  const allowedRootsForCheck =
    scope === "workspace" ? [realDirPath] : [realDirPath, ...allowedGlobalRealRoots];

  const recordBlockedSymlink = (symPath) => {
    if (!diag) return;
    diag.blockedSymlinks++;
    try {
      const targetReal = fs.realpathSync(symPath);
      const parent = path.dirname(targetReal);
      diag.blockedTargetDirs.set(parent, (diag.blockedTargetDirs.get(parent) || 0) + 1);
    } catch {
      diag.blockedTargetDirs.set("(broken-or-unreadable-symlink)", (diag.blockedTargetDirs.get("(broken-or-unreadable-symlink)") || 0) + 1);
    }
  };

  const addedNames = [];
  const targets = [];
  const visitedRealDirs = new Set([process.platform === "win32" ? realDirPath.toLowerCase() : realDirPath]);

  if (scope === "plugin") {
    const rootHit = findSkillMdInDir(dirPath);
    if (rootHit) {
      targets.push({
        entryName: prefix || path.basename(dirPath),
        relPath: "",
        candidateFile: rootHit.candidate,
        realCandidate: rootHit.lst.isFile() && !rootHit.lst.isSymbolicLink() ? path.join(realDirPath, rootHit.name) : null,
        fileStat: rootHit.lst.isFile() && !rootHit.lst.isSymbolicLink() ? rootHit.lst : null,
        dirPathOfSkill: realDirPath
      });
    }
  }

  const walk = (curDir, curRealDir, relPrefix, depth) => {
    if (depth > effectiveMaxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(curDir, { withFileTypes: true });
    } catch {
      if (diag) diag.unreadable++;
      return;
    }
    for (const entry of entries) {
      const isDir = entry.isDirectory();
      const isSym = entry.isSymbolicLink();
      if (!isDir && !isSym) continue;
      if (entry.name.startsWith(".") || NESTED_CATEGORY_SKIP.has(entry.name.toLowerCase())) continue;

      const childPath = path.join(curDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (isSym) {
        const safeRealChild = resolveContainedDir(childPath, allowedRootsForCheck);
        if (!safeRealChild) {
          recordBlockedSymlink(childPath);
          continue;
        }
        const visitKey = process.platform === "win32" ? safeRealChild.toLowerCase() : safeRealChild;
        const skillHit = findSkillMdInDir(childPath);
        if (skillHit) {
          targets.push({
            entryName: entry.name,
            relPath,
            candidateFile: skillHit.candidate,
            realCandidate: null,
            fileStat: null,
            dirPathOfSkill: null
          });
          continue;
        }
        if (depth < effectiveMaxDepth && !visitedRealDirs.has(visitKey)) {
          visitedRealDirs.add(visitKey);
          walk(childPath, safeRealChild, relPath, depth + 1);
        }
        continue;
      }

      const skillHit = findSkillMdInDir(childPath);
      if (skillHit) {
        if (skillHit.lst.isFile() && !skillHit.lst.isSymbolicLink()) {
          targets.push({
            entryName: entry.name,
            relPath,
            candidateFile: skillHit.candidate,
            realCandidate: path.join(curRealDir, entry.name, skillHit.name),
            fileStat: skillHit.lst,
            dirPathOfSkill: path.join(curRealDir, entry.name)
          });
        } else {
          targets.push({
            entryName: entry.name,
            relPath,
            candidateFile: skillHit.candidate,
            realCandidate: null,
            fileStat: null,
            dirPathOfSkill: null
          });
        }
        continue;
      }
      if (depth < effectiveMaxDepth) {
        const childReal = path.join(curRealDir, entry.name);
        const visitKey = process.platform === "win32" ? childReal.toLowerCase() : childReal;
        if (!visitedRealDirs.has(visitKey)) {
          visitedRealDirs.add(visitKey);
          walk(childPath, childReal, relPath, depth + 1);
        }
      }
    }
  };

  walk(dirPath, realDirPath, "", 1);

  for (const item of targets) {
    const { entryName, candidateFile } = item;
    // Enforce realpath containment so symlinked SKILL.md files cannot escape allowed skill roots!
    const safeFile = item.realCandidate || resolveSafeSkillPath(candidateFile, allowedRootsForCheck);
    if (!safeFile) {
      recordBlockedSymlink(candidateFile);
      continue;
    }
    try {
      const st = item.fileStat || fs.statSync(safeFile);
      const skillFolder = item.dirPathOfSkill || path.dirname(safeFile);
      const compactPath =
        scope === "workspace"
          ? `.agents/skills/${item.relPath || entryName}/SKILL.md`
          : encodeCompactPath(candidateFile, homeDir, { isSkill: true });

      let origRaw = "";
      if (vaultOriginals && vaultOriginals.size > 0) {
        origRaw =
          vaultOriginals.get(normalizeLookupKey(encodeHomePath(candidateFile, homeDir))) ||
          vaultOriginals.get(normalizeLookupKey(candidateFile)) ||
          vaultOriginals.get(normalizeLookupKey(safeFile)) ||
          "";
      }

      let entryKey = "";
      let cacheSig = "";
      if (cacheCtx) {
        entryKey = `skill|${scope}|${prefix}|${compactPath}`;
        cacheSig = `${safeFile}:${st.size}:${Math.trunc(st.mtimeMs * 1000)}:${pluginMetaText}:${origRaw ? sha256Text(origRaw).slice(0, 16) : ""}`;
        const hit = cacheCtx.prev?.[entryKey];
        if (hit && hit.sig === cacheSig && hit.baseName) {
          if (hit.duplicateSkip) {
            const dupFp = fingerprintDesc(hit.baseName, hit.rawDescription || "");
            if ((dupFp && seenFingerprints.has(dupFp)) || seen.has(hit.id || hit.baseName)) {
              if (!hit.collisionSkip) addedNames.push(hit.baseName);
              if (diag) diag.duplicates++;
              cacheCtx.next[entryKey] = hit;
              cacheCtx.hits++;
              continue;
            }
          } else if (hit.docRecord) {
            const fp = fingerprintDesc(hit.baseName, hit.rawDescription || "");
            if (fp && seenFingerprints.has(fp)) {
              addedNames.push(hit.baseName);
              if (diag) diag.duplicates++;
              cacheCtx.next[entryKey] = hit;
              cacheCtx.hits++;
              continue;
            }
            let id = hit.baseName;
            if (seen.has(id)) {
              if (scope === "workspace") id = `workspace:${hit.baseName}`;
              else if (prefix) id = `${prefix}:${hit.baseName}`;
              if (seen.has(id)) {
                if (diag) diag.duplicates++;
                cacheCtx.next[entryKey] = hit;
                cacheCtx.hits++;
                continue;
              }
            }
            if (hit.id === id) {
              if (fp) seenFingerprints.add(fp);
              addedNames.push(hit.baseName);
              seen.set(id, hit.docRecord);
              if (diag) diag.indexed++;
              cacheCtx.next[entryKey] = hit;
              cacheCtx.hits++;
              continue;
            }
          }
        }
        cacheCtx.misses++;
      }

      const raw = fs.readFileSync(safeFile, "utf8");
      const fm = parseFrontmatter(raw.slice(0, 4096));
      const baseName = sanitizeSkillId(fm.name || entryName, entryName);
      if (!baseName) continue;
      const description = sanitizeUntrustedSkillText(fm.description || "", { maxChars: 300 });

      // Recover full original frontmatter description & tags from vault-manifest.json for indexing ONLY
      let recoveredDescription = "";
      let recoveredTags = [];
      if (origRaw) {
        const origFm = parseFrontmatter(origRaw);
        if (origFm.description) {
          recoveredDescription = sanitizeUntrustedSkillText(origFm.description, { maxChars: 450 });
        }
        if (Array.isArray(origFm.tags) && origFm.tags.length > 0) {
          recoveredTags = origFm.tags;
        }
      }
      const indexDescription =
        recoveredDescription && recoveredDescription.length > description.length ? recoveredDescription : description;

      const fp = fingerprintDesc(baseName, description);
      if (fp && seenFingerprints.has(fp)) {
        addedNames.push(baseName);
        if (diag) diag.duplicates++;
        if (cacheCtx && entryKey) {
          cacheCtx.next[entryKey] = { sig: cacheSig, duplicateSkip: true, baseName, rawDescription: description };
        }
        continue;
      }

      let id = baseName;
      if (seen.has(id)) {
        if (scope === "workspace") id = `workspace:${baseName}`;
        else if (prefix) id = `${prefix}:${baseName}`;
        if (seen.has(id)) {
          if (diag) diag.duplicates++;
          if (cacheCtx && entryKey) {
            cacheCtx.next[entryKey] = { sig: cacheSig, duplicateSkip: true, collisionSkip: true, id, baseName, rawDescription: description };
          }
          continue;
        }
      }
      if (fp) seenFingerprints.add(fp);
      addedNames.push(baseName);
      if (diag) diag.indexed++;

      const quality = computeSkillQualityScore(raw, fm, skillFolder);
      const combinedTags = [...new Set([...(fm.tags || []), ...recoveredTags])]
        .map((t) => sanitizeUntrustedSkillText(t, { maxChars: 60 }))
        .filter(Boolean)
        .slice(0, 20);
      const tagText = combinedTags.length > 0 ? combinedTags.join(" ").replace(/[_-]+/g, " ") : "";
      const pluginFolderTokens =
        scope === "plugin" && prefix
          ? `${prefix.replace(/[_-]+/g, " ")} ${entryName.replace(/[_-]+/g, " ")} ${pluginMetaText}`.trim()
          : prefix;
      const contractParsed = parseSkillContract(raw, { skillId: id, filePath: safeFile });
      const contractTriggerText =
        contractParsed.hasContract && contractParsed.valid && contractParsed.contract
          ? [
              ...(contractParsed.contract.triggers?.keywords || []),
              ...(contractParsed.contract.triggers?.file_types || []),
              ...(contractParsed.contract.triggers?.signals || [])
            ].join(" ")
          : "";
      const baseIndexText = `${id} ${baseName} ${pluginFolderTokens} ${tagText} ${indexDescription} ${contractTriggerText}`.replace(/\s+/g, " ").trim();
      const existingBaseSet = new Set(tokenize(baseIndexText, { forIndex: true }));
      const bodyKeywords = extractBodyKeywords(raw, {
        maxChars: 1400,
        maxKeywords: recoveredDescription ? 6 : 8,
        existingTokens: existingBaseSet
      });
      const textForIndex = bodyKeywords.length > 0 ? `${baseIndexText} ${bodyKeywords.join(" ")}` : baseIndexText;

      const cleanIdTokens = extractCleanIdTokens(id);
      const rawIdParts = id.replace(/^(plugin|mcp):/, "").toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
      const hasGenericIdPart = rawIdParts.some((p) => GENERIC_ID_TOKENS.has(p));

      const docRecord = {
        id,
        kind: "skill",
        vendor: prefix || "",
        quality,
        workspaceOrigin: scope === "workspace",
        skillKind: fm.skillKind || undefined,
        profiles: Array.isArray(fm.profiles) && fm.profiles.length > 0 ? fm.profiles : undefined,
        skillHash: contractParsed.skillHash || undefined,
        contract: contractParsed.hasContract && contractParsed.valid ? contractParsed.contract : undefined,
        contractHash: contractParsed.hasContract && contractParsed.valid ? contractParsed.contractHash : undefined,
        contractVersion: contractParsed.hasContract && contractParsed.valid ? contractParsed.contract.version : undefined,
        idTokens: hasGenericIdPart ? cleanIdTokens : undefined,
        description: compactSummary(description, 92),
        path: compactPath,
        tokens: tokenize(textForIndex, { forIndex: true }),
        concepts: computeConceptProfile(textForIndex),
        simhash: computeLatinSimHash(`${id} ${indexDescription.slice(0, 120)}`)
      };
      seen.set(id, docRecord);
      if (cacheCtx && entryKey) {
        cacheCtx.next[entryKey] = {
          sig: cacheSig,
          id,
          baseName,
          rawDescription: description,
          docRecord
        };
      }
    } catch {
      // skip unreadable
    }
  }
  return addedNames;
}

/**
 * Ephemeral in-memory overlay scanner for `<cwd>/.agents/skills/`:
 * Never writes to global `skill-index.json`, blocks symlink escapes outside `<cwd>/.agents/skills/`,
 * and prefixes ID collisions with `workspace:` so cloned repos cannot hijack global security skills!
 */
export function scanWorkspaceOverlay(cwd = process.cwd(), { globalIds = new Set() } = {}) {
  const wsDir = cwd ? path.join(cwd, ".agents", "skills") : "";
  if (!wsDir || !fs.existsSync(wsDir)) return [];
  const dummySeen = new Map();
  for (const gid of globalIds) dummySeen.set(gid, true);
  addSkillDir(wsDir, "workspace", dummySeen, new Set(), os.homedir(), "workspace", null);
  const overlay = [];
  for (const [, val] of dummySeen.entries()) {
    if (val && typeof val === "object" && val.workspaceOrigin) {
      overlay.push(val);
    }
  }
  return overlay;
}

export function scanCapabilities({
  homeDir = os.homedir(),
  cwd = process.cwd(),
  extraDirs = [],
  isolated = false,
  includeWorkspace = false,
  includeDiagnostics = false,
  cachePath = null,
  writeCachePaths = null
} = {}) {
  const seen = new Map();
  const seenFingerprints = new Set();
  const vaultOriginals = loadVaultOriginalFrontmatters(homeDir, extraDirs);
  const cacheCtx =
    cachePath || (Array.isArray(writeCachePaths) && writeCachePaths.length > 0)
      ? {
          prev: loadScanCacheEntries(cachePath),
          next: Object.create(null),
          hits: 0,
          misses: 0
        }
      : null;
  const roots = [
    ...extraDirs.map((dir) => ({ kind: "skill", scope: "custom", dir })),
    ...(isolated ? [] : defaultScanRoots(homeDir, cwd, { includeWorkspace }))
  ];
  const pluginRootsList = isolated ? [] : defaultPluginRoots(homeDir);
  const pluginsRoot = path.join(homeDir, ".gemini", "config", "plugins");
  const allowedGlobalRealRoots = [];
  const seenRealRootKeys = new Set();
  for (const candidateRoot of [...roots.filter((r) => r.scope !== "workspace").map((r) => r.dir), ...pluginRootsList]) {
    if (!candidateRoot || !fs.existsSync(candidateRoot)) continue;
    try {
      const rr = fs.realpathSync(candidateRoot);
      const rk = process.platform === "win32" ? rr.toLowerCase() : rr;
      if (!seenRealRootKeys.has(rk)) {
        seenRealRootKeys.add(rk);
        allowedGlobalRealRoots.push(rr);
      }
    } catch {
      // ignore unreadable root
    }
  }

  const diagRoots = [];
  const blockedTargetTotals = new Map();
  const makeRootDiag = (dir, scope) => {
    if (!includeDiagnostics) return null;
    const d = {
      dir,
      scope,
      exists: fs.existsSync(dir),
      indexed: 0,
      duplicates: 0,
      blockedSymlinks: 0,
      unreadable: 0,
      blockedTargetDirs: new Map()
    };
    diagRoots.push(d);
    return d;
  };
  const mergeBlockedTargets = (d) => {
    if (!d) return;
    for (const [k, v] of d.blockedTargetDirs.entries()) {
      blockedTargetTotals.set(k, (blockedTargetTotals.get(k) || 0) + v);
    }
  };

  // 1. Standalone Skills
  for (const root of roots) {
    const rDiag = makeRootDiag(root.dir, root.scope);
    addSkillDir(
      root.dir,
      root.scope,
      seen,
      seenFingerprints,
      homeDir,
      "",
      vaultOriginals,
      "",
      cacheCtx,
      allowedGlobalRealRoots,
      { diag: rDiag }
    );
    mergeBlockedTargets(rDiag);
  }

  // 2. Installed Plugins (`~/.gemini/config/plugins/<plugin>/`)
  if (fs.existsSync(pluginsRoot)) {
    const agPluginDiag = makeRootDiag(pluginsRoot, "plugin");
    try {
      for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const pDir = path.join(pluginsRoot, entry.name);
        const manifestCandidates = [
          path.join(pDir, "plugin.json"),
          path.join(pDir, ".claude-plugin", "plugin.json")
        ];
        const manifestPath = manifestCandidates.find((p) => fs.existsSync(p)) || manifestCandidates[0];
        let manifest = null;
        let pluginMetaText = "";
        if (fs.existsSync(manifestPath)) {
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
            const cats = [
              manifest.category || "",
              ...(Array.isArray(manifest.categories) ? manifest.categories : []),
              ...(Array.isArray(manifest.keywords) ? manifest.keywords.slice(0, 8) : [])
            ].filter(Boolean);
            pluginMetaText = sanitizeUntrustedSkillText(cats.join(" "), { maxChars: 120 }).replace(/[_-]+/g, " ");
          } catch {
            manifest = null;
          }
        }
        const bundledSkills = addSkillDir(
          path.join(pDir, "skills"),
          "plugin",
          seen,
          seenFingerprints,
          homeDir,
          entry.name,
          vaultOriginals,
          pluginMetaText,
          cacheCtx,
          allowedGlobalRealRoots,
          { diag: agPluginDiag }
        );

        if (manifest) {
          try {
            const pName = manifest.name || entry.name;
            const pluginId = `plugin:${pName}`;
            if (!seen.has(pluginId)) {
              const kw = Array.isArray(manifest.keywords) ? manifest.keywords.join(" ") : "";
              const prompts = Array.isArray(manifest.suggestedPrompts)
                ? manifest.suggestedPrompts.slice(0, 3).join(" ")
                : "";
              const baseDesc = manifest.description || `Plugin ${manifest.displayName || pName}`;
              const textForIndex = `${pName} ${pName} ${manifest.displayName || ""} ${baseDesc} ${kw} ${prompts} ${bundledSkills.join(" ")}`;
              const cleanIdTokens = extractCleanIdTokens(pluginId);
              const rawIdParts = pName.toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
              const hasGenericIdPart = rawIdParts.some((p) => GENERIC_ID_TOKENS.has(p));

              seen.set(pluginId, {
                id: pluginId,
                kind: "plugin",
                vendor: "",
                idTokens: hasGenericIdPart ? cleanIdTokens : undefined,
                description: compactSummary(baseDesc, 92),
                path: encodeCompactPath(manifestPath, homeDir),
                tokens: tokenize(textForIndex, { forIndex: true }),
                concepts: computeConceptProfile(textForIndex),
                simhash: computeLatinSimHash(`${pName} ${kw} ${baseDesc.slice(0, 100)}`)
              });
            }
          } catch {
            // ignore malformed plugin.json
          }
        }
      }
    } catch {
      // ignore
    }
    mergeBlockedTargets(agPluginDiag);
  }

  const extractDeclaredToolNames = (cfg) => {
    const out = [];
    const seenTools = new Set();
    const pushTool = (raw) => {
      if (typeof raw !== "string") return;
      const t = raw.trim();
      if (!t || !/^[A-Za-z0-9_.:-]{1,64}$/.test(t) || seenTools.has(t.toLowerCase())) return;
      seenTools.add(t.toLowerCase());
      out.push(t);
    };
    if (Array.isArray(cfg?.tools)) {
      for (const item of cfg.tools) {
        if (typeof item === "string") pushTool(item);
        else if (item && typeof item === "object" && typeof item.name === "string") pushTool(item.name);
        if (out.length >= 25) break;
      }
    } else if (cfg?.tools && typeof cfg.tools === "object") {
      for (const k of Object.keys(cfg.tools)) {
        pushTool(k);
        if (out.length >= 25) break;
      }
    }
    for (const arr of [cfg?.alwaysAllow, cfg?.allowedTools]) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        pushTool(item);
        if (out.length >= 25) break;
      }
    }
    return out;
  };

  const registerMcpConfigObject = (parsed, configFilePath) => {
    if (!parsed || typeof parsed !== "object") return;
    const serverMaps = [];
    for (const key of ["mcpServers", "servers", "mcp"]) {
      const m = parsed[key];
      if (m && typeof m === "object" && !Array.isArray(m)) serverMaps.push(m);
    }
    for (const serverMap of serverMaps) {
      for (const [serverId, cfg] of Object.entries(serverMap)) {
        if (serverId === "search-first") continue;
        if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
        if (cfg.disabled === true || cfg.enabled === false) continue;
        const mcpId = `mcp:${serverId}`;
        if (seen.has(mcpId) || seen.has(serverId)) continue;
        const toolNames = extractDeclaredToolNames(cfg);
        const baseDesc = sanitizeMcpConfigSummary(cfg);
        const toolSummary = toolNames.length > 0
          ? `Tools: ${toolNames.slice(0, 6).join(", ")}${toolNames.length > 6 ? "…" : ""}`
          : "";
        const desc = toolSummary ? `${baseDesc} | ${toolSummary}` : baseDesc;
        const toolText = toolNames.join(" ").replace(/[_.-]+/g, " ");
        const textForIndex = `${serverId} ${serverId.replace(/[_-]+/g, " ")} ${desc} ${toolText}`;
        const cleanIdTokens = extractCleanIdTokens(mcpId);
        const rawIdParts = serverId.toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
        const hasGenericIdPart = rawIdParts.some((p) => GENERIC_ID_TOKENS.has(p));

        seen.set(mcpId, {
          id: mcpId,
          kind: "mcp",
          vendor: "",
          idTokens: hasGenericIdPart ? cleanIdTokens : undefined,
          description: compactSummary(desc, 92),
          path: encodeCompactPath(configFilePath, homeDir),
          tokens: tokenize(textForIndex, { forIndex: true }),
          concepts: computeConceptProfile(textForIndex),
          simhash: computeLatinSimHash(`${serverId} ${toolNames.slice(0, 6).join(" ")}`)
        });
      }
    }
  };

  const scanExternalPluginTree = (pRoot, maxDepth = 4) => {
    const visited = new Set();
    const walkPlugin = (curDir, depth) => {
      if (depth > maxDepth) return;
      let realDir = "";
      try {
        realDir = fs.realpathSync(curDir);
      } catch {
        return;
      }
      const vKey = process.platform === "win32" ? realDir.toLowerCase() : realDir;
      if (visited.has(vKey)) return;
      visited.add(vKey);

      for (const mf of ["plugin.json", path.join(".claude-plugin", "plugin.json")]) {
        const manifestPath = path.join(curDir, mf);
        if (!fs.existsSync(manifestPath)) continue;
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
          const dirBase = path.basename(curDir);
          const pName = sanitizeUntrustedSkillText(manifest?.name || dirBase, { maxChars: 64 }) || dirBase;
          const pluginId = `plugin:${pName}`;
          if (!seen.has(pluginId)) {
            const kw = Array.isArray(manifest.keywords) ? manifest.keywords.join(" ") : "";
            const extraNames = [
              ...(Array.isArray(manifest.clis) ? manifest.clis : []),
              ...(Array.isArray(manifest.commands) ? manifest.commands : []),
              ...(Array.isArray(manifest.tools) ? manifest.tools : [])
            ]
              .map((x) => (typeof x === "string" ? x : x?.name || ""))
              .filter(Boolean)
              .slice(0, 15)
              .join(" ");
            const baseDesc = sanitizeUntrustedSkillText(manifest.description || `Plugin ${manifest.displayName || pName}`, { maxChars: 240 });
            const textForIndex = `${pName} ${dirBase} ${manifest.displayName || ""} ${baseDesc} ${kw} ${extraNames}`;
            const cleanIdTokens = extractCleanIdTokens(pluginId);
            const rawIdParts = pName.toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
            const hasGenericIdPart = rawIdParts.some((p) => GENERIC_ID_TOKENS.has(p));
            seen.set(pluginId, {
              id: pluginId,
              kind: "plugin",
              vendor: "",
              idTokens: hasGenericIdPart ? cleanIdTokens : undefined,
              description: compactSummary(baseDesc, 92),
              path: encodeCompactPath(manifestPath, homeDir),
              tokens: tokenize(textForIndex, { forIndex: true }),
              concepts: computeConceptProfile(textForIndex),
              simhash: computeLatinSimHash(`${pName} ${kw} ${baseDesc.slice(0, 100)}`)
            });
          }
        } catch {
          // ignore malformed manifest
        }
      }
      for (const mcf of ["mcp.json", ".mcp.json", "mcp_config.json"]) {
        const mcpPath = path.join(curDir, mcf);
        if (!fs.existsSync(mcpPath)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
          registerMcpConfigObject(parsed, mcpPath);
        } catch {
          // ignore malformed plugin MCP config
        }
      }
      if (depth >= maxDepth) return;
      let entries = [];
      try {
        entries = fs.readdirSync(curDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const lower = e.name.toLowerCase();
        if (e.name.startsWith(".") || lower === "skills" || NESTED_CATEGORY_SKIP.has(lower)) continue;
        walkPlugin(path.join(curDir, e.name), depth + 1);
      }
    };
    walkPlugin(pRoot, 0);
  };

  // 2b. Multi-host plugin & marketplace trees (`~/.claude/plugins`, `~/.muse/plugins`, `~/.cursor/plugins`, `~/.agents/plugins`)
  for (const pRoot of pluginRootsList) {
    if (path.resolve(pRoot) === path.resolve(pluginsRoot)) continue;
    if (!fs.existsSync(pRoot)) continue;
    const pDiag = makeRootDiag(pRoot, "plugin");
    addSkillDir(
      pRoot,
      "plugin",
      seen,
      seenFingerprints,
      homeDir,
      "",
      vaultOriginals,
      "",
      cacheCtx,
      allowedGlobalRealRoots,
      { maxDepth: 6, diag: pDiag }
    );
    scanExternalPluginTree(pRoot, 4);
    mergeBlockedTargets(pDiag);
  }

  // 3. Real Antigravity MCP Tool Schemas (`~/.gemini/antigravity/mcp/<server>/<tool>.json`)
  const agMcpRoot = path.join(homeDir, ".gemini", "antigravity", "mcp");
  if (fs.existsSync(agMcpRoot)) {
    try {
      for (const sEntry of fs.readdirSync(agMcpRoot, { withFileTypes: true })) {
        if (!sEntry.isDirectory()) continue;
        const serverName = sEntry.name;
        const mcpId = `mcp:${serverName}`;
        if (seen.has(mcpId)) continue;

        const serverDir = path.join(agMcpRoot, serverName);
        const toolFiles = fs
          .readdirSync(serverDir)
          .filter((f) => f.endsWith(".json"))
          .slice(0, 30);
        if (toolFiles.length === 0) continue;

        let mcpCacheKey = "";
        let mcpSig = "";
        if (cacheCtx) {
          mcpCacheKey = `mcp|${mcpId}`;
          const statParts = [];
          for (const tf of toolFiles) {
            try {
              const st = fs.statSync(path.join(serverDir, tf));
              statParts.push(`${tf}:${st.size}:${Math.trunc(st.mtimeMs * 1000)}`);
            } catch {
              statParts.push(`${tf}:err`);
            }
          }
          mcpSig = statParts.join("|");
          const mcpHit = cacheCtx.prev?.[mcpCacheKey];
          if (mcpHit && mcpHit.sig === mcpSig && mcpHit.docRecord) {
            seen.set(mcpId, mcpHit.docRecord);
            cacheCtx.next[mcpCacheKey] = mcpHit;
            cacheCtx.hits++;
            continue;
          }
          cacheCtx.misses++;
        }

        const toolNames = [];
        const toolSnippets = [];
        for (const tf of toolFiles) {
          try {
            const schema = JSON.parse(fs.readFileSync(path.join(serverDir, tf), "utf8"));
            const tName = schema.name || tf.replace(/\.json$/, "");
            toolNames.push(tName);
            if (schema.description) toolSnippets.push(schema.description.slice(0, 80));
          } catch {
            toolNames.push(tf.replace(/\.json$/, ""));
          }
        }
        if (toolNames.length === 0) continue;

        const summary = `Tools: ${toolNames.slice(0, 6).join(", ")}${toolNames.length > 6 ? "…" : ""}`;
        const textForIndex = `${serverName.replace(/_/g, " ")} ${toolNames.join(" ").replace(/_/g, " ")} ${toolSnippets.slice(0, 6).join(" ")}`;
        const cleanIdTokens = extractCleanIdTokens(mcpId);
        const rawIdParts = serverName.toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2);
        const hasGenericIdPart = rawIdParts.some((p) => GENERIC_ID_TOKENS.has(p));

        const mcpDocRecord = {
          id: mcpId,
          kind: "mcp",
          vendor: "",
          idTokens: hasGenericIdPart ? cleanIdTokens : undefined,
          description: compactSummary(summary, 92),
          path: encodeCompactPath(serverDir, homeDir),
          tokens: tokenize(textForIndex, { forIndex: true }),
          concepts: computeConceptProfile(textForIndex),
          simhash: computeLatinSimHash(`${serverName} ${toolNames.slice(0, 6).join(" ")}`)
        };
        seen.set(mcpId, mcpDocRecord);
        if (cacheCtx && mcpCacheKey) {
          cacheCtx.next[mcpCacheKey] = { sig: mcpSig, id: mcpId, docRecord: mcpDocRecord };
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. Global MCP configs & declared tool names across all supported agents
  const mcpConfigPaths = [
    path.join(homeDir, ".gemini", "config", "mcp_config.json"),
    path.join(homeDir, ".gemini", "settings.json"),
    path.join(homeDir, ".claude.json"),
    path.join(homeDir, ".claude", "settings.json"),
    path.join(homeDir, ".claude", ".mcp.json"),
    path.join(homeDir, ".cursor", "mcp.json"),
    path.join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
    path.join(homeDir, ".muse", "mcp.json"),
    path.join(homeDir, ".muse", "mcp_config.json"),
    path.join(homeDir, ".muse", "settings.json"),
    path.join(homeDir, ".agents", "mcp.json"),
    path.join(homeDir, ".agents", "mcp_config.json"),
    path.join(homeDir, ".codex", "mcp.json"),
    path.join(homeDir, ".continue", "config.json"),
    path.join(homeDir, ".roo", "mcp.json"),
    path.join(homeDir, ".cline", "mcp.json"),
    path.join(homeDir, ".opencode", "mcp.json"),
    path.join(homeDir, ".config", "opencode", "opencode.json"),
    path.join(homeDir, ".vscode", "mcp.json"),
    path.join(homeDir, ".config", "Code", "User", "mcp.json")
  ];
  if (process.env.SEARCH_FIRST_MCP_CONFIG && process.env.SEARCH_FIRST_MCP_CONFIG.trim()) {
    mcpConfigPaths.push(path.resolve(process.env.SEARCH_FIRST_MCP_CONFIG.trim()));
  }
  const installManifestPath = path.join(homeDir, ".search-first-install.json");
  if (fs.existsSync(installManifestPath)) {
    try {
      const man = JSON.parse(fs.readFileSync(installManifestPath, "utf8"));
      for (const ag of man?.installedAgents || []) {
        if (ag?.mcpJson && typeof ag.mcpJson === "string") {
          mcpConfigPaths.push(path.resolve(ag.mcpJson));
        }
      }
    } catch {
      // ignore malformed manifest
    }
  }
  const seenMcpConfigPaths = new Set();
  for (const mcpConfigPath of mcpConfigPaths) {
    const key = process.platform === "win32" ? mcpConfigPath.toLowerCase() : mcpConfigPath;
    if (seenMcpConfigPaths.has(key)) continue;
    seenMcpConfigPaths.add(key);
    if (!fs.existsSync(mcpConfigPath)) continue;
    try {
      const mcp = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8"));
      registerMcpConfigObject(mcp, mcpConfigPath);
    } catch {
      // ignore
    }
  }

  const rawDocs = [...seen.values()];
  const N = rawDocs.length || 1;
  const postings = Object.create(null);
  const countsByKind = {};
  let totalLen = 0;

  const docs = rawDocs.map((d, docIdx) => {
    const kind = d.kind || "skill";
    countsByKind[kind] = (countsByKind[kind] || 0) + 1;
    totalLen += d.tokens.length;

    const tf = Object.create(null);
    for (const t of d.tokens) {
      tf[t] = (tf[t] || 0) + 1;
    }
    for (const [term, count] of Object.entries(tf)) {
      // Skip pure-digit tokens (e.g. "100", "2024", "64") that carry zero routing signal & bloat postings;
      // alphanumeric tech tokens like "3d", "o3", "v2", "a4", "wcag2" are preserved!
      if (/^\d+$/.test(term)) continue;
      let list = postings[term];
      if (!list) {
        list = [];
        postings[term] = list;
      }
      list.push(docIdx, count);
    }

    const rec = {
      id: d.id,
      path: d.path,
      description: d.description,
      len: d.tokens.length
    };
    if (kind !== "skill") rec.kind = kind;
    if (d.vendor) rec.vendor = d.vendor;
    if (d.workspaceOrigin) rec.workspaceOrigin = true;
    if (d.skillKind) rec.skillKind = d.skillKind;
    if (Array.isArray(d.profiles) && d.profiles.length > 0) rec.profiles = d.profiles;
    if (d.skillHash) rec.skillHash = d.skillHash;
    if (d.contract) {
      rec.contract = d.contract;
      rec.contractHash = d.contractHash;
      rec.contractVersion = d.contractVersion;
    }
    if (Array.isArray(d.idTokens)) rec.idTokens = d.idTokens;
    if (typeof d.quality === "number" && d.quality !== 6) rec.q = d.quality;
    if (d.concepts && d.concepts.length > 0) {
      rec.concepts = d.concepts.map(([cid, w]) => [cid, Number(w.toFixed(2))]);
    }
    if (d.simhash) rec.simhash = d.simhash;
    return rec;
  });

  if (cacheCtx) {
    const prevCount = cacheCtx.prev ? Object.keys(cacheCtx.prev).length : -1;
    const nextCount = Object.keys(cacheCtx.next).length;
    const cacheDirty = cacheCtx.misses > 0 || prevCount !== nextCount;
    const targetsToWrite = new Set(
      [...(Array.isArray(writeCachePaths) ? writeCachePaths : []), ...(cachePath && !writeCachePaths ? [cachePath] : [])].filter(Boolean)
    );
    if (targetsToWrite.size > 0) {
      let cacheJson = null;
      for (const cp of targetsToWrite) {
        if (!cacheDirty && fs.existsSync(cp)) continue;
        try {
          if (!cacheJson) {
            cacheJson = JSON.stringify({
              schema: SCAN_CACHE_SCHEMA,
              updatedAt: new Date().toISOString(),
              entries: cacheCtx.next
            });
          }
          writeAtomicSecure(cp, cacheJson);
        } catch {
          // non-fatal cache write failure
        }
      }
    }
  }

  const diagnostics = includeDiagnostics
    ? {
        roots: diagRoots
          .filter((r) => r.exists)
          .map((r) => ({
            dir: r.dir,
            scope: r.scope,
            indexed: r.indexed,
            duplicates: r.duplicates,
            blockedSymlinks: r.blockedSymlinks,
            unreadable: r.unreadable
          })),
        blockedTargetDirs: [...blockedTargetTotals.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([dir, count]) => ({ dir, count })),
        totals: {
          indexed: diagRoots.reduce((s, r) => s + r.indexed, 0),
          duplicates: diagRoots.reduce((s, r) => s + r.duplicates, 0),
          blockedSymlinks: diagRoots.reduce((s, r) => s + r.blockedSymlinks, 0),
          unreadable: diagRoots.reduce((s, r) => s + r.unreadable, 0)
        }
      }
    : undefined;

  return {
    version: "13.3.0",
    generatedAt: new Date().toISOString(),
    docCount: docs.length,
    countsByKind,
    avgDocLen: Number((totalLen / N).toFixed(2)),
    ...(cacheCtx ? { cacheStats: { hits: cacheCtx.hits, misses: cacheCtx.misses } } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    postings,
    docs
  };
}

/**
 * Generates a tiny (~28 KB) `id -> compactPath` lookup map for the v13.0 Two-Tier Fast Path
 * so dominant rule matches never need to `JSON.parse` the full `skill-index.json`!
 */
export function buildFastPathMap(index, { homeDir = os.homedir() } = {}) {
  const paths = Object.create(null);
  for (const d of index?.docs || []) {
    if (d.id && d.path) paths[d.id] = d.path;
  }
  // Map merged sub-skills inside `*-suite/references/<slug>/SKILL.md` so rules keep instant Fast-Path hydration!
  for (const rootDir of [
    path.join(homeDir, ".gemini", "config", "skills"),
    path.join(homeDir, ".gemini", "config", "skill-vault")
  ]) {
    if (!fs.existsSync(rootDir)) continue;
    try {
      for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (!e.isDirectory() || !e.name.endsWith("-suite")) continue;
        const refsDir = path.join(rootDir, e.name, "references");
        if (!fs.existsSync(refsDir)) continue;
        for (const sub of fs.readdirSync(refsDir, { withFileTypes: true })) {
          if (!sub.isDirectory() || paths[sub.name]) continue;
          const refSkill = path.join(refsDir, sub.name, "SKILL.md");
          if (fs.existsSync(refSkill)) {
            paths[sub.name] = encodeHomePath(refSkill, homeDir);
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return {
    version: index?.version || "13.3.0",
    docCount: index?.docCount || 0,
    paths
  };
}
