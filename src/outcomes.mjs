/**
 * Local Outcome Ledger, Cold-Start-Fair Decay Ranking & Correction-to-Eval (Phase 4).
 *
 * Non-negotiable architecture principle:
 *   This module ONLY records and aggregates judgments reported by the agent,
 *   human, or deterministic contract verifier. It never reasons or decides on its own.
 *
 * Outcome blending formula (configurable via `rankingWeights`):
 *   For each event i of skillId at age Δt_i days:
 *     d_i = 2^(-Δt_i / halfLifeDays)
 *     c_i = contextMatchBoost (1.5) if taskSignals/projectType overlap, else 1.0
 *     h_i = staleHashFactor (0.25) if currentSkillHash !== ev.skillHash, else 1.0
 *     w_i = d_i * c_i * h_i
 *
 *   mu0         = priorAlpha / (priorAlpha + priorBeta)   [default: 2 / 3 = 0.6667]
 *   pSuccess    = (priorAlpha + sum(w_i * I(success))) / (priorAlpha + priorBeta + sum(w_i))
 *   pCompliance = (priorAlpha + sum_c(w_i * I(pass)))  / (priorAlpha + priorBeta + sum_c(w_i))
 *   confidence  = min(1, totalWeight / 4.0)
 *   outcomeDelta = outcomeWeight * (0.65 * (pSuccess - mu0) + 0.35 * (pCompliance - mu0)) * confidence
 *
 * Cold-start fairness:
 *   At totalWeight = 0, pSuccess = pCompliance = mu0, confidence = 0, outcomeDelta = 0.
 *   New skills incur zero cold-start penalty.
 *
 * Zero external dependencies (Node.js stdlib only).
 */

import fs from "fs";
import path from "path";
import {
  canonicalWorkspacePath,
  containsRawSecret,
  redactSecretsAndPII,
  sha256Text,
  writeAtomicSecure
} from "./security.mjs";
import { normalizeText } from "./normalize.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_RANKING_WEIGHTS = {
  contractWeight: 1.0,
  lexicalWeight: 1.0,
  outcomeWeight: 8.0,
  halfLifeDays: 30,
  priorAlpha: 2.0,
  priorBeta: 1.0,
  contextMatchBoost: 1.5,
  staleHashFactor: 0.25
};

export function resolveRankingWeights(overrides = null) {
  const out = { ...DEFAULT_RANKING_WEIGHTS };
  if (!overrides || typeof overrides !== "object") return out;
  for (const key of Object.keys(DEFAULT_RANKING_WEIGHTS)) {
    const val = Number(overrides[key]);
    if (Number.isFinite(val) && val >= 0) {
      out[key] = key === "halfLifeDays" ? Math.max(1, val) : val;
    }
  }
  return out;
}

function sanitizeSignals(taskSignals, projectType = null) {
  const files = [];
  const domains = [];
  const outProjectType = projectType && projectType !== "generic" ? String(projectType).toLowerCase() : null;
  if (taskSignals && typeof taskSignals === "object") {
    if (Array.isArray(taskSignals.files)) {
      for (const f of taskSignals.files.slice(0, 12)) {
        const clean = redactSecretsAndPII(String(f || "")).replace(/\\/g, "/").slice(0, 80);
        if (clean) files.push(path.basename(clean).toLowerCase());
      }
    }
    if (Array.isArray(taskSignals.signals)) {
      for (const s of taskSignals.signals.slice(0, 12)) {
        const clean = redactSecretsAndPII(String(s || "")).toLowerCase().slice(0, 40);
        if (clean) domains.push(clean);
      }
    }
  }
  return {
    ...(outProjectType ? { projectType: outProjectType } : {}),
    ...(files.length ? { files: [...new Set(files)] } : {}),
    ...(domains.length ? { signals: [...new Set(domains)] } : {})
  };
}

/**
 * Appends a single redacted outcome event to local `outcomes.jsonl`.
 */
