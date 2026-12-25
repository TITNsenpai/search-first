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
import { writeAtomicSecure } from "./security.mjs";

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
    agents: ["muse", "codex", "cline", "roo-code", "opencode", "generic-tier-c"],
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
- **Search-First:** **T0** chat: reply directly. **T1** task: search first, load 1-2. **T2** broad build: scout, ask 2-4 Qs, prune, load 1-3.
- **Search & JIT:** Search via \`search_capabilities\`, native skill search, or \`search-first search\` (obey anti-triggers); load via \`get_skill_instructions\` or \`search-first read <id> --section capsule\`. On failure or domain shift, search before continuing; announce any new skill in one line.
- **Verify & Audit:** User rules > contract > skill. Run \`verify_completion\` or \`search-first verify-contract\` and self-audit first. State \`Skills used: <names>\` only when a skill was loaded (or \`Skill lookup skipped: <reason>\` if skipped).
${RULE_MARKER}`;

const STANDING_RULE_BLOCK = `${RULE_MARKER}
- **Search-First (Execution-Assurance 3-Tier Workflow — Universal Multi-Agent):** Hundreds of skills may live in \`skill-vault/\` outside your visible system prompt — never assume your preloaded skill list is complete. Classify each message first:
  - **T0 (chat/opinion/general Q):** answer directly, no lookup.
  - **T1 (small specific task):** search installed capabilities via MCP \`search_capabilities\` (5-12 English keywords; or CLI \`search-first search "<keywords>"\` if MCP is unavailable), obey contract anti-triggers, load 1-2 best skills via \`get_skill_instructions\` (supports \`section: "full" | "core" | "verification" | "capsule"\` and \`offset\`; or \`search-first read <id> --section capsule\`), then execute and verify. If \`noMatch: true\`, do not force an irrelevant skill.
  - **T2 (broad/team-sized build, e.g. a website or app):** (1) Analyze → (2) **Team Scout** titles/descriptions only via \`search_capabilities\` with multi-role \`queries: [...]\` and \`mode: "scout"\` (or CLI \`search-first search --role ... --mode scout\`) + inspect \`recommendedInstalls\` (+ any host catalog tool like \`search_marketplace\`) — do NOT load full \`SKILL.md\` yet → (3) **Clarify immediately:** ask 2-4 high-impact scoping questions with \`(Recommended)\` defaults IN THE SAME TURN using your interactive question tool (e.g. \`ask_question\` / \`AskUserQuestion\`) or numbered options inline if no question tool exists — NEVER end a turn saying "answer these questions" without actually presenting/calling them → (4) After user answers, **Re-check & Prune** unused tools (re-search if new needs appear) to save tokens → (5) Briefly state final loadout + plan, batch-load ONLY the final 1-3 skills via \`get_skill_instructions({ skill_ids: [...] })\` (or \`search-first read id1 id2\`), re-search JIT on failure/domain shift (announcing new skills in one line), and honor conflict precedence (\`user rules > specific contract > general skill\`) → (6) Verify contracts & evidence via \`verify_completion\` / \`search-first verify-contract\` before claiming done, deliver honestly (tested vs not), and call \`record_skill_feedback\` if the user corrects a pick.
  - Set \`SEARCH_FIRST_MODE=legacy\` only for old heuristic hook routing. Include \`Skills used: <names>\` ONLY when a skill was actually loaded (or \`Skill lookup skipped: <reason>\` if lookup was bypassed on a non-trivial task); omit on chat or turns where no skill was loaded.
${RULE_MARKER}`;

const ENGINE_FILES = [
  "security.mjs",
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

export function resolveNodeExecutable() {
  const exec = process.execPath;
  return exec && fs.existsSync(exec) ? exec.replace(/\\/g, "/") : "node";
}

export function detectAgents(homeDir = os.homedir(), { fallbackUnknownToTierC = false } = {}) {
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
    }
  ];
  const matched = candidates.filter((a) => fs.existsSync(a.marker));
  if (matched.length === 0 && fallbackUnknownToTierC && homeDir && fs.existsSync(homeDir)) {
    return [
      {
        id: "generic-tier-c",
        tier: "C",
        marker: homeDir,
        skillsDir: path.join(homeDir, ".agents", "skills"),
        rulesFile: path.join(homeDir, "AGENTS.md"),
        isFallback: true
      }
    ];
  }
  return matched;
}

