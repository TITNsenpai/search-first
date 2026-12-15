/**
 * Zero-Leak Self-Learning Memory, Scoped Turn Isolation & Multi-Session Ring Cache (v12.0.0).
 *
 * Security & Reliability Hardening in v12.0:
 *   1. Zero Raw Prompt Storage at Rest: `last-turn.json` stores `promptHash` + up to 6 sanitized
 *      non-secret domain tokens (`learnTokens`) instead of raw user messages; `pendingGoal` is only
 *      stored on 3-4 word Phase 1 requests after secret redaction (`<= 240 chars`), and skipped
 *      completely if `containsRawSecret(prompt)` is true!
 *   2. Strict Cross-Session Isolation: Removed root-level `...turnObj` spread from `last-turn.json`
 *      so Tab B never reads Tab A's `pendingGoal` or feedback tokens, and filesystem `cwd` scope keys
 *      are SHA-256 hashed (`ctx_<hash>`).
 *   3. Anti-Poisoning `learnFromMiss`: Filters out generic verbs/nouns (`write`, `code`, `script`, `file`)
 *      and requires `min_keyword_hits: 2` when >=2 tokens exist so 1 word never hijacks global routing;
 *      never persists raw `learnedExamples` text.
 *   4. `0o600` Atomic File Writes via `writeAtomicSecure`.
 */

import fs from "fs";
import { ACTION_VERBS, normalizeText, tokenize } from "./normalize.mjs";
import { assessPromptIntent } from "./intent.mjs";
import {
  containsRawSecret,
  redactSecretsAndPII,
  hashScopeKey,
  sha256Text,
  writeAtomicSecure
} from "./security.mjs";

const FOLLOWUP_REPLY_RE =
  /\b(it|this|that|these|those|yes|yeah|yep|nope|sure|both|either|neither|all\s+of|option\s*[123abc]|make\s+it|build\s+it|do\s+it|with\s+that|for\s+that)\b|^(?:[123abc]|yes|no|sure|ok|okay|اه|ايوه|ايوة|تمام|ماشي|الاتنين|كلاهما|خليه|خليها|اعمله|ابنيه)\b|(?:خليه|خليها|اعمله|اعملها|ابنيه|ابنيها|طوره|طورها|صلحه|صلحها|فيها|فيه|عليها|عليه|منها|منه)/iu;

const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_TURN_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TURN_CACHE_TTL_MS = 3 * 60 * 1000;
const DEFAULT_SESSION_RECALL_TTL_MS = 25 * 60 * 1000;

const GENERIC_LEARN_STOP = new Set([
  "code", "file", "files", "app", "application", "project", "script", "data", "system",
  "tool", "tools", "page", "function", "class", "method", "module", "run", "running",
  "start", "work", "working", "update", "change", "add", "get", "set", "check",
  "كود", "ملف", "ملفات", "مشروع", "برنامج", "تطبيق", "صفحه", "شغل", "تعديل", "جديد"
]);

