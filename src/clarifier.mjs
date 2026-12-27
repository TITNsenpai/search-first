/**
 * Two-Phase Discovery, Ambiguity Gate & Full-Arsenal Blueprint Engine (v8.0.0).
 *
 * Solves the "endless revision loop" ("لا مش حلو / لا زود / لا صلح"):
 *   - Phase 1 (Underspecified / Broad Creation Prompt):
 *       Surveys all available Plugins, Skills, MCPs, and Built-in Tools FIRST, then triggers
 *       focused, capability-mapped clarifying questions (via `ask_question` when available)
 *       BEFORE writing code—so every user answer unlocks the exact right capabilities.
 *   - Phase 2 (Specific Prompt OR Clarified Follow-up):
 *       Fuses the original goal + user's answers and assembles the complete 4-lane arsenal:
 *       [Installed Plugins] + [Connected MCP Servers] + [Skills] + [Built-in Agent Tools].
 *
 * Zero external dependencies.
 */

import fs from "fs";
import path from "path";
import { normalizeText, tokenize } from "./normalize.mjs";
import {
  canonicalWorkspacePath,
  hashScopeKey,
  writeAtomicSecure,
  appendAuditEvent,
  redactSecretsAndPII
} from "./security.mjs";

const BROAD_CREATION_RE =
  /^(?:(?:عايز|محتاج|ممكن|يا\s*ريت|لو\s*سمحت|ابدا|يلا|i\s+(?:want|need|would\s+like)\s+to|help\s+me(?:\s+to)?|please|can\s+you|could\s+you)\s+)?(?:مثلا\s+)?(?:ابني|اعمل|اعملي|صمم|صمملي|انشئ|برمج|طور|جهز|build|create|make|design|develop|start|scaffold)(?=$|\s|[^\p{L}\p{N}_])/iu;

const FRAMEWORK_DOT_JS_RE =
  /\b(?:next|node|vue|nuxt|three|react|astro|svelte|solid|chart|d3|p5|anime|babylon|pixi|express|nest)\.js\b/giu;