export function recordOutcomeEvent(
  outcomesPath,
  {
    skillId,
    cwd = null,
    contractVersion = null,
    contractHash = null,
    skillHash = null,
    taskSignals = null,
    projectType = null,
    compliance = null,
    outcome = null,
    correctedTo = null,
    source = "agent",
    ts = null
  } = {}
) {
  if (!outcomesPath || !skillId) return null;
  const normOutcome =
    outcome === "success" || outcome === "failure" || outcome === "correction" ? outcome : null;
  const normCompliance =
    compliance === "pass" || compliance === "fail" || compliance === "unverifiable" ? compliance : null;
  if (!normOutcome && !normCompliance) return null;

  const dir = path.dirname(outcomesPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    if (fs.existsSync(outcomesPath) && fs.statSync(outcomesPath).size > 2 * 1024 * 1024) {
      const prev = `${outcomesPath}.prev`;
      if (fs.existsSync(prev)) fs.rmSync(prev, { force: true });
      fs.renameSync(outcomesPath, prev);
    }
  } catch {
    // non-fatal rotation failure
  }

  const record = {
    ...(cwd ? { project: sha256Text(canonicalWorkspacePath(cwd)).slice(0, 24) } : {}),
    ts: ts || new Date().toISOString(),
    skillId: redactSecretsAndPII(String(skillId)).slice(0, 80),
    ...(contractVersion ? { contractVersion: String(contractVersion).slice(0, 24) } : {}),
    ...(contractHash ? { contractHash: String(contractHash).slice(0, 32) } : {}),
    ...(skillHash ? { skillHash: String(skillHash).slice(0, 32) } : {}),
    taskSignals: sanitizeSignals(taskSignals, projectType),
    ...(normCompliance ? { compliance: normCompliance } : {}),
    ...(normOutcome ? { outcome: normOutcome } : {}),
    ...(correctedTo ? { correctedTo: redactSecretsAndPII(String(correctedTo)).slice(0, 80) } : {}),
    source: String(source || "agent").slice(0, 32)
  };
  fs.appendFileSync(outcomesPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
  return record;
}

export function readOutcomeEvents(outcomesPath, { skillId = null, limit = 1000, cwd = null, includeLegacy = true } = {}) {
  if (!outcomesPath || !fs.existsSync(outcomesPath)) return [];
  try {
    const projectKeys = cwd
      ? new Set([
          sha256Text(canonicalWorkspacePath(cwd)).slice(0, 24),
          sha256Text(path.resolve(cwd)).slice(0, 24)
        ])
      : null;
    const lines = fs.readFileSync(outcomesPath, "utf8").split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (projectKeys && !projectKeys.has(parsed.project) && (parsed.project || !includeLegacy)) continue;
        if (skillId && parsed.skillId !== skillId) continue;
        out.push(parsed);
      } catch {
        // skip malformed line
      }
    }
    return out.slice(-Math.max(1, Number(limit) || 1000));
  } catch {
    return [];
  }
}

function contextsOverlap(evSignals, curSignals, curProjectType) {
  if (!evSignals || typeof evSignals !== "object") return false;
  const curPt = curProjectType && curProjectType !== "generic" ? String(curProjectType).toLowerCase() : null;
  if (curPt && evSignals.projectType && evSignals.projectType === curPt) return true;
  if (curSignals && typeof curSignals === "object") {
    const curFiles = new Set((curSignals.files || []).map((f) => path.basename(String(f)).toLowerCase()));
    for (const ef of evSignals.files || []) {
      if (curFiles.has(ef)) return true;
    }
    const curTags = new Set((curSignals.signals || []).map((s) => String(s).toLowerCase()));
    for (const es of evSignals.signals || []) {
      if (curTags.has(es)) return true;
    }
  }
  return false;
}

function computeTrend(sortedEvents) {
  const scored = sortedEvents.filter((e) => e.outcome === "success" || e.outcome === "failure" || e.outcome === "correction");
  if (scored.length < 4) return scored.length === 0 ? "cold-start" : "stable";
  const mid = Math.floor(scored.length / 2);
  const older = scored.slice(0, mid);
  const recent = scored.slice(mid);
  const rate = (arr) => arr.filter((e) => e.outcome === "success").length / Math.max(1, arr.length);
  const delta = rate(recent) - rate(older);
  if (delta >= 0.2) return "improving";
  if (delta <= -0.2) return "declining";
  return "stable";
}

/**
 * Computes the cold-start-fair, decay-weighted outcome adjustment for a skill.
 */
