/**
 * Health check diagnostics for search-first across detected agents.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import { detectAgents } from "./installer.mjs";
import { auditGlobalRules } from "./auditor.mjs";
import { analyzeCustomizationBudget } from "./vault.mjs";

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

export function runDoctor({ homeDir = os.homedir(), dataDir } = {}) {
  const checks = [];
  const agents = detectAgents(homeDir);
  checks.push({
    name: "detected-agents",
    ok: agents.length > 0,
    detail: agents.length ? agents.map((a) => a.id).join(", ") : "none"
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

  if (dataDir) {
    const idxPath = path.join(dataDir, "skill-index.json");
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

  const budget = analyzeCustomizationBudget({ homeDir });
  checks.push({
    name: "customization-budget",
    // Informational advisory if over budget so `doctor` stays green on fresh installs while surfacing exact fix!
    ok: true,
    detail: budget.overBudget
      ? `OVER BUDGET: ~${budget.currentTotalTokens}/${budget.budgetLimit} tok (${budget.currentBudgetPct}%, ~${budget.excludedCountEstimate} excluded | skills=${budget.currentSkillsTokens}, mcp=${budget.mcpToolsTokens}, subagents=${budget.subagentsTokens}) -> run 'search-first vault optimize --yes' to drop to ~${budget.projected.projectedTotalTokens} tok (0 excluded)`
      : `healthy (~${budget.currentTotalTokens}/${budget.budgetLimit} tok, ${budget.currentBudgetPct}%, 0 excluded | skills=${budget.currentSkillsTokens}, mcp=${budget.mcpToolsTokens}, subagents=${budget.subagentsTokens}, vaulted=${budget.vaultedSkills})`
  });

  return {
    healthy: checks.every((c) => c.ok),
    checks
  };
}