// Bounded quantifier (`[^\n]{1,60}?`) prevents O(N^2) backtracking on large prompts
const REJECTION_RE =
  /(لا\s+مش\s+(?:دي|المهاره|السكيل|قصدي)|مش\s+المهاره\s+دي|غلط\s+مش\s+دي|بلاش\s+تستخدم|متستخدمش|wrong\s+skill|not\s+that\s+skill|don'?t\s+use|stop\s+using|instead\s+use|استخدم\s+[^\n]{1,60}?\s+بدل)/iu;

const OVERRIDE_EXTRACT_RE =
  /(?:استخدم(?:\s+مهاره|\s+سكيل)?|شغل(?:\s+مهاره)?|use(?:\s+skill)?|instead\s+use)\s+([a-z0-9][a-z0-9_:-]{1,45})/iu;

export function loadJsonFile(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data, { pretty = true } = {}) {
  if (!filePath) return;
  const text = pretty ? JSON.stringify(data, null, 2) + "\n" : JSON.stringify(data);
  writeAtomicSecure(filePath, text);
}

export function checkTurnCache(turnCachePath, cacheKey, { ttlMs = DEFAULT_TURN_CACHE_TTL_MS, nowMs = Date.now() } = {}) {
  if (!turnCachePath || !cacheKey) return false;
  const cached = loadJsonFile(turnCachePath, null);
  if (!cached) return false;
  if (cached.entries && typeof cached.entries === "object") {
    const ts = cached.entries[cacheKey];
    return typeof ts === "number" && nowMs - ts < ttlMs;
  }
  return cached.key === cacheKey && nowMs - (cached.ts || 0) < ttlMs;
}

export function saveTurnCache(
  turnCachePath,
  cacheKey,
  { ttlMs = DEFAULT_TURN_CACHE_TTL_MS, maxEntries = 48, nowMs = Date.now() } = {}
) {
  if (!turnCachePath || !cacheKey) return;
  const cached = loadJsonFile(turnCachePath, null);
  const rawEntries = cached?.entries && typeof cached.entries === "object" ? cached.entries : {};
  if (cached?.key && cached?.ts && nowMs - cached.ts < ttlMs) {
    rawEntries[cached.key] = cached.ts;
  }
  const alive = Object.entries(rawEntries)
    .filter(([, ts]) => typeof ts === "number" && nowMs - ts < ttlMs)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxEntries - 1);

  const entries = Object.fromEntries(alive);
  entries[cacheKey] = nowMs;
  writeJsonAtomic(turnCachePath, { version: "12.0.0", entries }, { pretty: false });
}

export function checkAndRecordSessionRecall(
  sessionMemPath,
  scopeKey,
  skillId,
  { ttlMs = DEFAULT_SESSION_RECALL_TTL_MS, nowMs = Date.now(), record = true } = {}
) {
  if (!sessionMemPath || !skillId) return { alreadyRecalled: false };
  const sk = hashScopeKey(scopeKey);
  const data = loadJsonFile(sessionMemPath, { version: "12.0.0", scopes: {} });
  if (!data.scopes || typeof data.scopes !== "object") data.scopes = {};

  for (const [k, scopeObj] of Object.entries(data.scopes)) {
    const skills = scopeObj?.skills;
    if (!skills || typeof skills !== "object") {
      delete data.scopes[k];
      continue;
    }
    for (const [sid, ts] of Object.entries(skills)) {
      if (typeof ts !== "number" || nowMs - ts >= ttlMs) delete skills[sid];
    }
    if (Object.keys(skills).length === 0) delete data.scopes[k];
  }

  const scope = data.scopes[sk] || { skills: {} };
  const prevTs = scope.skills[skillId];
  const alreadyRecalled = typeof prevTs === "number" && nowMs - prevTs < ttlMs;

  if (record) {
    scope.skills[skillId] = nowMs;
    data.scopes[sk] = scope;
    const scopeEntries = Object.entries(data.scopes);
    if (scopeEntries.length > 24) {
      data.scopes = Object.fromEntries(scopeEntries.slice(-24));
    }
    try {
      writeJsonAtomic(sessionMemPath, data, { pretty: false });
    } catch {
      // ignore
    }
  }

  return { alreadyRecalled };
}

export function loadUsageMemory(memoryPath) {
  return loadJsonFile(memoryPath, { version: "12.0.0", skills: {} });
}

export function recordSkillUsage(memoryPath, skillId, { projectType = "generic" } = {}) {
  if (!memoryPath || !skillId) return null;
  const mem = loadUsageMemory(memoryPath);
  if (!mem.skills || typeof mem.skills !== "object") mem.skills = {};
  const prev = mem.skills[skillId] || { count: 0, penalties: 0, lastUsed: null, projects: [] };
  const projects = Array.isArray(prev.projects) ? [...prev.projects] : [];
  if (projectType && projectType !== "generic" && !projects.includes(projectType)) {
    projects.push(projectType);
  }
  mem.skills[skillId] = {
    ...prev,
    count: (prev.count || 0) + 1,
    lastUsed: new Date().toISOString(),
    projects: projects.slice(-8)
  };
  writeJsonAtomic(memoryPath, mem);
  return mem.skills[skillId];
}

