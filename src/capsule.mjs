/**
 * Ultra-Minimal Micro-DSL Routing Capsule Formatter & Word-Safe Clipper (v13.3.0).
 *
 * Improvements in v11.0-v13.3:
 *   1. `clipWords(str, maxChars)`: Never cuts mid-word (`"measure s"` -> `"measure skill…"`),
 *      eliminating broken BPE word fragments and improving LLM readability.
 *   2. Multi-Intent Sub-Goal Preservation: When `res.subGoals` has >= 2 distinct goals, surfaces
 *      all matched sub-goal skills clearly instead of collapsing #2/#3 into hidden `alt:`.
 *   3. BLOCK Guardrail Suppression: Never injects conflicting `core:` execution steps on `BLOCK` turns.
 *   4. Static `SEARCH_FIRST_VERSION` export shared across engine, auditor, and hooks without reading `package.json`.
 */

import { sanitizeUntrustedSkillText } from "./security.mjs";

export const SEARCH_FIRST_VERSION = "16.0.0";
export const SEARCH_FIRST_SHORT_VERSION = SEARCH_FIRST_VERSION.split(".").slice(0, 2).join(".");

export function estimateTokens(text) {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.max(1, Math.ceil(ascii / 3.8 + nonAscii / 2.1));
}

export function clipWords(str, maxChars = 68) {
  if (!str) return "";
  const clean = sanitizeUntrustedSkillText(str, { maxChars: 0 });
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return cut.replace(/[,:;.\s]+$/, "") + "…";
}

