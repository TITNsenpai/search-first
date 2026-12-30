/**
 * Standalone Claude Code UserPromptSubmit Hook (v14.0.0 — Model-First Default + Legacy Opt-In).
 *
 * Default (`SEARCH_FIRST_MODE=model-first`):
 *   1. <1ms Zero-Token Fast Gate on greetings & short confirmations (empty stdout).
 *   2. <1.5ms Multi-Session 48-Slot Ring Turn Cache (empty stdout on Steps 2..N).
 *   3. <1ms Deterministic Safety Guardrails (`BLOCK`/`WARN` on publish, delete, raw secrets, destructive git/db).
 *   4. Zero `skill-index.json` parsing & zero bilingual dictionary/skeleton guessing -> emits a crisp ~28-token
 *      nudge telling the model to analyze the prompt and call `search_capabilities` with English keywords.
 *
 * Legacy opt-in (`SEARCH_FIRST_MODE=legacy`):
 *   Preserves the full v13.3 two-tier BM25/rules/fuzzy hook injector unchanged.
 */
import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "url";

const HOME = process.env.SEARCH_FIRST_HOME || os.homedir();
const STATELESS = process.env.SEARCH_FIRST_STATELESS === "1";
const MODE = String(process.env.SEARCH_FIRST_MODE || "model-first").toLowerCase();
const SKILL_DIR = path.join(HOME, ".claude", "skills", "search-first");
const HOOK_DIR = path.join(SKILL_DIR, "hook");
const ENGINE_DIR = path.join(SKILL_DIR, "engine");

const RULES_PATH = path.join(HOOK_DIR, "skill-rules.json");
const LEARNED_PATH = path.join(HOOK_DIR, "learned-rules.json");
const USAGE_PATH = path.join(HOOK_DIR, "usage-memory.json");
const LAST_TURN_PATH = path.join(HOOK_DIR, "last-turn.json");
const TURN_CACHE_PATH = path.join(HOOK_DIR, "turn-cache.json");
const SESSION_MEM_PATH = path.join(HOOK_DIR, "session-memory.json");
const TRUST_PATH = path.join(HOOK_DIR, "trusted-workspaces.json");
const TELEMETRY_PATH = path.join(HOOK_DIR, "telemetry.json");
const INDEX_PATH = path.join(HOOK_DIR, "skill-index.json");
const FAST_PATHS_PATH = path.join(HOOK_DIR, "skill-paths.json");
const LOCK_PATH = path.join(HOOK_DIR, "sync.lock");
const SYNC_CHECKED_PATH = path.join(HOOK_DIR, "sync.checked");
const T2_STATE_PATH = path.join(HOOK_DIR, "t2-state.json");
const AUDIT_PATH = path.join(HOOK_DIR, "audit-events.jsonl");

const CACHE_TTL_MS = 3 * 60 * 1000;
const SESSION_BANNER_TTL_MS = 15 * 60 * 1000;
const PENDING_SCOUT_TTL_MS = 20 * 60 * 1000;
const SYNC_THROTTLE_MS = 60_000;
const MAX_CACHE_ENTRIES = 48;
const NUMERIC_CHOICE_RE = /^\s*\d+(?:[\s,،]+\d+)*\s*$/;
const MODEL_FIRST_NUDGE =
  "[SF] Vaulted skills live outside prompt! T0 chat. T1: search_capabilities(lean)->propose 1 line+wait. T2: scout->call ask_question->prune->load.";
const MODEL_FIRST_REPEAT_NUDGE =
  "[SF | Librarian] Task? Search skills/plugins/MCPs/tools via search_capabilities(lean), propose top 1-3 in 1 line & wait for approval, then load this step only.";
const STEP5_PRUNE_NUDGE =
  "[SF | STEP 5 PRUNE] User approved/answered! Drop unused tools, load ONLY the approved 1-3 skills via get_skill_instructions(skill_ids), and execute following their rules.";