const CONCRETE_ANCHOR_RE =
  /(\.[a-z0-9]{2,5}\b|https?:\/\/|[\/\\][\w.-]+|`[^`]+`|line\s+\d+|سطر\s+\d+|error|exception|stacktrace|bug|crash|fix|debug|audit|review|pr\b|diff\b|merge|split|redact|convert)/iu;

const BROAD_SYSTEM_SURFACE_RE =
  /\b(?:website|web\s*app|webapp|application|platform|portal|dashboard|saas|store|shop|ecommerce|e-commerce|marketplace|erp|crm|pos|cms|system|management\s+system|admin\s+panel|mobile\s+app|android\s+app|ios\s+app|full[\s-]*stack)\b|(?:موقع|متجر|منصه|نظام|داشبورد|لوحه\s+تحكم|تطبيق\s+(?:ويب|موبايل|اندرويد)|اداره)/iu;

const ARCH_SPECIFIER_PATTERNS = [
  /\b(?:next\.?js|remix|nuxt|sveltekit|astro|angular|vue|laravel|django|fastapi|flask|rails|spring|flutter|react\s+native|express|nest\.?js)\b/iu,
  /\b(?:postgres|postgresql|mysql|sqlite|mongodb|supabase|firebase|firestore|prisma|drizzle|typeorm|redis|dynamodb)\b/iu,
  /\b(?:stripe|paypal|paymob|fawry|clerk|auth0|nextauth|better-auth|oauth|jwt|whatsapp|cash\s+on\s+delivery|\bcod\b)\b/iu,
  /\b(?:tailwind|shadcn|mui|chakra|radix|bootstrap|graphql|trpc|rest\s+api|monorepo)\b/iu
];

export const FULL_OVERRIDE_RE =
  /\[skip-t2\]|--skip-t2|\b(?:skip\s+(?:the\s+)?(?:t2\s+)?workflow|just\s+build\s+(?:it\s+)?now|bypass\s+t2)\b|(?:تخطي\s+الورك\s*فلو|ابني\s+فورا\s+بدون\s+خطوات)/iu;

export const SKIP_QUESTIONS_RE =
  /\b(?:skip\s+questions|no\s+questions|use\s+(?:recommended\s+)?defaults|don'?t\s+ask\s+questions)\b|(?:بدون\s+اسئله|تخطي\s+الاسئله|استخدم\s+الافتراضي)/iu;

const PURE_QUESTION_OR_CHAT_START_RE =
  /^(?:what|why|how|who|when|where|which|explain|compare|summarize|hi|hello|hey|thanks|thank\s+you|ok|okay|yes|no|cool|great|done|continue|اشرح|ليه|ازاي|يعني|ما\s+هو|ما\s+هي|اي\s+الفرق|ايه\s+الفرق|تمام|شكرا|ماشي|اهلا|سلام|كمل|اكمل)\b/iu;

const ARABIC_SCRIPT_RE = /[\u0600-\u06ff]/;

/**
 * Domain-specific clarification blueprints.
 * Each dimension maps directly to concrete Plugins, MCP servers, Skills, and Tools!
 */
const DOMAIN_BLUEPRINTS = [
  {
    domain: "web-app",
    matchRe: /(موقع|ويب|صفحه|لاندنج|داشبورد|منصه|متجر|website|web\s*app|next\.?js|react|vue|nuxt|svelte|astro|frontend|landing|dashboard|saas|portal|store)/iu,
    recommendedTools: ["ask_question (Phase 1 scoping)", "browser (live localhost visual QA)", "image-generator (hero/section visuals)", "run_command (dev server & build verification)"],
    questions: [
      {
        topic: "Goal & Architecture",
        ask: "هل الموقع صفحة تعريفية/هبوط ثابتة (Landing/Portfolio)، ولا تطبيق ويب كامل فيه تسجيل دخول وقاعدة بيانات (SaaS/Dashboard/Store)؟",
        askEn: "Is this a static landing/marketing site, or a full-stack web app with auth and a database (SaaS/Dashboard/Store)?",
        unlocks: "Static -> frontend-skill + landing-page | Full-Stack -> plugin:firebase"
      },
      {
        topic: "Design Source",
        ask: "عندك تصميم جاهز (Figma / Canva / صورة)، ولا تحب نستلهم من شاشات تطبيقات حقيقية، ولا نصمم هوية جديدة من الصفر؟",
        askEn: "Do you have a Figma/Canva design, want inspiration from real shipped app screens, or design a fresh visual direction from scratch?",
        unlocks: "Figma -> plugin:figma | Canva -> plugin:canva | Real-app screens -> plugin:mobbin"
      },
      {
        topic: "Visual Style & Motion",
        ask: "تفضل طابع بسيط وسريع (Clean/Minimal)، ولا حركات تفاعلية وسكرول سينمائي (GSAP/Motion)، ولا تجربة ثلاثية الأبعاد (3D WebGL)؟",
        askEn: "Do you prefer clean/minimal UI, rich scroll/motion animations (GSAP/Motion), or an interactive 3D WebGL experience?",
        unlocks: "Components -> mcp:ui-layouts-mcp | Motion -> gsap | 3D -> threejs"
      }
    ]
  },
  {
    domain: "game-3d",
    matchRe: /(لعبه|العاب|جودوت|game|godot|unity|unreal|threejs|3d\s+world|arpg)/iu,
    recommendedTools: ["ask_question (Phase 1 scoping)", "run_command (scene/build runner)", "browser (WebGL playtest)", "image-generator (textures/sprites)"],
    questions: [
      {
        topic: "Engine & Target Platform",
        ask: "اللعبة هتتبني على المتصفح (Three.js / WebGL HTML)، ولا محرك سطح مكتب/موبايل (Godot 4 / C++)؟",
        askEn: "Should the game run in the browser (Three.js / WebGL) or on desktop/mobile (Godot 4 / C++)?",
        unlocks: "Godot 4 -> godot-aaa-stack | Web 3D -> threejs"
      },
      {
        topic: "Genre & Core Camera",
        ask: "إيه نوع اللعبة الأساسي ومنظور الكاميرا (أكشن 3D، عالم مفتوح، منظور أول، 2D Pixel Art)؟",
        askEn: "What is the core genre and camera view (3D action, open-world, first-person, or 2D pixel art)?",
        unlocks: "Combat/VFX -> design-action-combat + pixelfx"
      },
      {
        topic: "Assets Pipeline",
        ask: "عندك موديلات وأصول جاهزة (GLB/Sprites)، ولا نولد أصول ومؤثرات مبدئية بالذكاء الاصطناعي والكود؟",
        askEn: "Do you have existing 3D/sprite assets (GLB/PNG), or should we generate procedural/AI assets?",
        unlocks: "3D Models -> blender-skills"
      }
    ]
  },
  {
    domain: "brand-design",
    matchRe: /(لوجو|شعار|هويه|بوستر|تصميم جرافيك|logo|brand|identity|poster|banner|flyer)/iu,
    recommendedTools: ["ask_question (Phase 1 scoping)", "image-generator (concept renders)", "write_file (clean vector SVG)"],
    questions: [
      {
        topic: "Brand & Industry",
        ask: "إيه اسم المشروع/الشركة، مجاله، والانطباع اللي عايز يوصله للعميل (تقني، فاخر، شبابي، بسيط)؟",
        askEn: "What is the brand/company name, industry, and desired personality (minimal, luxury, technical, bold)?",
        unlocks: "Identity brief -> logo-design + brand-guidelines"
      },
      {
        topic: "Deliverable Format",
        ask: "محتاج رمز + كلمة (Icon + Wordmark SVG) للموقع والتطبيق، ولا قالب سوشيال ميديا قابلة للتعديل على Canva / Figma؟",
        askEn: "Do you need an SVG icon + wordmark for web/app, or editable social/brand templates in Canva / Figma?",
        unlocks: "SVG Mark -> logo-design | Canva -> plugin:canva | Figma -> plugin:figma"
      }
    ]
  },
  {
    domain: "video-motion",
    matchRe: /(فيديو|ريل|ريلز|موشن|اعلان متحرك|video|reel|short|promo|explainer|animation)/iu,
    recommendedTools: ["ask_question (Phase 1 scoping)", "run_command (Remotion/FFmpeg render)", "image-generator (storyboard frames)"],
    questions: [
      {
        topic: "Format & Aspect Ratio",
        ask: "الفيديو طولي ريلز/تيك توك (9:16)، ولا عرضي يوتيوب/موقع (16:9)، ومدته التقريبية كام ثانية؟",
        askEn: "Should the video be vertical 9:16 (Reels/Shorts/TikTok) or landscape 16:9, and roughly how many seconds?",
        unlocks: "9:16 -> ig-reel | 16:9 -> launch-video"
      },
      {
        topic: "Production Engine",
        ask: "تحب فيديو برمجي نظيف بـ React/Remotion (موشن جرافيك ونصوص)، ولا توليد مشاهد سينمائية بالـ AI + صوت تعليق؟",
        askEn: "Do you want programmatic motion graphics in React/Remotion, or AI-generated cinematic clips + voiceover?",
        unlocks: "Code motion -> storyboard + remotion | AI video/TTS -> kling + speech"
      }
    ]
  },
  {
    domain: "general-project",
    matchRe: /.+/u,
    recommendedTools: ["ask_question (Phase 1 scoping)", "search_web (live docs/facts)", "run_command (verification & tests)"],
    questions: [
      {
        topic: "Target Outcome",
        ask: "إيه الهدف الأساسي والمستخدم النهائي، وإيه أهم 2–3 مميزات لازم تكون شغالة في أول نسخة؟",
        askEn: "What is the primary goal, target user, and top 2-3 must-have features for the first version?",
        unlocks: "Selects exact domain skills, plugins & playbooks"
      },
      {
        topic: "Tech Stack & Integrations",
        ask: "في تقنية أو خدمة معينة تفضلها (مثلاً React / Python / Firebase / Google Workspace)، ولا أختارلك الأنسب؟",
        askEn: "Do you prefer a specific stack or integration (e.g., React, Python, Firebase, Google Workspace), or should I pick the best fit?",
        unlocks: "Matches installed plugins or marketplace plugins"
      }
    ]
  }
];

/**
 * Recommends built-in agent tools/subagents that complement matched skills/plugins/MCPs.
 */
export function recommendBuiltinTools(prompt, { isAmbiguous = false } = {}) {
  const norm = normalizeText(prompt);
  const tools = [];

  if (isAmbiguous) {
    tools.push("ask_question (ask concise multiple-choice scoping questions before building)");
  }
  if (/(موقع|واجهه|صفحه|لاندنج|داشبورد|website|web|ui|frontend|landing|dashboard|localhost)/iu.test(norm)) {
    tools.push("browser (open live localhost preview to verify layout, responsiveness & interactions)");
  }
  if (/(صوره|لوجو|شعار|بوستر|هويه|خلفيه|موقع|لاندنج|image|logo|illustration|hero|poster|banner)/iu.test(norm)) {
    tools.push("image-generator (generate custom visual assets, mockups, or hero illustrations)");
  }
  if (/(احدث|سعر|توثيق|مقارنه|اخبار|latest|docs|version|benchmark|2025|2026)/iu.test(norm)) {
    tools.push("search_web (verify live facts, versions, and documentation)");
  }
  if (/(ابني|برمج|صلح|اختبر|مشروع|كود|build|code|test|fix|debug|script|app)/iu.test(norm)) {
    tools.push("run_command (run builds, linters, and automated verification tests)");
  }

  return tools.slice(0, 4);
}

/**
 * Determines whether a prompt is an underspecified broad creation request (Phase 1)
 * or concrete enough to lock in the full arsenal and execute immediately (Phase 2).
 */
export function assessAmbiguity(prompt, { isFollowUpToPendingGoal = false } = {}) {
  if (isFollowUpToPendingGoal) {
    return {
      isAmbiguous: false,
      phase: "PHASE_2_EXECUTE",
      domain: "clarified",
      questions: [],
      recommendedTools: recommendBuiltinTools(prompt, { isAmbiguous: false })
    };
  }

  const norm = normalizeText(prompt);
  // Count distinct raw words (excluding stop words, without stemming expansion inflating count)
  const rawContentWords = (norm.match(/[\p{L}\p{N}_-]+/gu) || []).filter(
    (w) =>
      w.length >= 2 &&
      !/^(عايز|محتاج|ممكن|لو|سمحت|مثلا|لي|ليا|عشان|please|want|need|would|like|help|could|can|you|for|me|my|the|a|an|to)$/iu.test(
        w
      )
  );

  // Specific file paths, URLs, bug fixes, audits, edits, or prompts that already specify >= 5
  // concrete words (e.g. "Design a minimal SVG wordmark logo") go straight to Phase 2!
  // Truly underspecified requests ("عايز ابني موقع", "صمم لوجو", "build a web app", "اعمل لعبة 3D") have <= 4 content words.
  const promptWithoutFrameworks = String(prompt || "").replace(FRAMEWORK_DOT_JS_RE, (m) => m.replace(".js", "js"));
  const hasConcreteAnchor = CONCRETE_ANCHOR_RE.test(promptWithoutFrameworks);
  const startsWithBroadBuild = BROAD_CREATION_RE.test(norm);

  const isBroadAndShort = startsWithBroadBuild && !hasConcreteAnchor && rawContentWords.length <= 4;
  const archSpecCount = ARCH_SPECIFIER_PATTERNS.filter((re) => re.test(String(prompt || ""))).length;
  const isBroadSystemBuild =
    startsWithBroadBuild &&
    !hasConcreteAnchor &&
    BROAD_SYSTEM_SURFACE_RE.test(norm) &&
    archSpecCount < 3;

  const blueprint =
    DOMAIN_BLUEPRINTS.find((b) => b.matchRe.test(norm)) || DOMAIN_BLUEPRINTS[DOMAIN_BLUEPRINTS.length - 1];

  if (!isBroadAndShort && !isBroadSystemBuild) {
    return {
      isAmbiguous: false,
      phase: "PHASE_2_EXECUTE",
      domain: blueprint.domain,
      questions: [],
      recommendedTools: recommendBuiltinTools(prompt, { isAmbiguous: false })
    };
  }

  const isArabic = ARABIC_SCRIPT_RE.test(prompt);
  const localizedQuestions = blueprint.questions.map((q) => ({
    topic: q.topic,
    ask: isArabic ? q.ask : q.askEn || q.ask,
    unlocks: q.unlocks
  }));

  return {
    isAmbiguous: true,
    phase: "PHASE_1_CLARIFY",
    domain: blueprint.domain,
    questions: localizedQuestions,
    recommendedTools: blueprint.recommendedTools
  };
}

// ============================================================================
// Tier 2 Gated State Machine (Claude Code First)
//   classify -> search per role (>=2) -> ask 2-4 Qs -> answers -> prune + load per phase -> build
// Deterministic engine only: tracks hook/MCP/CLI events, never reasons on its own.
// ============================================================================

export const T2_STATES = Object.freeze({
  CLASSIFIED: "CLASSIFIED",
  SCOUTED: "SCOUTED",
  AWAITING_ANSWERS: "AWAITING_ANSWERS",
  ANSWERED: "ANSWERED",
  PHASE_LOAD_PENDING: "PHASE_LOAD_PENDING",
  BUILDING: "BUILDING",
  OVERRIDDEN: "OVERRIDDEN"
});

const T2_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const T2_RECENT_FALLBACK_MS = 20 * 60 * 1000;
const T2_MAX_SESSIONS = 32;

const WRITE_TOOL_NAMES = new Set(["write", "edit", "multiedit", "notebookedit", "write_file", "edit_file"]);
const READ_ONLY_SUBAGENT_RE = /^(?:explore|plan)$/i;
const MCP_WRITE_TOOL_RE = /^mcp__.*(?:write|edit|create|save|patch|delete|remove)/i;

const SELF_OVERRIDE_RE = /\bsearch-first(?:\.mjs)?\b[^\n]*\bt2\s+(?:override|reset)\b/i;

const SAFE_SF_CLI_RE =
  /^\s*(?:node\s+["']?[^"'\r\n]*search-first\.mjs["']?|search-first)\s+(?:search|read|get|test|status|doctor|insights|contract\s+lint|verify-contract|verify-evidence|outcomes|pin\s+--(?:list|verify)|t2\s+(?:status|prune|phase|load-none))\b[^;&|`$<>]*$/i;