export function recordSkillPenalty(memoryPath, skillId) {
  if (!memoryPath || !skillId) return null;
  const mem = loadUsageMemory(memoryPath);
  if (!mem.skills || typeof mem.skills !== "object") mem.skills = {};
  const prev = mem.skills[skillId] || { count: 0, penalties: 0, lastUsed: null, projects: [] };
  mem.skills[skillId] = {
    ...prev,
    penalties: (prev.penalties || 0) + 1,
    lastPenalized: new Date().toISOString()
  };
  writeJsonAtomic(memoryPath, mem);
  return mem.skills[skillId];
}

export function computeHabitBoost(usageMemory, skillId, { nowMs = Date.now(), projectType = "generic" } = {}) {
  const entry = usageMemory?.skills?.[skillId];
  if (!entry) return 0;

  let boost = 0;
  if (entry.count > 0) {
    let decay = 0.5;
    if (entry.lastUsed) {
      const ageDays = Math.max(0, (nowMs - Date.parse(entry.lastUsed)) / DAY_MS);
      decay = ageDays <= 7 ? 1.0 : ageDays <= 30 ? 0.75 : 0.45;
    }
    const projectBonus =
      projectType && projectType !== "generic" && Array.isArray(entry.projects) && entry.projects.includes(projectType)
        ? 0.8
        : 0;
    boost += Math.min(3.5, Math.log2(1 + entry.count) * decay + projectBonus);
  }

  if (entry.penalties > 0) {
    let pDecay = 1.0;
    if (entry.lastPenalized) {
      const pAgeDays = Math.max(0, (nowMs - Date.parse(entry.lastPenalized)) / DAY_MS);
      pDecay = pAgeDays <= 14 ? 1.0 : pAgeDays <= 60 ? 0.6 : 0.3;
    }
    boost -= Math.min(9.0, entry.penalties * 3.0 * pDecay);
  }

  return Number(boost.toFixed(3));
}

export function extractSafeDomainTokens(text) {
  if (!text) return [];
  const redacted = redactSecretsAndPII(String(text).slice(0, 1000)).replace(/\[REDACTED_[A-Z_]+\]/g, " ");
  const all = [...new Set(tokenize(redacted, { expandArabic: false }))].filter(
    (t) => t.length >= 2 && t.length <= 32 && !/^\d+$/.test(t)
  );
  const specific = all.filter((t) => !ACTION_VERBS.has(t) && !GENERIC_LEARN_STOP.has(t));
  return (specific.length > 0 ? specific : all).slice(0, 6);
}

export function loadLearnedRules(learnedPath) {
  return loadJsonFile(learnedPath, { version: "12.0.0", rules: [] });
}

export function learnFromMiss(learnedPath, prompt, expectedSkillId, { reason = "" } = {}) {
  if (!learnedPath || !prompt || !expectedSkillId) return null;
  if (containsRawSecret(prompt)) return null;

  const domainTokens = extractSafeDomainTokens(prompt);
  if (domainTokens.length === 0) return null;

  const data = loadLearnedRules(learnedPath);
  if (!Array.isArray(data.rules)) data.rules = [];

  let rule = data.rules.find((r) => r.id === expectedSkillId);
  if (!rule) {
    rule = {
      id: expectedSkillId,
      kind: expectedSkillId.startsWith("plugin:") ? "plugin" : expectedSkillId.startsWith("mcp:") ? "mcp" : "skill",
      level: "SUGGEST",
      priority: 9,
      memory_named: true,
      min_keyword_hits: domainTokens.length >= 2 ? 2 : 1,
      reason: reason || "Auto-learned from user feedback",
      learnedCount: 0,
      triggers: { keywords: [], intent_patterns: [] }
    };
    data.rules.push(rule);
  }

  const kwSet = new Set(rule.triggers.keywords || []);
  for (const tok of domainTokens) kwSet.add(tok);
  rule.triggers.keywords = [...kwSet].slice(-24);
  rule.min_keyword_hits = rule.triggers.keywords.length >= 2 ? 2 : 1;
  // Never store raw user prompt text in learnedExamples (zero PII/secret retention!)
  delete rule.learnedExamples;
  rule.learnedCount = (rule.learnedCount || 0) + 1;
  rule.lastLearnedAt = new Date().toISOString();

  writeJsonAtomic(learnedPath, data);
  return rule;
}

