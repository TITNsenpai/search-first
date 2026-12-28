/**
 * Cross-Agent Handoff Packet Exporter (Phase 6).
 *
 * Exports one structured JSON file containing task signals, selected picks with
 * matched contract clauses, pruned picks with reasons, conflicts, budget state,
 * and pending verification items so another agent can continue without re-searching.
 *
 * Zero external dependencies (Node.js stdlib only).
 */

import fs from "fs";
import path from "path";
import os from "os";
import { scanCapabilities, scanWorkspaceOverlay } from "./indexer.mjs";
import { matchCapabilities } from "./matcher.mjs";
import { detectWorkspaceContext } from "./context.mjs";
import { loadLearnedRules, loadUsageMemory } from "./memory.mjs";
import { readOutcomeEvents } from "./outcomes.mjs";
import { discoverDynamicSkillDirs, resolveSkillFile } from "./recall.mjs";
import { analyzeCustomizationBudget } from "./vault.mjs";
import {
  buildTaskState,
  parseSkillContract,
  verifySkillContract,
  arbitrateConflicts
} from "./contracts.mjs";
import {
  redactSecretsAndPII,
  isWorkspaceTrusted,
  writeAtomicSecure
} from "./security.mjs";

function loadJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function resolveHookDir(homeDir, dataDir, cwd = null) {
  if (dataDir && fs.existsSync(dataDir)) return dataDir;
  const dynamicHooks = discoverDynamicSkillDirs(homeDir).map((d) => path.join(d, "search-first", "hook"));
  const candidates = [
    path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook"),
    path.join(homeDir, ".claude", "skills", "search-first", "hook"),
    path.join(homeDir, ".cursor", "skills", "search-first", "hook"),
    path.join(homeDir, ".muse", "skills", "search-first", "hook"),
    path.join(homeDir, ".agents", "skills", "search-first", "hook"),
    path.join(homeDir, ".codeium", "windsurf", "skills", "search-first", "hook"),
    path.join(homeDir, ".gemini", "skills", "search-first", "hook"),
    path.join(homeDir, ".trae", "skills", "search-first", "hook"),
    path.join(homeDir, ".continue", "skills", "search-first", "hook"),
    path.join(homeDir, ".junie", "skills", "search-first", "hook"),
    path.join(homeDir, ".openhands", "skills", "search-first", "hook"),
    path.join(homeDir, ".aider-desk", "skills", "search-first", "hook"),
    path.join(homeDir, ".openclaw", "skills", "search-first", "hook"),
    ...dynamicHooks,
    ...(cwd ? [path.join(cwd, ".agents", "skills", "search-first", "hook")] : [])
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

/**
 * Builds a deterministic handoff packet for another agent session.
 */
export function buildHandoffPacket({
  prompt = "",
  cwd = process.cwd(),
  homeDir = os.homedir(),
  dataDir = null,
  selectedSkillIds = null,
  extraPruned = [],
  taskSignals = null,
  attestations = {},
  bm25Index = null
} = {}) {
  const hookDir = resolveHookDir(homeDir, dataDir, cwd);
  const rulesConfig = loadJsonSafe(path.join(hookDir, "skill-rules.json"));
  const learnedRules = loadLearnedRules(path.join(hookDir, "learned-rules.json"));
  const usageMemory = loadUsageMemory(path.join(hookDir, "usage-memory.json"));
  const outcomeEvents = readOutcomeEvents(path.join(hookDir, "outcomes.jsonl"), { cwd });
  const trustPath = path.join(hookDir, "trusted-workspaces.json");
  const auditPath = path.join(hookDir, "audit-events.jsonl");
  const wsTrusted = isWorkspaceTrusted(trustPath, cwd);

  const index =
    bm25Index ||
    loadJsonSafe(path.join(hookDir, "skill-index.json")) ||
    scanCapabilities({ homeDir, cwd, includeWorkspace: false });
  const globalIds = new Set((index?.docs || []).map((d) => d.id));
  const workspaceOverlay = scanWorkspaceOverlay(cwd, { globalIds });
  const workspaceContext = detectWorkspaceContext(cwd);

  const cleanPrompt = redactSecretsAndPII(String(prompt || "")).slice(0, 600);
  const taskState = buildTaskState(cleanPrompt, {
    cwd,
    workspaceContext,
    taskSignals
  });

  const matchRes = cleanPrompt.trim()
    ? matchCapabilities(cleanPrompt, {
        rulesConfig,
        learnedRules,
        bm25Index: index,
        workspaceOverlay,
        workspaceContext,
        usageMemory,
        cwd,
        taskSignals,
        outcomeEvents
      })
    : { candidates: [], prunedByContract: [], breakdown: { candidates: [] }, explanation: "" };

  const allDocsById = new Map();
  for (const d of index?.docs || []) allDocsById.set(d.id, d);
  for (const d of workspaceOverlay?.docs || []) allDocsById.set(d.id, d);

  const candById = new Map((matchRes.candidates || []).map((c) => [c.id, c]));
  const chosenIds =
    Array.isArray(selectedSkillIds) && selectedSkillIds.length > 0
      ? [...new Set(selectedSkillIds.map((s) => String(s || "").trim()).filter(Boolean))]
      : (matchRes.candidates || []).filter((c) => (c.kind || "skill") === "skill").map((c) => c.id);

  const selectedPicks = [];
  const loadedForArb = [];
  const pendingVerifyItems = [];

  for (const sid of chosenIds) {
    const doc = allDocsById.get(sid) || null;
    const cand = candById.get(sid) || null;
    const skillFile = resolveSkillFile(sid, { docPath: doc?.path || cand?.path, homeDir, cwd });
    let rawContent = "";
    let contractMeta = { contract: doc?.contract || null, contractVersion: doc?.contractVersion || null, contractHash: doc?.contractHash || null, skillHash: doc?.skillHash || null };

    if (skillFile && fs.existsSync(skillFile)) {
      rawContent = fs.readFileSync(skillFile, "utf8");
      const parsed = parseSkillContract(rawContent, { skillId: sid, filePath: skillFile });
      contractMeta = {
        contract: parsed.contract,
        contractVersion: parsed.contractVersion || null,
        contractHash: parsed.contractHash || null,
        skillHash: parsed.skillHash || null
      };
    }

    const clauses = cand?.matchedContractClauses || cand?.matched || [];
    selectedPicks.push({
      skillId: sid,
      path: cand?.path || doc?.path || skillFile || null,
      score: cand?.score ?? null,
      contractFitScore: cand?.contractFitScore ?? 0,
      matchedClauses: Array.isArray(clauses) ? clauses : [],
      skillHash: contractMeta.skillHash,
      contractVersion: contractMeta.contractVersion,
      contractHash: contractMeta.contractHash
    });

    loadedForArb.push({ id: sid, contract: contractMeta.contract, rawContent });

    const targetInput =
      skillFile ||
      (contractMeta.contract ? { id: sid, contract: contractMeta.contract, workspaceOrigin: doc?.workspaceOrigin } : null);
    if (targetInput) {
      const ver = verifySkillContract(targetInput, {
        skillId: sid,
        cwd,
        auditPath,
        attestations,
        allowCommands: false,
        workspaceTrusted: wsTrusted
      });
      for (const check of ver.checks || []) {
        if (check.status !== "pass") {
          pendingVerifyItems.push({
            skillId: sid,
            checkId: check.id,
            kind: check.kind,
            type: check.type,
            status: check.status,
            prompt: check.evidence || ""
          });
        }
      }
    }
  }

  const arb = arbitrateConflicts(loadedForArb, { rulesConfig });

  const prunedMap = new Map();
  const addPruned = (skillId, reason, source) => {
    const id = String(skillId || "").trim();
    if (!id || chosenIds.includes(id) || prunedMap.has(id)) return;
    prunedMap.set(id, {
      skillId: id,
      reason: redactSecretsAndPII(String(reason || "pruned")).slice(0, 200),
      source
    });
  };

  for (const p of matchRes.prunedByContract || []) {
    addPruned(p.id, `excluded by anti-trigger: ${p.excludedBy}`, "anti-trigger");
  }
  for (const r of arb.resolved || []) {
    if (r.loser) addPruned(r.loser, `lost conflict precedence to ${r.winner}: ${r.reason}`, "conflict");
  }
  if (Array.isArray(selectedSkillIds) && selectedSkillIds.length > 0) {
    for (const c of matchRes.candidates || []) {
      if (!chosenIds.includes(c.id)) {
        addPruned(c.id, `not selected in final loadout (score=${c.score})`, "runner-up");
      }
    }
  }
  for (const ex of extraPruned || []) {
    if (ex && ex.skillId) addPruned(ex.skillId, ex.reason || "pruned by agent", "agent");
  }

  const rawBudget = analyzeCustomizationBudget({ homeDir });
  const budget = {
    currentTotalTokens: rawBudget.currentTotalTokens,
    budgetLimit: rawBudget.budgetLimit,
    currentBudgetPct: rawBudget.currentBudgetPct,
    excludedCountEstimate: rawBudget.excludedCountEstimate,
    skillsTokens: rawBudget.currentSkillsTokens,
    mcpTokens: rawBudget.mcpToolsTokens,
    subagentsTokens: rawBudget.subagentsTokens,
    vaultedSkills: rawBudget.vaultedSkills
  };

  return {
    schemaVersion: "15.0.0",
    generatedAt: new Date().toISOString(),
    prompt: cleanPrompt,
    taskSignals: {
      files: (taskState.files || []).slice(0, 30),
      fileTypes: (taskState.fileTypes || []).slice(0, 20),
      errorPatterns: (taskState.errorPatterns || []).slice(0, 15),
      tools: (taskState.tools || []).slice(0, 15),
      phase: taskState.phase || null,
      projectType: workspaceContext?.projectType || "generic",
      keywords: (taskState.keywords || []).slice(0, 20)
    },
    selectedPicks,
    prunedPicks: [...prunedMap.values()],
    conflicts: {
      resolved: arb.resolved || [],
      unresolved: arb.unresolved || []
    },
    budget,
    pendingVerifyItems
  };
}

export function writeHandoffPacket(outPath, packet) {
  const abs = path.resolve(outPath);
  writeAtomicSecure(abs, JSON.stringify(packet, null, 2) + "\n");
  return abs;
}

export function readHandoffPacket(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch {
    return null;
  }
}