const FILE_WRITING_BASH_PATTERNS = [
  /(?:^|\s)(?:>>|&>|1>|2>|>(?!&))(?!(?:\s*\/dev\/null|\s*\$null|\s*NUL\b))/i,
  /(?:^|[\s;|&])tee(?:\s|$)/i,
  /<</,
  /(?:^|[\s;|&])(?:touch|mkdir|cp|mv|rm|rmdir|dd|install|patch|truncate|unzip|wget)\b/i,
  /(?:^|[\s;|&])tar\s+(?:-[a-z]*x|--extract)\b/i,
  /(?:^|[\s;|&])curl\b[^\n]*(?:\s-o\b|\s-O\b|--output\b)/i,
  /(?:^|[\s;|&])(?:sed|perl)\s+[^\n]*(?:-i\b|--in-place\b)/i,
  /(?:^|[\s;|&])(?:npm|pnpm|yarn|bun)\s+(?:init|create|install|i|add)\b/i,
  /(?:^|[\s;|&])npx\s+(?:--yes\s+|-y\s+)?(?:create-|degit\b|shadcn\b)/i,
  /(?:^|[\s;|&])(?:pip3?\s+install|uv\s+(?:init|add|pip\s+install)|cargo\s+(?:init|new|add)|flutter\s+create|dotnet\s+(?:new|add)|composer\s+(?:init|create-project|require))\b/i,
  /(?:^|[\s;|&])git\s+(?:init|clone|apply|am|checkout\s+-b|switch\s+-c)\b/i,
  /\b(?:fs\.writeFile|fs\.appendFile|fs\.mkdir|fs\.rm|fs\.unlink|fs\.copyFile|fs\.rename|writeFileSync|appendFileSync|mkdirSync|rmSync|unlinkSync|copyFileSync|renameSync)\b/,
  /\b(?:python3?|ruby|perl|php)\b[^\n]*(?:open\s*\([^)]*['"][wa+]|write_text|write_bytes|File\.write|file_put_contents)/i,
  /\b(?:Set-Content|Add-Content|Out-File|New-Item|Copy-Item|Move-Item|Remove-Item)\b/i
];

export function classifyTurnTier(prompt) {
  const raw = String(prompt || "").trim();
  const norm = normalizeText(raw);
  const overrideMode = FULL_OVERRIDE_RE.test(raw) || FULL_OVERRIDE_RE.test(norm)
    ? "full-override"
    : SKIP_QUESTIONS_RE.test(raw) || SKIP_QUESTIONS_RE.test(norm)
      ? "skip-questions"
      : null;

  const cleaned = raw.replace(/\[skip-t2\]|--skip-t2/gi, "").trim();
  const cleanedNorm = normalizeText(cleaned);
  if (!cleanedNorm) {
    return { tier: "T0", overrideMode, domain: "general-project", questions: [] };
  }

  const rawWords = (cleanedNorm.match(/[\p{L}\p{N}_-]+/gu) || []).filter((w) => w.length >= 2);
  const promptNoFw = cleaned.replace(FRAMEWORK_DOT_JS_RE, (m) => m.replace(".js", "js"));
  const hasAnchor = CONCRETE_ANCHOR_RE.test(promptNoFw);
  const startsBroad = BROAD_CREATION_RE.test(cleanedNorm);

  if (!startsBroad && !hasAnchor && (rawWords.length <= 2 || PURE_QUESTION_OR_CHAT_START_RE.test(cleanedNorm))) {
    return { tier: "T0", overrideMode, domain: "general-project", questions: [] };
  }

  const amb = assessAmbiguity(cleaned);
  if (amb.isAmbiguous) {
    return {
      tier: "T2",
      overrideMode,
      domain: amb.domain,
      questions: amb.questions
    };
  }
  return { tier: "T1", overrideMode, domain: amb.domain, questions: [] };
}

function loadT2Store(t2StatePath, nowMs) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) {
    return { version: "15.1.0", sessions: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(t2StatePath, "utf8"));
    const rawSessions = parsed?.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {};
    const cutoff = nowMs - T2_SESSION_TTL_MS;
    const pruned = {};
    for (const [k, s] of Object.entries(rawSessions)) {
      if (s && typeof s === "object" && (s.updatedAt || 0) >= cutoff) pruned[k] = s;
    }
    return { version: "15.1.0", sessions: pruned };
  } catch {
    return { version: "15.1.0", sessions: {} };
  }
}

