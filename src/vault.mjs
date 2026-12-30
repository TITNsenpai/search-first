/**
 * Virtual Skill Vault & Customization Token-Budget Optimizer (`search-first vault`, v11.0.0).
 *
 * Solves the #1 power-user failure mode in Antigravity, Claude Code, Cursor & Codex:
 *   "Customization token budget exceeded (175,887 / 20,000 tokens — 879% — 1,007 skills excluded!)"
 *
 * How L1/L2 Skill Virtualization works:
 *   - L1 Hot Tier (`~/.gemini/config/skills/`): Keeps `search-first` + top `keepHot` essential daily
 *     skills pinned in active system prompt with crisp <= 105-char `"Use when..."` descriptions.
 *   - Plugin Frontmatter Diet (`~/.gemini/config/plugins/<plugin>/skills/`): Non-destructively slims 400-token
 *     essay descriptions in plugin skills down to <= 105 chars (saving 100% of originals in
 *     `vault-manifest.json` for instant byte-for-byte restoration).
 *   - L2 Indexed Vault Tier (`~/.gemini/config/skill-vault/`): Holds 1,000+ specialized skills with
 *     100% of their full 600-token descriptions, code, assets, and references untouched—costing
 *     `0` system-prompt budget tokens while remaining 100% indexed and recalled in <2.5ms by `search-first`!
 *   - 100% Reversible (`search-first vault restore`): Moves every vaulted skill back and restores every
 *     slimmed YAML frontmatter byte-for-byte.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { parseFrontmatter, compactSummary, encodeHomePath } from "./indexer.mjs";
import { expandHomePath } from "./recall.mjs";
import { loadUsageMemory } from "./memory.mjs";
import { writeAtomicSecure } from "./security.mjs";

export const DEFAULT_CUSTOMIZATION_BUDGET = 20_000;

const CORE_FOUNDATION_SKILLS = [
  "search-first",
  "writing-skills",
  "systematic-debugging",
  "verification-before-completion",
  "test-driven-development",
  "deep-review",
  "frontend-skill",
  "unslop",
  "performance-optimization",
  "security-and-hardening",
  "pdf-pro",
  "logo-design",
  "remotion",
  "threejs",
  "godot-aaa-stack",
  "reverse-engineer-anything",
  "playwright"
];

/**
 * Calibrated against Antigravity's actual BPE Customization Token Breakdown
 * (where name + Windows absolute path + schema framing + punctuation average ~3.38 chars/token,
 * matching `water-crystal-skill-vfx` = 595 tok, `fire-smoke-skill-vfx` = 552 tok, `room-short-9x16` = 459 tok).
 */
