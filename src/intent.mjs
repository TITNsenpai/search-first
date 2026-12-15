/**
 * Stage 1 — Pragmatic Intent, Negation Windowing & Discourse Gate (v13.2.0).
 *
 * Classifies prompt intent before lexical/BM25/semantic matching so:
 *  - Negated symptoms ("مفيش مشكله", "no problem", "without errors") are suppressed
 *    without blocking purpose clauses ("عشان مفيش ثغرات امنية") or safety guardrails.
 *  - Conversational meta-critique & open-ended advisory turns set `disableFuzzyTypo = true`
 *    and raise `evidenceMultiplier = 1.65`, while genuine artifact+symptom/need reports
 *    ("انا شايف ان الموقع تقيل وبيهنج", "نيون انا شايف المهاره محتاجه تطيور اكثر") stay "actionable".
 *
 * Zero external dependencies.
 */

import { isSimpleTurn, normalizeText, stemArabicToken } from "./normalize.mjs";

const ARABIC_CHAR_RE = /[\u0600-\u06ff]/;

const SINGLE_NEGATORS = new Set([
  "مفيش", "مافيش", "مش", "بدون", "بلاش", "لا",
  "msh", "mesh", "mafesh", "mafish", "mafeesh", "mfeesh", "bdon", "bedon", "bdoon",
  "no", "not", "without", "never", "zero", "cannot", "avoid", "avoiding", "avoided",
  "dont", "don't", "doesnt", "doesn't", "didnt", "didn't",
  "isnt", "isn't", "arent", "aren't", "wasnt", "wasn't", "werent", "weren't",
  "cant", "can't", "couldnt", "couldn't", "wont", "won't", "neither", "nor"
]);

const ABILITY_OPERATION_VERBS = new Set([
  "reproduce", "replicate", "load", "render", "connect", "start", "open", "save",
  "run", "work", "compile", "find", "explain"
]);

const INABILITY_SINGLE_NEGATORS = new Set([
  "cannot", "can't", "cant", "couldn't", "couldnt", "won't", "wont",
  "doesn't", "doesnt", "didn't", "didnt"
]);

const INABILITY_MODAL_PREFIXES = new Set(["could", "will", "does", "did"]);

const AGENT_CONTEXT_RE =
  /(?:^|\s)(?:ال)?(?:ايجنت|اجنت)(?=$|\s|[؟?!.،,])|\b(?:agent|agents|context|system\s+prompt)\b/iu;
const TOKEN_BUDGET_RE =
  /(?:^|\s)(?:ال)?(?:توكنز|توكن)(?=$|\s|[؟?!.،,])|\b(?:token|tokens|budget|context\s+window)\b/iu;
const OPT_REDUCTION_RE =
  /(?:^|\s)(?:اقل|تقليل|توفير|نقلل|تقلل|يقلل|تقليص|ضغط|تخفيض)(?=$|\s|[؟?!.،,])|\b(?:less|fewer|reduce|reducing|save|saving|optimize|optimizing|lower|minimize|compress|trim|cut|budget)\b/iu;

const PURPOSE_PREFIX_WORDS = new Set([
  "عشان", "علشان", "حتي", "كي", "لكي", "لضمان", "نمنع", "تمنع", "يمنع", "تاكد", "اتاكد",
  "ensure", "verify", "prevent", "avoid", "check", "confirm", "so"
]);

const SKIP_WINDOW_FILLERS = new Set([
  "a", "an", "the", "any", "at", "all",
  "about", "of", "on", "with", "to", "for", "in", "into", "from", "by", "around", "regarding",
  "want", "wants", "need", "needs", "worry", "care", "mind",
  "seem", "seems", "seemed", "appear", "appears", "be", "exist", "exists",
  "اي", "حاجه", "حاجة", "خالص", "ابدا",
  "في", "من", "علي", "عن", "ب", "ل", "الي", "مع",
  "عايز", "عايزه", "عاوز", "عاوزه", "محتاج", "محتاجه", "ده", "دي", "دا"
]);

const NEGATION_CONTINUATORS = new Set(["or", "nor", "ولا", "او"]);