function saveT2Store(t2StatePath, store) {
  if (!t2StatePath) return;
  const entries = Object.entries(store.sessions || {})
    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
    .slice(0, T2_MAX_SESSIONS);
  writeAtomicSecure(t2StatePath, JSON.stringify({ version: "15.1.0", sessions: Object.fromEntries(entries) }, null, 2) + "\n");
}

function isCwdBasedScope(scopeKey, fallbackCwd) {
  if (!scopeKey) return true;
  if (!fallbackCwd) return false;
  try {
    return canonicalWorkspacePath(String(scopeKey)) === canonicalWorkspacePath(String(fallbackCwd));
  } catch {
    return false;
  }
}

function findSessionInStore(store, scopeKey, { fallbackCwd = null, allowRecentFallback = false, nowMs = Date.now() } = {}) {
  const sessions = store?.sessions || {};
  if (scopeKey) {
    const candidates = path.isAbsolute(String(scopeKey))
      ? new Set([hashScopeKey(scopeKey), hashScopeKey(canonicalWorkspacePath(scopeKey))])
      : [hashScopeKey(scopeKey)];
    for (const sk of candidates) {
      if (sessions[sk]) return { key: sk, session: sessions[sk] };
    }
  }
  const allowCwdFallback = isCwdBasedScope(scopeKey, fallbackCwd);
  if (fallbackCwd && allowCwdFallback) {
    const cwdKeys = new Set([
      hashScopeKey(canonicalWorkspacePath(fallbackCwd)),
      hashScopeKey(path.resolve(fallbackCwd))
    ]);
    const matches = Object.entries(sessions)
      .filter(([, s]) => s && cwdKeys.has(s.cwdKey))
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    if (matches.length > 0) return { key: matches[0][0], session: matches[0][1] };
  }
  if (allowRecentFallback && allowCwdFallback) {
    const cutoff = nowMs - T2_RECENT_FALLBACK_MS;
    const recent = Object.entries(sessions)
      .filter(([, s]) => s && (s.updatedAt || 0) >= cutoff)
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    if (recent.length > 0) return { key: recent[0][0], session: recent[0][1] };
  }
  return { key: null, session: null };
}