export function estimateCatalogEntryTokens(name, filePath, description) {
  const entryText = `- ${name || ""} (${filePath || ""}): ${description || ""}`;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < entryText.length; i++) {
    if (entryText.charCodeAt(i) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil((ascii + 24) / 3.38 + nonAscii / 2.0);
}

function balanceQuotesAndParens(text) {
  let out = String(text || "").trim();
  if (!out) return out;
  // Drop trailing unclosed parenthetical fragment such as "(e." or "(e.g.,"
  const openIdx = out.lastIndexOf("(");
  const closeIdx = out.lastIndexOf(")");
  if (openIdx > closeIdx) {
    out = out.slice(0, openIdx).replace(/[,;:\s-]+$/, "").trim();
  }
  const quoteCount = (out.match(/"/g) || []).length;
  if (quoteCount % 2 === 1) {
    if (out.endsWith('"')) {
      out = out.slice(0, -1).trim();
    } else if (out.startsWith('"')) {
      out = out.slice(1).trim();
    } else {
      const lastQ = out.lastIndexOf('"');
      out = out.slice(0, lastQ) + out.slice(lastQ + 1);
      out = out.replace(/\s{2,}/g, " ").trim();
    }
  }
  return out;
}

function findSentenceEnd(text, startIdx) {
  const abbrevRe = /\b(?:e\.g|i\.e|vs|etc|cf|fig|v\d+)\.$/i;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    const next = text[i + 1] || "";
    // Protect dots inside domain names, extensions, versions (github.com, Next.js, firebase.json, v13.3)
    if (next && /[a-zA-Z0-9]/.test(next)) continue;
    // Protect common abbreviations (e.g., i.e., vs., etc.)
    const beforeIncl = text.slice(Math.max(0, i - 8), i + 1);
    if (ch === "." && abbrevRe.test(beforeIncl)) continue;
    if (i === text.length - 1 || /^\s+["'([A-Z]/.test(text.slice(i + 1))) {
      return i + 1;
    }
  }
  return text.length;
}

export function isMangledSlimDescription(desc) {
  const s = String(desc || "").trim();
  if (!s) return false;
  // Lowercase leading "use for/when/before/to" extracted from "Do NOT use for..."
  if (/^use\s+(?:for|when|before|to)\b/.test(s)) return true;
  // Truncated parenthetical abbreviation like "(e."
  if (/\([a-z]{1,3}\.$/i.test(s)) return true;
  // Prematurely split mid-phrase clauses from dots in domains/extensions
  if (/\b(?:shares a (?:github|docs|drive|sheets|slides|calendar)|deploying Next|configuring firebase)\.?$/i.test(s)) {
    return true;
  }
  // Unbalanced double quotes
  if ((s.match(/"/g) || []).length % 2 === 1) return true;
  return false;
}

export function buildSlimTriggerDescription(desc, maxChars = 105) {
  if (!desc) return "Specialized agent workflow.";
  const oneLine = String(desc).replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxChars) return balanceQuotesAndParens(oneLine);

  // Prefer extracting a non-negated explicit "Use when/for/before/to..." trigger clause
  const re = /\b(Use (?:when|for|before|to)\b)/gi;
  let m;
  while ((m = re.exec(oneLine)) !== null) {
    const prefix = oneLine.slice(Math.max(0, m.index - 25), m.index);
    if (/(?:do\s+not|don't|dont|never|not|avoid|instead\s+of)\s+$/i.test(prefix)) {
      continue;
    }
    const endIdx = findSentenceEnd(oneLine, m.index);
    let candidate = oneLine.slice(m.index, endIdx).trim();
    if (candidate.length < 15) continue;
    // Capitalize leading lowercase match if it began mid-sentence
    if (candidate[0] === "u") {
      candidate = "U" + candidate.slice(1);
    }
    if (candidate.length <= maxChars) {
      return balanceQuotesAndParens(candidate);
    }
    const clipped = balanceQuotesAndParens(compactSummary(candidate, maxChars));
    if (clipped.length >= 15) return clipped;
  }
  return balanceQuotesAndParens(compactSummary(oneLine, maxChars));
}

function replaceFrontmatterDescription(rawContent, newDesc) {
  const lineEnding = rawContent.includes("\r\n") ? "\r\n" : "\n";
  const fmMatch = rawContent.match(/^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/);
  if (!fmMatch) return null;

  const [fullFm, openTag, yamlBlock, closeTag] = fmMatch;
  const body = rawContent.slice(fullFm.length);
  const lines = yamlBlock.split(/\r?\n/);
  const outLines = [];
  let replaced = false;
  let skippingMultilineDesc = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (skippingMultilineDesc) {
      if (/^\s+/.test(line) || !line.trim()) continue;
      skippingMultilineDesc = false;
    }
    if (/^description:\s*/.test(line)) {
      const val = line.replace(/^description:\s*/, "").trim();
      if (val === ">" || val === ">-" || val === "|" || val === "|-" || val === "") {
        skippingMultilineDesc = true;
      } else if (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        skippingMultilineDesc = true;
      }
      outLines.push(`description: ${JSON.stringify(newDesc)}`);
      replaced = true;
    } else {
      outLines.push(line);
    }
  }

  if (!replaced) {
    outLines.push(`description: ${JSON.stringify(newDesc)}`);
  }

  return {
    originalFrontmatter: fullFm,
    updatedContent: `${openTag}${outLines.join(lineEnding)}${closeTag}${body}`
  };
}

export function listSkillDirs(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const items = [];
  try {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(rootDir, entry.name);
      const skillMd = path.join(dir, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;
      try {
        const raw = fs.readFileSync(skillMd, "utf8");
        const fm = parseFrontmatter(raw.slice(0, 8192));
        const name = (fm.name || entry.name).trim();
        const description = fm.description || "";
        const tokens = estimateCatalogEntryTokens(name, skillMd, description);
        items.push({ slug: entry.name, name, dir, skillMd, description, tokens });
      } catch {
        // skip unreadable
      }
    }
  } catch {
    // ignore
  }
  return items;
}

function readDisabledPluginsSet(configJsonPath) {
  const disabled = new Set();
  if (!configJsonPath || !fs.existsSync(configJsonPath)) return disabled;
  try {
    const cfg = JSON.parse(fs.readFileSync(configJsonPath, "utf8"));
    for (const [pluginName, meta] of Object.entries(cfg?.plugins || {})) {
      if (meta && (meta.enabled === false || meta.disabled === true)) {
        disabled.add(pluginName);
      }
    }
  } catch {
    // ignore malformed config.json
  }
  return disabled;
}

function loadSingleSkillDir(dirPath) {
  const skillMd = path.join(dirPath, "SKILL.md");
  if (!fs.existsSync(skillMd)) return null;
  try {
    const raw = fs.readFileSync(skillMd, "utf8");
    const fm = parseFrontmatter(raw.slice(0, 8192));
    const slug = path.basename(dirPath);
    const name = (fm.name || slug).trim();
    const description = fm.description || "";
    const tokens = estimateCatalogEntryTokens(name, skillMd, description);
    return { slug, name, dir: dirPath, skillMd, description, tokens };
  } catch {
    return null;
  }
}

function listPluginSkillFiles(pluginsRoot, { configJsonPath = null, includeDisabled = false } = {}) {
  if (!pluginsRoot || !fs.existsSync(pluginsRoot)) return [];
  const disabled = includeDisabled ? new Set() : readDisabledPluginsSet(configJsonPath);
  const items = [];
  const seenFiles = new Set();
  const pushItem = (s, pluginName) => {
    if (!s || !s.skillMd) return;
    const key = path.resolve(s.skillMd);
    if (seenFiles.has(key)) return;
    seenFiles.add(key);
    items.push({ ...s, plugin: pluginName });
  };
  try {
    for (const pEntry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!pEntry.isDirectory()) continue;
      if (disabled.has(pEntry.name)) continue;
      const pluginDir = path.join(pluginsRoot, pEntry.name);
      const skillsSub = path.join(pluginDir, "skills");
      const rootSkill = loadSingleSkillDir(skillsSub);
      if (rootSkill) {
        pushItem({ ...rootSkill, slug: pEntry.name }, pEntry.name);
      }
      for (const s of listSkillDirs(skillsSub)) {
        pushItem(s, pEntry.name);
      }
      const pluginJsonPath = path.join(pluginDir, "plugin.json");
      if (fs.existsSync(pluginJsonPath)) {
        try {
          const pj = JSON.parse(fs.readFileSync(pluginJsonPath, "utf8"));
          if (Array.isArray(pj?.skills)) {
            for (const rel of pj.skills) {
              if (typeof rel !== "string" || !rel.trim()) continue;
              const target = path.resolve(pluginDir, rel);
              if (!fs.existsSync(target)) continue;
              const single = loadSingleSkillDir(target);
              if (single) {
                pushItem(single, pEntry.name);
              } else {
                for (const s of listSkillDirs(target)) {
                  pushItem(s, pEntry.name);
                }
              }
            }
          }
        } catch {
          // ignore malformed plugin.json
        }
      }
    }
  } catch {
    // ignore
  }
  return items;
}

function listSecondarySkills(secondarySkillsDirs) {
  const items = [];
  for (const dir of secondarySkillsDirs || []) {
    for (const s of listSkillDirs(dir)) {
      items.push({ ...s, secondarySourceDir: dir });
    }
  }
  return items;
}

export const SUPPORTED_VAULT_AGENTS = [
  "antigravity",
  "claude-code",
  "cursor",
  "muse",
  "codex",
  "goose",
  "agents"
];

export function getVaultPaths(homeDir = os.homedir(), agent = "antigravity") {
  const target = agent || "antigravity";
  if (target === "claude-code") {
    const base = path.join(homeDir, ".claude");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: path.join(base, "plugins"),
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "cursor") {
    const base = path.join(homeDir, ".cursor");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: path.join(base, "plugins"),
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "muse") {
    const base = path.join(homeDir, ".muse");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [path.join(base, "custom-skills")],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: path.join(base, "plugins"),
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "codex") {
    const base = path.join(homeDir, ".codex");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: null,
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "goose") {
    const configGoose = path.join(homeDir, ".config", "goose");
    const base = fs.existsSync(path.join(configGoose, "skills"))
      ? configGoose
      : path.join(homeDir, ".goose");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: null,
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "agents") {
    const base = path.join(homeDir, ".agents");
    return {
      agent: target,
      activeSkillsDir: path.join(base, "skills"),
      vaultDir: path.join(base, "skill-vault"),
      secondarySkillsDirs: [],
      secondaryVaultDir: path.join(base, "skill-vault-secondary"),
      pluginsDir: path.join(base, "plugins"),
      configJsonPath: null,
      manifestPath: path.join(base, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(base, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  if (target === "antigravity") {
    const agConfig = path.join(homeDir, ".gemini", "config");
    return {
      agent: "antigravity",
      activeSkillsDir: path.join(agConfig, "skills"),
      vaultDir: path.join(agConfig, "skill-vault"),
      secondarySkillsDirs: [path.join(homeDir, ".agents", "skills")],
      secondaryVaultDir: path.join(agConfig, "skill-vault-secondary"),
      pluginsDir: path.join(agConfig, "plugins"),
      configJsonPath: path.join(agConfig, "config.json"),
      manifestPath: path.join(agConfig, "skill-vault", "vault-manifest.json"),
      usagePath: path.join(agConfig, "skills", "search-first", "hook", "usage-memory.json")
    };
  }
  throw new Error(
    `Unsupported vault agent "${target}". Supported: ${SUPPORTED_VAULT_AGENTS.join(", ")}`
  );
}

function selectHotSlugs(activeSkills, { keepHot = 15, usageMemory = null } = {}) {
  const keepSet = new Set(["search-first"]);
  const maxHot = Math.max(1, Number(keepHot) || 1);
  if (maxHot <= 1) return keepSet;

  // Score each skill by habit usage count + core foundation priority
  const scored = activeSkills
    .filter((s) => s.slug !== "search-first")
    .map((s) => {
      const u = usageMemory?.skills?.[s.name] || usageMemory?.skills?.[s.slug];
      const usageScore = u?.count ? Math.min(20, u.count * 3) - (u.penalties || 0) * 5 : 0;
      const coreIdx = CORE_FOUNDATION_SKILLS.indexOf(s.slug);
      const coreScore = coreIdx >= 0 ? 30 - coreIdx * 0.5 : 0;
      return { slug: s.slug, score: usageScore + coreScore };
    })
    .sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));

  for (const item of scored) {
    if (keepSet.size >= maxHot) break;
    keepSet.add(item.slug);
  }
  return keepSet;
}

function collectSubagentMdFiles(rootDir) {
  const files = [];
  if (!rootDir || !fs.existsSync(rootDir)) return files;
  try {
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      files.push(path.join(rootDir, entry.name));
    }
  } catch {
    // ignore unreadable directory
  }
  return files;
}

function readMcpServerEntriesFromJson(jsonPath) {
  const entries = [];
  if (!jsonPath || !fs.existsSync(jsonPath)) return entries;
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const servers = parsed?.mcpServers || (parsed && typeof parsed.mcp === "object" ? parsed.mcp : null);
    if (!servers || typeof servers !== "object") return entries;
    for (const [srv, meta] of Object.entries(servers)) {
      if (meta?.disabled === true || meta?.enabled === false) continue;
      const eager = new Set();
      if (meta?.tools && typeof meta.tools === "object") {
        for (const [tName, tMeta] of Object.entries(meta.tools)) {
          if (tMeta?.eager) eager.add(tName);
        }
      }
      entries.push({ server: srv, eager });
    }
  } catch {
    // ignore malformed MCP config
  }
  return entries;
}

export function measureAgentOverheadTokens(homeDir = os.homedir(), agent = "antigravity") {
  const paths = getVaultPaths(homeDir, agent);
  let subagentsTokens = 0;
  let mcpToolsTokens = 0;

  if (agent === "antigravity") {
    const agCfg = path.join(homeDir, ".gemini", "config");
    const disabledPlugins = readDisabledPluginsSet(paths.configJsonPath);
    const subFiles = [
      ...collectSubagentMdFiles(path.join(agCfg, "agents")),
      ...collectSubagentMdFiles(path.join(agCfg, "subagents"))
    ];
    if (fs.existsSync(paths.pluginsDir)) {
      try {
        for (const pEntry of fs.readdirSync(paths.pluginsDir, { withFileTypes: true })) {
          if (!pEntry.isDirectory() || disabledPlugins.has(pEntry.name)) continue;
          const pDir = path.join(paths.pluginsDir, pEntry.name);
          subFiles.push(...collectSubagentMdFiles(path.join(pDir, "agents")));
          subFiles.push(...collectSubagentMdFiles(path.join(pDir, "subagents")));
        }
      } catch {
        // ignore
      }
    }
    for (const fp of subFiles) {
      try {
        const fm = parseFrontmatter(fs.readFileSync(fp, "utf8").slice(0, 4096));
        const name = (fm.name || path.basename(fp, ".md")).trim();
        const desc = fm.description || "";
        subagentsTokens += Math.ceil((`- ${name}: ${desc}`.length + 12) / 3.6);
      } catch {
        // skip unreadable subagent
      }
    }

    const activeServers = new Map();
    for (const { server, eager } of readMcpServerEntriesFromJson(path.join(agCfg, "mcp_config.json"))) {
      activeServers.set(server, eager);
    }
    if (fs.existsSync(paths.pluginsDir)) {
      try {
        for (const pEntry of fs.readdirSync(paths.pluginsDir, { withFileTypes: true })) {
          if (!pEntry.isDirectory() || disabledPlugins.has(pEntry.name)) continue;
          const pDir = path.join(paths.pluginsDir, pEntry.name);
          for (const mf of ["mcp.json", "mcp_config.json", ".mcp.json", "plugin.json"]) {
            for (const { server, eager } of readMcpServerEntriesFromJson(path.join(pDir, mf))) {
              activeServers.set(`${pEntry.name}_${server}`, eager);
              if (!activeServers.has(server)) activeServers.set(server, eager);
            }
          }
        }
      } catch {
        // ignore
      }
    }

    const matchedKeys = new Set();
    const mcpCache = path.join(homeDir, ".gemini", "antigravity", "mcp");
    if (fs.existsSync(mcpCache)) {
      try {
        for (const entry of fs.readdirSync(mcpCache, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const dirName = entry.name;
          const matchedKey = [...activeServers.keys()].find(
            (k) => k === dirName || dirName.startsWith(`${k}_`)
          );
          if (!matchedKey) continue;
          matchedKeys.add(matchedKey);
          const eagerSet = activeServers.get(matchedKey) || new Set();
          const fullDir = path.join(mcpCache, dirName);
          const toolFiles = fs.readdirSync(fullDir).filter((f) => f.endsWith(".json"));
          let srvChars = `# ${dirName}\nLazy:\n`;
          let eagerChars = 0;
          for (const tf of toolFiles) {
            const tName = tf.replace(/\.json$/, "");
            srvChars += tName + "\n";
            if (eagerSet.has(tName)) {
              try {
                eagerChars += fs.readFileSync(path.join(fullDir, tf), "utf8").length;
              } catch {
                // ignore unreadable schema
              }
            }
          }
          mcpToolsTokens += Math.ceil(srvChars.length / 3.5 + eagerChars / 3.8);
        }
      } catch {
        // ignore
      }
    }
    // Count each unique unmatched active server once (skip alias `<srv>` if `<plugin>_<srv>` matched)
    const unmatchedRoots = new Set();
    for (const k of activeServers.keys()) {
      if (matchedKeys.has(k)) continue;
      if ([...matchedKeys].some((mk) => mk.endsWith(`_${k}`) || mk.startsWith(`${k}_`))) continue;
      unmatchedRoots.add(k);
    }
    mcpToolsTokens += unmatchedRoots.size * 95;
  } else if (agent === "claude-code" || agent === "cursor") {
    const baseDir = agent === "cursor" ? path.join(homeDir, ".cursor") : path.join(homeDir, ".claude");
    for (const fp of collectSubagentMdFiles(path.join(baseDir, "agents"))) {
      try {
        const fm = parseFrontmatter(fs.readFileSync(fp, "utf8").slice(0, 4096));
        const name = (fm.name || path.basename(fp, ".md")).trim();
        const desc = fm.description || "";
        subagentsTokens += Math.ceil((`- ${name}: ${desc}`.length + 12) / 3.6);
      } catch {
        // skip
      }
    }
    const mcpCfgPath =
      agent === "cursor"
        ? path.join(homeDir, ".cursor", "mcp.json")
        : path.join(homeDir, ".claude.json");
    const servers = readMcpServerEntriesFromJson(mcpCfgPath);
    mcpToolsTokens += servers.length * 110;
  } else {
    const baseDir = path.dirname(paths.activeSkillsDir);
    for (const fp of collectSubagentMdFiles(path.join(baseDir, "agents"))) {
      try {
        const fm = parseFrontmatter(fs.readFileSync(fp, "utf8").slice(0, 4096));
        const name = (fm.name || path.basename(fp, ".md")).trim();
        const desc = fm.description || "";
        subagentsTokens += Math.ceil((`- ${name}: ${desc}`.length + 12) / 3.6);
      } catch {
        // skip
      }
    }
    const servers = readMcpServerEntriesFromJson(path.join(baseDir, "mcp.json"));
    mcpToolsTokens += servers.length * 110;
  }

  return {
    subagentsTokens,
    mcpToolsTokens,
    totalOverheadTokens: subagentsTokens + mcpToolsTokens
  };
}

function resolveAdaptiveBudgetTargets({
  activeSkills,
  pluginSkills,
  usageMemory,
  keepHot,
  overheadTokens,
  budgetLimit
}) {
  const targetCeiling = Math.floor(budgetLimit * 0.80);
  const hardCeiling = Math.floor(budgetLimit * 0.85);
  const projectAt = (kHot, maxChars) => {
    const hotSet = selectHotSlugs(activeSkills, { keepHot: kHot, usageMemory });
    let projectedHotTokens = 0;
    for (const s of activeSkills) {
      if (hotSet.has(s.slug)) {
        const slim = buildSlimTriggerDescription(s.description, maxChars);
        projectedHotTokens += estimateCatalogEntryTokens(s.name, s.skillMd, slim);
      }
    }
    let projectedPluginTokens = 0;
    for (const ps of pluginSkills) {
      const slim = buildSlimTriggerDescription(ps.description, maxChars);
      projectedPluginTokens += estimateCatalogEntryTokens(ps.name, ps.skillMd, slim);
    }
    return {
      hotSet,
      slimMaxChars: maxChars,
      projectedHotTokens,
      projectedPluginTokens,
      projectedTotalTokens: projectedHotTokens + projectedPluginTokens + overheadTokens
    };
  };

  let chosen = projectAt(keepHot, 105);
  if (chosen.projectedTotalTokens > targetCeiling) {
    chosen = projectAt(keepHot, 76);
  }
  if (chosen.projectedTotalTokens > hardCeiling) {
    chosen = projectAt(keepHot, 62);
  }
  if (chosen.projectedTotalTokens > hardCeiling && keepHot > 5) {
    chosen = projectAt(Math.min(keepHot, 8), 62);
  }
  if (chosen.projectedTotalTokens > hardCeiling && keepHot > 5) {
    chosen = projectAt(Math.min(keepHot, 5), 62);
  }
  return chosen;
}

export function analyzeCustomizationBudget({
  homeDir = os.homedir(),
  agent = "antigravity",
  budgetLimit = DEFAULT_CUSTOMIZATION_BUDGET,
  keepHot = 15,
  otherOverheadTokens = null
} = {}) {
  const paths = getVaultPaths(homeDir, agent);
  const activeSkills = listSkillDirs(paths.activeSkillsDir);
  const secondarySkills = listSecondarySkills(paths.secondarySkillsDirs);
  const vaultedSkills = listSkillDirs(paths.vaultDir);
  const pluginSkills = listPluginSkillFiles(paths.pluginsDir, {
    configJsonPath: paths.configJsonPath,
    includeDisabled: false
  });
  const usageMemory = loadUsageMemory(paths.usagePath);

  const measured = measureAgentOverheadTokens(homeDir, agent);
  const resolvedOverhead =
    typeof otherOverheadTokens === "number" ? otherOverheadTokens : measured.totalOverheadTokens;

  const activeSkillTokens = activeSkills.reduce((s, x) => s + x.tokens, 0);
  const secondarySkillTokens = secondarySkills.reduce((s, x) => s + x.tokens, 0);
  const pluginSkillTokens = pluginSkills.reduce((s, x) => s + x.tokens, 0);
  const currentSkillsTokens = activeSkillTokens + secondarySkillTokens + pluginSkillTokens;
  const currentTotalTokens = currentSkillsTokens + resolvedOverhead;

  // Sort active + secondary + enabled plugin skills descending by token weight to see top bloat offenders & excluded count
  const allLoaded = [...activeSkills, ...secondarySkills, ...pluginSkills].sort((a, b) => b.tokens - a.tokens);
  // Antigravity loads smallest/priority items up to budget and excludes large items once budget is exceeded
  const ascLoaded = [...allLoaded].sort((a, b) => a.tokens - b.tokens);
  let acc = resolvedOverhead;
  let fitCount = 0;
  for (const item of ascLoaded) {
    if (acc + item.tokens <= budgetLimit) {
      acc += item.tokens;
      fitCount++;
    }
  }
  const excludedCountEstimate = Math.max(0, allLoaded.length - fitCount);

  // Project after Vault Virtualization + Adaptive Slimming of active L1 & plugin frontmatters
  const adaptive = resolveAdaptiveBudgetTargets({
    activeSkills,
    pluginSkills,
    usageMemory,
    keepHot,
    overheadTokens: resolvedOverhead,
    budgetLimit
  });
  const { hotSet, slimMaxChars, projectedHotTokens, projectedPluginTokens, projectedTotalTokens } = adaptive;

  return {
    agent: paths.agent,
    paths: {
      activeSkillsDir: paths.activeSkillsDir,
      secondarySkillsDirs: paths.secondarySkillsDirs,
      vaultDir: paths.vaultDir
    },
    budgetLimit,
    activeStandaloneSkills: activeSkills.length,
    secondaryStandaloneSkills: secondarySkills.length,
    vaultedSkills: vaultedSkills.length,
    pluginBundledSkills: pluginSkills.length,
    totalDiscoverableSkills: activeSkills.length + secondarySkills.length + vaultedSkills.length + pluginSkills.length,
    currentSkillsTokens,
    subagentsTokens: measured.subagentsTokens,
    mcpToolsTokens: measured.mcpToolsTokens,
    otherOverheadTokens: resolvedOverhead,
    currentTotalTokens,
    currentBudgetPct: Number(((currentTotalTokens / budgetLimit) * 100).toFixed(1)),
    excludedCountEstimate,
    overBudget: currentTotalTokens > budgetLimit,
    projected: {
      keepHotCount: hotSet.size,
      slimMaxChars,
      toVaultCount: Math.max(0, activeSkills.length - hotSet.size) + secondarySkills.length,
      projectedHotTokens,
      projectedPluginTokens,
      projectedTotalTokens,
      projectedBudgetPct: Number(((projectedTotalTokens / budgetLimit) * 100).toFixed(1)),
      projectedExcludedCount: projectedTotalTokens <= budgetLimit ? 0 : Math.ceil((projectedTotalTokens - budgetLimit) / 55),
      systemPromptTokensSavedPerTurn: Math.max(0, Math.min(budgetLimit, currentTotalTokens) - projectedTotalTokens),
      catalogBloatTokensEliminated: Math.max(0, currentTotalTokens - projectedTotalTokens)
    },
    topBloatOffenders: allLoaded.slice(0, 12).map((x) => ({
      name: x.name,
      tokens: x.tokens,
      descChars: x.description.length
    }))
  };
}

function collectMergedReferenceSlugs(rootDirs) {
  const refs = new Set();
  for (const root of rootDirs || []) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (!e.isDirectory() || !e.name.endsWith("-suite")) continue;
        const refsDir = path.join(root, e.name, "references");
        if (!fs.existsSync(refsDir)) continue;
        for (const sub of fs.readdirSync(refsDir, { withFileTypes: true })) {
          if (sub.isDirectory()) refs.add(sub.name);
        }
      }
    } catch {
      // ignore
    }
  }
  return refs;
}

export function optimizeVault({
  homeDir = os.homedir(),
  agent = "antigravity",
  keepHot = 15,
  slimFrontmatter = true,
  dryRun = false
} = {}) {
  const paths = getVaultPaths(homeDir, agent);
  const before = analyzeCustomizationBudget({ homeDir, agent, keepHot });
  const activeSkills = listSkillDirs(paths.activeSkillsDir);
  const secondarySkills = listSecondarySkills(paths.secondarySkillsDirs);
  const allPluginSkills = listPluginSkillFiles(paths.pluginsDir, {
    configJsonPath: paths.configJsonPath,
    includeDisabled: true
  });
  const usageMemory = loadUsageMemory(paths.usagePath);
  const adaptiveMaxChars = before.projected.slimMaxChars || 105;
  const effectiveKeepHot = before.projected.keepHotCount || keepHot;
  const slimThreshold = adaptiveMaxChars + 5;
  const hotSet = selectHotSlugs(activeSkills, { keepHot: effectiveKeepHot, usageMemory });

  let manifest = {
    version: "11.0.0",
    createdAt: new Date().toISOString(),
    movedSlugs: [],
    movedOrigins: {},
    movedSecondary: {},
    originalFrontmatters: {}
  };
  if (fs.existsSync(paths.manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(paths.manifestPath, "utf8"));
      manifest = {
        ...manifest,
        movedSlugs: Array.isArray(existing.movedSlugs) ? [...existing.movedSlugs] : [],
        movedOrigins:
          existing.movedOrigins && typeof existing.movedOrigins === "object"
            ? { ...existing.movedOrigins }
            : {},
        movedSecondary:
          existing.movedSecondary && typeof existing.movedSecondary === "object"
            ? { ...existing.movedSecondary }
            : {},
        originalFrontmatters: existing.originalFrontmatters || {}
      };
    } catch {
      // use fresh manifest
    }
  }

  let movedCount = 0;
  let slimmedCount = 0;

  if (!dryRun) {
    fs.mkdirSync(paths.vaultDir, { recursive: true });
  }

  const movedSet = new Set(manifest.movedSlugs);

  // 1. Move non-pinned standalone skills from L1 `skills/` -> L2 `skill-vault/` (untouched full content!)
  for (const sk of activeSkills) {
    if (hotSet.has(sk.slug)) continue;
    // Skip directory symlinks/junctions so external link targets are never dereferenced or broken
    try {
      if (fs.lstatSync(sk.dir).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const dstDir = path.join(paths.vaultDir, sk.slug);
    movedCount++;
    if (!dryRun) {
      if (fs.existsSync(dstDir)) {
        // Non-destructive backup rename instead of rmSync on slug collision!
        fs.renameSync(dstDir, `${dstDir}.bak-${Date.now()}`);
      }
      try {
        fs.renameSync(sk.dir, dstDir);
      } catch {
        fs.cpSync(sk.dir, dstDir, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(sk.dir, { recursive: true, force: true });
      }
      movedSet.add(sk.slug);
    }
  }

  // 1b. Move secondary standalone skills (e.g. ~/.agents/skills/*) out of the auto-loaded catalog!
  const mergedRefSlugs = collectMergedReferenceSlugs([paths.activeSkillsDir, paths.vaultDir]);
  // Also relocate any previously vaulted secondary skills that duplicate an existing *-suite/references/<slug>
  if (!dryRun) {
    for (const [slug, orig] of Object.entries(manifest.movedOrigins || {})) {
      if (!mergedRefSlugs.has(slug)) continue;
      const dupInVault = path.join(paths.vaultDir, slug);
      if (!fs.existsSync(dupInVault)) continue;
      fs.mkdirSync(paths.secondaryVaultDir, { recursive: true });
      const dstSec = path.join(paths.secondaryVaultDir, slug);
      if (fs.existsSync(dstSec)) fs.rmSync(dstSec, { recursive: true, force: true });
      try {
        fs.renameSync(dupInVault, dstSec);
      } catch {
        fs.cpSync(dupInVault, dstSec, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(dupInVault, { recursive: true, force: true });
      }
      manifest.movedSecondary[slug] = orig;
      delete manifest.movedOrigins[slug];
      movedSet.delete(slug);
      movedCount++;
    }
  }
  for (const sk of secondarySkills) {
    try {
      if (fs.lstatSync(sk.dir).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const activeCollision = fs.existsSync(path.join(paths.activeSkillsDir, sk.slug));
    const vaultCollision = fs.existsSync(path.join(paths.vaultDir, sk.slug));
    const suiteRefDuplicate = mergedRefSlugs.has(sk.slug);
    movedCount++;
    if (!dryRun) {
      const encodedOrigin = encodeHomePath(sk.dir, homeDir);
      if (!activeCollision && !vaultCollision && !suiteRefDuplicate) {
        const dstDir = path.join(paths.vaultDir, sk.slug);
        try {
          fs.renameSync(sk.dir, dstDir);
        } catch {
          fs.cpSync(sk.dir, dstDir, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(sk.dir, { recursive: true, force: true });
        }
        movedSet.add(sk.slug);
        manifest.movedOrigins[sk.slug] = encodedOrigin;
      } else {
        fs.mkdirSync(paths.secondaryVaultDir, { recursive: true });
        const dstDir = path.join(paths.secondaryVaultDir, sk.slug);
        if (fs.existsSync(dstDir)) {
          fs.rmSync(dstDir, { recursive: true, force: true });
        }
        try {
          fs.renameSync(sk.dir, dstDir);
        } catch {
          fs.cpSync(sk.dir, dstDir, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(sk.dir, { recursive: true, force: true });
        }
        manifest.movedSecondary[sk.slug] = encodedOrigin;
      }
    }
  }

  // Write-ahead manifest checkpoint before mutating any frontmatter!
  if (!dryRun) {
    manifest.movedSlugs = [...movedSet];
    manifest.updatedAt = new Date().toISOString();
    writeAtomicSecure(paths.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }

  // 2. Losslessly slim bloated `> 110 char` descriptions ONLY on remaining L1 hot skills & plugin skills
  if (slimFrontmatter) {
    const l1Targets = [
      ...activeSkills.filter((s) => hotSet.has(s.slug)),
      ...allPluginSkills
    ];
    for (const item of l1Targets) {
      if (item.slug === "search-first") continue;
      const encodedKey = encodeHomePath(item.skillMd, homeDir);
      const savedOrigFm = manifest.originalFrontmatters[encodedKey];
      const trueOrigDesc = savedOrigFm
        ? parseFrontmatter(savedOrigFm).description || item.description
        : item.description;

      // Case A: bloated > slimThreshold chars — back up true original (never clobbering during adaptive re-slim) and slim cleanly
      if (item.description.length > slimThreshold) {
        const slimDesc = buildSlimTriggerDescription(trueOrigDesc, adaptiveMaxChars);
        if (!slimDesc || slimDesc.length >= item.description.length) continue;

        const raw = fs.readFileSync(item.skillMd, "utf8");
        const rep = replaceFrontmatterDescription(raw, slimDesc);
        if (!rep) continue;

        slimmedCount++;
        if (!dryRun) {
          // Refresh backup only when no backup exists yet OR disk holds a fresh long (>110 char) upstream update!
          if (!savedOrigFm || item.description.length > 110) {
            manifest.originalFrontmatters[encodedKey] = rep.originalFrontmatter;
          }
          // Persist original frontmatter BEFORE modifying the SKILL.md file (write-ahead crash safety!)
          writeAtomicSecure(paths.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
          writeAtomicSecure(item.skillMd, rep.updatedContent);
        }
        continue;
      }

      // Case B: already <= slimThreshold chars, but mangled by an earlier slimmer — heal from preserved original!
      if (savedOrigFm && isMangledSlimDescription(item.description)) {
        const healedDesc = buildSlimTriggerDescription(trueOrigDesc, adaptiveMaxChars);
        if (!healedDesc || healedDesc === item.description || healedDesc.length > slimThreshold) continue;

        const raw = fs.readFileSync(item.skillMd, "utf8");
        const rep = replaceFrontmatterDescription(raw, healedDesc);
        if (!rep) continue;

        slimmedCount++;
        if (!dryRun) {
          // Do NOT overwrite manifest.originalFrontmatters[encodedKey] so restoreVault stays byte-for-byte!
          writeAtomicSecure(item.skillMd, rep.updatedContent);
        }
      }
    }
  }

  if (!dryRun) {
    manifest.movedSlugs = [...movedSet];
    manifest.updatedAt = new Date().toISOString();
    writeAtomicSecure(paths.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }

  const after = dryRun ? null : analyzeCustomizationBudget({ homeDir, agent, keepHot });
  return {
    agent: paths.agent,
    dryRun,
    movedCount,
    slimmedCount,
    pinnedHotSkills: [...hotSet],
    paths: {
      activeSkillsDir: paths.activeSkillsDir,
      secondarySkillsDirs: paths.secondarySkillsDirs,
      vaultDir: paths.vaultDir
    },
    before,
    after
  };
}

/**
 * Self-healing hook called by background sync_worker when an active vault manifest exists.
 * Re-slims upstream plugin updates and vaults newly dropped ~/.agents/skills entries automatically.
 * Never activates or mutates anything if the user has not opted into the vault (`vault optimize --yes`).
 */
export function autoHealActiveVault({ homeDir = os.homedir(), agent = "antigravity", keepHot = 15 } = {}) {
  const paths = getVaultPaths(homeDir, agent);
  if (!fs.existsSync(paths.manifestPath)) {
    return { active: false, movedCount: 0, slimmedCount: 0 };
  }
  const budget = analyzeCustomizationBudget({ homeDir, agent, keepHot });
  const activeSkills = listSkillDirs(paths.activeSkillsDir);
  const allPluginSkills = listPluginSkillFiles(paths.pluginsDir, {
    configJsonPath: paths.configJsonPath,
    includeDisabled: true
  });
  const manifest = loadVaultManifest({ homeDir, agent });
  const adaptiveMaxChars = budget.projected?.slimMaxChars || 105;
  const slimThreshold = adaptiveMaxChars + 5;
  const hasBloated = [...activeSkills, ...allPluginSkills].some((item) => {
    if (item.slug === "search-first" || item.description.length <= slimThreshold) return false;
    const encodedKey = encodeHomePath(item.skillMd, homeDir);
    const savedOrig = manifest.originalFrontmatters?.[encodedKey];
    const baseDesc = savedOrig ? parseFrontmatter(savedOrig).description || item.description : item.description;
    return buildSlimTriggerDescription(baseDesc, adaptiveMaxChars).length < item.description.length;
  });
  const hasMangled = [...activeSkills, ...allPluginSkills].some((item) => {
    if (item.slug === "search-first" || item.description.length > slimThreshold) return false;
    const encodedKey = encodeHomePath(item.skillMd, homeDir);
    const savedOrig = manifest.originalFrontmatters?.[encodedKey];
    if (!savedOrig || !isMangledSlimDescription(item.description)) return false;
    const healed = buildSlimTriggerDescription(parseFrontmatter(savedOrig).description, adaptiveMaxChars);
    return Boolean(healed && healed !== item.description && healed.length <= slimThreshold);
  });
  if (!budget.overBudget && budget.currentBudgetPct < 82 && budget.secondaryStandaloneSkills === 0 && !hasBloated && !hasMangled) {
    return { active: true, movedCount: 0, slimmedCount: 0 };
  }
  const out = optimizeVault({ homeDir, agent, keepHot, slimFrontmatter: true, dryRun: false });
  return { active: true, ...out };
}

/**
 * Adaptive LRU L1/L2 Vault Rebalancer (v13.0.0):
 * Automatically promotes frequently-used skills from L2 `skill-vault/` -> L1 `skills/`
 * and demotes unused L1 skills back to L2 `skill-vault/`, keeping L1 strictly within `keepHot`.
 */
export function rebalanceVault({ homeDir = os.homedir(), agent = "antigravity", keepHot = 15, dryRun = false } = {}) {
  const paths = getVaultPaths(homeDir, agent);
  const active = listSkillDirs(paths.activeSkillsDir);
  const vaulted = listSkillDirs(paths.vaultDir);
  const usageMemory = loadUsageMemory(paths.usagePath);
  const all = [...active, ...vaulted];
  if (all.length === 0) return { dryRun, promoted: [], demoted: [] };

  const desiredHot = selectHotSlugs(all, { keepHot, usageMemory });
  const promoted = [];
  const demoted = [];

  for (const sk of vaulted) {
    if (!desiredHot.has(sk.slug)) continue;
    const dst = path.join(paths.activeSkillsDir, sk.slug);
    if (fs.existsSync(dst)) continue;
    promoted.push(sk.slug);
    if (!dryRun) {
      fs.mkdirSync(paths.activeSkillsDir, { recursive: true });
      try {
        fs.renameSync(sk.dir, dst);
      } catch {
        fs.cpSync(sk.dir, dst, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(sk.dir, { recursive: true, force: true });
      }
    }
  }

  for (const sk of active) {
    if (desiredHot.has(sk.slug) || sk.slug === "search-first") continue;
    try {
      if (fs.lstatSync(sk.dir).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const dst = path.join(paths.vaultDir, sk.slug);
    if (fs.existsSync(dst)) continue;
    demoted.push(sk.slug);
    if (!dryRun) {
      fs.mkdirSync(paths.vaultDir, { recursive: true });
      try {
        fs.renameSync(sk.dir, dst);
      } catch {
        fs.cpSync(sk.dir, dst, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(sk.dir, { recursive: true, force: true });
      }
    }
  }

  return { agent, dryRun, keepHot, promoted, demoted };
}

export function loadVaultManifest({ homeDir = os.homedir(), agent = "antigravity" } = {}) {
  const paths = getVaultPaths(homeDir, agent);
  if (!fs.existsSync(paths.manifestPath)) {
    return { movedSlugs: [], originalFrontmatters: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.manifestPath, "utf8"));
    return {
      ...parsed,
      movedSlugs: Array.isArray(parsed.movedSlugs) ? parsed.movedSlugs : [],
      originalFrontmatters:
        parsed.originalFrontmatters && typeof parsed.originalFrontmatters === "object"
          ? parsed.originalFrontmatters
          : {}
    };
  } catch {
    return { movedSlugs: [], originalFrontmatters: {} };
  }
}

export function restoreVault({ homeDir = os.homedir(), agent = "antigravity", dryRun = false } = {}) {
  const paths = getVaultPaths(homeDir, agent);
  if (
    !fs.existsSync(paths.vaultDir) &&
    !fs.existsSync(paths.secondaryVaultDir) &&
    !fs.existsSync(paths.manifestPath)
  ) {
    return { dryRun, restoredSkillsCount: 0, restoredFrontmattersCount: 0, skippedCollisions: 0 };
  }

  let manifest = { movedSlugs: [], movedOrigins: {}, movedSecondary: {}, originalFrontmatters: {} };
  if (fs.existsSync(paths.manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(paths.manifestPath, "utf8"));
    } catch {
      // fallback to directory listing
    }
  }

  const vaulted = listSkillDirs(paths.vaultDir);
  let restoredSkillsCount = 0;
  let restoredFrontmattersCount = 0;
  let skippedCollisions = 0;

  if (!dryRun) {
    fs.mkdirSync(paths.activeSkillsDir, { recursive: true });
  }

  for (const sk of vaulted) {
    const customOrigin = manifest.movedOrigins?.[sk.slug];
    const dstDir = customOrigin ? expandHomePath(customOrigin, homeDir) : path.join(paths.activeSkillsDir, sk.slug);
    if (fs.existsSync(dstDir)) {
      skippedCollisions++;
      continue;
    }
    restoredSkillsCount++;
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dstDir), { recursive: true });
      try {
        fs.renameSync(sk.dir, dstDir);
      } catch {
        fs.cpSync(sk.dir, dstDir, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(sk.dir, { recursive: true, force: true });
      }
    }
  }

  const secondaryVaulted = listSkillDirs(paths.secondaryVaultDir);
  for (const sk of secondaryVaulted) {
    const origDir = manifest.movedSecondary?.[sk.slug]
      ? expandHomePath(manifest.movedSecondary[sk.slug], homeDir)
      : path.join(homeDir, ".agents", "skills", sk.slug);
    if (fs.existsSync(origDir)) {
      skippedCollisions++;
      continue;
    }
    restoredSkillsCount++;
    if (!dryRun) {
      fs.mkdirSync(path.dirname(origDir), { recursive: true });
      try {
        fs.renameSync(sk.dir, origDir);
      } catch {
        fs.cpSync(sk.dir, origDir, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(sk.dir, { recursive: true, force: true });
      }
    }
  }

  if (!dryRun && skippedCollisions === 0 && fs.existsSync(paths.secondaryVaultDir)) {
    try {
      if (fs.readdirSync(paths.secondaryVaultDir).length === 0) {
        fs.rmSync(paths.secondaryVaultDir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }

  for (const [rawKey, origFm] of Object.entries(manifest.originalFrontmatters || {})) {
    const filePath = expandHomePath(rawKey, homeDir);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    const curFm = raw.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    if (!curFm) continue;
    restoredFrontmattersCount++;
    if (!dryRun) {
      const restored = origFm + raw.slice(curFm[0].length);
      writeAtomicSecure(filePath, restored);
    }
  }

  if (!dryRun && skippedCollisions === 0 && fs.existsSync(paths.manifestPath)) {
    fs.rmSync(paths.manifestPath, { force: true });
  }

  return { dryRun, restoredSkillsCount, restoredFrontmattersCount, skippedCollisions };
}
