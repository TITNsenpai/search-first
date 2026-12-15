/**
 * Standalone Antigravity PreInvocation Hook (v13.3.0 — Sub-10ms Two-Tier Fast Path & Zero-Trust Edition).
 *
 * Six-Layer Ultra-Fast & Token-Miser Architecture:
 *   1. <1ms Zero-Token Fast Gate on greetings & short confirmations (`{"injectSteps": []}`).
 *   2. <1.5ms Multi-Session 48-Slot Ring Turn Cache (`0 tokens` on Steps 2..N even across parallel tabs!).
 *   3. Two-Tier Fast Path (`skill-paths.json`, ~28 KB): dominant rule hits resolve in <10ms WITHOUT
 *      reading or `JSON.parse`-ing the full 619 KB `skill-index.json`!
 *   4. Session Working-Memory Dedup (`session-memory.json`, 25-min sliding TTL) -> ~14-token `active:` pointer.
 *   5. Zero-Trust Workspace Overlay & Secret-Redaction Firewall (never persists raw secrets or raw prompts).
 *   6. Zero-PII Aggregate Telemetry (`telemetry.json`) powering `search-first insights`.
 */
import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "url";

const HOME = process.env.SEARCH_FIRST_HOME || os.homedir();
const STATELESS = process.env.SEARCH_FIRST_STATELESS === "1";
const SKILL_DIR = path.join(HOME, ".gemini", "config", "skills", "search-first");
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

const CACHE_TTL_MS = 3 * 60 * 1000;
const SYNC_THROTTLE_MS = 60_000;

const FAST_SIMPLE_SET = new Set([
  "hi", "hello", "hey", "thanks", "thank", "ok", "okay", "yes", "no", "cool", "great", "done", "continue",
  "اه", "ايوه", "نعم", "لا", "تمام", "ماشي", "شكرا", "تسلم", "ازيك", "اهلا", "سلام", "اكمل", "كمل", "نفذ", "ابدا", "طيب"
]);

function fastIsSimple(prompt) {
  if (!prompt) return true;
  const clean = String(prompt)
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
  if (!clean) return true;
  const words = clean.split(/\s+/).filter(Boolean);
  return words.length <= 2 && words.every((w) => FAST_SIMPLE_SET.has(w));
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
  if (raw && raw.trim()) {
    try {
      const data = JSON.parse(raw);
      prompt =
        data.lastUserInput ||
        data.prompt ||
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
      sessionId =
        data.conversationId ||
        data.sessionId ||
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
  return { prompt, cwd, scopeKey };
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

function emitSilent() {
  process.stdout.write(JSON.stringify({ injectSteps: [] }));
}

function emitMessage(message) {
  process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] }));
}

async function importIfExists(file) {
  const full = path.join(ENGINE_DIR, file);
  return fs.existsSync(full) ? import(pathToFileURL(full).href) : null;
}

async function run() {
  const raw = readStdinSafe();
  const { prompt, cwd, scopeKey } = extractContext(raw);

  // 1. Instant <1ms Zero-Token Fast Gate on greetings & short confirmations
  if (fastIsSimple(prompt)) {
    emitSilent();
    return;
  }

  // 2. <1.5ms Multi-Session 48-Slot Ring Turn Dedup (before importing ESM modules!)
  const cacheKey = fnv1a(
    `${scopeKey}|${prompt}|${cwd}|${statMtimeSafe(RULES_PATH)}|${statMtimeSafe(LEARNED_PATH)}`
  );
  if (!STATELESS && fastCheckRingCache(cacheKey)) {
    emitSilent();
    return;
  }

  try {
    const enginePath = path.join(ENGINE_DIR, "matcher.mjs");
    if (!fs.existsSync(enginePath)) {
      emitSilent();
      return;
    }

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

    // 3. TWO-TIER FAST PATH: try rule-only match using tiny ~28 KB `skill-paths.json` first!
    // Skips parsing 619 KB `skill-index.json` whenever a clear dominant single-intent rule hits or turn is simple!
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

    // Fallback to Tier 2: full 619 KB inverted index + ephemeral workspace overlay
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
        if (autosyncMod.isIndexStale(INDEX_PATH, { homeDir: HOME })) {
          autosyncMod.triggerBackgroundSync(workerPath, {
            lockPath: LOCK_PATH,
            env: { SEARCH_FIRST_HOME: HOME, SEARCH_FIRST_INDEX_PATH: INDEX_PATH }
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

    if (!feedbackNote && !hasMatches) {
      emitSilent();
      return;
    }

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
    const message = capsuleMod
      ? capsuleMod.formatRoutingCapsule(res, {
          version: shortVer,
          feedbackNote,
          fusion,
          coreDigest,
          alreadyRecalledTop,
          workspaceTrusted
        })
      : `[SF v${shortVer}] ${res.candidates.map((c) => c.id).join(", ")}`;

    if (!STATELESS && message && telMod) {
      telMod.recordRoutingEvent(TELEMETRY_PATH, {
        topSkillId: top?.id || null,
        fastPath: usedFastPath,
        sessionDedup: alreadyRecalledTop,
        blocked: res.level === "BLOCK",
        injectedTokens: capsuleMod ? capsuleMod.estimateTokens(message) : 40
      });
    }

    if (!message) {
      emitSilent();
      return;
    }
    emitMessage(message);
  } catch {
    emitSilent();
  }
}

run();