export function loadT2Session(t2StatePath, scopeKey, { fallbackCwd = null, allowRecentFallback = false, nowMs = Date.now() } = {}) {
  const store = loadT2Store(t2StatePath, nowMs);
  const { key, session } = findSessionInStore(store, scopeKey, { fallbackCwd, allowRecentFallback, nowMs });
  return { key, session, store };
}

export function getT2Session(t2StatePath, scopeKey, opts = {}) {
  return loadT2Session(t2StatePath, scopeKey, opts).session || null;
}

export function inspectTranscriptForQuestions(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { found: false, count: 0 };
  }
  try {
    const st = fs.statSync(transcriptPath);
    const maxBytes = 32768;
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(transcriptPath, "r");
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);

    const lines = buf.toString("utf8").split(/\r?\n/).filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry;
      try {
        entry = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      const role = entry?.role || entry?.type || entry?.message?.role;
      if (role !== "assistant") continue;
      const content = entry?.message?.content ?? entry?.content ?? entry?.text ?? "";
      let text = "";
      if (typeof content === "string") {
        text = content;
      } else if (Array.isArray(content)) {
        text = content
          .map((part) => (typeof part === "string" ? part : part?.type === "text" ? part.text || "" : ""))
          .join("\n");
      }
      const qCount = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 6 && (/[?؟]\s*$/.test(l) || (/^(?:\d+[.)]|[-*•])\s+/.test(l) && /[?؟]/.test(l)))).length;
      return { found: qCount >= 2 && qCount <= 4, count: qCount };
    }
    return { found: false, count: 0 };
  } catch {
    return { found: false, count: 0 };
  }
}

