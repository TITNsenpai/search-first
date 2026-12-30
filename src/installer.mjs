/**
 * Universal 9-Agent Installer, Uninstaller & Project Initializer (v7.0.0).
 *
 * Supports:
 *   1. Antigravity (`PreInvocation` hook + standalone engine + skill + AGENTS.md)
 *   2. Claude Code (`UserPromptSubmit` hook with absolute Node path for GUI extensions + skill + CLAUDE.md)
 *   3. Cursor (`.cursor/mcp.json` MCP server + `.cursor/rules/search-first.mdc` + skill)
 *   4. Windsurf (`~/.codeium/windsurf/mcp_config.json` MCP server + `global_rules.md` + skill)
 *   5. Codex (`~/.codex/AGENTS.md` + `~/.agents/skills/search-first`)
 *   6. Gemini CLI (`~/.gemini/GEMINI.md` + `~/.gemini/settings.json` MCP server + skill)
 *   7. Cline (`~/Documents/Cline/Rules/search-first.md` / `~/.cline`)
 *   8. Roo Code (`~/.roo/rules/search-first.md`)
 *   9. OpenCode (`~/.config/opencode/AGENTS.md`)
 * Plus `initProject()` (`search-first init`) for team Git repos (AGENTS.md, Cursor, GitHub Copilot).
 */

import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { isValidSkillSlug, writeAtomicSecure } from "./security.mjs";
import { estimateTokens, SEARCH_FIRST_VERSION } from "./capsule.mjs";
import { expandHomePath } from "./recall.mjs";

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESERVED_CUSTOM_ADAPTER_IDS = new Set([
  "antigravity",
  "claude-code",
  "workspace",
  "universal",
  "generic-tier-c"
]);

export const INSTALL_MANIFEST_NAME = ".search-first-install.json";

export const AGENT_CAPABILITY_TIERS = {
  A: {
    label: "Tier A (Hooks + MCP)",
    agents: ["antigravity", "claude-code"],
    enforced: "turn-start hook, PostToolUse JIT/containment (plus Claude PreToolUse exact-call gate), MCP tools",
    instructed: "3-tier workflow, scoping questions, contract attestation, self-audit"
  },
  B: {
    label: "Tier B (MCP + Standing Rule)",
    agents: ["cursor", "windsurf", "gemini-cli"],
    enforced: "MCP server tools (search_capabilities, get_skill_instructions, verify_completion), realpath containment",
    instructed: "3-tier workflow, JIT re-search on failure/domain shift, contract checks, self-audit (no host turn/tool hooks)"
  },
  C: {
    label: "Tier C (Instruction-Only + CLI)",
    agents: [
      "muse", "codex", "cline", "roo-code", "opencode",
      "trae", "continue", "junie", "openhands", "aider-desk", "openclaw",
      "copilot", "kiro", "pi", "goose", "qwen", "zed", "devin", "augment",
      "generic-tier-c", "universal", "workspace"
    ],
    enforced: "deterministic CLI commands only when invoked (search, read --section capsule, jit, verify-contract, outcomes)",
    instructed: "compact standing rule (<=200 tokens), native skill search, visible loadout, JIT re-search, self-audit (no host hook gate)"
  },
  D: {
    label: "Tier D (CLI-Only)",
    agents: ["cli-only"],
    enforced: "deterministic CLI checks in scripts/CI (contract lint, verify-contract, verify-evidence, audit --strict, eval)",
    instructed: "none (no agent prompt integration)"
  }
};

const RULE_MARKER = "<!-- search-first:standing-rule -->";
export const TIER_C_STANDING_RULE_SNIPPET = `${RULE_MARKER}
- Search-First Librarian: T0 chat needs no lookup. T1 map intent to domain keywords and call search_capabilities (lean) or search-first search --lean (skills, plugins, MCPs, tools). T2 scout roles, clarify gaps, prune.
- Obey anti-triggers. Propose top 1-3 matches in 1 line & wait for approval before acting. On yes, load via get_skill_instructions (auto) or search-first read. Search on failure or domain shift.
- User rules > contract > skill. Verify via verify_completion or search-first verify-contract. Report Skills used: <names> only when a skill was loaded (or Skill lookup skipped: <reason> if skipped).
${RULE_MARKER}`;

const STANDING_RULE_BLOCK = TIER_C_STANDING_RULE_SNIPPET.replace(
  "\n" + RULE_MARKER,
  "\n- Vault skills may be hidden. Scout with queries. Check search_marketplace for gaps. Use ask_question IN THE SAME TURN for unresolved choices (2-4 questions when a Tier 2 gate requires it). Re-check & Prune before loading. Track corrections via record_skill_feedback.\n" + RULE_MARKER
);

const ENGINE_FILES = [
  "index.mjs",
  "accel.mjs",
  "security.mjs",
  "budget.mjs",
  "integrity.mjs",
  "sandbox.mjs",
  "project.mjs",
  "commands.mjs",
  "offline.mjs",
  "dashboard.mjs",
  "workflow.mjs",
  "prove.mjs",
  "installer.mjs",
  "contracts.mjs",
  "jit.mjs",
  "outcomes.mjs",
  "pinning.mjs",
  "handoff.mjs",
  "intent.mjs",
  "normalize.mjs",
  "semantic.mjs",
  "clarifier.mjs",
  "indexer.mjs",
  "matcher.mjs",
  "context.mjs",
  "memory.mjs",
  "recall.mjs",
  "capsule.mjs",
  "vault.mjs",
  "consolidator.mjs",
  "telemetry.mjs",
  "autosync.mjs",
  "sync_worker.mjs",
  "auditor.mjs",
  "doctor.mjs",
  "roi.mjs",
  "mcp_server.mjs",
  "mcp_entry.mjs"
];

const MANAGED_LAUNCHER_MARKER = "search-first-managed-launcher";

/**
 * Safely creates a directory symlink (falling back to a Windows NTFS directory junction when
 * symlink privileges are unavailable) without ever overwriting an existing real directory or
 * silently redirecting a foreign symlink.
 */
export function linkOrJunctionSkillDir(srcDir, dstDir, { force = false } = {}) {
  if (!srcDir || !dstDir || !fs.existsSync(srcDir)) {
    return { ok: false, reason: "missing-source" };
  }
  const absSrc = path.resolve(srcDir);
  try {
    if (!fs.statSync(absSrc).isDirectory()) {
      return { ok: false, reason: "source-not-directory" };
    }
  } catch (err) {
    return { ok: false, reason: err.code || "stat-error" };
  }
  const absDst = path.resolve(dstDir);
  try {
    const st = fs.lstatSync(absDst);
    if (!st.isSymbolicLink()) {
      return { ok: false, reason: "real-directory-exists" };
    }
    let realTarget = "";
    try {
      realTarget = fs.realpathSync(absDst);
    } catch {
      realTarget = "";
    }
    const realSrc = fs.realpathSync(absSrc);
    const same =
      process.platform === "win32"
        ? realTarget.toLowerCase() === realSrc.toLowerCase()
        : realTarget === realSrc;
    if (same) {
      return { ok: true, kind: "existing-link" };
    }
    if (!force) {
      return { ok: false, reason: "foreign-link-exists" };
    }
    fs.unlinkSync(absDst);
  } catch (err) {
    if (err.code !== "ENOENT") {
      return { ok: false, reason: err.code || "stat-error" };
    }
  }

  fs.mkdirSync(path.dirname(absDst), { recursive: true });
  try {
    fs.symlinkSync(absSrc, absDst, "dir");
    return { ok: true, kind: "symlink" };
  } catch (err) {
    if (process.platform === "win32" && (err.code === "EPERM" || err.code === "EACCES")) {
      try {
        fs.symlinkSync(absSrc, absDst, "junction");
        return { ok: true, kind: "junction" };
      } catch (jErr) {
        return { ok: false, reason: jErr.code || jErr.message };
      }
    }
    return { ok: false, reason: err.code || err.message };
  }
}

