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
import { parseSkillContract } from "./contracts.mjs";
import { estimateTokens } from "./capsule.mjs";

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

export function splitEnvSkillDirs(rawValue) {
  const raw = String(rawValue || "").trim();
  if (!raw) return [];
  const re = process.platform === "win32" ? /[;,]/ : /[:;,]/;
  return raw.split(re).map((s) => s.trim()).filter(Boolean);
}

const HOME_DISCOVERY_SKIP = new Set([
  "appdata", "library", "downloads", "pictures", "music", "videos", "movies",
  "desktop", "public", "favorites", "contacts", "links", "saved games",
  "searches", "3d objects", "node_modules", ".cache", ".npm", ".pnpm-store",
  ".yarn", ".cargo", ".rustup", ".gradle", ".m2", ".trash", ".git", ".ssh",
  ".gnupg", ".aws", ".docker", ".kube", ".vscode", ".vscode-server", "$recycle.bin"
]);

export function discoverDynamicSkillDirs(homeDir = os.homedir()) {
  const dirs = [];
  const seen = new Set();
  const pushDir = (rawDir) => {
    const trimmed = String(rawDir || "").trim();
    if (!trimmed) return;
    const expanded = expandHomePath(trimmed, homeDir);
    const abs = path.resolve(expanded);
    const key = process.platform === "win32" ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(abs);
  };

  for (const part of splitEnvSkillDirs(process.env.SEARCH_FIRST_SKILLS_DIR)) {
    pushDir(part);
  }
  if (process.env.NOCA_SKILLS_DIR && process.env.NOCA_SKILLS_DIR.trim()) {
    pushDir(process.env.NOCA_SKILLS_DIR);
  }
  if (homeDir) {
    const manifestPath = path.join(homeDir, ".search-first-install.json");
    if (fs.existsSync(manifestPath)) {
      try {
        const man = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        if (Array.isArray(man?.installedAgents)) {
          for (const ag of man.installedAgents) {
            if (ag?.skillsDir && !ag.isWorkspace) pushDir(ag.skillsDir);
          }
        }
      } catch {
        // ignore malformed manifest
      }
    }

    // Safe shallow auto-discovery strictly contained inside $HOME (never follows symlinks outside $HOME)
    if (fs.existsSync(homeDir)) {
      let realHome = "";
      try {
        realHome = fs.realpathSync(homeDir);
      } catch {
        realHome = "";
      }
      if (realHome) {
        const normHome = process.platform === "win32" ? realHome.toLowerCase() : realHome;
        const homeWithSep = normHome.endsWith(path.sep) ? normHome : normHome + path.sep;
        const pushContainedHomeSkillDir = (candidate) => {
          if (!fs.existsSync(candidate)) return;
          try {
            const realCand = fs.realpathSync(candidate);
            if (!fs.statSync(realCand).isDirectory()) return;
            const normCand = process.platform === "win32" ? realCand.toLowerCase() : realCand;
            if (normCand === normHome || normCand.startsWith(homeWithSep)) {
              pushDir(realCand);
            }
          } catch {
            // skip unreadable or broken candidate
          }
        };

        pushContainedHomeSkillDir(path.join(homeDir, "skills"));
        pushContainedHomeSkillDir(path.join(homeDir, "skill-vault"));
        pushContainedHomeSkillDir(path.join(homeDir, "custom-skills"));

        let topEntries = [];
        try {
          topEntries = fs.readdirSync(homeDir, { withFileTypes: true });
        } catch {
          topEntries = [];
        }
        for (const entry of topEntries) {
          if (!entry.isDirectory()) continue;
          if (HOME_DISCOVERY_SKIP.has(entry.name.toLowerCase())) continue;
          const base = path.join(homeDir, entry.name);
          pushContainedHomeSkillDir(path.join(base, "skills"));
          pushContainedHomeSkillDir(path.join(base, "skill-vault"));
          pushContainedHomeSkillDir(path.join(base, "custom-skills"));
          pushContainedHomeSkillDir(path.join(base, "workspace", "skills"));
          pushContainedHomeSkillDir(path.join(base, "workspace", "custom-skills"));
        }

        for (const xdgBase of [path.join(homeDir, ".config"), path.join(homeDir, ".local", "share")]) {
          if (!fs.existsSync(xdgBase)) continue;
          let xdgEntries = [];
          try {
            xdgEntries = fs.readdirSync(xdgBase, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const entry of xdgEntries) {
            if (!entry.isDirectory()) continue;
            if (HOME_DISCOVERY_SKIP.has(entry.name.toLowerCase())) continue;
            const base = path.join(xdgBase, entry.name);
            pushContainedHomeSkillDir(path.join(base, "skills"));
            pushContainedHomeSkillDir(path.join(base, "skill-vault"));
            pushContainedHomeSkillDir(path.join(base, "custom-skills"));
          }
        }
      }
    }
  }
  return dirs;
}

export function getAllowedSkillRoots(homeDir = os.homedir(), cwd = process.cwd(), extraRoots = []) {
  const dynamicDirs = discoverDynamicSkillDirs(homeDir);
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
    path.join(homeDir, ".muse", "skills"),
    path.join(homeDir, ".muse", "skill-vault"),
    path.join(homeDir, ".muse", "custom-skills"),
    path.join(homeDir, ".config", "muse", "skills"),
    path.join(homeDir, ".config", "agents", "skills"),
    path.join(homeDir, ".config", "opencode", "skills"),
    path.join(homeDir, ".config", "claude", "skills"),
    path.join(homeDir, ".config", "goose", "skills"),
    path.join(homeDir, ".config", "goose", "skill-vault"),
    path.join(homeDir, ".claude", "plugins"),
    path.join(homeDir, ".muse", "plugins"),
    path.join(homeDir, ".cursor", "plugins"),
    path.join(homeDir, ".agents", "plugins"),
    path.join(homeDir, ".codex", "skills"),
    path.join(homeDir, ".codex", "skill-vault"),
    path.join(homeDir, ".cline", "skills"),
    path.join(homeDir, ".roo", "skills"),
    path.join(homeDir, ".kilocode", "skills"),
    path.join(homeDir, ".opencode", "skills"),
    path.join(homeDir, ".copilot", "skills"),
    path.join(homeDir, ".goose", "skills"),
    path.join(homeDir, ".goose", "skill-vault"),
    path.join(homeDir, ".kiro", "skills"),
    path.join(homeDir, ".trae", "skills"),
    path.join(homeDir, ".continue", "skills"),
    path.join(homeDir, ".junie", "skills"),
    path.join(homeDir, ".openhands", "skills"),
    path.join(homeDir, ".aider-desk", "skills"),
    path.join(homeDir, ".openclaw", "skills"),
    path.join(homeDir, ".noca-agent", "skills"),
    ...dynamicDirs,
    ...extraRoots
  ];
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
          { file: path.join(homeDir, ".muse", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".trae", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".continue", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".junie", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".openhands", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".aider-desk", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".openclaw", "skills", cleanId, "SKILL.md"), roots: allowedRoots },
          { file: path.join(homeDir, ".noca-agent", "skills", cleanId, "SKILL.md"), roots: allowedRoots }
        );
        for (const dynDir of [...discoverDynamicSkillDirs(homeDir), ...extraRoots]) {
          candidates.push({
            file: path.join(path.resolve(dynDir), cleanId, "SKILL.md"),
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

function splitMarkdownSections(body) {
  const lines = String(body || "").split(/\r?\n/);
  const sections = [];
  let currentHeading = "intro";
  let currentLines = [];
  let inCode = false;

  const flush = () => {
    const content = currentLines.join("\n").trim();
    if (content) sections.push({ heading: currentHeading, content });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) inCode = !inCode;
    if (!inCode) {
      const h = trimmed.match(/^#{2,3}\s+(.+)/);
      if (h) {
        flush();
        currentHeading = h[1].replace(/[*_`]/g, "").trim();
        currentLines = [];
        continue;
      }
    }
    currentLines.push(line);
  }
  flush();
  return sections;
}

/**
 * Extracts only contract-relevant capsule sections (contract summary, core rules,
 * best task-matched section, and verification checklist) with exact token-savings
 * measurement vs loading the full SKILL.md.
 */
export function extractSkillCapsule(skillFilePath, { query = "", taskSignals = null, maxChars = 1400 } = {}) {
  if (!skillFilePath || !fs.existsSync(skillFilePath)) {
    return {
      text: "",
      fullChars: 0,
      capsuleChars: 0,
      fullTokens: 0,
      capsuleTokens: 0,
      tokensSaved: 0,
      savedPct: 0,
      sectionsIncluded: [],
      nextOffset: 0
    };
  }
  const raw = fs.readFileSync(skillFilePath, "utf8");
  const fullChars = raw.length;
  const fullTokens = estimateTokens(raw);
  const body = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const contractParsed = parseSkillContract(raw, {
    skillId: path.basename(path.dirname(skillFilePath)),
    filePath: skillFilePath
  });

  const parts = [];
  const sectionsIncluded = [];
  let budgetLeft = Math.max(300, Number(maxChars) || 1400);

  // 1. Compact contract summary
  if (contractParsed.hasContract && contractParsed.contract) {
    const c = contractParsed.contract;
    const reqList = [
      ...(c.requires?.files || []),
      ...(c.requires?.tools || []),
      ...(c.requires?.skills || [])
    ];
    const prodList = [
      ...(c.produces?.files || []),
      ...(c.produces?.artifacts || [])
    ];
    const verIds = (c.verify || []).map((v) => `${v.id}(${v.kind})`);
    const lines = ["[CONTRACT]"];
    if (reqList.length) lines.push(`requires: ${reqList.join(", ")}`);
    if (prodList.length) lines.push(`produces: ${prodList.join(", ")}`);
    if (verIds.length) lines.push(`verify: ${verIds.join(", ")}`);
    const block = lines.join("\n").slice(0, Math.min(280, budgetLeft));
    if (lines.length > 1 && block) {
      parts.push(block);
      sectionsIncluded.push("contract");
      budgetLeft -= block.length + 2;
    }
  }

  // 2. Core execution rules
  if (budgetLeft > 120) {
    const coreBudget = Math.min(420, Math.floor(budgetLeft * 0.45));
    const core = extractSkillCore(skillFilePath, { maxChars: coreBudget, compact: true });
    if (core) {
      const block = `[CORE]\n${core}`;
      parts.push(block);
      sectionsIncluded.push("core");
      budgetLeft -= block.length + 2;
    }
  }

  // 3. Best task-matched H2/H3 section
  const signalText = [
    query,
    ...(Array.isArray(taskSignals?.files) ? taskSignals.files : []),
    ...(Array.isArray(taskSignals?.recent_errors) ? taskSignals.recent_errors : []),
    ...(Array.isArray(taskSignals?.signals) ? taskSignals.signals : [])
  ]
    .join(" ")
    .toLowerCase();
  const qTokens = new Set((signalText.match(/[a-z0-9\u0600-\u06ff_-]{3,}/g) || []).filter(Boolean));
  if (qTokens.size > 0 && budgetLeft > 160) {
    const sections = splitMarkdownSections(body).filter(
      (s) =>
        s.heading !== "intro" &&
        !VERIFICATION_HEADING_RE.test(s.heading) &&
        !/^(?:core(?:\s+execution)?\s+rules|overview|when to use)$/i.test(s.heading)
    );
    let best = null;
    let bestHits = 0;
    for (const s of sections) {
      const hay = `${s.heading} ${s.content}`.toLowerCase();
      let hits = 0;
      for (const tok of qTokens) {
        if (hay.includes(tok)) hits++;
      }
      if (hits > bestHits) {
        bestHits = hits;
        best = s;
      }
    }
    if (best && bestHits > 0) {
      const secBudget = Math.min(480, budgetLeft - 140);
      if (secBudget >= 80) {
        const clipped = best.content
          .replace(/```[\s\S]*?contract[\s\S]*?```/gi, "")
          .trim()
          .slice(0, secBudget);
        if (clipped) {
          const block = `[MATCHED: ${best.heading}]\n${clipped}`;
          parts.push(block);
          sectionsIncluded.push(`matched:${best.heading}`);
          budgetLeft -= block.length + 2;
        }
      }
    }
  }

  // 4. Verification checklist
  if (budgetLeft > 100) {
    const ver = extractSkillVerification(skillFilePath, { maxChars: Math.min(450, budgetLeft) });
    if (ver) {
      parts.push(ver);
      sectionsIncluded.push("verification");
    }
  }

  let bodyText = parts.join("\n\n").trim();
  if (!bodyText) {
    bodyText = raw.slice(0, Math.min(fullChars, maxChars));
    sectionsIncluded.push("head");
  }
  const preliminaryTokens = estimateTokens(bodyText);
  const provisionalSavedPct =
    fullTokens > 0 ? Math.max(0, Number((((fullTokens - preliminaryTokens) / fullTokens) * 100).toFixed(1))) : 0;
  const footer = `\n\n[CAPSULE: ~${preliminaryTokens} tok vs ${fullTokens} tok full (${provisionalSavedPct}% saved) | pass section='full' offset=0 for full SKILL.md]`;
  const text = bodyText.length < fullChars ? bodyText + footer : bodyText;
  const capsuleChars = text.length;
  const capsuleTokens = estimateTokens(text);
  const tokensSaved = Math.max(0, fullTokens - capsuleTokens);
  const savedPct = fullTokens > 0 ? Math.max(0, Number(((tokensSaved / fullTokens) * 100).toFixed(1))) : 0;

  return {
    text,
    fullChars,
    capsuleChars,
    fullTokens,
    capsuleTokens,
    tokensSaved,
    savedPct,
    sectionsIncluded,
    nextOffset: bodyText.length < fullChars ? 0 : fullChars
  };
}

export function measureCapsuleSavings(skillFilePaths = [], opts = {}) {
  const rows = [];
  let totalFull = 0;
  let totalCapsule = 0;
  for (const fp of skillFilePaths) {
    if (!fp || !fs.existsSync(fp)) continue;
    const cap = extractSkillCapsule(fp, opts);
    rows.push({
      skill: path.basename(path.dirname(fp)),
      fullTokens: cap.fullTokens,
      capsuleTokens: cap.capsuleTokens,
      tokensSaved: cap.tokensSaved,
      savedPct: cap.savedPct
    });
    totalFull += cap.fullTokens;
    totalCapsule += cap.capsuleTokens;
  }
  const totalSaved = Math.max(0, totalFull - totalCapsule);
  return {
    skillsMeasured: rows.length,
    totalFullTokens: totalFull,
    totalCapsuleTokens: totalCapsule,
    totalTokensSaved: totalSaved,
    overallSavedPct: totalFull > 0 ? Number(((totalSaved / totalFull) * 100).toFixed(1)) : 0,
    rows
  };
}