const FAST_SIMPLE_SET = new Set([
  "hi", "hello", "hey", "thanks", "thank", "ok", "okay", "yes", "no", "cool", "great", "done", "continue",
  "اه", "ايوه", "نعم", "لا", "تمام", "ماشي", "شكرا", "تسلم", "ازيك", "اهلا", "سلام", "اكمل", "كمل", "نفذ", "ابدا", "طيب"
]);

const FAST_FILLER_SET = new Set([
  "that", "this", "it", "worked", "works", "work", "so", "much", "very", "really", "nice", "awesome", "perfect", "good",
  "job", "you", "thx", "ty", "got", "is", "was", "all", "right", "fine", "sounds", "looks", "bye", "goodbye",
  "يا", "باشا", "جدا", "كتير", "يسطا", "يعم", "يصديقي", "حبيبي", "ده", "دي", "كده", "حلو", "جميل", "ممتاز", "تسلم", "ايدك", "الله", "يخليك", "برافو", "عاش"
]);

function normalizeBasic(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
}

function fastIsSimple(prompt) {
  if (!prompt) return true;
  const clean = normalizeBasic(prompt);
  if (!clean) return true;
  const words = clean.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  if (words.length === 0) return true;
  if (words.length <= 2 && words.every((w) => FAST_SIMPLE_SET.has(w))) return true;
  return (
    words.length <= 6 &&
    words.some((w) => FAST_SIMPLE_SET.has(w)) &&
    words.every((w) => FAST_SIMPLE_SET.has(w) || FAST_FILLER_SET.has(w))
  );
}

function writeJsonAtomic(filePath, obj) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(obj), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

function saveRingCacheFast(cacheKey, scopeKey = "", { updateBannerTs = false, clearPendingScout = false } = {}) {
  const now = Date.now();
  const prev = readJsonSafe(TURN_CACHE_PATH);
  const entries = {};
  if (prev?.entries && typeof prev.entries === "object") {
    for (const [k, ts] of Object.entries(prev.entries)) {
      if (typeof ts === "number" && now - ts < CACHE_TTL_MS) entries[k] = ts;
    }
  }
  entries[cacheKey] = now;
  const keys = Object.keys(entries).sort((a, b) => entries[b] - entries[a]);
  const pruned = {};
  for (const k of keys.slice(0, MAX_CACHE_ENTRIES)) pruned[k] = entries[k];

  const sessions = {};
  if (prev?.sessions && typeof prev.sessions === "object") {
    for (const [k, ts] of Object.entries(prev.sessions)) {
      if (typeof ts === "number" && now - ts < SESSION_BANNER_TTL_MS) sessions[k] = ts;
    }
  }
  if (updateBannerTs && scopeKey) sessions[scopeKey] = now;
  const sKeys = Object.keys(sessions).sort((a, b) => sessions[b] - sessions[a]);
  const prunedSessions = {};
  for (const k of sKeys.slice(0, MAX_CACHE_ENTRIES)) prunedSessions[k] = sessions[k];

  const pendingScout = clearPendingScout ? null : prev?.pendingScout || null;
  writeJsonAtomic(TURN_CACHE_PATH, { entries: pruned, sessions: prunedSessions, pendingScout });
}

function consumePendingScout() {
  const prev = readJsonSafe(TURN_CACHE_PATH);
  const ts = prev?.pendingScout?.ts;
  return typeof ts === "number" && Date.now() - ts < PENDING_SCOUT_TTL_MS;
}

function hasRecentSessionBanner(scopeKey) {
  if (!scopeKey) return false;
  const prev = readJsonSafe(TURN_CACHE_PATH);
  const ts = prev?.sessions?.[scopeKey];
  return typeof ts === "number" && Date.now() - ts < SESSION_BANNER_TTL_MS;
}