export function formatRoutingCapsule(
  res,
  {
    version = SEARCH_FIRST_SHORT_VERSION,
    feedbackNote = "",
    fusion = null,
    coreDigest = "",
    alreadyRecalledTop = false,
    workspaceTrusted = false,
    includeLevel = false
  } = {}
) {
  if (!res || res.simpleTurn) return "";

  const isFollowUp = Boolean(fusion?.isFollowUpToPendingGoal);
  const showLevel = includeLevel || res.level === "BLOCK" || res.level === "WARN";
  const levelTag = showLevel ? ` | level ${res.level}` : "";
  const top1 = res.candidates?.[0] || null;
  const hasMultiSubGoals = Array.isArray(res.subGoals) && res.subGoals.length >= 2;

  // 1. PHASE 1 — Broad Creation Request -> Clarify First (IDs only, no description bloat!)
  if (res.clarification && Array.isArray(res.clarification.questions)) {
    const lines = [
      `[SF v${version} | PHASE 1 — CLARIFY BEFORE BUILDING (${res.clarification.domain})${levelTag} | ${res.latencyMs}ms]`
    ];
    if (feedbackNote) lines.push(feedbackNote);
    if (res.candidates.length > 0) {
      lines.push(`skills: ${res.candidates.map((c) => c.id).join(", ")}`);
    }
    for (const p of res.matchedPlugins || []) lines.push(`+ PLUGIN ${p.id}`);
    for (const m of res.matchedMcps || []) lines.push(`+ MCP ${m.id}`);
    if (res.recommendedTools?.length > 0) {
      lines.push(`+ TOOLS: ${res.recommendedTools.map((t) => t.split(" (")[0]).join(", ")}`);
    }
    for (const g of res.guardrails || []) lines.push(`! ${g.message}`);
    if (res.marketplaceHints?.length > 0) {
      lines.push(`+ MARKETPLACE: search_marketplace(${res.marketplaceHints.join(", ")})`);
    }
    lines.push(`Ask 2-3 scoping questions FIRST (use ask_question) before coding:`);
    res.clarification.questions.forEach((q, idx) => {
      lines.push(`  Q${idx + 1}: ${q.ask}`);
    });
    return lines.join("\n");
  }

  // 2. PHASE 2 — Clarified Goal Follow-Up (Turn 2 after Phase 1 scoping questions)
  if (isFollowUp) {
    const lines = [
      `[SF v${version} | PHASE 2 — CLARIFIED GOAL FUSED & FULL ARSENAL LOCKED${levelTag} | ${res.latencyMs}ms]`,
      `Goal: "${fusion.effectivePrompt}"`
    ];
    if (feedbackNote) lines.push(feedbackNote);
    for (const c of res.candidates) {
      const loc = c.path ? ` [${c.path}]` : "";
      lines.push(`• ${c.id}${loc}: ${clipWords(c.reason, 72)}`);
    }
    for (const p of res.matchedPlugins || []) lines.push(`+ PLUGIN ${p.id}: ${clipWords(p.reason, 64)}`);
    for (const m of res.matchedMcps || []) lines.push(`+ MCP ${m.id}: ${clipWords(m.reason, 64)}`);
    for (const pb of res.playbooks || []) lines.push(`+ PLAYBOOK [${pb.name}]: ${pb.steps.join(" -> ")}`);
    for (const g of res.guardrails || []) lines.push(`! ${g.message}`);
    if (res.marketplaceHints?.length > 0) {
      lines.push(`+ MARKETPLACE: search_marketplace(${res.marketplaceHints.join(", ")})`);
    }
    if (coreDigest && top1 && res.level !== "BLOCK") lines.push(`core (${top1.id}):\n${coreDigest}`);
    return lines.join("\n");
  }

  const isBlocked = res.level === "BLOCK";
  const hasPlaybooks = Array.isArray(res.playbooks) && res.playbooks.length > 0;
  const safeCore = coreDigest ? sanitizeUntrustedSkillText(coreDigest, { maxChars: 240, preserveNewlines: true }) : "";
  const effectiveCore = isBlocked || (top1?.workspaceOrigin && !workspaceTrusted) ? "" : safeCore;

  // 3. PHASE 2 — Session Working-Memory Hit (Top skill ALREADY recalled in this 25-min session!)
  if (top1 && alreadyRecalledTop && !feedbackNote && !hasMultiSubGoals) {
    const alts =
      res.candidates.length > 1 ? ` (alt: ${res.candidates.slice(1, 3).map((c) => c.id).join(", ")})` : "";
    const lines = [`[SF v${version}${levelTag} | ${res.latencyMs}ms] active: ${top1.id}${alts}`];
    for (const p of (res.matchedPlugins || []).filter((x) => x.score >= 11)) {
      lines.push(`+ PLUGIN ${p.id}`);
    }
    for (const pb of res.playbooks || []) {
      lines.push(`+ PLAYBOOK [${pb.name}]: ${pb.steps.join(" -> ")}`);
    }
    for (const g of res.guardrails || []) lines.push(`! ${g.message}`);
    if (res.marketplaceHints?.length > 0) {
      lines.push(`+ MARKETPLACE: search_marketplace(${res.marketplaceHints.join(", ")})`);
    }
    return lines.join("\n");
  }

  // 4. PHASE 2 — Dominant Single-Intent Match OR Multi-Step Playbook Chain
  if (top1 && (res.dominant || hasPlaybooks) && !hasMultiSubGoals) {
    const loc = top1.path ? ` [${top1.path}]` : "";
    const alts =
      res.candidates.length > 1 ? ` (alt: ${res.candidates.slice(1, 3).map((c) => c.id).join(", ")})` : "";
    const lines = [`[SF v${version}${levelTag} | ${res.latencyMs}ms] use: ${top1.id}${loc}${alts}`];
    if (feedbackNote) lines.push(feedbackNote);
    for (const p of (res.matchedPlugins || []).filter((x) => x.score >= 13.5 || String(x.source).includes("rule"))) {
      lines.push(`+ PLUGIN ${p.id}: ${clipWords(p.reason, 60)}`);
    }
    for (const m of (res.matchedMcps || []).filter((x) => x.score >= 13.5 || String(x.source).includes("rule"))) {
      lines.push(`+ MCP ${m.id}: ${clipWords(m.reason, 60)}`);
    }
    for (const pb of res.playbooks || []) lines.push(`+ PLAYBOOK [${pb.name}]: ${pb.steps.join(" -> ")}`);
    for (const g of res.guardrails || []) lines.push(`! ${g.message}`);
    if (res.marketplaceHints?.length > 0) {
      lines.push(`+ MARKETPLACE: search_marketplace(${res.marketplaceHints.join(", ")})`);
    }
    if (effectiveCore) lines.push(`core:\n${effectiveCore}`);
    return lines.join("\n");
  }

  // 5. PHASE 2 — Multi-SubGoal / Multi-Candidate / Guardrail-Only / Ecosystem Match
  const subTag = hasMultiSubGoals ? ` | ${res.subGoals.length} sub-goals` : "";
  const lines = [`[SF v${version}${levelTag}${subTag} | ${res.latencyMs}ms]`];
  if (feedbackNote) lines.push(feedbackNote);
  for (let i = 0; i < (res.candidates || []).length; i++) {
    const c = res.candidates[i];
    const showPath = (i === 0 || hasMultiSubGoals) && c.path;
    const loc = showPath ? ` [${c.path}]` : "";
    const wsWarn = c.workspaceOrigin && !workspaceTrusted ? " [untrusted-workspace-skill]" : "";
    lines.push(`• ${c.id}${loc}${wsWarn}: ${clipWords(c.reason, 68)}`);
  }
  for (const p of (res.matchedPlugins || []).slice(0, 1)) {
    lines.push(`+ PLUGIN ${p.id}: ${clipWords(p.reason, 60)}`);
  }
  for (const m of (res.matchedMcps || []).slice(0, 1)) {
    lines.push(`+ MCP ${m.id}: ${clipWords(m.reason, 60)}`);
  }
  for (const pb of res.playbooks || []) {
    lines.push(`+ PLAYBOOK [${pb.name}]: ${pb.steps.join(" -> ")}`);
  }
  for (const g of res.guardrails || []) {
    lines.push(`! ${g.message}`);
  }
  if (res.marketplaceHints?.length > 0) {
    lines.push(`+ MARKETPLACE: search_marketplace(${res.marketplaceHints.join(", ")})`);
  }
  if (effectiveCore && top1) {
    lines.push(`core (${top1.id}):\n${effectiveCore}`);
  }
  return lines.join("\n");
}