export function initOrAdvanceT2OnPrompt(
  t2StatePath,
  { scopeKey, cwd = null, prompt = "", transcriptPath = null, auditPath = null, nowMs = Date.now() } = {}
) {
  const { key: existingKey, session: existing, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: false,
    nowMs
  });

  // Fallback transcript check for inline questions (when AskUserQuestion was not used)
  if (existing && existing.status === T2_STATES.SCOUTED && transcriptPath) {
    const tr = inspectTranscriptForQuestions(transcriptPath);
    if (tr.found) {
      existing.questionsAsked = tr.count;
      existing.questionsSource = "transcript";
      existing.status = T2_STATES.AWAITING_ANSWERS;
      existing.updatedAt = nowMs;
      saveT2Store(t2StatePath, store);
      if (auditPath) {
        appendAuditEvent(auditPath, {
          event: "t2_questions_asked",
          count: tr.count,
          source: "transcript",
          sessionId: scopeKey
        });
      }
    }
  }

  const cls = classifyTurnTier(prompt);
  const sk = existingKey || hashScopeKey(scopeKey || (cwd ? canonicalWorkspacePath(cwd) : "") || "default");
  const cwdKey = cwd ? hashScopeKey(canonicalWorkspacePath(cwd)) : null;

  // Case 1: Human full override (`[skip-t2]` / "just build now, skip workflow")
  if (cls.overrideMode === "full-override") {
    const session = existing || {
      scopeKey: sk,
      cwdKey,
      tier: "T2",
      domain: cls.domain,
      promptHash: hashScopeKey(String(prompt || "").trim()),
      createdAt: nowMs,
      rolesSearched: 0,
      roleQueries: [],
      scoutedSkills: [],
      questionsAsked: 0,
      questionsSource: null,
      questionsSkippedByUser: true,
      answersRecorded: false,
      preAnswerLoads: [],
      prunedSkills: [],
      currentPhase: "phase-1",
      phases: {}
    };
    session.status = T2_STATES.OVERRIDDEN;
    session.overrideReason = "user-prompt-override";
    session.overrideBy = "user-prompt";
    session.updatedAt = nowMs;
    store.sessions[sk] = session;
    saveT2Store(t2StatePath, store);
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_user_override",
        reason: "user-prompt-override",
        sessionId: scopeKey
      });
    }
    return { active: true, tier: "T2", action: "overridden", session };
  }

  // Case 2: Human answers after AWAITING_ANSWERS (or skip-questions while SCOUTED)
  if (
    existing &&
    (existing.status === T2_STATES.AWAITING_ANSWERS ||
      (existing.status === T2_STATES.SCOUTED && cls.overrideMode === "skip-questions")) &&
    String(prompt || "").trim().length > 0 &&
    (cls.tier !== "T2" || cls.overrideMode === "skip-questions")
  ) {
    existing.answersRecorded = true;
    existing.answeredAt = nowMs;
    existing.answerDigest = hashScopeKey(redactSecretsAndPII(String(prompt)).slice(0, 200));
    if (cls.overrideMode === "skip-questions") existing.questionsSkippedByUser = true;
    existing.status = T2_STATES.ANSWERED;
    existing.updatedAt = nowMs;
    saveT2Store(t2StatePath, store);
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_answers_recorded",
        skippedQuestions: Boolean(existing.questionsSkippedByUser),
        sessionId: scopeKey
      });
    }
    return { active: true, tier: "T2", action: "answered", session: existing };
  }

  // Case 3: Human skips questions while CLASSIFIED (still requires role search + loadout)
  if (existing && existing.status === T2_STATES.CLASSIFIED && cls.overrideMode === "skip-questions") {
    existing.questionsSkippedByUser = true;
    existing.answersRecorded = true;
    existing.answeredAt = nowMs;
    existing.updatedAt = nowMs;
    saveT2Store(t2StatePath, store);
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_questions_skipped",
        sessionId: scopeKey
      });
    }
    return { active: true, tier: "T2", action: "questions-skipped", session: existing };
  }

  // Case 4: New T2 prompt starts a fresh gated state machine
  if (cls.tier === "T2") {
    const session = {
      scopeKey: sk,
      cwdKey,
      tier: "T2",
      status: T2_STATES.CLASSIFIED,
      domain: cls.domain,
      promptHash: hashScopeKey(String(prompt || "").trim()),
      createdAt: nowMs,
      updatedAt: nowMs,
      rolesSearched: 0,
      roleQueries: [],
      scoutedSkills: [],
      questionsAsked: 0,
      questionsSource: null,
      questionsSkippedByUser: cls.overrideMode === "skip-questions",
      answersRecorded: cls.overrideMode === "skip-questions",
      preAnswerLoads: [],
      prunedSkills: [],
      currentPhase: "phase-1",
      phases: {}
    };
    store.sessions[sk] = session;
    saveT2Store(t2StatePath, store);
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_classified",
        domain: cls.domain,
        sessionId: scopeKey
      });
    }
    return { active: true, tier: "T2", action: "classified", session };
  }

  // Case 5: T0 / T1 never create a blocking T2 state
  const locked =
    existing &&
    [
      T2_STATES.CLASSIFIED,
      T2_STATES.SCOUTED,
      T2_STATES.AWAITING_ANSWERS,
      T2_STATES.ANSWERED,
      T2_STATES.PHASE_LOAD_PENDING
    ].includes(existing.status);
  return {
    active: Boolean(locked),
    tier: cls.tier,
    action: locked ? "existing-locked" : "pass",
    session: existing || null
  };
}