const CLAUSE_STOP_WORDS = new Set([
  "و", "بس", "لكن", "ولكن", "عشان", "علشان", "لما", "لو",
  "and", "but", "so", "because", "then", "while", "when", "if",
  "w", "we", "bs", "bas", "3shan", "3ashan"
]);

const DETERMINER_PREFIXES = new Set([
  "a", "an", "the", "this", "that", "these", "those", "my", "our", "your", "their", "its", "some", "no", "zero"
]);

// Safety guardrail action/secret words must NEVER be suppressed by negation windowing
const GUARDRAIL_PROTECTED_TERMS = new Set([
  "publish", "deploy", "release", "delete", "remove", "uninstall", "wipe",
  "reset", "drop", "truncate", "hardcode", "secret", "secrets", "password", "token", "env",
  "انشر", "نشر", "ارفع", "احذف", "امسح", "فرمت"
]);

const CONTEXT_3D_RE =
  /\b(3d|threejs|three\.js|blender|webgl|shader|glsl|gltf|glb|polygon|vertex|vertices|geometry|navmesh|wireframe|sculpt)\b/i;

const TECH_FILE_EXT_RE =
  /(?:^|[\s(`"'])[\w./\\-]+\.(?:mjs|js|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|cs|cpp|c|h|css|scss|html|json|yaml|yml|toml|md|sql|sh|ps1|pdf|docx|xlsx|pptx|svg|png|pdb|apk|asar|exe|dll|rules)\b/i;

const TECH_PATTERN_RE =
  /(https?:\/\/|\/api\/\w+|localhost:\d+|`[^`]+`|sk-[a-z0-9]{10,}|ghp_[a-z0-9]{12,}|aiza[0-9a-z_-]{16,}|--[a-z][a-z0-9-]+|\b(?:TypeError|ReferenceError|SyntaxError|Exception|ERR_[A-Z0-9_]+|line\s+\d+)\b|سطر\s+\d+)/i;

const CONCRETE_TECH_NOUNS = new Set([
  // English stacks, artifacts, formats, symptoms
  "api", "sdk", "cli", "mcp", "sql", "html", "css", "scss", "svg", "pdf", "docx", "xlsx", "pptx", "csv",
  "json", "yaml", "dom", "auth", "oauth", "jwt", "rbac", "xss", "csrf", "owasp", "seo", "sitemap", "schema",
  "database", "db", "server", "backend", "frontend", "ui", "ux", "landing", "dashboard", "app", "apps",
  "website", "websites", "web", "site", "page", "pages", "code", "function", "component", "endpoint", "query",
  "queries", "branch", "pr", "diff", "commit", "repo", "test", "tests", "tdd", "unit", "e2e", "bug", "bugs",
  "crash", "crashes", "crashing", "error", "errors", "exception", "stacktrace", "traceback", "freeze", "freezes",
  "hang", "hangs", "lag", "laggy", "slow", "latency", "bundle", "performance", "profiling", "logo", "brand",
  "wordmark", "monogram", "favicon", "video", "reel", "reels", "animation", "shader", "shaders", "3d", "webgl",
  "game", "physics", "terrain", "protein", "pdb", "variant", "molecule", "chembl", "pubmed", "arxiv", "uniprot",
  "clinvar", "gnomad", "alphafold", "invoice", "invoices", "checkout", "stripe", "paywall", "subscription",
  "firebase", "firestore", "supabase", "react", "nextjs", "vue", "svelte", "tailwind", "node", "python",
  "docker", "kubernetes", "helm", "playwright", "vitest", "remotion", "godot", "threejs", "blender", "figma",
  "canva", "gmail", "gslides", "gsheets", "gdocs", "docusign", "flutter", "android", "ios", "swift", "swiftui",
  "apk", "asar", "binary", "decompile", "vulnerability", "vulnerabilities", "injection", "unslop", "slop",
  "plugin", "plugins", "router", "wifi", "ping", "eslint", "typescript", "javascript", "postgres", "mongodb",
  // Arabic artifacts, formats, domain nouns & concrete symptoms
  "موقع", "مواقع", "تطبيق", "تطبيقات", "برنامج", "كود", "صفحه", "صفحات", "واجهه", "واجهات", "تصميم", "تصاميم",
  "لوجو", "شعار", "شعارات", "هويه", "فيديو", "فيديوهات", "ريل", "ريلز", "لعبه", "العاب", "مستند", "ملف", "ملفات",
  "عقد", "جدول", "جداول", "اكسل", "وورد", "بوربوينت", "شرائح", "داتابيز", "سيرفر", "سيرفرات", "راوتر", "بنج",
  "سيو", "ثغره", "ثغرات", "امان", "اختراق", "تشفير", "بروتين", "بروتينات", "مركب", "مركبات", "جين", "جينات",
  "ايميل", "جيميل", "تقويم", "هندسه", "تفكيك", "اختبار", "اختبارات", "تست", "اداء", "داشبورد", "لاندنج",
  "انيميشن", "موشن", "شيدر", "بلندر", "جودوت", "فايرستور", "فايربيس", "فايربيز", "فلاتر", "اندرويد", "ايفون",
  "دوكر", "كانفا", "فيجما", "بايثون", "برنش", "كوميت", "ميرج", "تعارض", "ايرور", "باج", "كراش", "هنج",
  "بيهنج", "بيعلق", "بيقفل", "يقفل", "تقيل", "بطيء", "بايظ", "ضارب", "مكسور", "وحش", "ملخبط", "زحمه",
  "فاتوره", "فواتير", "اشتراك", "اشتراكات", "مصادقه", "صلاحيات", "تسجيل", "استضافه", "مونتاج", "بوستر",
  // Franco concrete tech/symptom tokens
  "mawke3", "mawq3", "mawka3", "saf7a", "safha", "tasmim", "tasmem", "sh3ar", "she3ar", "le3ba", "lo3ba",
  "thaghra", "aman", "batee2", "baty2", "te2il", "te2eel", "byhaneg", "ez3ag", "ekhtebar", "morage3a",
  "dakhool", "tasgeel"
]);

const ARTIFACT_OR_SKILL_RE =
  /(?:^|\s)(?:ال)?(?:مهاره|مهارات|سكيل|سكيلز|موقع|تطبيق|برنامج|كود|صفحه|واجهه|تصميم|سيرفر|داتابيز|نظام|اداه)(?=$|\s|[؟?!.،,])|\b(?:skill(?:\.md|s)?|app|site|website|page|code|server|database|ui|frontend|backend|tool|system)\b/iu;

const SYMPTOM_PREDICATE_RE =
  /(?:^|\s)(?:تقيل|بطيء|بيهنج|بيعلق|بيقفل|يقفل|هنج|بايظ|ضارب|مكسور|وحش|ملخبط|زحمه|مليان(?:ه)?\s+مشاكل|ناقص(?:ه)?\s+امور|ثغره|ثغرات|كراش|ايرور)(?=$|\s|[؟?!.،,])|\b(?:slow|laggy|lag|freeze|freezes|hang|hangs|crash|crashes|crashing|broken|bug|bugs|error|errors|exception|stacktrace|traceback|flaky|batee2|baty2|te2il|te2eel|byhaneg|ez3ag)\b/iu;

const ARTIFACT_NEED_RE =
  /(?:ال)?(?:مهاره|موقع|تطبيق|صفحه|واجهه|كود|برنامج|skill|app|site|website|page|code)\s+(?:لسه\s+)?(?:محتاج|محتاجه|عايز|عايزه|needs?)\s+(?:شغل|تطوير|تطيور|تحسين|تصليح|تظبيط|تعديل|مراجعه|فحص|work|fixing|tuning|refactoring|cleanup|optimization|tests?)|لسه\s+(?:ال)?(?:مهاره|موقع|تطبيق)\s+محتاج(?:ه)?/iu;

const IMPERATIVE_VERBS = new Set([
  // English imperatives
  "build", "create", "make", "design", "redesign", "edit", "fix", "debug", "diagnose", "investigate",
  "review", "audit", "inspect", "scan", "check", "convert", "extract", "parse", "analyze", "decompile",
  "reverse", "deploy", "publish", "optimize", "test", "generate", "translate", "summarize", "search", "find",
  "refactor", "render", "cut", "trim", "merge", "split", "scrape", "install", "resize", "improve", "upgrade",
  "develop", "enhance", "update", "modify", "polish", "verify", "harden", "migrate", "animate", "setup",
  "configure", "integrate", "implement", "write", "fill", "redact", "solve", "resolve", "remove", "delete",
  "clean", "unslop",
  // Arabic imperatives
  "ابني", "انشئ", "اعمل", "اعملي", "صمم", "صمملي", "عدل", "عدلي", "صلح", "صلحلي", "حل", "حلل",
  "راجع", "افحص", "فحص", "حول", "استخرج", "لخص", "اختبر", "انشر", "ارفع", "احذف", "امسح", "فرمت",
  "فكك", "حسن", "حسنلي", "طور", "طورلي", "ظبط", "ظبطلي", "نظف", "اكتب", "جهز", "جهزلي", "شغل",
  "ركب", "امن", "سد", "اعرض", "ادمج", "قسم", "اسرع", "سرع", "اقفل", "امنع",
  // Franco imperatives
  "ebny", "a3mel", "e3mel", "sammem", "samem", "sala7", "salla7", "7el", "7asen", "7asenlo",
  "zabat", "zabatlo", "raga3", "ef7as", "fakkek"
]);

const EPISTEMIC_OPINION_RE =
  /(?:^|\s)(?:ايه?\s+رايك(?:م|نا)?|رايك(?:م|نا)?(?:\s+ايه?|\s+في)?|تفتكر(?:وا)?|انا\s+شايف(?:\s+ان)?|شايف\s+ان|حاسس\s+ان|بصراحه|يعني\s+ايه?)(?=$|\s|[؟?!.،,])|\b(?:ra2y(?:ak|ko|ek|kom)|tefteker|what\s+do\s+you\s+think|your\s+(?:opinion|thoughts)|do\s+you\s+think|in\s+your\s+opinion|i\s+think\s+(?:that|the\s+way)|i\s+feel\s+like)\b/iu;

const REASSURANCE_OPENER_RE =
  /^\s*(?:(?:تمام|طيب|ماشي|اوكي|خلاص)\s+)?(?:(?:مفيش|مافيش)\s+(?:اي\s+)?(?:مشكله|مشاكل)|عادي|معلش)(?=$|\s|[؟?!.،,])|^\s*(?:(?:there\s+(?:are|is)\s+)?(?:no|zero)\s+(?:problem|problems|error|errors|bug|bugs|issue|issues)|no\s+worries|all\s+good|never\s+mind|it(?:'s|\s+is)\s+fine)\b/iu;

const ADVISORY_EXPLORE_RE =
  /(?:شوف\s+لو\s+في|شوفلي\s+لو\s+في|هل\s+(?:في\s+اي|محتاج(?:ه)?)|لو\s+في\s+اي|عندك\s+(?:اي\s+)?(?:افكار|اقتراحات|نصايح|اضافات|تعديلات))(?=$|\s|[؟?!.،,])|\b(?:see\s+if\s+there\s+(?:are|is)|let\s+me\s+know\s+if\s+(?:there\s+are|you\s+see)|any\s+(?:ideas|suggestions|thoughts|improvements|additions)|is\s+there\s+anything\s+(?:else|missing|to\s+improve)|does\s+it\s+need\s+more|can\s+we\s+(?:discuss|talk\s+about|brainstorm)|let(?:'s|\s+us)\s+discuss|discuss\s+(?:the|how|whether)|(?:in|during|for)\s+this\s+discussion|this\s+discussion|just\s+(?:a\s+)?discussion)\b/iu;

const NON_TECH_FINANCIAL_RE =
  /(?:اكسب|نكسب|يكسب|اعمل)\s+(?:منها\s+|منه\s+|منهم\s+)?فلوس|\b(?:make|earn)\s+(?:some\s+)?money\b/iu;

const PAYMENT_OR_DATA_ANCHOR_RE =
  /\b(stripe|checkout|invoice|invoices|paywall|subscription|billing|payment|xlsx|excel|csv|sql|database|app|website|saas|api)\b|(?:فاتوره|اشتراك|دفع\s+الكتروني|سترايب|اكسل|تطبيق|موقع|داتابيز)/iu;

const CONVERSATIONAL_DISCOURSE_WORDS = [
  "تصليح", "تصليحات", "تطوير", "تطويرات", "تحسين", "تحسينات",
  "اضافه", "اضافات", "شغل", "حاجه", "حاجة", "امور",
  "نقطه", "جزئيه", "كلمات", "مراحل", "فلوس", "اكسب", "كسب", "راي", "رايك",
  "رايكم", "تفتكر", "شايف", "خلص", "سيئه", "سيئ", "تخلي", "افضل",
  "توكنز", "توكن", "محتاجه", "محتاج",
  "improve", "improvement", "improvements", "upgrade", "upgrades",
  "addition", "additions", "better", "ideas", "suggestions", "opinion", "think", "money"
];

function addSuppressedVariants(tok, suppressedTerms, spanTokens) {
  if (!tok || GUARDRAIL_PROTECTED_TERMS.has(tok)) return;
  suppressedTerms.add(tok);
  spanTokens.push(tok);
  if (tok.includes("-")) {
    for (const part of tok.split("-")) {
      if (part.length >= 2 && !GUARDRAIL_PROTECTED_TERMS.has(part)) {
        suppressedTerms.add(part);
        spanTokens.push(part);
      }
    }
  }
  if (ARABIC_CHAR_RE.test(tok)) {
    for (const st of stemArabicToken(tok)) {
      if (st && !GUARDRAIL_PROTECTED_TERMS.has(st)) {
        suppressedTerms.add(st);
      }
    }
  } else if (tok.length >= 4 && tok.endsWith("s") && !tok.endsWith("ss")) {
    const sing = tok.slice(0, -1);
    if (!GUARDRAIL_PROTECTED_TERMS.has(sing)) {
      suppressedTerms.add(sing);
    }
  }
}

function isClauseBreakToken(word) {
  if (!word) return false;
  if (CLAUSE_STOP_WORDS.has(word)) return true;
  // Arabic word prefixed with conjunction "و" of length >= 4 (e.g. "وشوف", "ومش", "ولكن")
  if (ARABIC_CHAR_RE.test(word) && word.startsWith("و") && word.length >= 4 && !SINGLE_NEGATORS.has(word)) {
    return true;
  }
  return false;
}

function extractIndexedTokens(norm) {
  const out = [];
  const re = /[\p{L}\p{N}_'-]+/gu;
  let m;
  while ((m = re.exec(norm)) !== null) {
    out.push({ word: m[0], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function detectNegatedSpans(norm, indexedTokens, has3dCtx, hasAuditImperative) {
  const negatedSpans = [];
  const suppressedTerms = new Set();
  let hasNegatedAbility = false;

  for (let i = 0; i < indexedTokens.length; i++) {
    const cur = indexedTokens[i];
    const w = cur.word;

    if (w === "unable") {
      const next1 = indexedTokens[i + 1]?.word;
      const next2 = indexedTokens[i + 2]?.word;
      if (ABILITY_OPERATION_VERBS.has(next1) || (next1 === "to" && ABILITY_OPERATION_VERBS.has(next2))) {
        hasNegatedAbility = true;
      }
      continue;
    }

    let negEndIdx = i;
    let isNegator = false;

    if (w === "من" && indexedTokens[i + 1]?.word === "غير") {
      isNegator = true;
      negEndIdx = i + 1;
    } else if (w === "free" && indexedTokens[i + 1]?.word === "of") {
      isNegator = true;
      negEndIdx = i + 1;
    } else if (SINGLE_NEGATORS.has(w)) {
      if (w === "mesh" && has3dCtx) continue;
      isNegator = true;
    }

    if (!isNegator) continue;

    // Purpose/verification guard: e.g. "افحص الكود ده عشان مفيش ثغرات امنية"
    const prev1 = indexedTokens[i - 1]?.word;
    const prev2 = indexedTokens[i - 2]?.word;
    if (hasAuditImperative && (PURPOSE_PREFIX_WORDS.has(prev1) || PURPOSE_PREFIX_WORDS.has(prev2))) {
      continue;
    }

    // Negated ability/reproduction/operation verb guard: e.g. "cannot reproduce", "doesn't load", "won't render"
    const isInabilityNegator =
      INABILITY_SINGLE_NEGATORS.has(w) || (w === "not" && INABILITY_MODAL_PREFIXES.has(prev1));
    const immediateNext = indexedTokens[negEndIdx + 1]?.word;
    if (isInabilityNegator && ABILITY_OPERATION_VERBS.has(immediateNext)) {
      hasNegatedAbility = true;
      i = negEndIdx;
      continue;
    }

    const spanTokens = [];
    let spanEnd = indexedTokens[negEndIdx].end;
    let suppressedInBranch = 0;
    let continuations = 0;
    let lastCheckedIdx = negEndIdx;

    for (let j = negEndIdx + 1; j < indexedTokens.length && j <= negEndIdx + 12; j++) {
      const nextTok = indexedTokens[j];
      const between = norm.slice(indexedTokens[j - 1].end, nextTok.start);
      if (/[,.;:?!؟،\n]/.test(between)) break;

      if (NEGATION_CONTINUATORS.has(nextTok.word)) {
        if (suppressedInBranch === 0 || continuations >= 3) break;
        continuations++;
        suppressedInBranch = 0;
        spanEnd = nextTok.end;
        lastCheckedIdx = j;
        continue;
      }

      if (isClauseBreakToken(nextTok.word)) break;
      if (SINGLE_NEGATORS.has(nextTok.word)) {
        lastCheckedIdx = j;
        continue;
      }
      if (SKIP_WINDOW_FILLERS.has(nextTok.word)) {
        spanEnd = nextTok.end;
        lastCheckedIdx = j;
        continue;
      }
      if (GUARDRAIL_PROTECTED_TERMS.has(nextTok.word)) break;
      if (suppressedInBranch >= 2) break;

      addSuppressedVariants(nextTok.word, suppressedTerms, spanTokens);
      spanEnd = nextTok.end;
      lastCheckedIdx = j;
      suppressedInBranch++;
    }

    if (spanTokens.length > 0) {
      negatedSpans.push({
        start: cur.start,
        end: spanEnd,
        suppressedTokens: spanTokens
      });
    }
    i = Math.max(negEndIdx, lastCheckedIdx);
  }

  return { negatedSpans, suppressedTerms, hasNegatedAbility };
}

export function assessPromptIntent(rawPrompt) {
  const norm = normalizeText(rawPrompt);
  if (!norm || isSimpleTurn(norm)) {
    return {
      mode: "simple",
      negatedSpans: [],
      hasConcreteTechAnchor: false,
      hasImperativeTask: false,
      disableFuzzyTypo: true,
      evidenceMultiplier: 1.0,
      suppressedTerms: new Set()
    };
  }

  const rawStr = String(rawPrompt || "");
  const indexedTokens = extractIndexedTokens(norm);
  const has3dCtx = CONTEXT_3D_RE.test(norm);

  const hasAuditImperative = indexedTokens.some((t) =>
    ["افحص", "راجع", "اختبر", "تست", "audit", "check", "verify", "test", "scan", "inspect", "fix"].includes(t.word)
  );

  const { negatedSpans, suppressedTerms, hasNegatedAbility } = detectNegatedSpans(
    norm,
    indexedTokens,
    has3dCtx,
    hasAuditImperative
  );

  // Check concrete technical anchors (excluding negated tokens)
  let hasTechNoun = false;
  for (const t of indexedTokens) {
    if (suppressedTerms.has(t.word)) continue;
    if (CONCRETE_TECH_NOUNS.has(t.word)) {
      hasTechNoun = true;
      break;
    }
    if (ARABIC_CHAR_RE.test(t.word)) {
      for (const st of stemArabicToken(t.word)) {
        if (!suppressedTerms.has(st) && CONCRETE_TECH_NOUNS.has(st)) {
          hasTechNoun = true;
          break;
        }
      }
      if (hasTechNoun) break;
    }
  }

  // Check imperative verbs & discourse gates
  const hasAdvisoryExplore = ADVISORY_EXPLORE_RE.test(norm);
  const hasReassuranceOpener = REASSURANCE_OPENER_RE.test(norm);
  const hasEpistemicOpinion = EPISTEMIC_OPINION_RE.test(norm);
  const hasNonTechFinancial =
    NON_TECH_FINANCIAL_RE.test(norm) && !PAYMENT_OR_DATA_ANCHOR_RE.test(norm) && !TECH_FILE_EXT_RE.test(rawStr);

  const hasAgentTokenOpt =
    !hasEpistemicOpinion &&
    !hasReassuranceOpener &&
    !hasAdvisoryExplore &&
    AGENT_CONTEXT_RE.test(norm) &&
    TOKEN_BUDGET_RE.test(norm) &&
    OPT_REDUCTION_RE.test(norm);

  const hasConcreteTechAnchor = Boolean(
    hasTechNoun || hasAgentTokenOpt || TECH_FILE_EXT_RE.test(rawStr) || TECH_PATTERN_RE.test(rawStr)
  );

  let hasImperativeTask = false;
  for (let i = 0; i < indexedTokens.length; i++) {
    const t = indexedTokens[i];
    if (suppressedTerms.has(t.word)) continue;
    // Determiner-preceded words ("the build", "a test", "this design") are nouns, not imperatives
    if (i > 0 && DETERMINER_PREFIXES.has(indexedTokens[i - 1].word)) continue;
    if (IMPERATIVE_VERBS.has(t.word)) {
      hasImperativeTask = true;
      break;
    }
    if (ARABIC_CHAR_RE.test(t.word)) {
      for (const st of stemArabicToken(t.word)) {
        if (IMPERATIVE_VERBS.has(st)) {
          hasImperativeTask = true;
          break;
        }
      }
      if (hasImperativeTask) break;
    }
  }

  // Artifact & Symptom / Need Override:
  // Opinion or epistemic openers must NOT suppress genuine defect reports or artifact-targeted needs/imperatives.
  const hasArtifact = hasConcreteTechAnchor || ARTIFACT_OR_SKILL_RE.test(norm);
  const hasActiveSymptom =
    hasNegatedAbility ||
    (() => {
      const m = norm.match(SYMPTOM_PREDICATE_RE);
      if (!m) return false;
      const symWords = normalizeText(m[0]).split(/\s+/).filter(Boolean);
      return symWords.some((w) => !suppressedTerms.has(w));
    })();
  const hasArtifactNeed = ARTIFACT_NEED_RE.test(norm);
  const hasArtifactOverride =
    (hasArtifact && (hasActiveSymptom || hasArtifactNeed)) ||
    (hasConcreteTechAnchor && hasImperativeTask && !hasAdvisoryExplore) ||
    (hasImperativeTask && ARTIFACT_OR_SKILL_RE.test(norm) && !hasAdvisoryExplore && !hasReassuranceOpener);

  let mode = "actionable";
  if (!hasArtifactOverride) {
    if (hasAdvisoryExplore && (hasEpistemicOpinion || hasReassuranceOpener || !hasConcreteTechAnchor)) {
      mode = "advisory";
    } else if (hasNonTechFinancial || hasReassuranceOpener || (hasEpistemicOpinion && !hasImperativeTask)) {
      mode = "conversational_meta";
    }
  }

  const isNonActionable = mode === "conversational_meta" || mode === "advisory";
  const disableFuzzyTypo = isNonActionable && !hasConcreteTechAnchor;
  const evidenceMultiplier = isNonActionable ? 1.65 : 1.0;

  if (isNonActionable && !hasConcreteTechAnchor) {
    for (const dw of CONVERSATIONAL_DISCOURSE_WORDS) {
      suppressedTerms.add(dw);
    }
  }

  return {
    mode,
    negatedSpans,
    hasConcreteTechAnchor,
    hasImperativeTask,
    disableFuzzyTypo,
    evidenceMultiplier,
    suppressedTerms
  };
}
