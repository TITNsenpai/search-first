/**
 * ROI report (v13.2): turns the optimizer's token savings into money, from files that exist on disk.
 *
 * Baseline = every discoverable skill loaded with its original description (what an un-optimized agent
 * such as Claude Code pays on every turn). Current = what is still loaded now. The difference is a
 * measured token count; the dollar figure is an ESTIMATE that depends on --price and --turns.
 * Prompt caching can make real billing lower, so the report always prints its assumptions.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { analyzeCustomizationBudget, getVaultPaths, listSkillDirs } from "./vault.mjs";

function sumTokens(dir) {
  try {
    return listSkillDirs(dir).reduce((s, x) => s + x.tokens, 0);
  } catch {
    return 0;
  }
}

export function computeRoi({
  homeDir = os.homedir(),
  agent = "antigravity",
  pricePerMTok = 3,
  turnsPerDay = 100,
  routingTokensPerTurn = 95
} = {}) {
  const paths = getVaultPaths(homeDir, agent);
  const budget = analyzeCustomizationBudget({ homeDir, agent });

  // Vaulted skills (excluding merged Super-Skill wrappers, which are counted via their archived originals)
  let suiteSlugs = new Set();
  let archivedTokens = 0;
  let mergedSkills = 0;
  const archiveRoot = path.join(path.dirname(paths.vaultDir), "skill-archive");
  try {
    const mm = JSON.parse(fs.readFileSync(path.join(archiveRoot, "merge-manifest.json"), "utf8"));
    for (const m of Object.values(mm.merges || {})) {
      suiteSlugs.add(m.suiteSlug);
      mergedSkills += (m.members || []).length;
      archivedTokens += sumTokens(path.join(archiveRoot, m.mergeId));
    }
  } catch {
    /* no merges yet */
  }
  let vaultedTokens = 0;
  try {
    for (const s of listSkillDirs(paths.vaultDir)) {
      if (!suiteSlugs.has(s.slug)) vaultedTokens += s.tokens;
    }
  } catch {
    /* no vault yet */
  }

  const overhead = budget.currentTotalTokens - budget.currentSkillsTokens;
  const baselinePerTurn = budget.currentSkillsTokens + vaultedTokens + archivedTokens + overhead;
  const currentPerTurn = Math.round(budget.currentTotalTokens + routingTokensPerTurn);
  const savedPerTurn = Math.max(0, baselinePerTurn - currentPerTurn);
  const dollarsPerMonth = (savedPerTurn * turnsPerDay * 30 * pricePerMTok) / 1e6;

  return {
    agent,
    discoverableSkills: budget.totalDiscoverableSkills,
    mergedSkills,
    mergedSuites: suiteSlugs.size,
    baselineTokensPerTurn: baselinePerTurn,
    currentTokensPerTurn: currentPerTurn,
    savedTokensPerTurn: savedPerTurn,
    savedPct: baselinePerTurn ? Number(((savedPerTurn / baselinePerTurn) * 100).toFixed(1)) : 0,
    assumptions: { pricePerMTok, turnsPerDay, routingTokensPerTurn },
    estimatedDollarsPerMonth: Number(dollarsPerMonth.toFixed(2)),
    estimatedDollarsPerYear: Number((dollarsPerMonth * 12).toFixed(2)),
    note: "Token counts are measured from files on disk; dollars are an estimate (prompt caching can lower real billing)."
  };
}

export function formatRoiMarkdown(r) {
  return [
    "# search-first ROI report",
    "",
    "| | Tokens per turn |",
    "|---|---|",
    "| Before (all " + r.discoverableSkills + " skills loaded) | " + r.baselineTokensPerTurn.toLocaleString("en-US") + " |",
    "| After (optimized + routing) | " + r.currentTokensPerTurn.toLocaleString("en-US") + " |",
    "| **Saved** | **" + r.savedTokensPerTurn.toLocaleString("en-US") + " (" + r.savedPct + "%)** |",
    "",
    "Merged " + r.mergedSkills + " overlapping skills into " + r.mergedSuites + " Super-Skills.",
    "",
    "**Estimated savings: \$" + r.estimatedDollarsPerMonth.toLocaleString("en-US") + " / month (\$" + r.estimatedDollarsPerYear.toLocaleString("en-US") + " / year)**",
    "",
    "Assumptions: \$" + r.assumptions.pricePerMTok + " per 1M input tokens, " + r.assumptions.turnsPerDay + " turns/day, " + r.assumptions.routingTokensPerTurn + " routing tokens/turn.",
    "",
    "_" + r.note + "_",
    "",
    "_Antigravity caps the skill catalog at 20,000 tokens, so there the main win is that skills which used to be silently excluded are usable again; the dollar figure applies fully to agents without that cap (e.g. Claude Code)._",
    ""
  ].join("\n");
}
