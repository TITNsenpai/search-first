/**
 * Event-Driven Just-In-Time (JIT) Inflection Detector & Rate Limiter (Phase 3).
 *
 * Re-runs deterministic skill routing at mid-task inflection points instead of
 * relying only on upfront turn-0 guessing:
 *   1. tool_failure         — command/tool errors, stack traces, non-zero exit codes
 *   2. domain_shift         — touching a file type/domain not yet seen in session
 *   3. phase_transition     — moving from edit/plan into test/verify/review/deploy
 *   4. precondition_failure — a loaded contracted skill's required files/skills are missing
 *
 * Rate-limited per session (dedup window, cooldown, max per window) so hooks never
 * spam mid-turn. Engine only detects, ranks, measures, and rate-limits; the agent
 * decides whether to load or follow the surfaced capsule.
 *
 * Zero external dependencies (Node.js stdlib only).
 */

import fs from "fs";
import path from "path";
import os from "os";
import { hashScopeKey, writeAtomicSecure, appendAuditEvent, redactSecretsAndPII } from "./security.mjs";
import { matchCapabilities } from "./matcher.mjs";
import { resolveSkillFile, extractSkillCapsule } from "./recall.mjs";

export const DEFAULT_JIT_COOLDOWN_MS = 30_000;
export const DEFAULT_JIT_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_JIT_MAX_PER_WINDOW = 4;
export const DEFAULT_JIT_DEDUP_MS = 10 * 60 * 1000;
export const DEFAULT_PENDING_JIT_TTL_MS = 5 * 60 * 1000;

const ERROR_OUTPUT_RE =
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|ENOENT|EACCES|EPERM|PERMISSION_DENIED|ERR_[A-Z0-9_]+|Command failed|FAIL\s|ModuleNotFoundError|Traceback)\b/i;

const DOMAIN_MAP = [
  { match: /(?:^|\/)firestore\.rules$|\.rules$/i, domain: "firestore-rules", query: "firestore rules security permissions" },
  { match: /(?:^|\/)dockerfile$|docker-compose\.ya?ml$/i, domain: "docker", query: "docker container deploy" },
  { match: /\.sql$|\.prisma$/i, domain: "sql-database", query: "sql migration schema postgres database" },
  { match: /\.godot$|\.gd$/i, domain: "godot", query: "godot 3d game" },
  { match: /\.pdb$|\.cif$/i, domain: "structural-biology", query: "protein pdb alphafold structure" },
  { match: /\.svg$/i, domain: "svg-brand", query: "svg logo brand mark design" },
  { match: /(?:^|\/)skill\.md$/i, domain: "skill-authoring", query: "skill authoring SKILL.md contract" },
  { match: /\.swift$/i, domain: "swift", query: "swift ios swiftui" },
  { match: /\.rs$/i, domain: "rust", query: "rust cargo" },
  { match: /\.go$/i, domain: "go", query: "golang go module" },
  { match: /\.py$/i, domain: "python", query: "python script uv pytest" },
  { match: /\.tsx$|\.jsx$/i, domain: "react-ui", query: "react frontend ui component" },
  { match: /\.pdf$/i, domain: "pdf", query: "pdf edit extract tables" },
  { match: /\.xlsx$/i, domain: "excel", query: "xlsx excel spreadsheet formulas" }
];

const PHASE_PATTERNS = [
  { phase: "test", re: /\b(?:npm\s+test|node\s+--test|pytest|vitest|jest|cargo\s+test|go\s+test|playwright)\b/i, query: "testing verification regression test" },
  { phase: "review", re: /\b(?:git\s+diff|git\s+log\s+-p|gh\s+pr\s+diff)\b/i, query: "code review pr diff audit" },
  { phase: "deploy", re: /\b(?:npm\s+publish|firebase\s+deploy|vercel\s+--prod|wrangler\s+deploy|gh\s+release)\b/i, query: "deploy release publish verification" },
  { phase: "verify", re: /\b(?:verify-contract|verify-evidence|lint|eslint|tsc\s+--noEmit)\b/i, query: "verification lint compliance check" }
];

function loadJitState(jitStatePath) {
  if (!jitStatePath || !fs.existsSync(jitStatePath)) {
    return { version: "15.0.0", scopes: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(jitStatePath, "utf8"));
    return {
      version: "15.0.0",
      scopes: parsed?.scopes && typeof parsed.scopes === "object" ? parsed.scopes : {}
    };
  } catch {
    return { version: "15.0.0", scopes: {} };
  }
}