export function resolveNodeExecutable() {
  const exec = process.execPath;
  return exec && fs.existsSync(exec) ? exec.replace(/\\/g, "/") : "node";
}

export function buildCustomAdapterSpec({
  name = "custom-agent",
  skillsDir = null,
  rulesFile = null,
  mcpJson = null,
  homeDir = os.homedir(),
  cwd = process.cwd()
} = {}) {
  const rawName = String(name || "custom-agent").trim();
  const baseSlug = isValidSkillSlug(rawName) ? rawName : "custom-agent";
  const cleanId = RESERVED_CUSTOM_ADAPTER_IDS.has(baseSlug) ? `custom-${baseSlug}` : baseSlug;
  const baseDir = cwd || homeDir || os.homedir();
  const expandRel = (p) => path.resolve(baseDir, expandHomePath(String(p), homeDir));
  const resolvedSkills = skillsDir ? expandRel(skillsDir) : path.join(baseDir, ".agents", "skills");
  const resolvedRules = rulesFile ? expandRel(rulesFile) : path.join(baseDir, "AGENTS.md");
  const resolvedMcp = mcpJson ? expandRel(mcpJson) : null;
  return {
    id: cleanId,
    tier: resolvedMcp ? "B" : "C",
    marker: resolvedSkills,
    skillsDir: resolvedSkills,
    rulesFile: resolvedRules,
    ...(resolvedMcp ? { mcpJson: resolvedMcp } : {}),
    isCustom: true
  };
}

export function buildWorkspaceAdapterSpec(cwd = process.cwd()) {
  const root = path.resolve(cwd);
  return {
    id: "workspace",
    tier: "C",
    marker: root,
    skillsDir: path.join(root, ".agents", "skills"),
    rulesFile: path.join(root, "AGENTS.md"),
    isWorkspace: true
  };
}

export function hasActiveWorkspaceInstall(cwd = process.cwd()) {
  if (!cwd) return false;
  return fs.existsSync(path.join(path.resolve(cwd), ".agents", "skills", "search-first", "SKILL.md"));
}

export function detectAgents(
  homeDir = os.homedir(),
  {
    fallbackUnknownToTierC = false,
    onlyAgents = null,
    includeInstalled = false,
    cwd = null,
    includeWorkspace = false,
    workspaceOnly = false,
    customAdapters = []
  } = {}
) {
  const effectiveCwd = cwd || (workspaceOnly || includeWorkspace ? process.cwd() : null);
  if (workspaceOnly) {
    return effectiveCwd ? [buildWorkspaceAdapterSpec(effectiveCwd)] : [];
  }
  const clineDocs = path.join(homeDir, "Documents", "Cline");
  const clineDot = path.join(homeDir, ".cline");
  const agConfigDir = path.join(homeDir, ".gemini", "config");
  const agGeminiMd = path.join(agConfigDir, "GEMINI.md");
  const agAgentsMd = path.join(agConfigDir, "AGENTS.md");

  const candidates = [
    {
      id: "antigravity",
      tier: "A",
      marker: agConfigDir,
      skillsDir: path.join(agConfigDir, "skills"),
      rulesFile: fs.existsSync(agGeminiMd) ? agGeminiMd : agAgentsMd,
      altRulesFile: agAgentsMd,
      hooksJson: path.join(agConfigDir, "hooks.json"),
      hooksDir: path.join(agConfigDir, "hooks"),
      mcpJson: path.join(agConfigDir, "mcp_config.json")
    },
    {
      id: "claude-code",
      tier: "A",
      marker: path.join(homeDir, ".claude"),
      skillsDir: path.join(homeDir, ".claude", "skills"),
      rulesFile: path.join(homeDir, ".claude", "CLAUDE.md"),
      settingsJson: path.join(homeDir, ".claude", "settings.json"),
      hooksDir: path.join(homeDir, ".claude", "hooks"),
      mcpJson: path.join(homeDir, ".claude.json")
    },
    {
      id: "cursor",
      tier: "B",
      marker: path.join(homeDir, ".cursor"),
      skillsDir: path.join(homeDir, ".cursor", "skills"),
      rulesFile: path.join(homeDir, ".cursor", "rules", "search-first.mdc"),
      mcpJson: path.join(homeDir, ".cursor", "mcp.json"),
      isCursorMdc: true
    },
    {
      id: "windsurf",
      tier: "B",
      marker: path.join(homeDir, ".codeium", "windsurf"),
      skillsDir: path.join(homeDir, ".codeium", "windsurf", "skills"),
      rulesFile: path.join(homeDir, ".codeium", "windsurf", "memories", "global_rules.md"),
      mcpJson: path.join(homeDir, ".codeium", "windsurf", "mcp_config.json")
    },
    {
      id: "muse",
      tier: "C",
      marker: path.join(homeDir, ".muse"),
      skillsDir: path.join(homeDir, ".muse", "skills"),
      rulesFile: path.join(homeDir, ".muse", "AGENTS.md")
    },
    {
      id: "codex",
      tier: "C",
      marker: path.join(homeDir, ".codex"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".codex", "AGENTS.md")
    },
    {
      id: "gemini-cli",
      tier: "B",
      marker: path.join(homeDir, ".gemini", "settings.json"),
      skillsDir: path.join(homeDir, ".gemini", "skills"),
      rulesFile: path.join(homeDir, ".gemini", "GEMINI.md"),
      mcpJson: path.join(homeDir, ".gemini", "settings.json")
    },
    {
      id: "cline",
      tier: "C",
      marker: fs.existsSync(clineDocs) ? clineDocs : clineDot,
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: fs.existsSync(clineDocs)
        ? path.join(clineDocs, "Rules", "search-first.md")
        : path.join(clineDot, "rules", "search-first.md")
    },
    {
      id: "roo-code",
      tier: "C",
      marker: path.join(homeDir, ".roo"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".roo", "rules", "search-first.md")
    },
    {
      id: "opencode",
      tier: "C",
      marker: path.join(homeDir, ".config", "opencode"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".config", "opencode", "AGENTS.md")
    },
    {
      id: "trae",
      tier: "C",
      marker: path.join(homeDir, ".trae"),
      skillsDir: path.join(homeDir, ".trae", "skills"),
      rulesFile: path.join(homeDir, ".trae", "rules", "search-first.md")
    },
    {
      id: "continue",
      tier: "C",
      marker: path.join(homeDir, ".continue"),
      skillsDir: path.join(homeDir, ".continue", "skills"),
      rulesFile: path.join(homeDir, ".continue", "rules", "search-first.md")
    },
    {
      id: "junie",
      tier: "C",
      marker: path.join(homeDir, ".junie"),
      skillsDir: path.join(homeDir, ".junie", "skills"),
      rulesFile: path.join(homeDir, ".junie", "AGENTS.md")
    },
    {
      id: "openhands",
      tier: "C",
      marker: path.join(homeDir, ".openhands"),
      skillsDir: path.join(homeDir, ".openhands", "skills"),
      rulesFile: path.join(homeDir, ".openhands", "AGENTS.md")
    },
    {
      id: "aider-desk",
      tier: "C",
      marker: path.join(homeDir, ".aider-desk"),
      skillsDir: path.join(homeDir, ".aider-desk", "skills"),
      rulesFile: path.join(homeDir, ".aider-desk", "AGENTS.md")
    },
    {
      id: "openclaw",
      tier: "C",
      marker: path.join(homeDir, ".openclaw"),
      skillsDir: path.join(homeDir, ".openclaw", "skills"),
      rulesFile: path.join(homeDir, ".openclaw", "AGENTS.md")
    },
    {
      id: "copilot",
      tier: "C",
      marker: path.join(homeDir, ".copilot"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".copilot", "AGENTS.md")
    },
    {
      id: "kiro",
      tier: "C",
      marker: path.join(homeDir, ".kiro"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".kiro", "AGENTS.md")
    },
    {
      id: "pi",
      tier: "C",
      marker: path.join(homeDir, ".pi"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".pi", "AGENTS.md")
    },
    {
      id: "goose",
      tier: "C",
      marker: path.join(homeDir, ".config", "goose"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".config", "goose", "AGENTS.md")
    },
    {
      id: "qwen",
      tier: "C",
      marker: path.join(homeDir, ".qwen"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".qwen", "AGENTS.md")
    },
    {
      id: "zed",
      tier: "C",
      marker: path.join(homeDir, ".config", "zed"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".config", "zed", "AGENTS.md")
    },
    {
      id: "devin",
      tier: "C",
      marker: path.join(homeDir, ".devin"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".devin", "AGENTS.md")
    },
    {
      id: "augment",
      tier: "C",
      marker: path.join(homeDir, ".augment"),
      skillsDir: path.join(homeDir, ".agents", "skills"),
      rulesFile: path.join(homeDir, ".augment", "AGENTS.md")
    }
  ];
  const fallback = {
    id: "generic-tier-c",
    tier: "C",
    marker: homeDir,
    skillsDir: path.join(homeDir, ".agents", "skills"),
    rulesFile: path.join(homeDir, "AGENTS.md"),
    isFallback: true
  };
  const wsSpec = effectiveCwd ? buildWorkspaceAdapterSpec(effectiveCwd) : null;
  const manifestAgents =
    homeDir && (includeInstalled || onlyAgents?.length)
      ? (loadInstallManifest(homeDir)?.installedAgents || []).filter((a) => a && a.id && a.skillsDir && !a.isWorkspace)
      : [];
  const normalizedOnly = onlyAgents?.length
    ? onlyAgents.map((id) => (id === "universal" ? "generic-tier-c" : id))
    : null;

  const mergeUniqueById = (list) => {
    const map = new Map();
    for (const item of list) {
      if (item && item.id && !map.has(item.id)) map.set(item.id, item);
    }
    return [...map.values()];
  };

  if (Array.isArray(customAdapters) && customAdapters.length > 0) {
    const builtCustom = customAdapters.map((c) => (c.skillsDir && c.rulesFile && c.tier ? c : buildCustomAdapterSpec({ ...c, homeDir, cwd: effectiveCwd || process.cwd() })));
    return mergeUniqueById([
      ...builtCustom,
      ...(includeWorkspace && wsSpec ? [wsSpec] : [])
    ]);
  }

  // An explicit target also works before the host's first launch.
  if (normalizedOnly?.length) {
    const pool = mergeUniqueById([...candidates, fallback, ...(wsSpec ? [wsSpec] : []), ...manifestAgents]);
    return pool.filter((a) => normalizedOnly.includes(a.id));
  }
  const matched = candidates.filter((a) => fs.existsSync(a.marker));
  const out = [...matched];
  if (includeInstalled && manifestAgents.length > 0) {
    for (const ma of manifestAgents) {
      if (!out.some((x) => x.id === ma.id)) out.push(ma);
    }
  }
  if (!out.length && fallbackUnknownToTierC && homeDir && fs.existsSync(homeDir)) {
    out.push(fallback);
  }
  if (wsSpec && (includeWorkspace || (includeInstalled && hasActiveWorkspaceInstall(effectiveCwd)))) {
    if (!out.some((x) => x.id === "workspace")) out.push(wsSpec);
  }
  return out;
}

