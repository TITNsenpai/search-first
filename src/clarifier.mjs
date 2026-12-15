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

import { normalizeText, tokenize } from "./normalize.mjs";

const BROAD_CREATION_RE =
  /^(?:(?:عايز|محتاج|ممكن|يا\s*ريت|لو\s*سمحت|ابدا|يلا|i\s+(?:want|need|would\s+like)\s+to|help\s+me(?:\s+to)?|please|can\s+you|could\s+you)\s+)?(?:مثلا\s+)?(?:ابني|اعمل|اعملي|صمم|صمملي|انشئ|برمج|طور|جهز|build|create|make|design|develop|start|scaffold)(?=$|\s|[^\p{L}\p{N}_])/iu;

const FRAMEWORK_DOT_JS_RE =
  /\b(?:next|node|vue|nuxt|three|react|astro|svelte|solid|chart|d3|p5|anime|babylon|pixi|express|nest)\.js\b/giu;

const CONCRETE_ANCHOR_RE =
  /(\.[a-z0-9]{2,5}\b|https?:\/\/|[\/\\][\w.-]+|`[^`]+`|line\s+\d+|سطر\s+\d+|error|exception|stacktrace|bug|crash|fix|debug|audit|review|pr\b|diff\b|merge|split|redact|convert)/iu;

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

  const blueprint =
    DOMAIN_BLUEPRINTS.find((b) => b.matchRe.test(norm)) || DOMAIN_BLUEPRINTS[DOMAIN_BLUEPRINTS.length - 1];

  if (!isBroadAndShort) {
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