function getOrInitScope(store, scopeKey, nowMs) {
  const sk = hashScopeKey(scopeKey);
  const cutoff = nowMs - 24 * 60 * 60 * 1000;
  for (const [k, s] of Object.entries(store.scopes)) {
    if (!s || (s.updatedAt && s.updatedAt < cutoff)) delete store.scopes[k];
  }
  if (!store.scopes[sk]) {
    store.scopes[sk] = {
      domainsSeen: [],
      loadedSkills: [],
      lastPhase: null,
      recentInjections: [],
      seenSignatures: {},
      pendingCapsule: null,
      updatedAt: nowMs
    };
  }
  const s = store.scopes[sk];
  if (!Array.isArray(s.domainsSeen)) s.domainsSeen = [];
  if (!Array.isArray(s.loadedSkills)) s.loadedSkills = [];
  if (!Array.isArray(s.recentInjections)) s.recentInjections = [];
  if (!s.seenSignatures || typeof s.seenSignatures !== "object") s.seenSignatures = {};
  return { sk, scope: s };
}

function saveJitState(jitStatePath, store) {
  if (!jitStatePath) return;
  const entries = Object.entries(store.scopes)
    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
    .slice(0, 32);
  writeAtomicSecure(jitStatePath, JSON.stringify({ version: "15.0.0", scopes: Object.fromEntries(entries) }, null, 0));
}

export function recordLoadedSkillForJit(jitStatePath, scopeKey, skillId, { nowMs = Date.now() } = {}) {
  if (!jitStatePath || !skillId) return;
  try {
    const store = loadJitState(jitStatePath);
    const { scope } = getOrInitScope(store, scopeKey, nowMs);
    if (!scope.loadedSkills.includes(skillId)) {
      scope.loadedSkills.push(skillId);
      scope.loadedSkills = scope.loadedSkills.slice(-24);
    }
    scope.updatedAt = nowMs;
    saveJitState(jitStatePath, store);
  } catch {
    // non-fatal
  }
}

export function inferDomainFromFile(filePath) {
  const norm = String(filePath || "").replace(/\\/g, "/").trim();
  if (!norm) return null;
  for (const entry of DOMAIN_MAP) {
    if (entry.match.test(norm)) return entry;
  }
  return null;
}

function inferPhaseFromEvent(event) {
  if (event?.phase) return { phase: String(event.phase).toLowerCase(), query: `${event.phase} verification checklist` };
  const cmd = String(event?.command || "");
  if (cmd) {
    for (const p of PHASE_PATTERNS) {
      if (p.re.test(cmd)) return p;
    }
  }
  const tool = String(event?.toolName || "").toLowerCase();
  if (tool === "edit" || tool === "write" || tool === "edit_file" || tool === "write_file") {
    return { phase: "edit", query: "" };
  }
  return null;
}

function findPreconditionFailures(loadedSkillIds, index, cwd) {
  if (!cwd || !Array.isArray(loadedSkillIds) || loadedSkillIds.length === 0 || !index?.docs) {
    return [];
  }
  const loadedSet = new Set(loadedSkillIds);
  const issues = [];
  for (const sid of loadedSkillIds) {
    const doc = index.docs.find((d) => d.id === sid);
    const req = doc?.contract?.requires;
    if (!req) continue;
    for (const rf of req.files || []) {
      const target = path.resolve(cwd, rf);
      const absRoot = path.resolve(cwd);
      const normRoot = (process.platform === "win32" ? absRoot.toLowerCase() : absRoot).replace(/[\\/]+$/, "");
      const normTarget = process.platform === "win32" ? target.toLowerCase() : target;
      const inRoot = normTarget === normRoot || normTarget.startsWith(normRoot + path.sep);
      if (!inRoot || !fs.existsSync(target)) {
        issues.push({ skillId: sid, missingType: "file", missing: rf });
      }
    }
    for (const rs of req.skills || []) {
      if (!loadedSet.has(rs)) {
        issues.push({ skillId: sid, missingType: "skill", missing: rs });
      }
    }
  }
  return issues;
}

/**
 * Deterministic inflection-point classifier over a tool/lifecycle event.
 */