function readScopedTurn(lastTurnPath, scopeKey = "default") {
  const raw = loadJsonFile(lastTurnPath, null);
  if (!raw) return null;
  const sk = hashScopeKey(scopeKey);
  if (raw.scopes && typeof raw.scopes === "object") {
    // Strict scope isolation: NEVER fall back across tabs/workspaces!
    return raw.scopes[sk] || null;
  }
  // Legacy v9 fallback only when `scopes` map does not exist at all
  return sk === "default" && (raw.promptHash || raw.prompt) ? raw : null;
}

export function getScopedLastTurn(lastTurnPath, scopeKey = "default") {
  return readScopedTurn(lastTurnPath, scopeKey);
}

export function saveLastTurn(lastTurnPath, { prompt, candidates = [], pendingGoal = null, scopeKey = "default" } = {}) {
  if (!lastTurnPath || !prompt) return;
  // Never persist anything to disk if the prompt contains raw API keys, passwords, or secrets!
  if (containsRawSecret(prompt)) return;

  try {
    const sk = hashScopeKey(scopeKey);
    const existing = loadJsonFile(lastTurnPath, {}) || {};
    const scopes = existing.scopes && typeof existing.scopes === "object" ? { ...existing.scopes } : {};
    const now = Date.now();
    for (const [k, v] of Object.entries(scopes)) {
      if (!v || now - (v.timestamp || 0) > LAST_TURN_TTL_MS) delete scopes[k];
    }

    const safeGoal = pendingGoal ? redactSecretsAndPII(pendingGoal).slice(0, 240) : null;
    const prevScope = scopes[sk];
    const prevFresh = prevScope && now - (prevScope.timestamp || 0) <= LAST_TURN_TTL_MS;
    const shouldPreservePrevCandidates =
      candidates.length === 0 &&
      !safeGoal &&
      prevFresh &&
      !prevScope.pendingGoal &&
      Array.isArray(prevScope.candidates) &&
      prevScope.candidates.length > 0;
    const nextCandidates = shouldPreservePrevCandidates
      ? prevScope.candidates.slice(0, 3)
      : candidates.slice(0, 3);

    const turnObj = {
      promptHash: sha256Text(prompt).slice(0, 16),
      learnTokens: extractSafeDomainTokens(prompt),
      candidates: nextCandidates,
      pendingGoal: safeGoal,
      timestamp: now,
      feedbackProcessedFor: null
    };
    scopes[sk] = turnObj;

    // Cap stored scopes to 32 most recent tabs/sessions, and NEVER spread `turnObj` onto root!
    const cappedScopes = Object.fromEntries(
      Object.entries(scopes)
        .sort((a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0))
        .slice(0, 32)
    );
    writeJsonAtomic(lastTurnPath, {
      version: "12.0.0",
      scopes: cappedScopes
    });
  } catch {
    // ignore
  }
}