async function maybeTriggerAutoSync() {
  if (STATELESS) return;
  try {
    const newestCheck = Math.max(statMtimeSafe(INDEX_PATH), statMtimeSafe(SYNC_CHECKED_PATH));
    if (newestCheck > 0 && Date.now() - newestCheck < SYNC_THROTTLE_MS) return;
    const autosyncMod = await importIfExists("autosync.mjs");
    const workerPath = path.join(ENGINE_DIR, "sync_worker.mjs");
    if (!autosyncMod || !fs.existsSync(workerPath)) return;
    autosyncMod.touchSyncCheckStamp?.(SYNC_CHECKED_PATH);
    if (autosyncMod.isIndexStale(INDEX_PATH, { homeDir: HOME })) {
      autosyncMod.triggerBackgroundSync(workerPath, {
        lockPath: LOCK_PATH,
        env: { SEARCH_FIRST_HOME: HOME, SEARCH_FIRST_INDEX_PATH: INDEX_PATH }
      });
    }
  } catch {
    // non-fatal
  }
}

function recordModelFirstTelemetry({ blocked = false, injectedTokens = 0 } = {}) {
  const prev = readJsonSafe(TELEMETRY_PATH) || {};
  const data = {
    version: "14.2.0",
    totalTurns: (prev.totalTurns || 0) + 1,
    fastPathRuleHits: prev.fastPathRuleHits || 0,
    fullIndexHits: prev.fullIndexHits || 0,
    modelFirstTurns: (prev.modelFirstTurns || 0) + 1,
    sessionDedupHits: prev.sessionDedupHits || 0,
    blockedGuardrails: (prev.blockedGuardrails || 0) + (blocked ? 1 : 0),
    verifiedSkillReads: prev.verifiedSkillReads || 0,
    modelSearches: prev.modelSearches || 0,
    modelSearchesEmpty: prev.modelSearchesEmpty || 0,
    estimatedTokensSaved: (prev.estimatedTokensSaved || 0) + Math.max(0, 520 - (Number(injectedTokens) || 0)),
    skills: prev.skills || {},
    updatedAt: new Date().toISOString()
  };
  writeJsonAtomic(TELEMETRY_PATH, data);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordMatchesFast(kw, normPrompt) {
  const nkw = normalizeBasic(kw);
  if (!nkw) return false;
  if (/^[a-z0-9_.\- ]+$/.test(nkw)) {
    const re = new RegExp(`(^|[^a-z0-9_])${escapeRe(nkw)}(?=$|[^a-z0-9_])`, "i");
    return re.test(normPrompt);
  }
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRe(nkw)}(?=$|[^\\p{L}\\p{N}_])`, "iu");
  return re.test(normPrompt);
}

function checkGuardrailsFast(prompt, rulesConfig, cwd) {
  const norm = normalizeBasic(String(prompt || "").slice(0, 8192));
  if (!norm) return [];
  const allGuards = [...(rulesConfig?.guardrails || [])];
  if (cwd) {
    const teamPath = path.join(cwd, ".search-first.json");
    if (fs.existsSync(teamPath)) {
      const team = readJsonSafe(teamPath);
      if (Array.isArray(team?.guardrails)) allGuards.push(...team.guardrails);
    }
  }
  const hits = [];
  for (const guard of allGuards) {
    const trig = guard?.triggers;
    if (!trig) continue;
    let suppressed = false;
    for (const ak of trig.anti_keywords || []) {
      if (keywordMatchesFast(ak, norm)) {
        suppressed = true;
        break;
      }
    }
    if (suppressed) continue;
    for (const ap of trig.anti_patterns || []) {
      try {
        if (new RegExp(ap, "iu").test(norm)) {
          suppressed = true;
          break;
        }
      } catch {
        // ignore invalid regex
      }
    }
    if (suppressed) continue;
    let matched = false;
    for (const pat of trig.intent_patterns || []) {
      try {
        if (new RegExp(pat, "iu").test(norm)) {
          matched = true;
          break;
        }
      } catch {
        // ignore invalid regex
      }
    }
    if (!matched) {
      for (const kw of trig.keywords || []) {
        if (keywordMatchesFast(kw, norm)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) {
      hits.push({
        id: guard.id || "guardrail",
        level: String(guard.level || "WARN").toUpperCase(),
        message: guard.message || `Guardrail triggered: ${guard.id}`
      });
    }
  }
  return hits;
}

function findLiteralSkillIds(prompt) {
  const raw = String(prompt || "");
  if (!/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/i.test(raw)) return [];
  const fastMap = readJsonSafe(FAST_PATHS_PATH);
  const paths = fastMap?.paths;
  if (!paths || typeof paths !== "object") return [];
  const tokens = raw.toLowerCase().match(/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g) || [];
  const seen = [];
  const dedup = new Set();
  for (const t of tokens) {
    if (t === "search-first" || dedup.has(t)) continue;
    if (Object.prototype.hasOwnProperty.call(paths, t)) {
      dedup.add(t);
      seen.push(t);
      if (seen.length >= 2) break;
    }
  }
  return seen;
}

async function runModelFirst(prompt, cwd, cacheKey, scopeKey, { pendingScoutActive = false, t2Res = null } = {}) {
  const rulesConfig = readJsonSafe(RULES_PATH);
  const guardrails = checkGuardrailsFast(prompt, rulesConfig, cwd);
  const literalIds = findLiteralSkillIds(prompt);

  let maxLevel = "SUGGEST";
  let rank = 0;
  for (const g of guardrails) {
    const r = g.level === "BLOCK" ? 3 : g.level === "WARN" ? 2 : 1;
    if (r > rank) {
      rank = r;
      maxLevel = g.level;
    }
  }

  let additionalContext = "";
  if (t2Res?.action === "overridden") {
    additionalContext = "[SF-T2 | OVERRIDDEN BY USER] Tier-2 gate unlocked by user override.";
  } else if (t2Res?.action === "answered") {
    const phase = t2Res.session?.currentPhase || "phase-1";
    additionalContext = `[SF-T2 | STEP 5 PRUNE & LOAD | state=ANSWERED] User answers recorded! Review scouted tools, DROP unused picks, and load 1-3 skills for ${phase} via get_skill_instructions({ skill_ids, pruned_ids, phase: "${phase}", section: "auto" }) (or 'search-first read <id> --section auto') to unlock Write/Edit.`;
  } else if (t2Res?.action === "questions-skipped") {
    additionalContext = "[SF-T2 | QUESTIONS SKIPPED BY USER] Complete multi-role search (if not done) and load 1-3 phase skills to unlock Write/Edit.";
  } else {
    const repeatSession =
      !pendingScoutActive &&
      t2Res?.action !== "classified" &&
      !STATELESS &&
      guardrails.length === 0 &&
      literalIds.length === 0 &&
      hasRecentSessionBanner(scopeKey);
    additionalContext = pendingScoutActive
      ? STEP5_PRUNE_NUDGE
      : repeatSession
        ? MODEL_FIRST_REPEAT_NUDGE
        : MODEL_FIRST_NUDGE;
    if (literalIds.length > 0) additionalContext += ` (seen: ${literalIds.join(", ")})`;
    if (t2Res?.action === "classified") {
      additionalContext = `[SF-T2 GATE ACTIVE | state=CLASSIFIED] Broad build gated: Write/Edit & file-writing Bash are BLOCKED until (1) multi-role search_capabilities (queries[], mode:'scout'), (2) 2-4 scoping Qs asked & answered, (3) pruned 1-3 phase skills loaded.\n${additionalContext}`;
    }
  }
  if (guardrails.length > 0) {
    const guardLine = `[SF | level ${maxLevel}] ${guardrails.map((g) => g.message).join(" | ")}`;
    additionalContext = `${guardLine}\n${additionalContext}`;
  }

  if (!STATELESS) {
    await maybeTriggerAutoSync();
    saveRingCacheFast(cacheKey, scopeKey, {
      updateBannerTs: t2Res?.action !== "answered" && t2Res?.action !== "overridden" && !pendingScoutActive && t2Res?.action !== "classified",
      clearPendingScout: pendingScoutActive
    });
    recordModelFirstTelemetry({
      blocked: maxLevel === "BLOCK",
      injectedTokens: Math.ceil(additionalContext.length / 4)
    });
  }
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext
      }
    })
  );
}

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function statMtimeSafe(p) {
  try {
    return Math.floor(fs.statSync(p).mtimeMs);
  } catch {
    return 0;
  }
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function readStdinSafe() {
  try {
    if (process.stdin.isTTY) return "";
    const buf = fs.readFileSync(0);
    return buf.length > 131072 ? buf.subarray(0, 131072).toString("utf8") : buf.toString("utf8");
  } catch {
    return "";
  }
}

function extractContext(raw) {
  let prompt = "";
  let cwd = process.cwd();
  let sessionId = "";
  let transcriptPath = null;
  if (raw && raw.trim()) {
    try {
      const data = JSON.parse(raw);
      prompt =
        data.prompt ||
        data.lastUserInput ||
        data.userMessage ||
        data.user_prompt ||
        data.input ||
        data.message ||
        data.query ||
        data.context?.lastUserInput ||
        data.request?.prompt ||
        "";
      if (!prompt && Array.isArray(data.messages)) {
        const lastUser = [...data.messages].reverse().find((m) => m?.role === "user");
        if (typeof lastUser?.content === "string") prompt = lastUser.content;
      }
      if (typeof data.cwd === "string" && data.cwd) cwd = data.cwd;
      else if (typeof data.workspacePath === "string" && data.workspacePath) cwd = data.workspacePath;
      transcriptPath = data.transcript_path || data.transcriptPath || null;
      sessionId =
        data.session_id ||
        data.sessionId ||
        data.conversationId ||
        data.threadId ||
        data.chatId ||
        data.context?.conversationId ||
        "";
    } catch {
      prompt = raw.trim();
    }
  } else if (process.argv.length > 2) {
    prompt = process.argv.slice(2).join(" ");
  }
  const scopeKey = String(sessionId || cwd || "default");
  return { prompt, cwd, scopeKey, transcriptPath };
}

function fastCheckRingCache(cacheKey) {
  try {
    const cached = JSON.parse(fs.readFileSync(TURN_CACHE_PATH, "utf8"));
    const now = Date.now();
    if (cached?.entries && typeof cached.entries === "object") {
      const ts = cached.entries[cacheKey];
      return typeof ts === "number" && now - ts < CACHE_TTL_MS;
    }
    return cached?.key === cacheKey && now - (cached?.ts || 0) < CACHE_TTL_MS;
  } catch {
    return false;
  }
}

async function importIfExists(file) {
  const full = path.join(ENGINE_DIR, file);
  return fs.existsSync(full) ? import(pathToFileURL(full).href) : null;
}

async function run() {
  const raw = readStdinSafe();
  const { prompt, cwd, scopeKey, transcriptPath } = extractContext(raw);

  const hasT2File = !STATELESS && fs.existsSync(T2_STATE_PATH);
  const pendingScoutActive =
    !STATELESS && MODE !== "legacy" && Boolean(String(prompt || "").trim()) && consumePendingScout();
  const isSimpleOrNum = fastIsSimple(prompt) || (MODE !== "legacy" && NUMERIC_CHOICE_RE.test(String(prompt || "")));

  // Evaluate Tier 2 state machine on Claude Code (never let simple/numeric reply swallow pending T2 answers)
  let t2Res = null;
  if (!STATELESS && MODE !== "legacy" && Boolean(String(prompt || "").trim()) && (hasT2File || !isSimpleOrNum)) {
    try {
      const clarifierMod = await importIfExists("clarifier.mjs");
      if (clarifierMod?.initOrAdvanceT2OnPrompt) {
        t2Res = clarifierMod.initOrAdvanceT2OnPrompt(T2_STATE_PATH, {
          scopeKey,
          cwd,
          prompt,
          transcriptPath,
          auditPath: AUDIT_PATH
        });
      }
    } catch {
      // non-fatal
    }
  }

  const t2ForceEmit =
    t2Res &&
    (t2Res.action === "classified" ||
      t2Res.action === "answered" ||
      t2Res.action === "questions-skipped" ||
      t2Res.action === "overridden");

  // 1. Instant <1ms Zero-Token Fast Gate on greetings, short confirmations & numeric choice replies (unless awaiting Step-5 Prune or T2 transition!)
  if (!pendingScoutActive && !t2ForceEmit && isSimpleOrNum) return;

  // 2. <1.5ms Multi-Session 48-Slot Ring Turn Dedup (before importing ESM modules; silent empty stdout)
  const cacheKey = fnv1a(
    `${scopeKey}|${prompt}|${cwd}|${statMtimeSafe(RULES_PATH)}|${statMtimeSafe(LEARNED_PATH)}`
  );
  if (!STATELESS && !pendingScoutActive && !t2ForceEmit && fastCheckRingCache(cacheKey)) return;

  // Model-First default: deterministic guardrails + compact nudge + T2 gate status, zero index parsing / dictionary guesses
  if (MODE !== "legacy") {
    try {
      await runModelFirst(prompt, cwd, cacheKey, scopeKey, { pendingScoutActive, t2Res });
    } catch {
      // Fail silent (empty stdout)
    }
    return;
  }

  try {
    const enginePath = path.join(ENGINE_DIR, "matcher.mjs");
    if (!fs.existsSync(enginePath)) return;

    // Core hot module only; capsule, security, recall, telemetry, context, indexer, autosync lazy-loaded only when needed
    const [matcherMod, memoryMod] = await Promise.all([
      import(pathToFileURL(enginePath).href),
      !STATELESS ? importIfExists("memory.mjs") : null
    ]);

    let feedbackNote = "";
    if (!STATELESS && memoryMod && prompt) {
      const fb = memoryMod.processImplicitFeedback(prompt, {
        lastTurnPath: LAST_TURN_PATH,
        usagePath: USAGE_PATH,
        learnedPath: LEARNED_PATH,
        scopeKey
      });
      if (fb.triggered) feedbackNote = `[MEMORY]: ${fb.actions.join(", ")}`;
    }

    const fusion =
      !STATELESS && memoryMod
        ? memoryMod.resolveClarifiedPrompt(prompt, LAST_TURN_PATH, { scopeKey })
        : { effectivePrompt: prompt, isFollowUpToPendingGoal: false };

    const rulesConfig = readJsonSafe(RULES_PATH);
    const learnedRules = memoryMod ? memoryMod.loadLearnedRules(LEARNED_PATH) : readJsonSafe(LEARNED_PATH);
    const usageMemory = memoryMod ? memoryMod.loadUsageMemory(USAGE_PATH) : readJsonSafe(USAGE_PATH);
    const fastPathMap = readJsonSafe(FAST_PATHS_PATH);

    const prevTurnForContinuity =
      !STATELESS && memoryMod
        ? memoryMod.getScopedLastTurn
          ? memoryMod.getScopedLastTurn(LAST_TURN_PATH, scopeKey)
          : memoryMod.loadJsonFile(LAST_TURN_PATH, null)
        : null;
    const activeSessionSkills =
      !feedbackNote &&
      prevTurnForContinuity &&
      Date.now() - (prevTurnForContinuity.timestamp || 0) < 20 * 60 * 1000
        ? prevTurnForContinuity.candidates || []
        : [];

    const hasWorkspaceSkillsDir = Boolean(cwd && fs.existsSync(path.join(cwd, ".agents", "skills")));
    const hasTeamPolicy = Boolean(cwd && fs.existsSync(path.join(cwd, ".search-first.json")));
    const ctxMod = hasTeamPolicy || !fastPathMap ? await importIfExists("context.mjs") : null;
    const workspaceContext = ctxMod ? ctxMod.detectWorkspaceContext(cwd) : null;

    // 3. TWO-TIER FAST PATH: try rule-only match using tiny `skill-paths.json` first, bypassing `skill-index.json`
    let res = null;
    let tier1Res = null;
    let usedFastPath = false;
    let docCountForRecall = fastPathMap?.docCount || 100;

    if (fastPathMap && !hasWorkspaceSkillsDir && !fusion.isFollowUpToPendingGoal) {
      tier1Res = matcherMod.matchCapabilities(fusion.effectivePrompt, {
        rulesConfig,
        learnedRules,
        bm25Index: null,
        fastPathMap,
        workspaceContext,
        usageMemory,
        activeSessionSkills,
        isFollowUpToPendingGoal: false,
        fastPathOnly: true
      });
      if (tier1Res.simpleTurn) {
        res = tier1Res;
      } else if (
        tier1Res.dominant &&
        !tier1Res.clarification &&
        !tier1Res.subGoals &&
        tier1Res.candidates[0]?.score >= 24 &&
        (tier1Res.marketplaceHints?.length || 0) === 0
      ) {
        res = tier1Res;
        usedFastPath = true;
      }
    }

    // Fallback to Tier 2: full inverted index + ephemeral workspace overlay
    if (!res) {
      const indexMtime = statMtimeSafe(INDEX_PATH);
      const checkedMtime = indexMtime > 0 ? statMtimeSafe(SYNC_CHECKED_PATH) : 0;
      const nowMs = Date.now();
      const syncThrottled =
        indexMtime > 0 &&
        (nowMs - indexMtime < SYNC_THROTTLE_MS ||
          (checkedMtime > 0 && nowMs - checkedMtime < SYNC_THROTTLE_MS));

      const [indexerMod, autosyncMod, fullCtxMod] = await Promise.all([
        hasWorkspaceSkillsDir ? importIfExists("indexer.mjs") : null,
        !syncThrottled ? importIfExists("autosync.mjs") : null,
        !workspaceContext ? importIfExists("context.mjs") : null
      ]);

      const workerPath = path.join(ENGINE_DIR, "sync_worker.mjs");
      if (!syncThrottled && autosyncMod && fs.existsSync(workerPath)) {
        if (autosyncMod.isIndexStale(INDEX_PATH, { homeDir: HOME, cwd })) {
          autosyncMod.triggerBackgroundSync(workerPath, {
            lockPath: LOCK_PATH,
            env: { SEARCH_FIRST_HOME: HOME, SEARCH_FIRST_CWD: cwd, SEARCH_FIRST_INDEX_PATH: INDEX_PATH }
          });
        }
        if (!STATELESS && indexMtime > 0) {
          autosyncMod.touchSyncCheckStamp?.(SYNC_CHECKED_PATH);
        }
      }

      const bm25Index = readJsonSafe(INDEX_PATH);
      docCountForRecall = bm25Index?.docCount || 100;
      const workspaceOverlay =
        indexerMod && indexerMod.scanWorkspaceOverlay
          ? indexerMod.scanWorkspaceOverlay(cwd, {
              globalIds: new Set((bm25Index?.docs || []).map((d) => d.id))
            })
          : [];
      const wsCtx = workspaceContext || (fullCtxMod ? fullCtxMod.detectWorkspaceContext(cwd) : null);

      res = matcherMod.matchCapabilities(fusion.effectivePrompt, {
        rulesConfig,
        learnedRules,
        bm25Index,
        fastPathMap,
        workspaceOverlay,
        workspaceContext: wsCtx,
        usageMemory,
        activeSessionSkills,
        isFollowUpToPendingGoal: fusion.isFollowUpToPendingGoal,
        precomputedIntent: tier1Res?.precomputedIntent || null,
        precomputedRuleResult: tier1Res?.precomputedRuleResult || null
      });
    }

    const hasMatches =
      !res.simpleTurn &&
      (res.candidates.length > 0 ||
        (res.matchedPlugins && res.matchedPlugins.length > 0) ||
        (res.matchedMcps && res.matchedMcps.length > 0) ||
        Boolean(res.clarification) ||
        res.playbooks.length > 0 ||
        res.guardrails.length > 0 ||
        (res.marketplaceHints && res.marketplaceHints.length > 0));

    if (!STATELESS && memoryMod) {
      try {
        memoryMod.saveTurnCache(TURN_CACHE_PATH, cacheKey, { ttlMs: CACHE_TTL_MS });
      } catch {
        // ignore
      }
    }

    // Silent empty stdout on simple turns and no-match turns
    if (!feedbackNote && !hasMatches) return;

    const top = res.candidates[0];
    const [capsuleMod, securityMod, telMod] = await Promise.all([
      importIfExists("capsule.mjs"),
      top?.workspaceOrigin || !STATELESS ? importIfExists("security.mjs") : null,
      !STATELESS ? importIfExists("telemetry.mjs") : null
    ]);

    const workspaceTrusted =
      top?.workspaceOrigin && securityMod?.isWorkspaceTrusted
        ? securityMod.isWorkspaceTrusted(TRUST_PATH, cwd)
        : false;
    let alreadyRecalledTop = false;
    let coreDigest = "";

    if (!res.clarification && top && top.kind === "skill") {
      if (!STATELESS && memoryMod && !fusion.isFollowUpToPendingGoal) {
        const sr = memoryMod.checkAndRecordSessionRecall(SESSION_MEM_PATH, scopeKey, top.id);
        alreadyRecalledTop = sr.alreadyRecalled;
      }
      const minRecallScore = docCountForRecall >= 50 ? 9.5 : 1.5;
      const allowCoreRecall = !top.workspaceOrigin || workspaceTrusted;
      if (!alreadyRecalledTop && allowCoreRecall && res.level !== "BLOCK" && top.score >= minRecallScore && top.source !== "semantic") {
        const recallMod = await importIfExists("recall.mjs");
        if (recallMod) {
          const skillFile = recallMod.resolveSkillFile(top.id, { docPath: top.path, homeDir: HOME, cwd });
          coreDigest = recallMod.extractSkillCore(skillFile, { maxChars: 180, compact: true });
        }
      }
    }

    if (!STATELESS && memoryMod) {
      const prevTurn = memoryMod.getScopedLastTurn
        ? memoryMod.getScopedLastTurn(LAST_TURN_PATH, scopeKey)
        : memoryMod.loadJsonFile(LAST_TURN_PATH, null);
      const curHash = securityMod?.sha256Text ? securityMod.sha256Text(prompt).slice(0, 16) : prompt;
      if (!prevTurn || (prevTurn.promptHash || prevTurn.prompt) !== curHash) {
        memoryMod.saveLastTurn(LAST_TURN_PATH, {
          prompt,
          candidates: res.candidates.map((c) => c.id),
          pendingGoal: res.clarification ? prompt : null,
          scopeKey
        });
        if (!res.clarification && top && (res.dominant || top.score >= 22) && top.source !== "semantic") {
          try {
            memoryMod.recordSkillUsage(USAGE_PATH, top.id, { projectType: res.projectType });
          } catch {
            // ignore
          }
        }
      }
    }

    const shortVer = capsuleMod?.SEARCH_FIRST_SHORT_VERSION || "13.3";
    const additionalContext = capsuleMod
      ? capsuleMod.formatRoutingCapsule(res, {
          version: shortVer,
          feedbackNote,
          fusion,
          coreDigest,
          alreadyRecalledTop,
          workspaceTrusted,
          includeLevel: true
        })
      : `[SF v${shortVer} | level ${res.level}] ${res.candidates.map((c) => c.id).join(", ")}`;

    if (!additionalContext) return;

    if (!STATELESS && telMod) {
      telMod.recordRoutingEvent(TELEMETRY_PATH, {
        topSkillId: top?.id || null,
        fastPath: usedFastPath,
        sessionDedup: alreadyRecalledTop,
        blocked: res.level === "BLOCK",
        injectedTokens: capsuleMod ? capsuleMod.estimateTokens(additionalContext) : 40
      });
    }

    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext
        }
      })
    );
  } catch {
    // Fail silent (empty stdout)
  }
}

run();
