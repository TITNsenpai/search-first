/**
 * Health check diagnostics for search-first across detected agents.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import {
  detectAgents,
  buildWorkspaceAdapterSpec,
  hasActiveWorkspaceInstall,
  AGENT_CAPABILITY_TIERS,
  INSTALL_MANIFEST_NAME
} from "./installer.mjs";
import { auditGlobalRules } from "./auditor.mjs";
import { analyzeCustomizationBudget } from "./vault.mjs";
import { lintSkillContracts } from "./contracts.mjs";
import { aggregateSkillOutcomes, loadFeedbackEvalCases } from "./outcomes.mjs";
import { SEARCH_FIRST_VERSION } from "./capsule.mjs";

function readInstalledAdapterVersion(skillsDir) {
  if (!skillsDir) return null;
  const capsulePath = path.join(skillsDir, "search-first", "engine", "capsule.mjs");
  if (fs.existsSync(capsulePath)) {
    try {
      const m = fs.readFileSync(capsulePath, "utf8").match(/SEARCH_FIRST_VERSION\s*=\s*["']([^"']+)["']/);
      if (m) return m[1].trim();
    } catch {
      // ignore unreadable capsule
    }
  }
  const skillPath = path.join(skillsDir, "search-first", "SKILL.md");
  if (fs.existsSync(skillPath)) {
    try {
      const m = fs.readFileSync(skillPath, "utf8").match(/^#\s+Search First\s+\(v([0-9]+\.[0-9]+\.[0-9]+)/m);
      if (m) return m[1].trim();
    } catch {
      // ignore unreadable SKILL.md
    }
  }
  return null;
}

function probeHook(hookPath, stdinPayload, homeDir, validateFn) {
  try {
    const stdout = execFileSync(process.execPath, [hookPath], {
      input: JSON.stringify(stdinPayload),
      encoding: "utf8",
      timeout: 4000,
      env: { ...process.env, SEARCH_FIRST_HOME: homeDir, SEARCH_FIRST_STATELESS: "1" }
    });
    const parsed = JSON.parse(stdout);
    return validateFn(parsed)
      ? { ok: true, detail: `live probe OK (${path.basename(hookPath)})` }
      : { ok: false, detail: `unexpected JSON contract from ${path.basename(hookPath)}` };
  } catch (err) {
    return { ok: false, detail: `hook probe failed: ${err.message}` };
  }
}

export function runDoctor({
  homeDir = os.homedir(),
  cwd = process.cwd(),
  dataDir,
  onlyAgents = null,
  workspaceOnly = false,
  customAdapters = []
} = {}) {
  const checks = [];
  let agents = [];
  if (workspaceOnly) {
    agents = cwd ? [buildWorkspaceAdapterSpec(cwd)] : [];
  } else if (Array.isArray(customAdapters) && customAdapters.length > 0) {
    agents = detectAgents(homeDir, { cwd, customAdapters });
  } else if (onlyAgents?.length) {
    agents = detectAgents(homeDir, { onlyAgents, cwd });
  } else {
    const manifestPath = homeDir ? path.join(homeDir, INSTALL_MANIFEST_NAME) : null;
    let manifestInstalled = [];
    if (manifestPath && fs.existsSync(manifestPath)) {
      try {
        const man = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        if (Array.isArray(man?.installedAgents) && man.installedAgents.length > 0) {
          manifestInstalled = man.installedAgents;
        }
      } catch {
        // ignore invalid manifest
      }
    }
    if (manifestInstalled.length > 0) {
      agents = [...manifestInstalled];
      if (cwd && hasActiveWorkspaceInstall(cwd) && !agents.some((a) => a.id === "workspace")) {
        agents.push(buildWorkspaceAdapterSpec(cwd));
      }
    } else {
      const detectedHome = detectAgents(homeDir);
      const anyHomeInstalled = detectedHome.some((a) =>
        fs.existsSync(path.join(a.skillsDir, "search-first", "SKILL.md"))
      );
      if (!anyHomeInstalled && cwd && hasActiveWorkspaceInstall(cwd)) {
        agents = [buildWorkspaceAdapterSpec(cwd)];
      } else {
        agents = detectedHome;
      }
    }
  }
  const effectiveDataDir =
    dataDir ||
    (agents[0]?.skillsDir ? path.join(agents[0].skillsDir, "search-first", "hook") : null);
  const unconfiguredUniversal = !onlyAgents?.length && !workspaceOnly && agents.length === 0;
  checks.push({
    name: "detected-agents",
    ok: agents.length > 0 || unconfiguredUniversal,
    detail: agents.length
      ? agents.map((a) => `${a.id}(${a.tier || "C"})`).join(", ")
      : "universal-cli(D) — works standalone in ANY environment; run 'search-first up', 'search-first up --here', or 'search-first up --skills-dir <dir> --rules-file <file>' to bind an agent"
  });

  for (const a of agents) {
    const skillPath = path.join(a.skillsDir, "search-first", "SKILL.md");
    checks.push({
      name: `${a.id}:skill`,
      ok: fs.existsSync(skillPath),
      detail: skillPath
    });
    if (a.id === "antigravity" && a.hooksJson) {
      let valid = false;
      try {
        JSON.parse(fs.readFileSync(a.hooksJson, "utf8"));
        valid = true;
      } catch {
        valid = false;
      }
      checks.push({
        name: "antigravity:hooks.json",
        ok: valid,
        detail: a.hooksJson
      });
      const hookPath = path.join(a.hooksDir, "search_first_pre_invocation.mjs");
      if (fs.existsSync(hookPath)) {
        const probe = probeHook(
          hookPath,
          { lastUserInput: "Design a logo" },
          homeDir,
          (out) => Array.isArray(out?.injectSteps) && out.injectSteps.length > 0
        );
        checks.push({ name: "antigravity:hook-probe", ...probe });
      }
    }
    if (a.id === "claude-code" && a.settingsJson) {
      let valid = false;
      if (fs.existsSync(a.settingsJson)) {
        try {
          JSON.parse(fs.readFileSync(a.settingsJson, "utf8"));
          valid = true;
        } catch {
          valid = false;
        }
        checks.push({
          name: "claude-code:settings.json",
          ok: valid,
          detail: a.settingsJson
        });
      }
      const hookPath = path.join(a.hooksDir, "search_first_user_prompt_submit.mjs");
      if (fs.existsSync(hookPath)) {
        const probe = probeHook(
          hookPath,
          { prompt: "Design a logo" },
          homeDir,
          (out) =>
            out?.hookSpecificOutput?.hookEventName === "UserPromptSubmit" &&
            typeof out?.hookSpecificOutput?.additionalContext === "string" &&
            out.hookSpecificOutput.additionalContext.length > 0
        );
        checks.push({ name: "claude-code:hook-probe", ...probe });
      }
    }
  }

  if (effectiveDataDir && (dataDir || onlyAgents?.length)) {
    const idxPath = path.join(effectiveDataDir, "skill-index.json");
    if (fs.existsSync(idxPath)) {
      try {
        const idx = JSON.parse(fs.readFileSync(idxPath, "utf8"));
        checks.push({
          name: "bm25-index",
          ok: (idx.docCount || 0) > 0,
          detail: `${idx.docCount} capabilities indexed (${idx.generatedAt})`
        });
      } catch {
        checks.push({ name: "bm25-index", ok: false, detail: "corrupted JSON" });
      }
    } else {
      checks.push({
        name: "bm25-index",
        ok: false,
        detail: "not built yet — run `search-first sync`"
      });
    }
  }

  const ruleAudit = auditGlobalRules({ homeDir, fix: false });
  checks.push({
    name: "global-rules-dedup",
    ok: ruleAudit.healthy,
    detail: ruleAudit.healthy
      ? "0 duplicate global rule leaks"
      : `${ruleAudit.issueCount} duplicate rule leak(s) (~${ruleAudit.savedTokensPerTurn} wasted tok/turn) — run 'search-first audit --fix'`
  });

  const detectedIds = agents.map((a) => a.id);
  const budgetAgent =
    ["antigravity", "claude-code", "cursor", "muse", "codex", "goose"].find((id) =>
      detectedIds.includes(id)
    ) || "antigravity";
  const budget = analyzeCustomizationBudget({ homeDir, agent: budgetAgent });
  const budgetPrefix = budgetAgent === "antigravity" ? "" : `[${budgetAgent}] `;
  const optimizeCmd =
    budgetAgent === "antigravity"
      ? "search-first vault optimize --yes"
      : `search-first vault optimize --agent ${budgetAgent} --yes`;
  checks.push({
    name: "customization-budget",
    // Advisory warning when over budget: prints WARN (never OK) while keeping fresh installs non-fatal.
    ok: true,
    level: budget.overBudget ? "warn" : "ok",
    advisory: Boolean(budget.overBudget),
    detail: budget.overBudget
      ? `${budgetPrefix}OVER BUDGET: ~${budget.currentTotalTokens}/${budget.budgetLimit} tok (${budget.currentBudgetPct}%, ~${budget.excludedCountEstimate} excluded | skills=${budget.currentSkillsTokens}, mcp=${budget.mcpToolsTokens}, subagents=${budget.subagentsTokens}) -> run '${optimizeCmd}' to drop to ~${budget.projected.projectedTotalTokens} tok (0 excluded)`
      : `${budgetPrefix}healthy (~${budget.currentTotalTokens}/${budget.budgetLimit} tok, ${budget.currentBudgetPct}%, 0 excluded | skills=${budget.currentSkillsTokens}, mcp=${budget.mcpToolsTokens}, subagents=${budget.subagentsTokens}, vaulted=${budget.vaultedSkills})`
  });

  // Phase 5: Tier & active enforcement summary
  const activeTiers = [...new Set(agents.map((a) => a.tier || "C"))].sort();
  const tierDetail =
    activeTiers.length === 0
      ? `Tier D (CLI-only): enforced=[${AGENT_CAPABILITY_TIERS.D.enforced}]; instructed=[none]`
      : activeTiers
          .map((t) => {
            const meta = AGENT_CAPABILITY_TIERS[t] || AGENT_CAPABILITY_TIERS.C;
            const ids = agents.filter((a) => (a.tier || "C") === t).map((a) => a.id).join(",");
            return `Tier ${t} (${ids}): enforced=[${meta.enforced}]; instructed=[${meta.instructed}]`;
          })
          .join(" | ");
  checks.push({
    name: "tier-enforcement",
    ok: true,
    detail: tierDetail
  });

  // Adapter version-drift detection (CLI engine vs installed agent bundles)
  const driftedAdapters = [];
  const matchedAdapters = [];
  for (const a of agents) {
    const installedVer = readInstalledAdapterVersion(a.skillsDir);
    if (!installedVer) continue;
    if (installedVer !== SEARCH_FIRST_VERSION) {
      driftedAdapters.push(`${a.id}(v${installedVer} != v${SEARCH_FIRST_VERSION})`);
    } else {
      matchedAdapters.push(`${a.id}(v${installedVer})`);
    }
  }
  checks.push({
    name: "version-drift",
    ok: driftedAdapters.length === 0,
    detail:
      driftedAdapters.length > 0
        ? `DRIFT: ${driftedAdapters.join(", ")} — run 'search-first up' to sync`
        : matchedAdapters.length > 0
          ? `in sync at v${SEARCH_FIRST_VERSION} (${matchedAdapters.join(", ")})`
          : `CLI v${SEARCH_FIRST_VERSION} (no versioned adapter bundles detected)`
  });

  // Phase 5: Library contract coverage
  let contractDetail = "0 skills indexed";
  const idxPathForContracts = effectiveDataDir ? path.join(effectiveDataDir, "skill-index.json") : null;
  if (idxPathForContracts && fs.existsSync(idxPathForContracts)) {
    try {
      const idx = JSON.parse(fs.readFileSync(idxPathForContracts, "utf8"));
      const skillDocs = (idx.docs || []).filter((d) => (d.kind || "skill") === "skill");
      const withContract = skillDocs.filter((d) => d.contract && typeof d.contract === "object").length;
      const withAnti = skillDocs.filter((d) => Array.isArray(d.contract?.anti_triggers?.keywords) && d.contract.anti_triggers.keywords.length > 0 || Array.isArray(d.contract?.anti_triggers?.file_types) && d.contract.anti_triggers.file_types.length > 0 || Array.isArray(d.contract?.anti_triggers?.patterns) && d.contract.anti_triggers.patterns.length > 0).length;
      const pct = skillDocs.length > 0 ? ((withContract / skillDocs.length) * 100).toFixed(1) : "0.0";
      const antiPct = withContract > 0 ? ((withAnti / withContract) * 100).toFixed(1) : "0.0";
      contractDetail = `${withContract}/${skillDocs.length} skills have contracts (${pct}% coverage, anti-triggers=${antiPct}% of contracted)`;
    } catch {
      contractDetail = "skill-index.json unreadable";
    }
  } else {
    const lint = lintSkillContracts({ homeDir });
    contractDetail = `${lint.withContract}/${lint.totalSkills} skills have contracts (${lint.contractCoveragePct}% coverage, anti-triggers=${lint.antiTriggerCoveragePct}% of contracted)`;
  }
  checks.push({
    name: "contract-coverage",
    ok: true,
    detail: contractDetail
  });

  // Phase 5: Local outcome ledger & feedback regression eval status
  const outcomesPath = effectiveDataDir ? path.join(effectiveDataDir, "outcomes.jsonl") : null;
  const fbPath = effectiveDataDir ? path.join(effectiveDataDir, "feedback-evals.json") : null;
  const agg = outcomesPath && fs.existsSync(outcomesPath) ? aggregateSkillOutcomes(outcomesPath) : { totalEvents: 0, skillCount: 0 };
  const fbCases = fbPath && fs.existsSync(fbPath) ? loadFeedbackEvalCases(fbPath) : [];
  checks.push({
    name: "outcome-ledger",
    ok: true,
    detail: `events=${agg.totalEvents}, skills=${agg.skillCount}, feedbackEvals=${fbCases.length}`
  });

  return {
    healthy: checks.every((c) => c.ok),
    checks
  };
}
