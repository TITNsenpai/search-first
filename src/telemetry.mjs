/**
 * Zero-PII Routing Telemetry & Closed-Loop Verification Analytics (`search-first insights`, v13.0.0).
 *
 * Stores ONLY aggregate counters and skill IDs (NEVER raw prompts, file contents, or secrets)
 * with `0o600` atomic writes via `writeAtomicSecure`.
 */

import fs from "fs";
import { writeAtomicSecure } from "./security.mjs";

function defaultTelemetry() {
  return {
    version: "13.0.0",
    totalTurns: 0,
    fastPathRuleHits: 0,
    fullIndexHits: 0,
    modelFirstTurns: 0,
    sessionDedupHits: 0,
    blockedGuardrails: 0,
    verifiedSkillReads: 0,
    modelSearches: 0,
    estimatedTokensSaved: 0,
    skills: {}
  };
}

export function loadTelemetry(telemetryPath) {
  try {
    if (!telemetryPath || !fs.existsSync(telemetryPath)) return defaultTelemetry();
    const parsed = JSON.parse(fs.readFileSync(telemetryPath, "utf8"));
    return { ...defaultTelemetry(), ...parsed, skills: parsed?.skills || {} };
  } catch {
    return defaultTelemetry();
  }
}

export function recordRoutingEvent(
  telemetryPath,
  {
    topSkillId = null,
    fastPath = false,
    sessionDedup = false,
    blocked = false,
    injectedTokens = 0
  } = {}
) {
  if (!telemetryPath) return;
  try {
    const data = loadTelemetry(telemetryPath);
    data.totalTurns++;
    if (fastPath) data.fastPathRuleHits++;
    else data.fullIndexHits++;
    if (sessionDedup) data.sessionDedupHits++;
    if (blocked) data.blockedGuardrails++;
    // Baseline naive hook burns ~520 tokens per invocation
    data.estimatedTokensSaved += Math.max(0, 520 - (Number(injectedTokens) || 0));

    if (topSkillId) {
      const prev = data.skills[topSkillId] || { recommended: 0, verifiedOpened: 0 };
      prev.recommended = (prev.recommended || 0) + 1;
      prev.lastRecommended = new Date().toISOString();
      data.skills[topSkillId] = prev;
    }
    data.updatedAt = new Date().toISOString();
    writeAtomicSecure(telemetryPath, JSON.stringify(data, null, 2) + "\n");
  } catch {
    // non-fatal telemetry failure
  }
}

export function recordModelSearch(telemetryPath, { hadResults = true } = {}) {
  if (!telemetryPath) return;
  try {
    const data = loadTelemetry(telemetryPath);
    data.modelSearches = (data.modelSearches || 0) + 1;
    if (!hadResults) data.modelSearchesEmpty = (data.modelSearchesEmpty || 0) + 1;
    data.updatedAt = new Date().toISOString();
    writeAtomicSecure(telemetryPath, JSON.stringify(data, null, 2) + "\n");
  } catch {
    // non-fatal
  }
}

export function recordVerifiedSkillOpen(telemetryPath, skillId) {
  if (!telemetryPath || !skillId) return false;
  try {
    const data = loadTelemetry(telemetryPath);
    data.verifiedSkillReads++;
    const prev = data.skills[skillId] || { recommended: 0, verifiedOpened: 0 };
    prev.verifiedOpened = (prev.verifiedOpened || 0) + 1;
    prev.lastOpened = new Date().toISOString();
    data.skills[skillId] = prev;
    data.updatedAt = new Date().toISOString();
    writeAtomicSecure(telemetryPath, JSON.stringify(data, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
}

export function buildInsightsReport({ telemetryPath, bm25Index = null, usageMemory = null, clusterReport = null } = {}) {
  const tel = loadTelemetry(telemetryPath);
  const skillEntries = Object.entries(tel.skills || {})
    .map(([id, st]) => ({
      id,
      recommended: st.recommended || 0,
      verifiedOpened: st.verifiedOpened || 0,
      adoptionPct:
        st.recommended > 0 ? Number(((Math.min(st.verifiedOpened || 0, st.recommended) / st.recommended) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.verifiedOpened - a.verifiedOpened || b.recommended - a.recommended);

  const docs = bm25Index?.docs || [];
  const lowQualityStubs = docs
    .filter((d) => (!d.kind || d.kind === "skill") && typeof d.q === "number" && d.q <= 3)
    .map((d) => ({ id: d.id, quality: d.q }));

  const topHabits = Object.entries(usageMemory?.skills || {})
    .map(([id, v]) => ({ id, count: v.count || 0, penalties: v.penalties || 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    version: "13.0.0",
    routing: {
      totalTurns: tel.totalTurns,
      fastPathRuleHits: tel.fastPathRuleHits,
      fastPathPct: tel.totalTurns > 0 ? Number(((tel.fastPathRuleHits / tel.totalTurns) * 100).toFixed(1)) : 0,
      modelFirstTurns: tel.modelFirstTurns || 0,
      sessionDedupHits: tel.sessionDedupHits,
      blockedGuardrails: tel.blockedGuardrails,
      verifiedSkillReads: tel.verifiedSkillReads,
      modelSearches: tel.modelSearches || 0,
      modelSearchesEmpty: tel.modelSearchesEmpty || 0,
      modelSearchRatePct: tel.totalTurns > 0 ? Number((((tel.modelSearches || 0) / tel.totalTurns) * 100).toFixed(1)) : 0,
      estimatedTokensSaved: tel.estimatedTokensSaved
    },
    topSkillsByTelemetry: skillEntries.slice(0, 10),
    topSkillsByHabits: topHabits,
    qualityAudit: {
      totalIndexedSkills: docs.filter((d) => !d.kind || d.kind === "skill").length,
      lowQualityStubCount: lowQualityStubs.length,
      sampleStubs: lowQualityStubs.slice(0, 8)
    },
    mergeOpportunities: clusterReport
      ? {
          clusterCount: clusterReport.clusterCount,
          skillsInClusters: clusterReport.totalSkillsInClusters,
          potentialTokensSaved: clusterReport.totalTokensSaved,
          topClusters: clusterReport.clusters.slice(0, 6).map((c) => ({
            suite: c.suiteSlug,
            count: c.count,
            tokensSaved: c.tokensSaved
          }))
        }
      : null
  };
}