export function computeOutcomeAdjustment(
  events = [],
  skillId,
  {
    currentSkillHash = null,
    taskSignals = null,
    projectType = null,
    rankingWeights = null,
    nowMs = Date.now()
  } = {}
) {
  const wCfg = resolveRankingWeights(rankingWeights);
  const matching = (Array.isArray(events) ? events : []).filter((e) => e && e.skillId === skillId);
  const mu0 = wCfg.priorAlpha / Math.max(0.0001, wCfg.priorAlpha + wCfg.priorBeta);

  if (matching.length === 0) {
    return {
      skillId,
      selections: 0,
      outcomeDelta: 0,
      confidence: 0,
      successRate: null,
      complianceRate: null,
      smoothedSuccess: Number(mu0.toFixed(4)),
      smoothedCompliance: Number(mu0.toFixed(4)),
      trend: "cold-start",
      totalWeight: 0
    };
  }

  let totalSuccessW = 0;
  let successHitW = 0;
  let rawSuccessCount = 0;
  let rawOutcomeCount = 0;

  let totalCompW = 0;
  let compPassW = 0;
  let rawCompPass = 0;
  let rawCompCount = 0;

  for (const ev of matching) {
    const parsedTs = Date.parse(ev.ts || "");
    const ageDays = Number.isNaN(parsedTs) ? 0 : Math.max(0, (nowMs - parsedTs) / DAY_MS);
    const decay = Math.pow(2, -ageDays / wCfg.halfLifeDays);
    const ctxMult = contextsOverlap(ev.taskSignals, taskSignals, projectType) ? wCfg.contextMatchBoost : 1.0;
    const hashMult =
      currentSkillHash && ev.skillHash && ev.skillHash !== currentSkillHash ? wCfg.staleHashFactor : 1.0;
    const weight = decay * ctxMult * hashMult;

    if (ev.outcome === "success" || ev.outcome === "failure" || ev.outcome === "correction") {
      rawOutcomeCount++;
      totalSuccessW += weight;
      if (ev.outcome === "success") {
        rawSuccessCount++;
        successHitW += weight;
      }
    }
    if (ev.compliance === "pass" || ev.compliance === "fail") {
      rawCompCount++;
      totalCompW += weight;
      if (ev.compliance === "pass") {
        rawCompPass++;
        compPassW += weight;
      }
    }
  }

  const totalWeight = totalSuccessW + totalCompW;
  const pSuccess = (wCfg.priorAlpha + successHitW) / (wCfg.priorAlpha + wCfg.priorBeta + totalSuccessW);
  const pCompliance = (wCfg.priorAlpha + compPassW) / (wCfg.priorAlpha + wCfg.priorBeta + totalCompW);
  const confidence = Math.min(1, totalWeight / 4.0);
  const outcomeDelta = Number(
    (wCfg.outcomeWeight * (0.65 * (pSuccess - mu0) + 0.35 * (pCompliance - mu0)) * confidence).toFixed(3)
  );

  const sorted = [...matching].sort((a, b) => Date.parse(a.ts || "") - Date.parse(b.ts || ""));

  return {
    skillId,
    selections: matching.length,
    outcomeDelta,
    confidence: Number(confidence.toFixed(3)),
    successRate: rawOutcomeCount > 0 ? Number(((rawSuccessCount / rawOutcomeCount) * 100).toFixed(1)) : null,
    complianceRate: rawCompCount > 0 ? Number(((rawCompPass / rawCompCount) * 100).toFixed(1)) : null,
    smoothedSuccess: Number(pSuccess.toFixed(4)),
    smoothedCompliance: Number(pCompliance.toFixed(4)),
    trend: computeTrend(sorted),
    totalWeight: Number(totalWeight.toFixed(3))
  };
}

/**
 * Aggregates per-skill outcome statistics for `search-first outcomes`.
 */
export function aggregateSkillOutcomes(
  outcomesPath,
  { skillId = null, cwd = null, rankingWeights = null, nowMs = Date.now() } = {}
) {
  const events = readOutcomeEvents(outcomesPath, { skillId, cwd });
  const ids = [...new Set(events.map((e) => e.skillId))].sort();
  const skills = ids.map((id) =>
    computeOutcomeAdjustment(events, id, { rankingWeights, nowMs })
  );
  skills.sort((a, b) => b.outcomeDelta - a.outcomeDelta || b.selections - a.selections);
  return {
    weights: resolveRankingWeights(rankingWeights),
    totalEvents: events.length,
    skillCount: skills.length,
    skills
  };
}

// ============================================================================
// Correction-to-Eval Pipeline (Deduplicated Regression Cases)
// ============================================================================

export function loadFeedbackEvalCases(feedbackEvalPath) {
  if (!feedbackEvalPath || !fs.existsSync(feedbackEvalPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(feedbackEvalPath, "utf8"));
    return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cases) ? parsed.cases : [];
  } catch {
    return [];
  }
}

export function recordCorrectionEvalCase(
  feedbackEvalPath,
  { prompt, wrongPick = null, correctPick = null } = {}
) {
  if (!feedbackEvalPath || !prompt || !correctPick) return { added: false, reason: "missing-fields" };
  if (containsRawSecret(prompt)) return { added: false, reason: "secret-detected" };

  const safePrompt = redactSecretsAndPII(String(prompt)).replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const promptNorm = normalizeText(safePrompt);
  const safeCorrect = redactSecretsAndPII(String(correctPick)).trim();
  const safeWrong = wrongPick ? redactSecretsAndPII(String(wrongPick)).trim() : null;
  if (!promptNorm || !safeCorrect) return { added: false, reason: "empty-after-sanitize" };

  const key = sha256Text(`${promptNorm}|${safeWrong || ""}|${safeCorrect}`).slice(0, 12);
  const existing = loadFeedbackEvalCases(feedbackEvalPath);
  const isDup = existing.some((tc) => {
    const w = tc.wrongPick || (tc.forbidTop1 || tc.expectNone || [])[0] || "";
    const c = tc.correctPick || (tc.expectAny || [])[0] || "";
    const tcKey = sha256Text(`${normalizeText(tc.prompt || "")}|${w}|${c}`).slice(0, 12);
    return tcKey === key;
  });
  if (isDup) {
    return { added: false, reason: "duplicate", id: `fb-${key}` };
  }

  const entry = {
    name: `fb-${key}`,
    prompt: safePrompt,
    wrongPick: safeWrong || null,
    correctPick: safeCorrect,
    expectAny: [safeCorrect],
    ...(safeWrong ? { forbidTop1: [safeWrong] } : {}),
    source: "feedback",
    recordedAt: new Date().toISOString()
  };
  existing.push(entry);
  writeAtomicSecure(feedbackEvalPath, JSON.stringify(existing, null, 2) + "\n");
  return { added: true, entry };
}