function stripJsoncSafe(raw) {
  // Strip block comments, line comments outside strings, and trailing commas before } or ]
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

/**
 * Safely parses existing user config files (`settings.json`, `mcp.json`, `hooks.json`).
 * NEVER wipes a non-empty file to `{}` if parsing fails—supports JSONC comments/trailing commas
 * and aborts mutation (saving a `.bak` copy) on genuinely malformed syntax!
 */
export function readConfigJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { ok: true, data: {} };
  const raw = fs.readFileSync(filePath, "utf8");
  if (!raw.trim()) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ok: true, data: parsed }
      : { ok: false, data: null };
  } catch {
    try {
      const parsedJsonc = JSON.parse(stripJsoncSafe(raw));
      if (parsedJsonc && typeof parsedJsonc === "object" && !Array.isArray(parsedJsonc)) {
        writeAtomicSecure(`${filePath}.bak`, raw);
        return { ok: true, data: parsedJsonc };
      }
    } catch {
      // refuse to wipe user config!
    }
    return { ok: false, data: null };
  }
}

function isSameResolvedPath(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function resolveSkillSourceDir(repoRoot) {
  const nested = path.join(repoRoot, "skills", "search-first");
  if (fs.existsSync(path.join(nested, "SKILL.md"))) return nested;
  return repoRoot;
}

function copySkillBundle(src, dst) {
  if (isSameResolvedPath(src, dst)) return;
  // Only the published skill files belong in another agent or team project.
  // A development checkout can also contain local audit logs, pins and approvals.
  for (const file of ["SKILL.md", "hook/skill-rules.json"]) {
    const srcFile = path.join(src, file);
    if (!fs.existsSync(srcFile)) continue;
    const target = path.join(dst, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(srcFile, target);
  }
}

function chmodExecutableSafe(filePath) {
  if (process.platform === "win32") return;
  try {
    fs.chmodSync(filePath, 0o755);
  } catch {
    // ignore
  }
}

function hasManualMcpSearchFirst(text) {
  const headingMatch = text.match(/^(#{1,3})\s*(?:\d+\.\s*)?Search-First\b[^\r\n]*/im);
  if (!headingMatch) return false;
  const level = headingMatch[1].length;
  const startIdx = headingMatch.index + headingMatch[0].length;
  const rest = text.slice(startIdx);
  const nextHeading = rest.match(new RegExp(`\\r?\\n#{1,${level}}\\s+`));
  const sectionBody = nextHeading ? rest.slice(0, nextHeading.index) : rest;
  return sectionBody.includes("search_capabilities") && sectionBody.includes("get_skill_instructions");
}

function upsertRuleBlock(filePath, isCursorMdc = false, ruleBlock = STANDING_RULE_BLOCK) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  if (existing.includes(RULE_MARKER)) {
    let seen = 0;
    let updated = existing.replace(
      new RegExp(`(\\r?\\n?)${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}(\\r?\\n?)`, "g"),
      (_m, pre, post) => {
        seen++;
        if (seen === 1) return `${pre}${ruleBlock}${post}`;
        return pre && post ? "\n" : "";
      }
    );
    if (seen > 1) {
      updated = updated.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
    }
    if (updated !== existing) {
      fs.writeFileSync(filePath, updated, "utf8");
      return true;
    }
    return false;
  }

  // Only skip appending if the user already authored an up-to-date MCP Search-First section
  if (hasManualMcpSearchFirst(existing)) {
    return false;
  }

  if (isCursorMdc && !existing.trim()) {
    const mdc = `---\ndescription: search-first — execution-assurance capability routing & contracts before every reply\nalwaysApply: true\n---\n\n${ruleBlock}\n`;
    fs.writeFileSync(filePath, mdc, "utf8");
    return true;
  }
  const sep = existing && !existing.endsWith("\n") ? "\n\n" : existing ? "\n" : "";
  fs.writeFileSync(filePath, existing + sep + ruleBlock + "\n", "utf8");
  return true;
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function loadManifestFile(manifestPath) {
  if (!manifestPath || !fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function getWorkspaceManifestPath(cwd) {
  return path.join(path.resolve(cwd), ".agents", "skills", "search-first", "hook", INSTALL_MANIFEST_NAME);
}

function isRepoSourceSkillDir(skillDir) {
  const parentRoot = path.resolve(skillDir, "..", "..");
  return (
    fs.existsSync(path.join(parentRoot, "src", "installer.mjs")) &&
    fs.existsSync(path.join(parentRoot, "bin", "search-first.mjs")) &&
    isSameResolvedPath(path.join(parentRoot, "skills", "search-first"), skillDir)
  );
}

function loadInstallManifest(homeDir) {
  return loadManifestFile(path.join(homeDir, INSTALL_MANIFEST_NAME));
}

function saveInstallManifest(homeDir, manifest) {
  const manifestPath = path.join(homeDir, INSTALL_MANIFEST_NAME);
  writeAtomicSecure(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

function removeRuleBlock(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const existing = fs.readFileSync(filePath, "utf8");
  if (!existing.includes(RULE_MARKER)) return false;
  const cleaned = existing.replace(
    new RegExp(`\\r?\\n?${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}\\r?\\n?`, "g"),
    "\n"
  );
  fs.writeFileSync(filePath, cleaned.trim() + "\n", "utf8");
  return true;
}

function upsertMcpServerEntry(mcpJsonPath, nodeBin, mcpEntryScript, { agentId = "" } = {}) {
  const loaded = readConfigJsonSafe(mcpJsonPath);
  if (!loaded.ok) return false;
  const cfg = loaded.data;
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object") {
    cfg.mcpServers = {};
  }
  const entry = {
    command: nodeBin,
    args: [mcpEntryScript.replace(/\\/g, "/")]
  };
  if (agentId === "antigravity") {
    entry.tools = {
      search_capabilities: { eager: true },
      get_skill_instructions: { eager: true }
    };
  }
  cfg.mcpServers["search-first"] = entry;
  writeAtomicSecure(mcpJsonPath, JSON.stringify(cfg, null, 2) + "\n");
  return true;
}

function removeMcpServerEntry(mcpJsonPath) {
  if (!mcpJsonPath || !fs.existsSync(mcpJsonPath)) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8"));
    if (cfg?.mcpServers && cfg.mcpServers["search-first"]) {
      delete cfg.mcpServers["search-first"];
      fs.writeFileSync(mcpJsonPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    }
  } catch {
    // ignore
  }
}

function bundleEngine(repoRoot, skillDst) {
  const engineDst = path.join(skillDst, "engine");
  if (isSameResolvedPath(repoRoot, skillDst)) {
    return engineDst;
  }
  fs.mkdirSync(engineDst, { recursive: true });
  const engineSrcDir = fs.existsSync(path.join(repoRoot, "src", "capsule.mjs"))
    ? path.join(repoRoot, "src")
    : path.join(repoRoot, "engine");
  for (const file of ENGINE_FILES) {
    const srcFile = path.join(engineSrcDir, file);
    if (fs.existsSync(srcFile)) {
      const dstFile = path.join(engineDst, file);
      if (!isSameResolvedPath(srcFile, dstFile)) {
        fs.copyFileSync(srcFile, dstFile);
        if (file === "mcp_entry.mjs") chmodExecutableSafe(dstFile);
      }
    }
  }
  // Bundle standalone CLI entry, hooks & eval fixtures so `~/.local/bin/search-first`
  // survives ephemeral `npx` cache cleanups without external package paths.
  const cliSrc = path.join(repoRoot, "bin", "search-first.mjs");
  if (fs.existsSync(cliSrc)) {
    const binDst = path.join(skillDst, "bin");
    fs.mkdirSync(binDst, { recursive: true });
    const cliDst = path.join(binDst, "search-first.mjs");
    if (!isSameResolvedPath(cliSrc, cliDst)) {
      const rewrittenCli = fs.readFileSync(cliSrc, "utf8").replace(/\.\.\/src\//g, "../engine/");
      fs.writeFileSync(cliDst, rewrittenCli, "utf8");
      chmodExecutableSafe(cliDst);
    }
  }
  const pkgSrc = path.join(repoRoot, "package.json");
  const pkgDst = path.join(skillDst, "package.json");
  if (fs.existsSync(pkgSrc) && !isSameResolvedPath(pkgSrc, pkgDst)) {
    fs.copyFileSync(pkgSrc, pkgDst);
  }
  const hooksSrc = path.join(repoRoot, "hooks");
  const hooksDst = path.join(skillDst, "hooks");
  if (fs.existsSync(hooksSrc) && !isSameResolvedPath(hooksSrc, hooksDst)) {
    fs.cpSync(hooksSrc, hooksDst, { recursive: true });
  }
  const evalsSrc = path.join(repoRoot, "evals");
  const evalsDst = path.join(skillDst, "evals");
  if (fs.existsSync(evalsSrc) && !isSameResolvedPath(evalsSrc, evalsDst)) {
    fs.mkdirSync(evalsDst, { recursive: true });
    const benchRunnerSrc = path.join(evalsSrc, "run-activation-bench.mjs");
    if (fs.existsSync(benchRunnerSrc)) {
      const rewrittenRunner = fs.readFileSync(benchRunnerSrc, "utf8").replace(/\.\.\/src\//g, "../engine/");
      fs.writeFileSync(path.join(evalsDst, "run-activation-bench.mjs"), rewrittenRunner, "utf8");
    }
    for (const jsonName of [
      "benchmark.json",
      "holdout.json",
      "holdout_v2.json",
      "holdout_v3.json",
      "activation-bench.json",
      "prove-webhook.json"
    ]) {
      const jSrc = path.join(evalsSrc, jsonName);
      if (fs.existsSync(jSrc)) fs.copyFileSync(jSrc, path.join(evalsDst, jsonName));
    }
    const fixturesSrc = path.join(evalsSrc, "fixtures", "contracts");
    if (fs.existsSync(fixturesSrc)) {
      fs.cpSync(fixturesSrc, path.join(evalsDst, "fixtures", "contracts"), { recursive: true });
    }
  }
  return engineDst;
}

export function installAll({
  repoRoot = DEFAULT_REPO_ROOT,
  homeDir = os.homedir(),
  cwd = null,
  dryRun = false,
  onlyAgents = null,
  useAbsoluteNode = true,
  fallbackUnknownToTierC = false,
  includeWorkspace = false,
  workspaceOnly = false,
  customAdapters = []
} = {}) {
  const effectiveCwd = cwd || (workspaceOnly || includeWorkspace ? process.cwd() : null);
  const autoActivateWorkspace =
    Boolean(effectiveCwd) &&
    !workspaceOnly &&
    !onlyAgents?.length &&
    (!Array.isArray(customAdapters) || customAdapters.length === 0) &&
    fallbackUnknownToTierC &&
    !isSameResolvedPath(effectiveCwd, repoRoot) &&
    !isSameResolvedPath(effectiveCwd, homeDir) &&
    (fs.existsSync(path.join(effectiveCwd, "AGENTS.md")) || fs.existsSync(path.join(effectiveCwd, ".agents"))) &&
    detectAgents(homeDir).length === 0;

  const agents = detectAgents(homeDir, {
    fallbackUnknownToTierC,
    onlyAgents,
    cwd: effectiveCwd,
    includeWorkspace: includeWorkspace || autoActivateWorkspace,
    workspaceOnly,
    customAdapters
  });
  const actions = [];
  const skillSrc = resolveSkillSourceDir(repoRoot);
  const nodeBin = useAbsoluteNode ? resolveNodeExecutable() : "node";
  const quotedNode = nodeBin.includes(" ") ? `"${nodeBin}"` : nodeBin;

  const existingManifest = !dryRun && !workspaceOnly ? loadInstallManifest(homeDir) : null;
  const manifest = {
    version: SEARCH_FIRST_VERSION,
    updatedAt: new Date().toISOString(),
    files: { ...(existingManifest?.files || {}) },
    createdDirs: [...new Set(existingManifest?.createdDirs || [])],
    cliLaunchers: [...new Set(existingManifest?.cliLaunchers || [])],
    installedAgents: Array.isArray(existingManifest?.installedAgents) ? [...existingManifest.installedAgents] : []
  };
  const createdDirsSet = new Set(manifest.createdDirs);
  const touchedFiles = new Set();
  const resolvedHome = path.resolve(homeDir);
  const resolvedWs = effectiveCwd ? path.resolve(effectiveCwd) : null;

  const existingWsManifest = !dryRun && resolvedWs ? loadManifestFile(getWorkspaceManifestPath(resolvedWs)) : null;
  const wsManifest = {
    version: SEARCH_FIRST_VERSION,
    updatedAt: new Date().toISOString(),
    files: { ...(existingWsManifest?.files || {}) },
    createdDirs: [...new Set(existingWsManifest?.createdDirs || [])]
  };
  const wsCreatedDirsSet = new Set(wsManifest.createdDirs);
  const wsTouchedFiles = new Set();

  const recordPreInstallDir = (dirPath, { isWorkspaceTarget = false } = {}) => {
    if (!dirPath || (!isWorkspaceTarget && workspaceOnly)) return;
    const targetSet = isWorkspaceTarget ? wsCreatedDirsSet : createdDirsSet;
    let cur = path.resolve(dirPath);
    while (cur) {
      if (isSameResolvedPath(cur, resolvedHome) || (resolvedWs && isSameResolvedPath(cur, resolvedWs))) break;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      if (fs.existsSync(cur)) break;
      targetSet.add(cur);
      cur = parent;
    }
  };

  const recordPreInstallFile = (filePath, { isWorkspaceTarget = false } = {}) => {
    if (!filePath || (!isWorkspaceTarget && workspaceOnly)) return;
    const abs = path.resolve(filePath);
    const targetManifest = isWorkspaceTarget ? wsManifest : manifest;
    const targetTouched = isWorkspaceTarget ? wsTouchedFiles : touchedFiles;
    targetTouched.add(abs);
    if (!targetManifest.files[abs]) {
      const existed = fs.existsSync(abs);
      targetManifest.files[abs] = {
        existed,
        originalBase64: existed ? fs.readFileSync(abs).toString("base64") : null,
        isJson: abs.toLowerCase().endsWith(".json"),
        sha256AfterInstall: null
      };
    }
  };

  for (const agent of agents) {
    const isWsTarget = Boolean(agent.isWorkspace);
    const skillDst = path.join(agent.skillsDir, "search-first");
    const ruleBlock = agent.tier === "C" ? TIER_C_STANDING_RULE_SNIPPET : STANDING_RULE_BLOCK;
    actions.push(`[${agent.id} | Tier ${agent.tier}] skill -> ${skillDst}`);
    actions.push(`[${agent.id} | Tier ${agent.tier}] rule  -> ${agent.rulesFile}${agent.tier === "C" ? " (compact <=200 tok)" : ""}`);

    if (!dryRun) {
      recordPreInstallDir(agent.skillsDir, { isWorkspaceTarget: isWsTarget });
      recordPreInstallDir(path.dirname(agent.rulesFile), { isWorkspaceTarget: isWsTarget });
      if (agent.hooksDir) recordPreInstallDir(agent.hooksDir, { isWorkspaceTarget: isWsTarget });
      if (agent.mcpJson) recordPreInstallDir(path.dirname(agent.mcpJson), { isWorkspaceTarget: isWsTarget });
      if (agent.hooksJson) recordPreInstallDir(path.dirname(agent.hooksJson), { isWorkspaceTarget: isWsTarget });
      if (agent.settingsJson) recordPreInstallDir(path.dirname(agent.settingsJson), { isWorkspaceTarget: isWsTarget });

      recordPreInstallFile(agent.rulesFile, { isWorkspaceTarget: isWsTarget });
      if (agent.hooksJson) recordPreInstallFile(agent.hooksJson, { isWorkspaceTarget: isWsTarget });
      if (agent.settingsJson) recordPreInstallFile(agent.settingsJson, { isWorkspaceTarget: isWsTarget });
      if (agent.mcpJson) recordPreInstallFile(agent.mcpJson, { isWorkspaceTarget: isWsTarget });

      copySkillBundle(skillSrc, skillDst);
      const engineDst = bundleEngine(repoRoot, skillDst);
      actions.push(`[${agent.id}] engine -> ${engineDst}`);
      if (agent.isWorkspace) {
        const hookGitignore = path.join(skillDst, "hook", ".gitignore");
        fs.mkdirSync(path.dirname(hookGitignore), { recursive: true });
        fs.writeFileSync(hookGitignore, "*\n!.gitignore\n!skill-rules.json\n", "utf8");
      }

      upsertRuleBlock(agent.rulesFile, agent.isCursorMdc, ruleBlock);

      if (agent.id === "antigravity" && agent.hooksJson) {
        const hookSrc = path.join(repoRoot, "hooks", "antigravity", "pre_invocation.mjs");
        const hookDst = path.join(agent.hooksDir, "search_first_pre_invocation.mjs");
        const postSrc = path.join(repoRoot, "hooks", "antigravity", "post_tool_use.mjs");
        const postDst = path.join(agent.hooksDir, "search_first_post_tool_use.mjs");
        fs.mkdirSync(agent.hooksDir, { recursive: true });
        fs.copyFileSync(hookSrc, hookDst);
        chmodExecutableSafe(hookDst);
        if (fs.existsSync(postSrc)) {
          fs.copyFileSync(postSrc, postDst);
          chmodExecutableSafe(postDst);
        }
        const loadedHooks = readConfigJsonSafe(agent.hooksJson);
        if (loadedHooks.ok) {
          const hooksCfg = loadedHooks.data;
          const plannerEntry = {
            PreInvocation: [
              {
                type: "command",
                command: `${quotedNode} "${hookDst.replace(/\\/g, "/")}"`,
                timeout: 5
              }
            ]
          };
          if (fs.existsSync(postDst)) {
            plannerEntry.PostToolUse = [
              {
                matcher: "read_file|edit_file|write_file|run_command",
                hooks: [
                  {
                    type: "command",
                    command: `${quotedNode} "${postDst.replace(/\\/g, "/")}"`,
                    timeout: 5
                  }
                ]
              }
            ];
          }
          hooksCfg["search-first-planner"] = plannerEntry;
          writeAtomicSecure(agent.hooksJson, JSON.stringify(hooksCfg, null, 2) + "\n");
          actions.push(`[${agent.id}] hook  -> ${hookDst} (+ PostToolUse JIT/read_file verifier in hooks.json)`);
        } else {
          actions.push(`[${agent.id}] WARN: skipped modifying malformed ${agent.hooksJson} (preserved untouched)`);
        }
      }

      if (agent.id === "claude-code" && agent.settingsJson) {
        const hookSrc = path.join(repoRoot, "hooks", "claude", "user_prompt_submit.mjs");
        const hookDst = path.join(agent.hooksDir, "search_first_user_prompt_submit.mjs");
        const postSrc = path.join(repoRoot, "hooks", "claude", "post_tool_use.mjs");
        const postDst = path.join(agent.hooksDir, "search_first_post_tool_use.mjs");
        const preToolSrc = path.join(repoRoot, "hooks", "claude", "pre_tool_use.mjs");
        const preToolDst = path.join(agent.hooksDir, "search_first_pre_tool_use.mjs");
        fs.mkdirSync(agent.hooksDir, { recursive: true });
        fs.copyFileSync(hookSrc, hookDst);
        chmodExecutableSafe(hookDst);
        if (fs.existsSync(postSrc)) {
          fs.copyFileSync(postSrc, postDst);
          chmodExecutableSafe(postDst);
        }
        if (fs.existsSync(preToolSrc)) {
          fs.copyFileSync(preToolSrc, preToolDst);
          chmodExecutableSafe(preToolDst);
        }

        const loadedSettings = readConfigJsonSafe(agent.settingsJson);
        if (loadedSettings.ok) {
          const settingsCfg = loadedSettings.data;
          if (!settingsCfg.hooks || typeof settingsCfg.hooks !== "object") {
            settingsCfg.hooks = {};
          }
          if (!Array.isArray(settingsCfg.hooks.UserPromptSubmit)) {
            settingsCfg.hooks.UserPromptSubmit = [];
          }
          const hookCmd = `${quotedNode} "${hookDst.replace(/\\/g, "/")}"`;
          settingsCfg.hooks.UserPromptSubmit = settingsCfg.hooks.UserPromptSubmit.filter(
            (entry) =>
              !(
                Array.isArray(entry?.hooks) &&
                entry.hooks.some(
                  (h) => typeof h?.command === "string" && h.command.includes("search_first_user_prompt_submit.mjs")
                )
              )
          );
          settingsCfg.hooks.UserPromptSubmit.push({
            hooks: [{ type: "command", command: hookCmd }]
          });

          // Closed-Loop PostToolUse verification hook on Read
          if (fs.existsSync(postDst)) {
            if (!Array.isArray(settingsCfg.hooks.PostToolUse)) {
              settingsCfg.hooks.PostToolUse = [];
            }
            const postCmd = `${quotedNode} "${postDst.replace(/\\/g, "/")}"`;
            settingsCfg.hooks.PostToolUse = settingsCfg.hooks.PostToolUse.filter(
              (entry) =>
                !(
                  Array.isArray(entry?.hooks) &&
                  entry.hooks.some(
                    (h) => typeof h?.command === "string" && h.command.includes("search_first_post_tool_use.mjs")
                  )
                )
            );
            settingsCfg.hooks.PostToolUse.push({
              matcher: "Read|Bash|Edit|Write|MultiEdit|AskUserQuestion",
              hooks: [{ type: "command", command: postCmd }]
            });
          }

          // Deterministic PreToolUse Exact-Call Approval Gate on Bash
          if (fs.existsSync(preToolDst)) {
            if (!Array.isArray(settingsCfg.hooks.PreToolUse)) {
              settingsCfg.hooks.PreToolUse = [];
            }
            const preToolCmd = `${quotedNode} "${preToolDst.replace(/\\/g, "/")}"`;
            settingsCfg.hooks.PreToolUse = settingsCfg.hooks.PreToolUse.filter(
              (entry) =>
                !(
                  Array.isArray(entry?.hooks) &&
                  entry.hooks.some(
                    (h) => typeof h?.command === "string" && h.command.includes("search_first_pre_tool_use.mjs")
                  )
                )
            );
            settingsCfg.hooks.PreToolUse.push({
              matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit|Task",
              hooks: [{ type: "command", command: preToolCmd }]
            });
          }

          writeAtomicSecure(agent.settingsJson, JSON.stringify(settingsCfg, null, 2) + "\n");
          actions.push(`[${agent.id}] hook  -> ${hookDst} (+ PreToolUse exact-call gate + PostToolUse verifier in settings.json)`);
        } else {
          actions.push(`[${agent.id}] WARN: skipped modifying malformed ${agent.settingsJson} (preserved untouched)`);
        }
      }

      // Register zero-dependency MCP server for hook-less / MCP-first agents (Cursor, Windsurf, Gemini CLI)
      if (agent.mcpJson) {
        const mcpEntry = path.join(engineDst, "mcp_entry.mjs");
        const ok = upsertMcpServerEntry(agent.mcpJson, nodeBin, mcpEntry, { agentId: agent.id });
        actions.push(
          ok
            ? `[${agent.id}] mcp   -> ${agent.mcpJson} (search-first stdio server)`
            : `[${agent.id}] WARN: skipped modifying malformed ${agent.mcpJson} (preserved untouched)`
        );
      }

      if (!agent.isWorkspace && !workspaceOnly) {
        const prevIdx = manifest.installedAgents.findIndex((x) => x.id === agent.id);
        const agentSnap = {
          id: agent.id,
          tier: agent.tier,
          marker: agent.marker || agent.skillsDir,
          skillsDir: agent.skillsDir,
          rulesFile: agent.rulesFile,
          ...(agent.isCursorMdc ? { isCursorMdc: true } : {}),
          ...(agent.isCustom ? { isCustom: true } : {}),
          ...(agent.isFallback ? { isFallback: true } : {}),
          ...(agent.altRulesFile ? { altRulesFile: agent.altRulesFile } : {}),
          ...(agent.hooksDir ? { hooksDir: agent.hooksDir } : {}),
          ...(agent.hooksJson ? { hooksJson: agent.hooksJson } : {}),
          ...(agent.settingsJson ? { settingsJson: agent.settingsJson } : {}),
          ...(agent.mcpJson ? { mcpJson: agent.mcpJson } : {})
        };
        if (prevIdx >= 0) manifest.installedAgents[prevIdx] = agentSnap;
        else manifest.installedAgents.push(agentSnap);
      }
    }
  }

  if (!dryRun && resolvedWs && agents.some((a) => a.isWorkspace)) {
    for (const abs of wsTouchedFiles) {
      if (fs.existsSync(abs) && wsManifest.files[abs]) {
        wsManifest.files[abs].sha256AfterInstall = sha256Buffer(fs.readFileSync(abs));
      }
    }
    wsManifest.createdDirs = [...wsCreatedDirsSet];
    wsManifest.updatedAt = new Date().toISOString();
    writeAtomicSecure(getWorkspaceManifestPath(resolvedWs), JSON.stringify(wsManifest, null, 2) + "\n");
  }

  const nonWorkspaceAgents = agents.filter((a) => !a.isWorkspace);
  if (nonWorkspaceAgents.length > 0 && !workspaceOnly) {
    const localBinDir = path.join(homeDir, ".local", "bin");
    const posixLauncher = path.join(localBinDir, "search-first");
    const winLauncher = path.join(localBinDir, "search-first.cmd");
    const primaryCliSrcExists = fs.existsSync(path.join(repoRoot, "bin", "search-first.mjs"));
    if (dryRun && primaryCliSrcExists) {
      actions.push(`[cli] launcher -> ${process.platform === "win32" ? winLauncher : posixLauncher}`);
    }
    if (!dryRun) {
      const primaryCliEntry = path.join(nonWorkspaceAgents[0].skillsDir, "search-first", "bin", "search-first.mjs");
      if (fs.existsSync(primaryCliEntry)) {
        recordPreInstallDir(localBinDir);
        fs.mkdirSync(localBinDir, { recursive: true });
        const cliEntryPosix = primaryCliEntry.replace(/\\/g, "/");
        const cliEntryWin = primaryCliEntry.replace(/\//g, "\\");
        const nodeWin = useAbsoluteNode && process.execPath ? process.execPath : "node";

        const canWriteLauncher = (p) =>
          !fs.existsSync(p) || fs.readFileSync(p, "utf8").includes(MANAGED_LAUNCHER_MARKER);

        if (canWriteLauncher(posixLauncher)) {
          fs.writeFileSync(
            posixLauncher,
            `#!/bin/sh\n# ${MANAGED_LAUNCHER_MARKER}\nexec "${nodeBin}" "${cliEntryPosix}" "$@"\n`,
            "utf8"
          );
          chmodExecutableSafe(posixLauncher);
          if (!manifest.cliLaunchers.includes(posixLauncher)) manifest.cliLaunchers.push(posixLauncher);
        }
        if (canWriteLauncher(winLauncher)) {
          // Chaining without `call` into a `%TEMP%` trampoline on `undo`/`uninstall` pops `search-first.cmd`
          // off `cmd.exe`'s batch stack before `node.exe` deletes `~/.local/bin`, yielding exit 0 & empty stderr!
          const winBat = [
            "@echo off",
            `REM ${MANAGED_LAUNCHER_MARKER}`,
            'if /I "%~1"=="undo" goto :sf_tramp',
            'if /I "%~1"=="uninstall" goto :sf_tramp',
            `"${nodeWin}" "${cliEntryWin}" %*`,
            "exit /b %ERRORLEVEL%",
            ":sf_tramp",
            'set "_SF_TRAMP=%TEMP%\\sf-launcher-%RANDOM%%RANDOM%.cmd"',
            '> "%_SF_TRAMP%" echo @echo off',
            `>> "%_SF_TRAMP%" echo "${nodeWin}" "${cliEntryWin}" %%*`,
            '"%_SF_TRAMP%" %*'
          ].join("\r\n") + "\r\n";
          fs.writeFileSync(winLauncher, winBat, "utf8");
          if (!manifest.cliLaunchers.includes(winLauncher)) manifest.cliLaunchers.push(winLauncher);
        }
        actions.push(`[cli] launcher -> ${process.platform === "win32" ? winLauncher : posixLauncher}`);
      }

      for (const abs of touchedFiles) {
        if (fs.existsSync(abs) && manifest.files[abs]) {
          manifest.files[abs].sha256AfterInstall = sha256Buffer(fs.readFileSync(abs));
        }
      }
      manifest.createdDirs = [...createdDirsSet];
      manifest.updatedAt = new Date().toISOString();
      saveInstallManifest(homeDir, manifest);
    }
  }

  return {
    agents: agents.map((a) => a.id),
    agentDetails: agents.map((a) => ({ id: a.id, tier: a.tier, isFallback: Boolean(a.isFallback) })),
    actions
  };
}

/**
 * Team / Workspace Repository Initializer (`search-first init`):
 * Installs workspace-scoped `.agents/skills/search-first`, `AGENTS.md`,
 * `.cursor/rules/search-first.mdc`, and `.github/copilot-instructions.md`.
 */
export function initProject({ repoRoot, targetDir = process.cwd(), dryRun = false } = {}) {
  const skillSrc = resolveSkillSourceDir(repoRoot);
  const skillDst = path.join(targetDir, ".agents", "skills", "search-first");
  const agentsMd = path.join(targetDir, "AGENTS.md");
  const cursorRule = path.join(targetDir, ".cursor", "rules", "search-first.mdc");
  const copilotMd = path.join(targetDir, ".github", "copilot-instructions.md");

  const actions = [
    `[workspace] skill   -> ${skillDst}`,
    `[workspace] rule    -> ${agentsMd}`,
    `[workspace] cursor  -> ${cursorRule}`,
    `[workspace] copilot -> ${copilotMd}`
  ];

  if (!dryRun) {
    copySkillBundle(skillSrc, skillDst);
    bundleEngine(repoRoot, skillDst);
    // Self-protecting hook/.gitignore prevents team Git repos from ever committing local runtime state!
    const hookGitignore = path.join(skillDst, "hook", ".gitignore");
    fs.mkdirSync(path.dirname(hookGitignore), { recursive: true });
    fs.writeFileSync(hookGitignore, "*\n!.gitignore\n!skill-rules.json\n", "utf8");
    upsertRuleBlock(agentsMd, false, TIER_C_STANDING_RULE_SNIPPET);
    upsertRuleBlock(cursorRule, true, STANDING_RULE_BLOCK);
    upsertRuleBlock(copilotMd, false, TIER_C_STANDING_RULE_SNIPPET);
  }

  return { targetDir, actions };
}

export function buildIntegrationDescriptor({
  repoRoot = DEFAULT_REPO_ROOT,
  homeDir = os.homedir(),
  cwd = process.cwd(),
  dataDir = null,
  serverName = "search-first"
} = {}) {
  const nodeExecutable = resolveNodeExecutable();
  const activeAgents = detectAgents(homeDir, { includeInstalled: true, cwd });
  const installedMcpCandidates = [
    ...activeAgents.map((a) => path.join(a.skillsDir, "search-first", "engine", "mcp_entry.mjs")),
    path.join(repoRoot, "src", "mcp_entry.mjs"),
    path.join(repoRoot, "engine", "mcp_entry.mjs")
  ];
  const mcpEntry = (installedMcpCandidates.find((p) => fs.existsSync(p)) || installedMcpCandidates[1]).replace(/\\/g, "/");
  const cliCandidates = [
    path.join(homeDir, ".local", "bin", process.platform === "win32" ? "search-first.cmd" : "search-first"),
    path.join(repoRoot, "bin", "search-first.mjs")
  ];
  const cliExecutable = (cliCandidates.find((p) => fs.existsSync(p)) || "search-first").replace(/\\/g, "/");
  const safeName = isValidSkillSlug(String(serverName || "search-first")) ? String(serverName) : "search-first";
  const mcpConfig = {
    mcpServers: {
      [safeName]: {
        command: nodeExecutable,
        args: [mcpEntry]
      }
    }
  };
  const tiers = [...new Set(activeAgents.map((a) => a.tier || "C"))].sort();
  return {
    version: SEARCH_FIRST_VERSION,
    detectedEnvironments: activeAgents.map((a) => ({ id: a.id, tier: a.tier || "C", skillsDir: a.skillsDir, rulesFile: a.rulesFile })),
    activeTier: tiers[0] || "C/D (Universal CLI + MCP ready)",
    nodeExecutable,
    cliExecutable,
    dataDir: dataDir || null,
    mcpServer: {
      transport: "stdio",
      command: nodeExecutable,
      args: [mcpEntry],
      mcpServersJson: mcpConfig
    },
    standingRuleSnippet: TIER_C_STANDING_RULE_SNIPPET,
    standingRuleTokens: estimateTokens(TIER_C_STANDING_RULE_SNIPPET),
    sdk: {
      esm: 'import { scanCapabilities, matchCapabilities, verifySkillContract, createMcpHandler } from "search-first-agent";',
      typescript: "Bundled strict declarations in search-first-agent/types/index.d.ts",
      python: "from search_first import SearchFirstClient, SearchFirstMcpClient"
    },
    commands: {
      universalInstall: "npx search-first-agent up",
      workspaceOnlyInstall: "npx search-first-agent up --here --workspace-only",
      customEnvironmentBind: "npx search-first-agent up --name <agent-id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]",
      convertProseRulesToContracts: "npx search-first-agent contract from-rules <RULES.md> [--out-dir .agents/skills --yes]"
    }
  };
}

export function uninstallAll({
  homeDir = os.homedir(),
  cwd = null,
  includeWorkspace = false,
  workspaceOnly = false,
  dryRun = false,
  exactRestoreNewFiles = false
} = {}) {
  const effectiveCwd = cwd || (workspaceOnly || includeWorkspace ? process.cwd() : null);
  const manifest = workspaceOnly ? null : loadInstallManifest(homeDir);
  const wsManifest = effectiveCwd ? loadManifestFile(getWorkspaceManifestPath(effectiveCwd)) : null;
  const shouldCleanWorkspace =
    Boolean(effectiveCwd) && (workspaceOnly || includeWorkspace || Boolean(wsManifest));
  const onlyAgents = manifest?.installedAgents?.map((agent) => agent.id);
  const agents = workspaceOnly
    ? shouldCleanWorkspace
      ? [buildWorkspaceAdapterSpec(effectiveCwd)]
      : []
    : manifest?.installedAgents?.length
      ? [...manifest.installedAgents, ...(shouldCleanWorkspace ? [buildWorkspaceAdapterSpec(effectiveCwd)] : [])]
      : detectAgents(homeDir, { onlyAgents, cwd: effectiveCwd, includeWorkspace: shouldCleanWorkspace });
  const actions = [];

  const restoreFileFromManifest = (filePath, fallbackFn, { isWorkspaceTarget = false } = {}) => {
    if (!filePath) return;
    const abs = path.resolve(filePath);
    const snap = (isWorkspaceTarget ? wsManifest : manifest)?.files?.[abs] || manifest?.files?.[abs];
    if (snap && fs.existsSync(abs)) {
      const curSha = sha256Buffer(fs.readFileSync(abs));
      if (curSha === snap.sha256AfterInstall) {
        if (snap.existed && typeof snap.originalBase64 === "string") {
          fs.writeFileSync(abs, Buffer.from(snap.originalBase64, "base64"));
          return "restored-exact";
        }
        if (!snap.existed && (!snap.isJson || exactRestoreNewFiles)) {
          fs.rmSync(abs, { force: true });
          return "removed-created";
        }
      }
    }
    if (fallbackFn) fallbackFn();
    return "cleaned-surgical";
  };

  for (const agent of agents) {
    const isWsTarget = Boolean(agent.isWorkspace);
    const skillDst = path.join(agent.skillsDir, "search-first");
    if (fs.existsSync(skillDst)) {
      actions.push(`[${agent.id}] remove skill -> ${skillDst}`);
      if (!dryRun) {
        if (isRepoSourceSkillDir(skillDst)) {
          for (const extra of ["engine", "bin", "evals", "hooks", "package.json"]) {
            fs.rmSync(path.join(skillDst, extra), { recursive: true, force: true });
          }
        } else {
          fs.rmSync(skillDst, { recursive: true, force: true });
        }
      }
    }
    actions.push(`[${agent.id}] clean rule  -> ${agent.rulesFile}`);
    if (!dryRun) {
      restoreFileFromManifest(agent.rulesFile, () => removeRuleBlock(agent.rulesFile), { isWorkspaceTarget: isWsTarget });
      if (agent.altRulesFile && agent.altRulesFile !== agent.rulesFile) {
        restoreFileFromManifest(agent.altRulesFile, () => removeRuleBlock(agent.altRulesFile), { isWorkspaceTarget: isWsTarget });
      }
    }

    if (agent.mcpJson && fs.existsSync(agent.mcpJson)) {
      actions.push(`[${agent.id}] unregister mcp -> ${agent.mcpJson}`);
      if (!dryRun) {
        restoreFileFromManifest(agent.mcpJson, () => removeMcpServerEntry(agent.mcpJson), { isWorkspaceTarget: isWsTarget });
      }
    }

    if (agent.id === "antigravity" && agent.hooksDir) {
      for (const fname of ["search_first_pre_invocation.mjs", "search_first_post_tool_use.mjs"]) {
        const hookDst = path.join(agent.hooksDir, fname);
        if (fs.existsSync(hookDst)) {
          actions.push(`[${agent.id}] remove hook -> ${hookDst}`);
          if (!dryRun) fs.rmSync(hookDst, { force: true });
        }
      }
      if (agent.hooksJson && fs.existsSync(agent.hooksJson)) {
        actions.push(`[${agent.id}] unregister hook -> ${agent.hooksJson}`);
        if (!dryRun) {
          restoreFileFromManifest(agent.hooksJson, () => {
            try {
              const cfg = JSON.parse(fs.readFileSync(agent.hooksJson, "utf8"));
              delete cfg["search-first-planner"];
              fs.writeFileSync(agent.hooksJson, JSON.stringify(cfg, null, 2) + "\n", "utf8");
            } catch {
              // ignore
            }
          });
        }
      }
    }

    if (agent.id === "claude-code" && agent.hooksDir) {
      for (const fname of ["search_first_user_prompt_submit.mjs", "search_first_post_tool_use.mjs", "search_first_pre_tool_use.mjs"]) {
        const hookDst = path.join(agent.hooksDir, fname);
        if (fs.existsSync(hookDst)) {
          actions.push(`[${agent.id}] remove hook -> ${hookDst}`);
          if (!dryRun) fs.rmSync(hookDst, { force: true });
        }
      }
      if (agent.settingsJson && fs.existsSync(agent.settingsJson)) {
        actions.push(`[${agent.id}] unregister hook -> ${agent.settingsJson}`);
        if (!dryRun) {
          restoreFileFromManifest(agent.settingsJson, () => {
            const loaded = readConfigJsonSafe(agent.settingsJson);
            if (loaded.ok) {
              const cfg = loaded.data;
              let changed = false;
              if (Array.isArray(cfg?.hooks?.UserPromptSubmit)) {
                cfg.hooks.UserPromptSubmit = cfg.hooks.UserPromptSubmit.filter(
                  (entry) =>
                    !(
                      Array.isArray(entry?.hooks) &&
                      entry.hooks.some(
                        (h) => typeof h?.command === "string" && h.command.includes("search_first_user_prompt_submit.mjs")
                      )
                    )
                );
                changed = true;
              }
              if (Array.isArray(cfg?.hooks?.PostToolUse)) {
                cfg.hooks.PostToolUse = cfg.hooks.PostToolUse.filter(
                  (entry) =>
                    !(
                      Array.isArray(entry?.hooks) &&
                      entry.hooks.some(
                        (h) => typeof h?.command === "string" && h.command.includes("search_first_post_tool_use.mjs")
                      )
                    )
                );
                changed = true;
              }
              if (Array.isArray(cfg?.hooks?.PreToolUse)) {
                cfg.hooks.PreToolUse = cfg.hooks.PreToolUse.filter(
                  (entry) =>
                    !(
                      Array.isArray(entry?.hooks) &&
                      entry.hooks.some(
                        (h) => typeof h?.command === "string" && h.command.includes("search_first_pre_tool_use.mjs")
                      )
                    )
                );
                changed = true;
              }
              if (changed) writeAtomicSecure(agent.settingsJson, JSON.stringify(cfg, null, 2) + "\n");
            }
          });
        }
      }
    }
  }

  if (manifest && Array.isArray(manifest.cliLaunchers)) {
    for (const launcherPath of manifest.cliLaunchers) {
      try {
        if (fs.existsSync(launcherPath) && fs.readFileSync(launcherPath, "utf8").includes(MANAGED_LAUNCHER_MARKER)) {
          actions.push(`[cli] remove launcher -> ${launcherPath}`);
          if (!dryRun) fs.rmSync(launcherPath, { force: true });
        }
      } catch {
        // ignore unreadable launcher
      }
    }
  }

  if (!dryRun) {
    if (manifest && !workspaceOnly) {
      const manifestPath = path.join(homeDir, INSTALL_MANIFEST_NAME);
      if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
    }
    const allCreatedDirs = [
      ...(Array.isArray(manifest?.createdDirs) && !workspaceOnly ? manifest.createdDirs : []),
      ...(Array.isArray(wsManifest?.createdDirs) && shouldCleanWorkspace ? wsManifest.createdDirs : [])
    ];
    if (allCreatedDirs.length > 0) {
      const sortedDirs = [...new Set(allCreatedDirs)].sort((a, b) => b.length - a.length);
      for (const dir of sortedDirs) {
        try {
          if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
            fs.rmdirSync(dir);
          }
        } catch {
          // non-empty or permission issue — leave untouched
        }
      }
    }
  }
  return { agents: agents.map((a) => a.id), actions };
}