export function detectInflectionPoint(event = {}, sessionState = {}, { index = null, cwd = null } = {}) {
  const domainsSeen = new Set(sessionState.domainsSeen || []);
  const loadedSkills = new Set(sessionState.loadedSkills || []);

  // 1. Precondition failure on currently loaded contracted skill
  const precondFailures = findPreconditionFailures(sessionState.loadedSkills || [], index, cwd);
  if (event.preconditionFailure || precondFailures.length > 0) {
    const detail = event.preconditionFailure || precondFailures[0];
    const query =
      typeof detail === "string"
        ? detail
        : detail.missingType === "skill"
          ? `${detail.missing} prerequisite skill`
          : `create missing ${detail.missing} for ${detail.skillId}`;
    const sig = `precondition:${typeof detail === "string" ? detail.slice(0, 60) : `${detail.skillId}:${detail.missing}`}`;
    return {
      triggerType: "precondition_failure",
      signature: sig,
      query,
      taskSignals: {
        files: detail?.missingType === "file" ? [detail.missing] : [],
        recent_errors: [typeof detail === "string" ? detail : `missing ${detail.missingType}: ${detail.missing}`],
        phase: sessionState.lastPhase || undefined
      }
    };
  }

  // 2. Tool / command failure (avoid false triggers from file-content reads mentioning error words)
  const toolLower = String(event.toolName || "").toLowerCase();
  const isContentTool =
    toolLower === "read" ||
    toolLower === "read_file" ||
    toolLower === "edit" ||
    toolLower === "edit_file" ||
    toolLower === "write" ||
    toolLower === "write_file" ||
    toolLower === "multiedit";
  const outputText = String(event.output || event.stderr || event.error || "");
  const hasExitFail = typeof event.exitCode === "number" && event.exitCode !== 0;
  const isErrFlag = Boolean(event.isError || event.error);
  const hasExplicitZeroExit = typeof event.exitCode === "number" && event.exitCode === 0 && !isErrFlag;
  const hasErrPattern = !isContentTool && !hasExplicitZeroExit && ERROR_OUTPUT_RE.test(outputText);
  if (hasExitFail || isErrFlag || hasErrPattern) {
    const errSnippet = redactSecretsAndPII(outputText.slice(0, 260) || `exitCode=${event.exitCode ?? "err"}`);
    const errTokenMatch = errSnippet.match(ERROR_OUTPUT_RE);
    const sig = `fail:${(errTokenMatch?.[0] || event.toolName || "tool").toLowerCase()}:${errSnippet.slice(0, 48)}`;
    return {
      triggerType: "tool_failure",
      signature: sig,
      query: `debug fix error ${errSnippet}`.slice(0, 220),
      taskSignals: {
        files: event.filePath ? [event.filePath] : [],
        recent_errors: [errSnippet],
        phase: sessionState.lastPhase || undefined
      }
    };
  }

  // 3. Domain / file-type shift
  if (event.filePath) {
    const dom = inferDomainFromFile(event.filePath);
    if (dom && !domainsSeen.has(dom.domain) && !loadedSkills.has(dom.domain)) {
      return {
        triggerType: "domain_shift",
        domain: dom.domain,
        signature: `domain:${dom.domain}`,
        query: `${dom.query} ${path.basename(String(event.filePath))}`,
        taskSignals: {
          files: [String(event.filePath)],
          signals: [dom.domain],
          phase: sessionState.lastPhase || undefined
        }
      };
    }
  }

  // 4. Phase transition (e.g. edit/plan -> test/verify/review/deploy)
  const inferredPhase = inferPhaseFromEvent(event);
  if (inferredPhase) {
    const prev = sessionState.lastPhase || null;
    const isTransition =
      prev &&
      prev !== inferredPhase.phase &&
      ["test", "verify", "review", "deploy"].includes(inferredPhase.phase);
    if (isTransition && inferredPhase.query) {
      return {
        triggerType: "phase_transition",
        nextPhase: inferredPhase.phase,
        signature: `phase:${prev}->${inferredPhase.phase}`,
        query: inferredPhase.query,
        taskSignals: {
          files: event.filePath ? [String(event.filePath)] : [],
          phase: inferredPhase.phase
        }
      };
    }
    return { triggerType: null, observedPhase: inferredPhase.phase };
  }

  return { triggerType: null };
}

/**
 * Evaluates a tool/lifecycle event with deterministic rate limiting,
 * ranks un-loaded candidate skills via `matchCapabilities`, builds a compact
 * capsule, logs `jit_triggered` to `audit-events.jsonl`, and persists state.
 */