export function recordT2RoleSearch(
  t2StatePath,
  { scopeKey = null, cwd = null, roleQueries = [], matchedSkillIds = [], auditPath = null, nowMs = Date.now() } = {}
) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) return { updated: false };
  const { session, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!session || session.tier !== "T2") return { updated: false };

  const querySet = new Set((session.roleQueries || []).map((q) => q.toLowerCase()));
  for (const rq of roleQueries || []) {
    const clean = redactSecretsAndPII(String(rq || "")).trim().slice(0, 120);
    if (!clean || querySet.has(clean.toLowerCase())) continue;
    querySet.add(clean.toLowerCase());
    session.roleQueries.push(clean);
    if (session.roleQueries.length >= 12) break;
  }
  session.rolesSearched = session.roleQueries.length;

  const skillSet = new Set(session.scoutedSkills || []);
  for (const sid of matchedSkillIds || []) {
    const clean = String(sid || "").trim();
    if (clean && !skillSet.has(clean) && skillSet.size < 30) {
      skillSet.add(clean);
      session.scoutedSkills.push(clean);
    }
  }

  let transitioned = false;
  if (session.status === T2_STATES.CLASSIFIED && session.rolesSearched >= 2) {
    session.status =
      session.questionsSkippedByUser && session.answersRecorded
        ? T2_STATES.ANSWERED
        : T2_STATES.SCOUTED;
    transitioned = true;
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_scouted",
        rolesSearched: session.rolesSearched,
        scoutedCount: session.scoutedSkills.length,
        status: session.status,
        sessionId: scopeKey
      });
    }
  }
  session.updatedAt = nowMs;
  saveT2Store(t2StatePath, store);
  return { updated: true, transitioned, session };
}

export function recordT2QuestionsAsked(
  t2StatePath,
  { scopeKey = null, cwd = null, count = 0, source = "AskUserQuestion", auditPath = null, nowMs = Date.now() } = {}
) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) return { updated: false };
  const { session, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!session || session.tier !== "T2") return { updated: false };

  const qCount = Number(count) || 0;
  if (qCount < 2 || qCount > 4) {
    return { updated: false, invalidCount: qCount, session };
  }
  if (session.status === T2_STATES.SCOUTED || session.status === T2_STATES.AWAITING_ANSWERS) {
    session.questionsAsked = qCount;
    session.questionsSource = String(source || "AskUserQuestion");
    session.status = T2_STATES.AWAITING_ANSWERS;
    session.updatedAt = nowMs;
    saveT2Store(t2StatePath, store);
    if (auditPath) {
      appendAuditEvent(auditPath, {
        event: "t2_questions_asked",
        count: qCount,
        source: session.questionsSource,
        sessionId: scopeKey
      });
    }
    return { updated: true, session };
  }
  return { updated: false, wrongState: session.status, session };
}

export function recordT2PruneAndLoad(
  t2StatePath,
  {
    scopeKey = null,
    cwd = null,
    loadedSkillIds = [],
    prunedSkillIds = null,
    phase = null,
    allowEmptyLoad = false,
    auditPath = null,
    nowMs = Date.now()
  } = {}
) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) return { updated: false };
  const { session, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!session || session.tier !== "T2") return { updated: false };

  const loaded = [...new Set((loadedSkillIds || []).map((s) => String(s || "").trim()).filter(Boolean))];
  if (
    session.status === T2_STATES.CLASSIFIED ||
    session.status === T2_STATES.SCOUTED ||
    session.status === T2_STATES.AWAITING_ANSWERS
  ) {
    session.preAnswerLoads = [...new Set([...(session.preAnswerLoads || []), ...loaded])].slice(-24);
    session.updatedAt = nowMs;
    saveT2Store(t2StatePath, store);
    return { updated: false, prematureLoad: true, session };
  }

  if (loaded.length === 0 && !allowEmptyLoad) {
    return { updated: false, reason: "no-skills-loaded", session };
  }

  const pruned = Array.isArray(prunedSkillIds)
    ? [...new Set(prunedSkillIds.map((s) => String(s || "").trim()).filter(Boolean))]
    : (session.scoutedSkills || []).filter((id) => !loaded.includes(id));

  const targetPhase = String(phase || session.currentPhase || "phase-1").trim() || "phase-1";
  session.currentPhase = targetPhase;
  session.prunedSkills = [...new Set([...(session.prunedSkills || []), ...pruned])].slice(-40);
  if (!session.phases || typeof session.phases !== "object") session.phases = {};
  const prevPhase = session.phases[targetPhase] || { loadedSkills: [], prunedSkills: [] };
  const mergedLoaded = [...new Set([...(prevPhase.loadedSkills || []), ...loaded])];
  const mergedPruned = [...new Set([...(prevPhase.prunedSkills || []), ...pruned])];
  session.phases[targetPhase] = {
    loadedSkills: mergedLoaded,
    prunedSkills: mergedPruned,
    allowEmptyLoad: Boolean(allowEmptyLoad || prevPhase.allowEmptyLoad),
    loadedAt: nowMs
  };
  if (session.status !== T2_STATES.OVERRIDDEN) {
    session.status = T2_STATES.BUILDING;
  }
  session.updatedAt = nowMs;
  saveT2Store(t2StatePath, store);
  if (auditPath) {
    appendAuditEvent(auditPath, {
      event: "t2_phase_loaded",
      phase: targetPhase,
      loadedSkills: mergedLoaded,
      prunedCount: mergedPruned.length,
      allowEmptyLoad: Boolean(allowEmptyLoad),
      sessionId: scopeKey
    });
  }
  return { updated: true, session };
}

export function startT2Phase(
  t2StatePath,
  { scopeKey = null, cwd = null, phase = "", auditPath = null, nowMs = Date.now() } = {}
) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) return { updated: false };
  const cleanPhase = String(phase || "").trim();
  if (!cleanPhase) return { updated: false, reason: "empty-phase" };
  const { session, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!session || session.tier !== "T2") return { updated: false };
  if (session.status === T2_STATES.OVERRIDDEN) return { updated: false, reason: "overridden", session };

  session.currentPhase = cleanPhase;
  const phaseRec = session.phases?.[cleanPhase];
  const phaseReady = Boolean(phaseRec && ((phaseRec.loadedSkills?.length || 0) > 0 || phaseRec.allowEmptyLoad));
  if (phaseReady) {
    session.status = T2_STATES.BUILDING;
  } else if (session.status === T2_STATES.BUILDING || session.status === T2_STATES.ANSWERED || session.status === T2_STATES.PHASE_LOAD_PENDING) {
    session.status = T2_STATES.PHASE_LOAD_PENDING;
  }
  session.updatedAt = nowMs;
  saveT2Store(t2StatePath, store);
  if (auditPath) {
    appendAuditEvent(auditPath, {
      event: "t2_phase_started",
      phase: cleanPhase,
      status: session.status,
      sessionId: scopeKey
    });
  }
  return { updated: true, session };
}