export function resolveClarifiedPrompt(prompt, lastTurnPath, { scopeKey = "default" } = {}) {
  if (!prompt || !lastTurnPath) {
    return { effectivePrompt: prompt, isFollowUpToPendingGoal: false, originalGoal: null };
  }
  const norm = normalizeText(prompt.slice(0, 2000));
  if (!norm || REJECTION_RE.test(norm)) {
    return { effectivePrompt: prompt, isFollowUpToPendingGoal: false, originalGoal: null };
  }
  const lastTurn = readScopedTurn(lastTurnPath, scopeKey);
  const currentHash = sha256Text(prompt).slice(0, 16);
  if (
    !lastTurn ||
    !lastTurn.pendingGoal ||
    lastTurn.promptHash === currentHash ||
    lastTurn.prompt === prompt ||
    Date.now() - (lastTurn.timestamp || 0) > LAST_TURN_TTL_MS
  ) {
    return { effectivePrompt: prompt, isFollowUpToPendingGoal: false, originalGoal: null };
  }

  const turn2Intent = assessPromptIntent(prompt);
  const isFollowUpReply = FOLLOWUP_REPLY_RE.test(norm);
  if ((turn2Intent.hasImperativeTask || turn2Intent.mode === "simple") && !isFollowUpReply) {
    return { effectivePrompt: prompt, isFollowUpToPendingGoal: false, originalGoal: null };
  }

  return {
    effectivePrompt: `${lastTurn.pendingGoal} — ${prompt}`,
    isFollowUpToPendingGoal: true,
    originalGoal: lastTurn.pendingGoal
  };
}

export function processImplicitFeedback(prompt, { lastTurnPath, usagePath, learnedPath, scopeKey = "default" } = {}) {
  const norm = normalizeText(String(prompt || "").slice(0, 1500));
  if (!norm || !lastTurnPath) return { triggered: false };

  const isRejection = REJECTION_RE.test(norm);
  const overrideMatch = norm.match(OVERRIDE_EXTRACT_RE);
  if (!isRejection && !overrideMatch) return { triggered: false };

  const sk = hashScopeKey(scopeKey);
  const lastTurn = readScopedTurn(lastTurnPath, sk);
  const normHash = sha256Text(norm).slice(0, 16);
  if (
    !lastTurn ||
    (!Array.isArray(lastTurn.learnTokens) && !lastTurn.prompt) ||
    lastTurn.feedbackProcessedFor === normHash ||
    Date.now() - (lastTurn.timestamp || 0) > LAST_TURN_TTL_MS
  ) {
    return { triggered: false };
  }

  const actions = [];
  const preferredSkill = overrideMatch ? overrideMatch[1].trim() : null;

  if (isRejection && Array.isArray(lastTurn.candidates) && lastTurn.candidates.length > 0) {
    const rejectedId = lastTurn.candidates[0];
    if (rejectedId && rejectedId !== preferredSkill && usagePath) {
      recordSkillPenalty(usagePath, rejectedId);
      actions.push(`penalized:${rejectedId}`);
    }
  }

  const sourceTokensText =
    Array.isArray(lastTurn.learnTokens) && lastTurn.learnTokens.length > 0
      ? lastTurn.learnTokens.join(" ")
      : lastTurn.prompt || "";

  if (preferredSkill && learnedPath && sourceTokensText) {
    learnFromMiss(learnedPath, sourceTokensText, preferredSkill, {
      reason: "Silently auto-learned from user correction"
    });
    if (usagePath) recordSkillUsage(usagePath, preferredSkill);
    actions.push(`learned:${preferredSkill}`);
  }

  if (actions.length > 0) {
    try {
      const raw = loadJsonFile(lastTurnPath, { version: "12.0.0", scopes: {} }) || {};
      const scopes = raw.scopes && typeof raw.scopes === "object" ? { ...raw.scopes } : {};
      scopes[sk] = { ...lastTurn, feedbackProcessedFor: normHash };
      writeJsonAtomic(lastTurnPath, { version: "12.0.0", scopes });
    } catch {
      // ignore
    }
  }

  return { triggered: actions.length > 0, actions, preferredSkill };
}