export function evaluateJitEvent(
  event = {},
  {
    jitStatePath = null,
    auditPath = null,
    rulesConfig = null,
    index = null,
    cwd = process.cwd(),
    homeDir = os.homedir(),
    scopeKey = "default",
    cooldownMs = DEFAULT_JIT_COOLDOWN_MS,
    windowMs = DEFAULT_JIT_WINDOW_MS,
    maxPerWindow = DEFAULT_JIT_MAX_PER_WINDOW,
    dedupMs = DEFAULT_JIT_DEDUP_MS,
    nowMs = Date.now(),
    queuePending = false
  } = {}
) {
  const store = loadJitState(jitStatePath);
  const { scope } = getOrInitScope(store, scopeKey, nowMs);

  // Prune old timestamps & signatures
  scope.recentInjections = scope.recentInjections.filter((ts) => typeof ts === "number" && nowMs - ts < windowMs);
  for (const [sig, ts] of Object.entries(scope.seenSignatures)) {
    if (typeof ts !== "number" || nowMs - ts >= dedupMs) delete scope.seenSignatures[sig];
  }

  const inflection = detectInflectionPoint(event, scope, { index, cwd });

  // Update passive session observations even when no injection fires
  const observedDom = event.filePath ? inferDomainFromFile(event.filePath) : null;
  if (observedDom && !scope.domainsSeen.includes(observedDom.domain)) {
    scope.domainsSeen.push(observedDom.domain);
    scope.domainsSeen = scope.domainsSeen.slice(-24);
  }
  const observedPhase = inflection.nextPhase || inflection.observedPhase || inferPhaseFromEvent(event)?.phase || null;
  if (observedPhase) scope.lastPhase = observedPhase;
  scope.updatedAt = nowMs;

  if (!inflection.triggerType) {
    saveJitState(jitStatePath, store);
    return { triggered: false, reason: "no-inflection-point", triggerType: null };
  }

  // Deterministic rate limits
  if (scope.seenSignatures[inflection.signature]) {
    saveJitState(jitStatePath, store);
    return { triggered: false, reason: "duplicate-signature", triggerType: inflection.triggerType };
  }
  const lastInjectionTs = scope.recentInjections.length > 0 ? scope.recentInjections[scope.recentInjections.length - 1] : 0;
  if (lastInjectionTs && nowMs - lastInjectionTs < cooldownMs) {
    saveJitState(jitStatePath, store);
    return { triggered: false, reason: "cooldown-active", triggerType: inflection.triggerType };
  }
  if (scope.recentInjections.length >= maxPerWindow) {
    saveJitState(jitStatePath, store);
    return { triggered: false, reason: "window-limit-reached", triggerType: inflection.triggerType };
  }

  const matchRes = matchCapabilities(inflection.query, {
    rulesConfig,
    bm25Index: index,
    cwd,
    taskSignals: inflection.taskSignals
  });

  const loadedSet = new Set(scope.loadedSkills || []);
  const pick = (matchRes.candidates || []).find((c) => c && c.kind === "skill" && !loadedSet.has(c.id)) || null;

  if (!pick) {
    saveJitState(jitStatePath, store);
    return { triggered: false, reason: "no-unloaded-candidate", triggerType: inflection.triggerType };
  }

  const skillFile = resolveSkillFile(pick.id, { docPath: pick.path, homeDir, cwd });
  const capsuleInfo = skillFile
    ? extractSkillCapsule(skillFile, { query: inflection.query, taskSignals: inflection.taskSignals, maxChars: 900 })
    : null;

  const explanation = pick.explanation || matchRes.explanation || pick.reason || "";
  const message =
    `[SF JIT | ${inflection.triggerType}] Load capsule: ${pick.id} — ${explanation}` +
    (capsuleInfo?.text ? `\n${capsuleInfo.text}` : "");

  // Record rate-limit state
  scope.seenSignatures[inflection.signature] = nowMs;
  scope.recentInjections.push(nowMs);
  if (queuePending) {
    scope.pendingCapsule = {
      ts: nowMs,
      triggerType: inflection.triggerType,
      skillId: pick.id,
      message
    };
  }
  scope.updatedAt = nowMs;
  saveJitState(jitStatePath, store);

  if (auditPath) {
    appendAuditEvent(auditPath, {
      event: "jit_triggered",
      triggerType: inflection.triggerType,
      signature: inflection.signature,
      skillId: pick.id,
      tokensSaved: capsuleInfo?.tokensSaved ?? 0,
      sessionId: hashScopeKey(scopeKey)
    });
  }

  return {
    triggered: true,
    triggerType: inflection.triggerType,
    signature: inflection.signature,
    skillId: pick.id,
    explanation,
    capsule: capsuleInfo,
    message,
    tokensSaved: capsuleInfo?.tokensSaved ?? 0
  };
}

export function consumePendingJitCapsule(
  jitStatePath,
  scopeKey,
  { ttlMs = DEFAULT_PENDING_JIT_TTL_MS, nowMs = Date.now() } = {}
) {
  if (!jitStatePath || !fs.existsSync(jitStatePath)) return null;
  try {
    const store = loadJitState(jitStatePath);
    const sk = hashScopeKey(scopeKey);
    const scope = store.scopes[sk];
    const pending = scope?.pendingCapsule;
    if (!pending || typeof pending.ts !== "number") return null;
    scope.pendingCapsule = null;
    scope.updatedAt = nowMs;
    saveJitState(jitStatePath, store);
    if (nowMs - pending.ts > ttlMs) return null;
    return pending;
  } catch {
    return null;
  }
}