export function overrideT2Session(
  t2StatePath,
  { scopeKey = null, cwd = null, reason = "manual-cli-override", by = "cli", auditPath = null, nowMs = Date.now() } = {}
) {
  const { key, session, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!session) return { updated: false, reason: "no-active-session" };
  session.status = T2_STATES.OVERRIDDEN;
  session.overrideReason = redactSecretsAndPII(String(reason || "manual-cli-override")).slice(0, 200);
  session.overrideBy = String(by || "cli");
  session.updatedAt = nowMs;
  store.sessions[key] = session;
  saveT2Store(t2StatePath, store);
  if (auditPath) {
    appendAuditEvent(auditPath, {
      event: "t2_user_override",
      reason: session.overrideReason,
      by: session.overrideBy,
      sessionId: scopeKey
    });
  }
  return { updated: true, session };
}

export function resetT2Session(t2StatePath, { scopeKey = null, cwd = null, nowMs = Date.now() } = {}) {
  if (!t2StatePath || !fs.existsSync(t2StatePath)) return { removed: false };
  const { key, store } = loadT2Session(t2StatePath, scopeKey, {
    fallbackCwd: cwd,
    allowRecentFallback: true,
    nowMs
  });
  if (!key) return { removed: false };
  delete store.sessions[key];
  saveT2Store(t2StatePath, store);
  return { removed: true };
}

export function isFileWritingBashCommand(cmd) {
  const raw = String(cmd || "").trim();
  if (!raw) return false;
  if (SAFE_SF_CLI_RE.test(raw)) return false;
  return FILE_WRITING_BASH_PATTERNS.some((re) => re.test(raw));
}

function nextActionForT2State(session) {
  switch (session.status) {
    case T2_STATES.CLASSIFIED:
      return `Run multi-role capability search first (>=2 role queries; currently ${session.rolesSearched || 0}/2) via search_capabilities({ queries: [...], mode: "scout" }) or 'search-first search --role "..." --role "..."'.`;
    case T2_STATES.SCOUTED:
      return `Ask 2-4 clarifying scoping questions via AskUserQuestion (or inline numbered options) before writing files (currently ${session.questionsAsked || 0} asked).`;
    case T2_STATES.AWAITING_ANSWERS:
      return `Wait for the human user's answers to the ${session.questionsAsked || 2} scoping questions before writing files.`;
    case T2_STATES.ANSWERED:
      return `Prune unused scouted picks and load 1-3 skills for "${session.currentPhase || "phase-1"}" via get_skill_instructions({ skill_ids, pruned_ids, phase, section: "auto" }) (or 'search-first read <id> --section auto', or 'search-first t2 load-none --phase ${session.currentPhase || "phase-1"}').`;
    case T2_STATES.PHASE_LOAD_PENDING:
      return `Load phase skill(s) for "${session.currentPhase || "next-phase"}" via get_skill_instructions({ skill_ids, phase: "${session.currentPhase || "next-phase"}", section: "auto" }) (or 'search-first t2 load-none --phase ${session.currentPhase || "next-phase"}').`;
    default:
      return "Complete Tier 2 workflow before writing files.";
  }
}

export function evaluateT2PreToolGate(toolName, toolInput = {}, session = null) {
  if (!session || session.tier !== "T2") return { blocked: false };
  const isLocked =
    session.status !== T2_STATES.BUILDING && session.status !== T2_STATES.OVERRIDDEN;
  if (!isLocked) return { blocked: false };

  const normTool = String(toolName || "").trim().toLowerCase();
  const cmd = String(toolInput?.command || toolInput?.CommandLine || toolInput?.cmd || "");

  // Forbid agent self-override via Bash
  if (normTool === "bash" && SELF_OVERRIDE_RE.test(cmd)) {
    return {
      blocked: true,
      state: session.status,
      code: "self-override-forbidden",
      reason:
        "[SF-T2 GATE BLOCK] Agent cannot invoke 'search-first t2 override/reset' via Bash. Only the human user may override from their terminal or by replying '[skip-t2]' / 'skip questions'."
    };
  }

  let isWriteLike = false;
  if (WRITE_TOOL_NAMES.has(normTool) || MCP_WRITE_TOOL_RE.test(String(toolName || ""))) {
    isWriteLike = true;
  } else if (normTool === "task") {
    const subType = String(toolInput?.subagent_type || toolInput?.type || "");
    if (!READ_ONLY_SUBAGENT_RE.test(subType)) isWriteLike = true;
  } else if (normTool === "bash") {
    isWriteLike = isFileWritingBashCommand(cmd);
  }

  if (!isWriteLike) return { blocked: false };

  return {
    blocked: true,
    state: session.status,
    code: `t2-state-${String(session.status).toLowerCase()}`,
    reason: `[SF-T2 GATE BLOCK | state=${session.status}] ${nextActionForT2State(session)} (Human override: reply '[skip-t2]' or run 'search-first t2 override' in your terminal.)`
  };
}