const RUNTIME_STATE_FILES = new Set([
  "skill-index.json",
  "skill-paths.json",
  "learned-rules.json",
  "usage-memory.json",
  "last-turn.json",
  "turn-cache.json",
  "session-memory.json",
  "trusted-workspaces.json",
  "telemetry.json",
  "backups",
  "sync.lock",
  "t2-state.json"
]);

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

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (RUNTIME_STATE_FILES.has(entry.name) || entry.name.endsWith(".tmp")) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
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

function loadInstallManifest(homeDir) {
  const manifestPath = path.join(homeDir, INSTALL_MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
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
  fs.mkdirSync(engineDst, { recursive: true });
  for (const file of ENGINE_FILES) {
    const srcFile = path.join(repoRoot, "src", file);
    if (fs.existsSync(srcFile)) {
      const dstFile = path.join(engineDst, file);
      fs.copyFileSync(srcFile, dstFile);
      if (file === "mcp_entry.mjs") chmodExecutableSafe(dstFile);
    }
  }
  return engineDst;
}

export function installAll({
  repoRoot,
  homeDir = os.homedir(),
  dryRun = false,
  onlyAgents = null,
  useAbsoluteNode = true,
  fallbackUnknownToTierC = false
} = {}) {
  let agents = detectAgents(homeDir, { fallbackUnknownToTierC });
  if (onlyAgents && onlyAgents.length > 0) {
    agents = agents.filter((a) => onlyAgents.includes(a.id));
  }
  const actions = [];
  const skillSrc = path.join(repoRoot, "skills", "search-first");
  const nodeBin = useAbsoluteNode ? resolveNodeExecutable() : "node";
  const quotedNode = nodeBin.includes(" ") ? `"${nodeBin}"` : nodeBin;

  const existingManifest = !dryRun ? loadInstallManifest(homeDir) : null;
  const manifest = {
    version: "15.0.0",
    updatedAt: new Date().toISOString(),
    files: { ...(existingManifest?.files || {}) },
    createdDirs: [...new Set(existingManifest?.createdDirs || [])],
    installedAgents: Array.isArray(existingManifest?.installedAgents) ? [...existingManifest.installedAgents] : []
  };
  const createdDirsSet = new Set(manifest.createdDirs);
  const touchedFiles = new Set();
  const resolvedHome = path.resolve(homeDir);

  const recordPreInstallDir = (dirPath) => {
    if (!dirPath) return;
    let cur = path.resolve(dirPath);
    while (cur && cur !== resolvedHome) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      const normCur = process.platform === "win32" ? cur.toLowerCase() : cur;
      const normHome = process.platform === "win32" ? resolvedHome.toLowerCase() : resolvedHome;
      if (!normCur.startsWith(normHome + path.sep)) break;
      if (!fs.existsSync(cur)) createdDirsSet.add(cur);
      cur = parent;
    }
  };

  const recordPreInstallFile = (filePath) => {
    if (!filePath) return;
    const abs = path.resolve(filePath);
    touchedFiles.add(abs);
    if (!manifest.files[abs]) {
      const existed = fs.existsSync(abs);
      manifest.files[abs] = {
        existed,
        originalBase64: existed ? fs.readFileSync(abs).toString("base64") : null,
        isJson: abs.toLowerCase().endsWith(".json"),
        sha256AfterInstall: null
      };
    }
  };

  for (const agent of agents) {
    const skillDst = path.join(agent.skillsDir, "search-first");
    const ruleBlock = agent.tier === "C" ? TIER_C_STANDING_RULE_SNIPPET : STANDING_RULE_BLOCK;
    actions.push(`[${agent.id} | Tier ${agent.tier}] skill -> ${skillDst}`);
    actions.push(`[${agent.id} | Tier ${agent.tier}] rule  -> ${agent.rulesFile}${agent.tier === "C" ? " (compact <=200 tok)" : ""}`);

    if (!dryRun) {
      recordPreInstallDir(agent.skillsDir);
      recordPreInstallDir(path.dirname(agent.rulesFile));
      if (agent.hooksDir) recordPreInstallDir(agent.hooksDir);
      if (agent.mcpJson) recordPreInstallDir(path.dirname(agent.mcpJson));
      if (agent.hooksJson) recordPreInstallDir(path.dirname(agent.hooksJson));
      if (agent.settingsJson) recordPreInstallDir(path.dirname(agent.settingsJson));

      recordPreInstallFile(agent.rulesFile);
      if (agent.hooksJson) recordPreInstallFile(agent.hooksJson);
      if (agent.settingsJson) recordPreInstallFile(agent.settingsJson);
      if (agent.mcpJson) recordPreInstallFile(agent.mcpJson);

      copyDirRecursive(skillSrc, skillDst);
      const engineDst = bundleEngine(repoRoot, skillDst);
      actions.push(`[${agent.id}] engine -> ${engineDst}`);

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

      const prevIdx = manifest.installedAgents.findIndex((x) => x.id === agent.id);
      const agentSnap = {
        id: agent.id,
        tier: agent.tier,
        skillsDir: agent.skillsDir,
        rulesFile: agent.rulesFile,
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

  if (!dryRun && agents.length > 0) {
    for (const abs of touchedFiles) {
      if (fs.existsSync(abs) && manifest.files[abs]) {
        manifest.files[abs].sha256AfterInstall = sha256Buffer(fs.readFileSync(abs));
      }
    }
    manifest.createdDirs = [...createdDirsSet];
    manifest.updatedAt = new Date().toISOString();
    saveInstallManifest(homeDir, manifest);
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
  const skillSrc = path.join(repoRoot, "skills", "search-first");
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
    copyDirRecursive(skillSrc, skillDst);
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

export function uninstallAll({ homeDir = os.homedir(), dryRun = false, exactRestoreNewFiles = false } = {}) {
  const manifest = loadInstallManifest(homeDir);
  const detected = detectAgents(homeDir);
  const agentMap = new Map(detected.map((a) => [a.id, a]));
  if (Array.isArray(manifest?.installedAgents)) {
    for (const snapAgent of manifest.installedAgents) {
      if (snapAgent?.id && !agentMap.has(snapAgent.id)) {
        agentMap.set(snapAgent.id, snapAgent);
      }
    }
  }
  const agents = [...agentMap.values()];
  const actions = [];

  const restoreFileFromManifest = (filePath, fallbackFn) => {
    if (!filePath) return;
    const abs = path.resolve(filePath);
    const snap = manifest?.files?.[abs];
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
    const skillDst = path.join(agent.skillsDir, "search-first");
    if (fs.existsSync(skillDst)) {
      actions.push(`[${agent.id}] remove skill -> ${skillDst}`);
      if (!dryRun) fs.rmSync(skillDst, { recursive: true, force: true });
    }
    actions.push(`[${agent.id}] clean rule  -> ${agent.rulesFile}`);
    if (!dryRun) {
      restoreFileFromManifest(agent.rulesFile, () => removeRuleBlock(agent.rulesFile));
      if (agent.altRulesFile && agent.altRulesFile !== agent.rulesFile) {
        restoreFileFromManifest(agent.altRulesFile, () => removeRuleBlock(agent.altRulesFile));
      }
    }

    if (agent.mcpJson && fs.existsSync(agent.mcpJson)) {
      actions.push(`[${agent.id}] unregister mcp -> ${agent.mcpJson}`);
      if (!dryRun) {
        restoreFileFromManifest(agent.mcpJson, () => removeMcpServerEntry(agent.mcpJson));
      }
    }

    if (agent.id === "antigravity") {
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

    if (agent.id === "claude-code") {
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

  if (!dryRun && manifest) {
    const manifestPath = path.join(homeDir, INSTALL_MANIFEST_NAME);
    if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
    if (Array.isArray(manifest.createdDirs)) {
      const sortedDirs = [...manifest.createdDirs].sort((a, b) => b.length - a.length);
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
