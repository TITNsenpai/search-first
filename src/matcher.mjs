/**
 * Sub-Millisecond Inverted-Index Cognitive Matcher (v13.2.0 — Source-Attributed & Anti-Polysemy).
 *
 * Searches 1,400+ capabilities in <5ms using O(query_terms) inverted posting lists
 * (`index.postings[term] = [docIdx, tf, ...]`), with:
 *   - Stage 1 Pragmatic Intent & Negation Windowing (`assessPromptIntent`)
 *   - Stage 2 Safe Script-Aware Normalization & Consonant Skeletons (`tokenizeStructured`)
 *   - Source-Word Attribution (`distinctSourceHits`, `distinctDomainHits`, max per `(docIdx, srcIdx)`)
 *   - Anti-Polysemy Grounding Guard replacing unguarded 1-word `hasExactIdHit`
 *   - Coherent Rule Calibration + Negative Guards (`anti_keywords`, `anti_patterns`, `requireActionable`)
 *   - Strict 4-Lane Routing (`candidates`, `matchedPlugins`, `matchedMcps`, `recommendedTools`)
 *
 * Zero external dependencies.
 */

import {
  ACTION_VERBS,
  isSimpleTurn,
  isImmuneWord,
  normalizeText,
  tokenize,
  tokenizeStructured,
  enrichNormalizedPromptForRules,
  matchConsonantSkeleton,
  projectArabicToLatinSkeleton,
  isWithinDamerau1,
  isAdjacentTransposition
} from "./normalize.mjs";
import { assessPromptIntent } from "./intent.mjs";
import { computeHabitBoost } from "./memory.mjs";
import {
  extractFrameSignals,
  conceptSimilarity,
  scoreSemanticFramesFromSignals,
  computeCharNgramVector,
  charNgramCosine
} from "./semantic.mjs";
import { assessAmbiguity } from "./clarifier.mjs";
import { decodeCompactPath } from "./recall.mjs";
import { boundPromptForRouting, isSafeRegexPattern } from "./security.mjs";
import { buildTaskState, evaluateContractFit, explainContractPick } from "./contracts.mjs";
import { computeOutcomeAdjustment, resolveRankingWeights } from "./outcomes.mjs";

const LEVEL_RANK = { SUGGEST: 1, WARN: 2, BLOCK: 3 };
const ARABIC_CHAR_RE = /[\u0600-\u06ff]/;
const GENERIC_ID_TOKENS = new Set(["plugin", "mcp", "skill", "skills", "server"]);

export const COMMON_AMBIGUOUS_NOUNS = new Set([
  "string", "function", "bit", "mesh", "binary", "mask", "workflow", "without",
  "javascript", "typescript", "js", "ts", "json", "array", "object", "boolean", "number",
  "structure", "structures", "viewer", "helper", "handler", "manager", "builder", "creator",
  "runner", "loader", "template", "guide", "process", "startup", "architecture",
  "optimization", "engineering", "discussion",
  "error", "errors", "token", "tokens", "design", "resume", "data",
  "plugin", "plugins", "mcp", "skill", "skills", "code", "file", "files", "test", "tests",
  "page", "pages", "write", "reverse", "reverses", "download", "current", "api", "query", "queries",
  "search", "export", "table", "tables", "chart", "charts", "card", "cards", "frame", "frames",
  "mode", "node", "type", "list", "state", "view", "build", "check", "audit", "review",
  "thing", "things", "work", "job", "part", "point", "line", "name", "text", "word", "words",
  "item", "items", "tool", "tools", "user", "users", "info", "step", "steps", "task", "tasks",
  "issue", "issues", "problem", "problems", "detail", "details", "system", "app", "apps", "web", "site",
  "server", "client", "model", "models", "prompt", "prompts", "context", "memory", "cache",
  "index", "filter", "sort", "limit", "order", "score", "match", "rule", "rules", "status",
  "result", "results", "output", "input", "value", "values", "field", "label", "title",
  "image", "images", "style", "color", "colors", "layout", "icon", "icons", "form", "button",
  "screen", "window", "panel", "grid", "path", "link", "version", "report", "logs", "log",
  "add", "addition", "additions", "feature", "features", "idea", "ideas", "change", "changes",
  "مشكله", "مشاكل", "خطا", "اخطاء", "اضافه", "اضافات", "حاجه", "حاجة", "امور", "نقطه", "جزئيه",
  "كلمات", "كلام", "عمل", "شغل", "طريقه", "وضع", "حاله", "موضوع", "فكره", "مراحل", "توكن", "توكنز"
]);

const GENERIC_IMPROVEMENT_VERBS = new Set([
  ...ACTION_VERBS,
  "inspect", "check", "examine", "scan", "diagnose", "investigate", "monitor", "watch",
  "read", "open", "close", "run", "execute", "show", "display", "view", "list", "get", "set",
  "fetch", "pull", "push", "send", "receive", "keep", "keeps", "give", "take", "come", "go",
  "see", "look", "looks", "seem", "seems", "feel", "think", "know", "understand", "discuss",
  "talk", "say", "tell", "ask", "saw",
  "better", "best", "more", "most", "much", "less", "thing", "things", "stuff", "way",
  "تحسين", "تحسينات", "تطوير", "تطويرات", "تطيور", "تصليح", "تصليحات", "تعديل", "تعديلات",
  "اضافه", "اضافات", "افضل", "احسن", "اكثر", "اكتر", "تخلي", "يخلي", "شغل", "حاجه", "حاجة",
  "حسن", "طور", "صلح", "ظبط", "عدل", "زود", "نقص", "كمل"
]);

const NON_DOMAIN_FUNCTION_WORDS = new Set([
  "no", "not", "never", "yes", "ok", "okay", "please", "thanks", "worry", "avoid", "discussion",
  "does", "did", "seem", "seems", "seemed", "appear", "appears", "appeared",
  "don", "doesn", "didn", "isn", "aren", "wasn", "weren", "won", "couldn", "shouldn", "wouldn", "haven", "hasn", "hadn",
  "dont", "doesnt", "didnt", "isnt", "arent", "wasnt", "werent", "wont", "cant", "couldnt", "shouldnt", "wouldnt", "havent", "hasnt", "hadnt",
  "all", "any", "both", "each", "every", "everything", "anything", "nothing", "something",
  "between", "among", "around", "about", "above", "below", "under", "over", "through",
  "during", "before", "after", "since", "while", "until", "now", "then", "here", "there",
  "always", "often", "just", "still", "already", "also", "too", "very", "really", "quite",
  "first", "second", "third", "last",
  "good", "bad", "nice", "fine", "great", "cool", "awesome", "smooth", "choice",
  "se", "de", "la", "le", "el", "en", "un", "una", "mi", "tu", "su", "por", "para", "que", "con", "del", "al",
  "du", "des", "les", "et", "ou", "est", "mon", "ton", "son", "sur", "pour", "avec", "une", "pas",
  "der", "die", "das", "ein", "eine", "auf", "mit", "und", "für", "fur",
  "для", "моего", "моей", "мой", "как", "что", "это", "или", "при",
  "bu", "bir", "ve", "da", "de", "ile", "icin", "için"
]);

const TECH_2CHAR_ACRONYMS = new Set([
  "ui", "ux", "db", "pr", "qa", "ci", "cd", "js", "ts", "py", "go", "3d", "2d", "ai", "ml", "bi", "os", "io", "vr", "ar"
]);

const MARKETPLACE_SERVICES = [
  "stripe", "notion", "linear", "supabase", "cloudflare", "netlify", "railway",
  "jira", "confluence", "bitbucket", "atlassian", "clickup", "dropbox", "slack",
  "discord", "telegram", "intercom", "databricks", "auth0", "n8n", "harvey",
  "kling", "invideo", "hubspot", "salesforce", "shopify", "sentry", "posthog",
  "canva", "figma", "docusign", "looker", "mobbin"
];

const VENDOR_PREFIXES = [
  "syncfusion", "docusign", "canva", "venice", "fal", "firebase", "figma",
  "looker", "wispr", "pixelbin", "kling", "elevenlabs"
];

const SUBGOAL_SPLIT_RE =
  /\r?\n+|\s+(?:و(?:كمان|برضه|ايضا|كذلك|محتاج|محتاجين|عايز|عايزين)|كمان|بجانب|اضافه\s+الي|ثم|بعدين|plus|and\s+also|along\s+with|as\s+well\s+as|then)\s+|\s+(?:و|and)\s+(?=(?:اعمل|صمم|ابني|انشئ|راجع|افحص|صلح|حسن|حلل|حول|build|create|design|review|audit|fix|debug|optimize|add|write|test)\b)/iu;

const ITERATIVE_FOLLOWUP_RE =
  /\b(still|more|again|also|tweak|adjust|refine|better|faster|cleaner|fix\s+it|keep\s+going)\b|(لسه|كمان|برضه|تاني|اكتر|اكثر|شويه|عدل|زود|نقص|حسنها|طورها|ظبطها|كمل)/iu;

const FAMILY_ROOTS = new Set([
  "remotion", "threejs", "3d", "seo", "canva", "figma", "firebase", "rea", "logo",
  "fal", "venice", "syncfusion", "docusign", "gsap", "frame", "deck", "social", "card", "xberg"
]);

function getSkillFamily(id) {
  const clean = String(id || "").replace(/^(plugin|mcp|[a-z0-9_-]+):/i, "").toLowerCase();
  const first = clean.split("-")[0];
  return FAMILY_ROOTS.has(first) ? first : clean;
}

export function splitSubGoals(prompt) {
  if (!prompt || prompt.length < 18) return [];
  // Strip backticked inline code spans so symbols inside code never split sub-goals
  const withoutCode = String(prompt).replace(/`[^`]*`/g, " ");
  const parts = withoutCode
    .split(SUBGOAL_SPLIT_RE)
    .map((s) => s.trim())
    .filter((s) => s.length >= 5);
  if (parts.length < 2) return [];
  const valid = parts.filter((p) => tokenize(p, { expandArabic: false }).length >= 2);
  return valid.length >= 2 ? valid.slice(0, 3) : [];
}

const KW_REGEX_CACHE = new Map();
const INTENT_REGEX_CACHE = new Map();
const DOC_BY_ID_CACHE = new WeakMap();
const POSTINGS_BY_LEN_CACHE = new WeakMap();
const DOC_ID_NGRAM_CACHE = new WeakMap();

function getPostingsByLen(index) {
  if (!index || !index.postings) return null;
  let byLen = POSTINGS_BY_LEN_CACHE.get(index);
  if (!byLen) {
    byLen = new Map();
    for (const term of Object.keys(index.postings)) {
      const len = [...term].length;
      if (len < 4) continue;
      const arr = byLen.get(len) || [];
      arr.push(term);
      byLen.set(len, arr);
    }
    POSTINGS_BY_LEN_CACHE.set(index, byLen);
  }
  return byLen;
}

/**
 * Universal Posting-List Fuzzy Lookup (ALL languages & technical terms, <0.4ms):
 * Resolves misspelled terms like "kubenretes"->"kubernetes", "fireabse"->"firebase",
 * "playwirght"->"playwright", "alphafdol"->"alphafold", "blneder"->"blender", etc.
 * Immune words (high-frequency English/Arabic/corpus tokens) are never mutated.
 */
function findFuzzyPostingTerm(q, index) {
  const len = [...q].length;
  if (len < 4 || isImmuneWord(q, index?.postings)) return null;
  const byLen = getPostingsByLen(index);
  if (!byLen) return null;

  const sameLen = byLen.get(len) || [];
  // Pass 1: Adjacent transposition (ultra-high precision for len >= 4)
  for (const term of sameLen) {
    if (isAdjacentTransposition(q, term)) return term;
  }
  // Pass 2: 1-char edit (substitution/insertion/deletion) on longer terms >= 6
  if (len >= 6) {
    for (const cl of [len, len - 1, len + 1]) {
      const bucket = byLen.get(cl);
      if (!bucket) continue;
      for (const term of bucket) {
        if (isWithinDamerau1(q, term)) return term;
      }
    }
  }
  return null;
}

function getDocById(bm25Index, id) {
  if (!bm25Index || !Array.isArray(bm25Index.docs)) return null;
  let map = DOC_BY_ID_CACHE.get(bm25Index);
  if (!map) {
    map = new Map();
    for (const d of bm25Index.docs) map.set(d.id, d);
    DOC_BY_ID_CACHE.set(bm25Index, map);
  }
  return map.get(id) || null;
}

function isWordChar(code) {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    code === 95 ||
    (code >= 0x0600 && code <= 0x06ff) ||
    code > 0x00c0
  );
}

function buildRulePrompt(enrichedText, suppressedTerms) {
  if (!enrichedText || !suppressedTerms || suppressedTerms.size === 0) return enrichedText;
  return enrichedText
    .split(/\s+/)
    .filter((w) => {
      const clean = w.replace(/^[^\p{L}\p{N}_-]+|[^\p{L}\p{N}_-]+$/gu, "");
      return !clean || !suppressedTerms.has(clean);
    })
    .join(" ");
}

function extractFuzzyPromptWords(normalizedPrompt) {
  if (!normalizedPrompt) return [];
  const seen = new Set();
  const out = [];
  for (const pw of normalizedPrompt.split(/[^a-z0-9\u0600-\u06ff_-]+/)) {
    if (!pw || pw.length < 4 || seen.has(pw)) continue;
    seen.add(pw);
    if (!isImmuneWord(pw)) out.push(pw);
  }
  return out;
}

function keywordMatches(keyword, normalizedPrompt, { allowFuzzy = false, fuzzyWords = null } = {}) {
  let nk = KW_REGEX_CACHE.get(keyword);
  if (nk === undefined) {
    nk = normalizeText(keyword);
    KW_REGEX_CACHE.set(keyword, nk);
  }
  if (!nk || !normalizedPrompt) return false;

  let idx = normalizedPrompt.indexOf(nk);
  const kLen = nk.length;
  const pLen = normalizedPrompt.length;
  while (idx !== -1) {
    const beforeOk = idx === 0 || !isWordChar(normalizedPrompt.charCodeAt(idx - 1));
    const afterIdx = idx + kLen;
    const afterOk = afterIdx >= pLen || !isWordChar(normalizedPrompt.charCodeAt(afterIdx));
    if (beforeOk && afterOk) return true;
    idx = normalizedPrompt.indexOf(nk, idx + 1);
  }

  // Fuzzy typo tolerance on rule keywords: transpositions on len >= 5, full edit-1 only on long words >= 6
  if (allowFuzzy && kLen >= 5 && !nk.includes(" ")) {
    const pWords = fuzzyWords || extractFuzzyPromptWords(normalizedPrompt);
    for (const pw of pWords) {
      if (pw.length === kLen && isAdjacentTransposition(pw, nk)) return true;
      if (kLen >= 6 && pw.length >= 6 && Math.abs(pw.length - kLen) <= 1 && isWithinDamerau1(pw, nk)) {
        return true;
      }
    }
  }
  return false;
}

function compileCachedRegex(pat) {
  let re = INTENT_REGEX_CACHE.get(pat);
  if (re === undefined) {
    const normPat = normalizeText(pat);
    re = isSafeRegexPattern(normPat) ? new RegExp(normPat, "iu") : null;
    INTENT_REGEX_CACHE.set(pat, re);
  }
  return re;
}

function isKeywordSuppressed(kw, suppressedTerms) {
  if (!suppressedTerms || suppressedTerms.size === 0) return false;
  const nk = normalizeText(kw);
  if (!nk) return true;
  if (suppressedTerms.has(nk)) return true;
  const parts = nk.split(/\s+/).filter(Boolean);
  return parts.length > 0 && parts.every((p) => suppressedTerms.has(p));
}

function scoreRuleTriggers(
  triggers,
  normalizedPrompt,
  { minKeywordHits = 1, suppressedTerms = null, allowFuzzy = true, fuzzyWords = null } = {}
) {
  if (!triggers || !normalizedPrompt) return { score: 0, kwHits: 0, patScore: 0, matched: [] };

  // Negative guards (`anti_keywords` & `anti_patterns`)
  if (Array.isArray(triggers.anti_keywords)) {
    for (const ak of triggers.anti_keywords) {
      if (keywordMatches(ak, normalizedPrompt, { allowFuzzy: false })) {
        return { score: 0, kwHits: 0, patScore: 0, matched: [] };
      }
    }
  }
  if (Array.isArray(triggers.anti_patterns)) {
    for (const ap of triggers.anti_patterns) {
      try {
        const re = compileCachedRegex(ap);
        if (re && re.test(normalizedPrompt)) {
          return { score: 0, kwHits: 0, patScore: 0, matched: [] };
        }
      } catch {
        // skip malformed anti_pattern
      }
    }
  }

  let kwHits = 0;
  let patScore = 0;
  const matched = [];
  for (const kw of triggers.keywords || []) {
    if (isKeywordSuppressed(kw, suppressedTerms)) continue;
    if (keywordMatches(kw, normalizedPrompt, { allowFuzzy, fuzzyWords })) {
      kwHits += 1;
      matched.push(kw);
    }
  }
  const effectiveKwHits = kwHits >= minKeywordHits ? kwHits : 0;
  const effectiveMatched = kwHits >= minKeywordHits ? matched : [];

  for (const pat of triggers.intent_patterns || []) {
    try {
      const re = compileCachedRegex(pat);
      if (re && re.test(normalizedPrompt)) {
        patScore += 2;
        effectiveMatched.push(`/${pat}/`);
      }
    } catch {
      // Skip malformed regex
    }
  }
  return {
    score: effectiveKwHits + patScore,
    kwHits: effectiveKwHits,
    patScore,
    matched: effectiveMatched
  };
}

function canonicalConceptTerm(term) {
  if (!term) return "";
  if (term === "website" || term === "websites") return "web";
  return term;
}

function getIdParts(id) {
  return String(id || "")
    .replace(/^(plugin|mcp):/, "")
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06ff]+/)
    .filter((p) => p.length >= 2);
}

function coerceStructuredTokens(queryTokensOrStructured) {
  if (!Array.isArray(queryTokensOrStructured) || queryTokensOrStructured.length === 0) return [];
  if (typeof queryTokensOrStructured[0] === "string") {
    return queryTokensOrStructured.map((term, srcIdx) => ({
      term,
      srcIdx,
      origin: term,
      kind: "surface",
      weight: 1.0
    }));
  }
  return queryTokensOrStructured;
}

/**
 * O(query_terms) Source-Attributed Inverted Posting-List BM25 Search (<1ms on 1,400+ docs).
 * Enforces:
 *   - Max-per-`(docIdx, srcIdx)` attribution (prevents 1 surface word's synonyms from summing 4x)
 *   - `distinctSourceHits` & `distinctDomainHits` tracking
 *   - Consonant skeleton rescue for unseen Arabic technical loanwords
 *   - Anti-Polysemy Grounding Guard replacing unguarded 1-word `hasExactIdHit`
 */
function bm25Search(queryTokensOrStructured, index, limit = 9, { intent = null } = {}) {
  const structured = coerceStructuredTokens(queryTokensOrStructured);
  if (!index || !Array.isArray(index.docs) || structured.length === 0) return [];

  const k1 = 1.2;
  const b = 0.75;
  const docs = index.docs;
  const N = index.docCount || docs.length || 1;
  const avgdl = index.avgDocLen || 20;
  const minThreshold = N >= 50 ? 3.4 : N >= 10 ? 1.8 : 0.4;

  const isNonActionable = Boolean(
    (intent?.mode === "conversational_meta" || intent?.mode === "advisory") && !intent?.hasConcreteTechAnchor
  );
  const disableFuzzy = Boolean(intent?.disableFuzzyTypo);

  // Deduplicate identical (term, srcIdx) keeping highest weight; suppress generic verbs in non-actionable mode
  const dedupedMap = new Map();
  for (const tok of structured) {
    if (!tok?.term) continue;
    if (isNonActionable && GENERIC_IMPROVEMENT_VERBS.has(tok.term)) continue;
    const key = `${tok.srcIdx}::${tok.term}`;
    const prev = dedupedMap.get(key);
    if (!prev || (tok.weight || 1) > (prev.weight || 1)) {
      dedupedMap.set(key, tok);
    }
  }
  const uniqueEntries = [...dedupedMap.values()];
  if (uniqueEntries.length === 0) return [];

  const distinctQuerySrcCount = new Set(uniqueEntries.map((e) => e.srcIdx)).size;
  const isLowIntent = Boolean(intent && !intent.hasConcreteTechAnchor && !intent.hasImperativeTask);
  const queryNonFuzzySet = new Set();
  const querySurfaceStemSet = new Set();
  const queryStrongTranslitSet = new Set();
  const queryConceptSet = new Set();
  const querySurfaceSet = new Set();
  for (const e of uniqueEntries) {
    if (e.kind !== "fuzzy") queryNonFuzzySet.add(e.term);
    if (e.kind === "surface" || e.kind === "stem") querySurfaceStemSet.add(e.term);
    if (e.kind === "translit" && ARABIC_CHAR_RE.test(e.origin || "") && projectArabicToLatinSkeleton(e.origin).length >= 4) {
      queryStrongTranslitSet.add(e.term);
    }
    if (e.kind === "concept") queryConceptSet.add(e.term);
    if (e.kind === "surface") querySurfaceSet.add(e.term);
  }
  const allowConceptRareId = Boolean(intent?.hasConcreteTechAnchor);

  // docIdx -> Map<srcIdx, { maxScore, bestTerm, allFuzzy, isDomain, isVerb, byCanon }>
  const docSources = new Map();
  const dfByTerm = new Map();

  const recordSlotHit = (docIdx, srcIdx, score, hitTerm, isFuzzyHit, isDomain, isVerb) => {
    let bySource = docSources.get(docIdx);
    if (!bySource) {
      bySource = new Map();
      docSources.set(docIdx, bySource);
    }
    const canon = canonicalConceptTerm(hitTerm);
    const domainFlag = isDomain && (!isNonActionable || !isFuzzyHit);
    let slot = bySource.get(srcIdx);
    if (!slot) {
      slot = {
        maxScore: score,
        bestTerm: hitTerm,
        allFuzzy: isFuzzyHit,
        isDomain: domainFlag,
        isVerb,
        byCanon: new Map()
      };
      bySource.set(srcIdx, slot);
    } else {
      if (score > slot.maxScore) {
        slot.maxScore = score;
        slot.bestTerm = hitTerm;
      }
      slot.allFuzzy = slot.allFuzzy && isFuzzyHit;
      if (domainFlag) slot.isDomain = true;
      if (isVerb) slot.isVerb = true;
    }
    const prevCanon = slot.byCanon.get(canon);
    if (!prevCanon) {
      slot.byCanon.set(canon, {
        score,
        bestTerm: hitTerm,
        allFuzzy: isFuzzyHit,
        isDomain: domainFlag,
        isVerb
      });
    } else {
      if (score > prevCanon.score) {
        prevCanon.score = score;
        prevCanon.bestTerm = hitTerm;
      }
      prevCanon.allFuzzy = prevCanon.allFuzzy && isFuzzyHit;
      if (domainFlag) prevCanon.isDomain = true;
      if (isVerb) prevCanon.isVerb = true;
    }
  };

  if (index.postings) {
    const postings = index.postings;
    for (const qItem of uniqueEntries) {
      const q = qItem.term;
      let plist = Object.hasOwn(postings, q) ? postings[q] : null;
      let fuzzyFactor = 1.0;
      let hitTerm = q;
      let usedFuzzyPosting = false;

      if ((!plist || plist.length === 0) && !disableFuzzy && qItem.kind !== "concept" && qItem.kind !== "fuzzy") {
        const fuzzyTerm = findFuzzyPostingTerm(q, index);
        if (fuzzyTerm) {
          plist = postings[fuzzyTerm];
          fuzzyFactor = 0.85;
          hitTerm = fuzzyTerm;
          usedFuzzyPosting = true;
        } else if (ARABIC_CHAR_RE.test(q) && !isNonActionable) {
          const skMatches = matchConsonantSkeleton(q, postings);
          if (skMatches.length > 0 && postings[skMatches[0]]) {
            const skLen = projectArabicToLatinSkeleton(q).length;
            plist = postings[skMatches[0]];
            fuzzyFactor = skLen >= 4 ? 0.85 : 0.72;
            hitTerm = skMatches[0];
            if (skLen < 4 && skMatches[0].length < 7) usedFuzzyPosting = true;
          }
        }
      }
      if (!plist || plist.length === 0) continue;

      const df = plist.length >>> 1;
      dfByTerm.set(q, df);
      if (hitTerm !== q) dfByTerm.set(hitTerm, df);

      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5)) * fuzzyFactor;
      const weight = qItem.weight ?? 1.0;
      const isFuzzyHit = qItem.kind === "fuzzy" || usedFuzzyPosting;
      const isVerb = ACTION_VERBS.has(q) || ACTION_VERBS.has(hitTerm) || GENERIC_IMPROVEMENT_VERBS.has(q);
      const isFunctionWord =
        NON_DOMAIN_FUNCTION_WORDS.has(q) ||
        NON_DOMAIN_FUNCTION_WORDS.has(hitTerm) ||
        (hitTerm.length <= 2 && !TECH_2CHAR_ACRONYMS.has(hitTerm));
      const isDomain =
        !isVerb &&
        !isFunctionWord &&
        !COMMON_AMBIGUOUS_NOUNS.has(q) &&
        !COMMON_AMBIGUOUS_NOUNS.has(hitTerm) &&
        !GENERIC_IMPROVEMENT_VERBS.has(hitTerm);

      for (let i = 0; i < plist.length; i += 2) {
        const docIdx = plist[i];
        const tf = plist[i + 1];
        const doc = docs[docIdx];
        if (!doc) continue;
        const denom = tf + k1 * (1 - b + (b * (doc.len || 20)) / avgdl);
        const termScore = idf * ((tf * (k1 + 1)) / denom) * weight;
        recordSlotHit(docIdx, qItem.srcIdx, termScore, hitTerm, isFuzzyHit, isDomain, isVerb);
      }
    }
  } else {
    // Legacy fallback if an older index format without `postings` is passed
    docs.forEach((doc, docIdx) => {
      if (!doc.tf) return;
      for (const qItem of uniqueEntries) {
        const q = qItem.term;
        const tf = doc.tf[q] || 0;
        if (!tf) continue;
        const idf = index.idf?.[q] ?? 0.5;
        const denom = tf + k1 * (1 - b + (b * (doc.len || 20)) / avgdl);
        const termScore = idf * ((tf * (k1 + 1)) / denom) * (qItem.weight ?? 1.0);
        const isFuzzyHit = qItem.kind === "fuzzy";
        const isVerb = ACTION_VERBS.has(q) || GENERIC_IMPROVEMENT_VERBS.has(q);
        const isFunctionWord =
          NON_DOMAIN_FUNCTION_WORDS.has(q) || (q.length <= 2 && !TECH_2CHAR_ACRONYMS.has(q));
        const isDomain =
          !isVerb && !isFunctionWord && !COMMON_AMBIGUOUS_NOUNS.has(q) && !GENERIC_IMPROVEMENT_VERBS.has(q);
        recordSlotHit(docIdx, qItem.srcIdx, termScore, q, isFuzzyHit, isDomain, isVerb);
      }
    });
  }

  const skillScored = [];
  const pluginScored = [];
  const mcpScored = [];

  for (const [docIdx, bySource] of docSources.entries()) {
    const doc = docs[docIdx];
    const kind = doc.kind || "skill";
    const cleanId = String(doc.id || "").replace(/^(plugin|mcp):/, "").toLowerCase();
    const idTokens = doc.idTokens || getIdParts(doc.id);
    const nonGenericIdParts = cleanId
      .split(/[^a-z0-9\u0600-\u06ff]+/)
      .filter((p) => p.length >= 2 && !GENERIC_ID_TOKENS.has(p));

    let rawScore = 0;
    let verbBonus = 0;
    let distinctSourceHits = 0;
    let distinctDomainHits = 0;
    let distinctNonFuzzyDomainHits = 0;
    const hits = [];

    // Bipartite distinct-concept assignment across srcIdx slots:
    // Each srcIdx contributes at most one term and each canonical concept contributes at most once per doc,
    // preserving single-concept synonym collapse while allowing multi-slot queries to disambiguate distinct concepts.
    if (bySource.size === 1) {
      const slot = bySource.values().next().value;
      rawScore += slot.maxScore;
      hits.push(slot.bestTerm);
      if (slot.isVerb && !slot.isDomain) verbBonus += 0.6;
      distinctSourceHits += 1;
      if (slot.isDomain) {
        distinctDomainHits += 1;
        if (!slot.allFuzzy) distinctNonFuzzyDomainHits += 1;
      }
    } else {
      const candidates = [];
      for (const [srcIdx, slot] of bySource.entries()) {
        for (const [canon, entry] of slot.byCanon.entries()) {
          candidates.push({ srcIdx, canon, entry });
        }
      }
      candidates.sort(
        (a, b) =>
          b.entry.score - a.entry.score ||
          a.canon.localeCompare(b.canon) ||
          (typeof a.srcIdx === "number" && typeof b.srcIdx === "number"
            ? a.srcIdx - b.srcIdx
            : String(a.srcIdx).localeCompare(String(b.srcIdx)))
      );
      const usedSrc = new Set();
      const usedCanon = new Set();
      for (const { srcIdx, canon, entry } of candidates) {
        if (usedSrc.has(srcIdx) || usedCanon.has(canon)) continue;
        usedSrc.add(srcIdx);
        usedCanon.add(canon);
        rawScore += entry.score;
        hits.push(entry.bestTerm);
        if (entry.isVerb && !entry.isDomain) verbBonus += 0.6;
        distinctSourceHits += 1;
        if (entry.isDomain) {
          distinctDomainHits += 1;
          if (!entry.allFuzzy) distinctNonFuzzyDomainHits += 1;
        }
      }
    }

    const hasHyphenOrUnderscore = cleanId.includes("-") || cleanId.includes("_");
    const hasMultiTokenIdMatch =
      (hasHyphenOrUnderscore && queryNonFuzzySet.has(cleanId)) ||
      (nonGenericIdParts.length >= 2 && nonGenericIdParts.every((p) => queryNonFuzzySet.has(p)));
    const hasHyphenPrefixMatch =
      cleanId.includes("-") &&
      nonGenericIdParts.length >= 2 &&
      querySurfaceSet.has(nonGenericIdParts.slice(0, 2).join("-"));
    const isRareIdTermMatched = (t) =>
      querySurfaceSet.has(t) ||
      queryStrongTranslitSet.has(t) ||
      (allowConceptRareId && queryConceptSet.has(t));
    const hasRareProperNounIdHit = idTokens.some(
      (t) =>
        !ACTION_VERBS.has(t) &&
        !COMMON_AMBIGUOUS_NOUNS.has(t) &&
        !GENERIC_ID_TOKENS.has(t) &&
        isRareIdTermMatched(t) &&
        (dfByTerm.get(t) ?? 99) <= 5 &&
        t.length >= 5
    );
    const hasSingleExplicitPluginMcpId =
      (kind === "plugin" || kind === "mcp") &&
      nonGenericIdParts.length === 1 &&
      isRareIdTermMatched(nonGenericIdParts[0]) &&
      !COMMON_AMBIGUOUS_NOUNS.has(nonGenericIdParts[0]) &&
      !ACTION_VERBS.has(nonGenericIdParts[0]) &&
      nonGenericIdParts[0].length >= 4;

    const explicitIdMatch =
      hasMultiTokenIdMatch || hasHyphenPrefixMatch || hasRareProperNounIdHit || hasSingleExplicitPluginMcpId;
    const hasAnyIdTokenMatch = idTokens.some(
      (t) =>
        !ACTION_VERBS.has(t) &&
        !COMMON_AMBIGUOUS_NOUNS.has(t) &&
        !GENERIC_ID_TOKENS.has(t) &&
        queryNonFuzzySet.has(t)
    );

    // Anti-Polysemy Grounding Guard on N >= 50 corpora
    if (N >= 50) {
      if (isNonActionable) {
        if (!hasMultiTokenIdMatch && distinctNonFuzzyDomainHits < 2) continue;
      } else {
        const passesDirectId = hasMultiTokenIdMatch || hasRareProperNounIdHit;
        const passesSourceCorroboration = distinctSourceHits >= 2 && distinctDomainHits >= 1;
        if (!passesDirectId && !passesSourceCorroboration) continue;
      }
      // Plugins & MCPs require explicit ID match OR >= 2 distinct domain hits
      if ((kind === "plugin" || kind === "mcp") && !explicitIdMatch && distinctDomainHits < 2) {
        continue;
      }
    }

    const matchedNonGenericIdCount = nonGenericIdParts.filter((p) => queryNonFuzzySet.has(p)).length;
    const isNarrowOrCorroborated = distinctSourceHits >= 2 || distinctQuerySrcCount <= 4;

    // Rare-ID bonus ONLY for non-ambiguous, non-fuzzy rare terms.
    // For compound IDs (e.g. hotel-booking, restaurant-reservations, design-token-audit), a single
    // matched token only earns rareIdHit if the query is narrow/corroborated (<= 4 terms or >= 2 hits)
    // OR the matched token is a high-uniqueness brand/proper noun (df <= 3 && len >= 6).
    let rareIdHit = false;
    if (hasMultiTokenIdMatch) {
      rareIdHit = true;
    } else if (nonGenericIdParts.length <= 1) {
      for (const t of idTokens) {
        if (
          !ACTION_VERBS.has(t) &&
          !COMMON_AMBIGUOUS_NOUNS.has(t) &&
          !GENERIC_ID_TOKENS.has(t) &&
          queryNonFuzzySet.has(t) &&
          (dfByTerm.get(t) ?? 99) <= 10 &&
          t.length >= 5
        ) {
          rareIdHit = true;
          break;
        }
      }
    } else if (isNarrowOrCorroborated) {
      for (const t of nonGenericIdParts) {
        if (
          !ACTION_VERBS.has(t) &&
          !COMMON_AMBIGUOUS_NOUNS.has(t) &&
          queryNonFuzzySet.has(t) &&
          (dfByTerm.get(t) ?? 99) <= 10 &&
          t.length >= 5
        ) {
          rareIdHit = true;
          break;
        }
      }
    }

    // Compound Partial-ID Collision Penalty: penalize multi-word skills that only matched ONE
    // token in a longer multi-word query (e.g. "hotel-booking" on "dental clinic booking appointment web app").
    const partialIdMismatchPenalty =
      N >= 50 &&
      !hasMultiTokenIdMatch &&
      nonGenericIdParts.length >= 2 &&
      matchedNonGenericIdCount === 1 &&
      distinctSourceHits === 1 &&
      distinctQuerySrcCount >= 5 &&
      !rareIdHit
        ? 4.0
        : 0;

    const fullIdBonus = hasMultiTokenIdMatch ? 8.0 : 0;
    const hasGroundedIdHit =
      explicitIdMatch || (distinctDomainHits >= 1 && hasAnyIdTokenMatch);
    const exactIdBonus = hasGroundedIdHit ? 2.0 : 0;

    let vendorPenalty = 0;
    const vendorToken = doc.vendor?.toLowerCase() || VENDOR_PREFIXES.find((vp) => idTokens.includes(vp));
    if (vendorToken && VENDOR_PREFIXES.includes(vendorToken) && !queryNonFuzzySet.has(vendorToken)) {
      vendorPenalty = 4.5;
    }

    const qualityVal = typeof doc.q === "number" ? doc.q : 6;
    const rawQDelta = kind === "skill" ? (qualityVal - 5) * (N >= 50 ? 0.35 : 0.15) : 0;
    const qualityBonus = N < 50 ? Math.max(0, rawQDelta) : rawQDelta;

    const total = Number(
      (
        Math.min(20, rawScore + verbBonus + exactIdBonus + qualityBonus - vendorPenalty - partialIdMismatchPenalty) +
        (hasMultiTokenIdMatch ? fullIdBonus : rareIdHit ? 6 : 0)
      ).toFixed(3)
    );
    const laneMin =
      kind === "mcp" && !explicitIdMatch && N >= 50
        ? Math.max(minThreshold, 6.8)
        : kind === "plugin" && !explicitIdMatch && N >= 50
          ? Math.max(minThreshold, 6.4)
          : minThreshold;

    if (total >= laneMin) {
      const item = {
        id: doc.id,
        kind,
        path: doc.path ? decodeCompactPath(doc.path) : null,
        level: "SUGGEST",
        reason: doc.description || "Matched capability",
        score: total,
        bm25Score: total,
        distinctSourceHits,
        distinctDomainHits,
        explicitIdMatch,
        hasAnyIdTokenMatch,
        source: "bm25",
        matched: hits
      };
      if (kind === "plugin") pluginScored.push(item);
      else if (kind === "mcp") mcpScored.push(item);
      else skillScored.push(item);
    }
  }

  const byScore = (a, b) => b.score - a.score || a.id.localeCompare(b.id);
  skillScored.sort(byScore);
  pluginScored.sort(byScore);
  mcpScored.sort(byScore);

  return [...skillScored.slice(0, limit), ...pluginScored.slice(0, 3), ...mcpScored.slice(0, 3)];
}

function getDocIdPartVecs(index) {
  let cache = DOC_ID_NGRAM_CACHE.get(index);
  if (cache) return cache;
  cache = new Map();
  for (const doc of index.docs || []) {
    const parts = getIdParts(doc.id).filter(
      (p) => p.length >= 5 && !COMMON_AMBIGUOUS_NOUNS.has(p) && !GENERIC_ID_TOKENS.has(p) && /^[a-z0-9]+$/.test(p)
    );
    if (parts.length > 0) {
      cache.set(
        doc.id,
        parts.map((p) => ({ part: p, vec: computeCharNgramVector(p) }))
      );
    }
  }
  DOC_ID_NGRAM_CACHE.set(index, cache);
  return cache;
}

function semanticSearch(
  prompt,
  index,
  limit = 4,
  { intent = null, enrichedPrompt = null, hasBm25Hits = false } = {}
) {
  if (!index || !Array.isArray(index.docs)) return [];
  // Never run semantic rescue on conversational_meta or advisory turns lacking a concrete tech anchor
  if (
    (intent?.mode === "conversational_meta" || intent?.mode === "advisory") &&
    !intent?.hasConcreteTechAnchor
  ) {
    return [];
  }

  const cleanSemText = buildRulePrompt(enrichedPrompt || normalizeText(prompt), intent?.suppressedTerms);
  if (!cleanSemText) return [];

  const isLowIntent = Boolean(!intent?.hasConcreteTechAnchor && !intent?.hasImperativeTask);
  const qSignals = extractFrameSignals(cleanSemText);
  const canConsiderNgram =
    !hasBm25Hits &&
    !intent?.disableFuzzyTypo &&
    Boolean(intent?.hasImperativeTask || intent?.hasConcreteTechAnchor);

  if (qSignals.domainProfile.length === 0 && !canConsiderNgram) return [];

  const hits = [];

  if (qSignals.domainProfile.length > 0) {
    for (const doc of index.docs) {
      const { similarity: cSim, sharedConcepts } = conceptSimilarity(qSignals.domainProfile, doc.concepts);
      if (sharedConcepts === 0) continue;

      const frameRes = scoreSemanticFramesFromSignals(qSignals, doc);
      if (!frameRes.corroborated) continue;

      // Count distinct non-ambiguous domain tokens matched across shared frames
      const docConceptIds = new Set((doc.concepts || []).map(([cid]) => cid));
      let nonAmbiguousTokens = 0;
      let sharedNonAmbiguousFrames = 0;
      for (const [cid] of qSignals.domainProfile) {
        if (!docConceptIds.has(cid)) continue;
        const hitSet = qSignals.domainHits.get(cid);
        if (!hitSet) continue;
        let frameValid = false;
        for (const tok of hitSet) {
          if (!COMMON_AMBIGUOUS_NOUNS.has(tok) && !GENERIC_IMPROVEMENT_VERBS.has(tok)) {
            nonAmbiguousTokens++;
            frameValid = true;
          }
        }
        if (frameValid) sharedNonAmbiguousFrames++;
      }
      const passesAmbiguity =
        nonAmbiguousTokens >= 1 && (!isLowIntent || sharedNonAmbiguousFrames >= 2 || nonAmbiguousTokens >= 2);
      if (!passesAmbiguity) continue;

      const matchedLabels = [`frames:${frameRes.sharedDomainNames.join("+")}`, `sim:${cSim.toFixed(2)}`];
      const kind = doc.kind || "skill";
      const qualityVal = typeof doc.q === "number" ? doc.q : 6;
      const qualityTie = kind === "skill" ? (qualityVal - 5) * 0.15 : -0.2;
      const idLower = String(doc.id || "").toLowerCase();
      const idDomainTie = matchedLabels.some(
        (lbl) => lbl.startsWith("frames:") && idLower.includes(lbl.slice(7).split("+")[0].split("_")[0])
      )
        ? 0.4
        : 0;
      const rankedScore = Number(Math.min(11.5, frameRes.score + qualityTie + idDomainTie).toFixed(3));
      hits.push({
        id: doc.id,
        kind,
        path: doc.path ? decodeCompactPath(doc.path) : null,
        level: "SUGGEST",
        reason: doc.description || "Matched via domain semantic frame",
        score: rankedScore,
        semanticScore: rankedScore,
        domainIdMatch: idDomainTie > 0,
        source: "semantic",
        matched: matchedLabels
      });
    }
  }

  // Lazy doc-ID char n-gram rescue ONLY when BM25 has 0 hits, frame-scoring yields 0 hits, and imperative/tech anchor exists
  if (hits.length === 0 && canConsiderNgram) {
    const qNgramTokens = (cleanSemText.match(/[a-z0-9]{5,}/g) || []).filter(
      (t) =>
        !COMMON_AMBIGUOUS_NOUNS.has(t) &&
        !ACTION_VERBS.has(t) &&
        !/(?:type|reference|syntax|range|eval|uri)error$/i.test(t) &&
        !isImmuneWord(t, index.postings)
    );
    if (qNgramTokens.length > 0) {
      const qNgramVecs = qNgramTokens.slice(0, 6).map((t) => computeCharNgramVector(t));
      const docIdVecCache = getDocIdPartVecs(index);
      for (const doc of index.docs) {
        const idPartVecs = docIdVecCache.get(doc.id);
        if (!idPartVecs) continue;
        let bestCos = 0;
        let bestPart = "";
        for (const qVec of qNgramVecs) {
          for (const pv of idPartVecs) {
            const cos = charNgramCosine(qVec, pv.vec);
            if (cos > bestCos) {
              bestCos = cos;
              bestPart = pv.part;
            }
          }
        }
        if (bestCos >= 0.48) {
          const score = Number((bestCos * 10).toFixed(3));
          const kind = doc.kind || "skill";
          const qualityVal = typeof doc.q === "number" ? doc.q : 6;
          const qualityTie = kind === "skill" ? (qualityVal - 5) * 0.15 : -0.2;
          const rankedScore = Number(Math.min(11.5, score + qualityTie).toFixed(3));
          hits.push({
            id: doc.id,
            kind,
            path: doc.path ? decodeCompactPath(doc.path) : null,
            level: "SUGGEST",
            reason: doc.description || "Matched via domain semantic frame",
            score: rankedScore,
            semanticScore: rankedScore,
            source: "semantic",
            matched: [`ngram:${bestPart}`, `cos:${bestCos.toFixed(2)}`]
          });
        }
      }
    }
  }

  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return hits.slice(0, limit);
}

export function detectMarketplaceHints(normalizedPrompt, bm25Index) {
  if (!normalizedPrompt) return [];
  const mentioned = MARKETPLACE_SERVICES.filter((svc) => keywordMatches(svc, normalizedPrompt));
  if (mentioned.length === 0) return [];

  const docs = bm25Index?.docs || [];
  const uninstalled = [];
  for (const svc of mentioned) {
    const isInstalled = docs.some((d) => d.id.toLowerCase().includes(svc));
    if (!isInstalled) uninstalled.push(svc);
  }
  return uninstalled;
}

function finalizeBreakdown(candidates, intent, { prunedByContract = [], explanation = "" } = {}) {
  return {
    intentMode: intent.mode,
    hasConcreteTechAnchor: intent.hasConcreteTechAnchor,
    hasImperativeTask: intent.hasImperativeTask,
    disableFuzzyTypo: intent.disableFuzzyTypo,
    evidenceMultiplier: intent.evidenceMultiplier,
    suppressedTerms: [...intent.suppressedTerms],
    explanation: explanation || undefined,
    prunedByContract: prunedByContract.length > 0 ? prunedByContract : undefined,
    candidates: candidates.map((c) => ({
      id: c.id,
      kind: c.kind || "skill",
      source: c.source,
      score: c.score,
      contractFitScore: c.contractFitScore ?? undefined,
      matchedContractClauses: c.matchedContractClauses?.length ? c.matchedContractClauses : undefined,
      missingPreconditions: c.missingPreconditions?.length ? c.missingPreconditions : undefined,
      outcomeDelta: c.outcomeDelta ?? undefined,
      distinctSourceHits: c.distinctSourceHits ?? undefined,
      distinctDomainHits: c.distinctDomainHits ?? undefined,
      ruleScore: c.ruleScore ?? undefined,
      bm25Score: c.bm25Score ?? undefined,
      semanticScore: c.semanticScore ?? undefined,
      habitBoost: c.habitBoost ?? undefined,
      contextBoost: c.contextBoost ?? undefined,
      matched: c.matched
    }))
  };
}

export function matchCapabilities(
  rawPrompt,
  {
    rulesConfig = null,
    learnedRules = null,
    bm25Index = null,
    fastPathMap = null,
    workspaceOverlay = null,
    workspaceContext = null,
    usageMemory = null,
    activeSessionSkills = [],
    isFollowUpToPendingGoal = false,
    maxCandidates = 3,
    fastPathOnly = false,
    precomputedIntent = null,
    precomputedRuleResult = null,
    cwd = null,
    taskSignals = null,
    outcomeEvents = null,
    rankingWeights = null
  } = {}
) {
  const start = performance.now();
  const prompt = boundPromptForRouting(rawPrompt);
  const intent = precomputedIntent || assessPromptIntent(prompt);
  const rawNorm = normalizeText(prompt);

  if (intent.mode === "simple" || !rawNorm || isSimpleTurn(rawNorm)) {
    const simpleOut = {
      simpleTurn: true,
      intentMode: "simple",
      suppressedTerms: [],
      level: "NONE",
      phase: "SIMPLE_TURN",
      candidates: [],
      matchedPlugins: [],
      matchedMcps: [],
      recommendedTools: [],
      clarification: null,
      playbooks: [],
      guardrails: [],
      marketplaceHints: [],
      projectType: workspaceContext?.projectType || "generic",
      breakdown: finalizeBreakdown([], intent),
      latencyMs: Number((performance.now() - start).toFixed(2))
    };
    if (fastPathOnly) {
      simpleOut.precomputedIntent = intent;
      simpleOut.precomputedRuleResult = null;
    }
    return simpleOut;
  }

  const knownPostings = bm25Index?.postings || null;
  const isNonActionable =
    (intent.mode === "conversational_meta" || intent.mode === "advisory") && !intent.hasConcreteTechAnchor;
  const limit = rulesConfig?.max_candidates || maxCandidates;

  let enrichedPrompt;
  let rulePrompt;
  let merged;
  let guardrails;
  let playbooks;

  if (precomputedRuleResult) {
    enrichedPrompt = precomputedRuleResult.enrichedPrompt;
    rulePrompt = precomputedRuleResult.rulePrompt;
    merged = new Map(
      (precomputedRuleResult.rawRuleHits || []).map((c) => [c.id, { ...c, matched: [...(c.matched || [])] }])
    );
    playbooks = (precomputedRuleResult.rawPlaybooks || []).map((p) => ({ ...p }));
    guardrails = (precomputedRuleResult.rawGuardrails || []).map((g) => ({ ...g }));

    if (workspaceContext?.teamPolicy?.guardrails && !precomputedRuleResult.evaluatedTeamPolicyGuardrails) {
      for (const guard of workspaceContext.teamPolicy.guardrails) {
        const { score, matched } = scoreRuleTriggers(guard.triggers, enrichedPrompt, {
          allowFuzzy: !intent.disableFuzzyTypo
        });
        if (score > 0) {
          guardrails.push({
            id: guard.id,
            level: guard.level || "WARN",
            message: guard.message,
            matched
          });
        }
      }
    }
  } else {
    enrichedPrompt = enrichNormalizedPromptForRules(prompt, { intent, knownPostings });
    rulePrompt = buildRulePrompt(enrichedPrompt, intent.suppressedTerms);
    const fuzzyRuleWords = !intent.disableFuzzyTypo ? extractFuzzyPromptWords(rulePrompt) : [];
    const fuzzyEnrichedWords = !intent.disableFuzzyTypo ? extractFuzzyPromptWords(enrichedPrompt) : [];
    merged = new Map();
    guardrails = [];
    playbooks = [];

    if (rulesConfig) {
      for (const rule of rulesConfig.rules || []) {
        if (rule.requireActionable && intent.mode !== "actionable" && !intent.hasConcreteTechAnchor) {
          continue;
        }
        const { score, kwHits, patScore, matched } = scoreRuleTriggers(rule.triggers, rulePrompt, {
          suppressedTerms: intent.suppressedTerms,
          allowFuzzy: !intent.disableFuzzyTypo,
          fuzzyWords: fuzzyRuleWords
        });
        if (score > 0) {
          if (isNonActionable && patScore === 0 && kwHits < 2) continue;
          const boost = rule.memory_named ? 4 : 0;
          const total =
            patScore >= 2 || kwHits >= 2
              ? Number((20 + score * 3 + (rule.priority || 5) * 0.5 + boost).toFixed(3))
              : Number((15 + (rule.priority || 5) * 0.5 + boost).toFixed(3));
          merged.set(rule.id, {
            id: rule.id,
            kind: rule.kind || "skill",
            level: rule.level || "SUGGEST",
            reason: rule.reason || "",
            score: total,
            ruleScore: total,
            source: "rule",
            matched
          });
        }
      }
      for (const pb of rulesConfig.playbooks || []) {
        const { score, kwHits, patScore, matched } = scoreRuleTriggers(pb.triggers, rulePrompt, {
          suppressedTerms: intent.suppressedTerms,
          allowFuzzy: !intent.disableFuzzyTypo,
          fuzzyWords: fuzzyRuleWords
        });
        if (score > 0 && (!isNonActionable || patScore >= 2 || kwHits >= 2)) {
          playbooks.push({
            id: pb.id,
            name: pb.name || pb.id,
            steps: pb.steps || [],
            reason: pb.reason || "",
            matched
          });
        }
      }
      for (const guard of rulesConfig.guardrails || []) {
        // Guardrails run on enrichedPrompt (GUARDRAIL_PROTECTED_TERMS are never suppressed by intent.mjs)
        const { score, matched } = scoreRuleTriggers(guard.triggers, enrichedPrompt, {
          allowFuzzy: !intent.disableFuzzyTypo,
          fuzzyWords: fuzzyEnrichedWords
        });
        if (score > 0) {
          guardrails.push({
            id: guard.id,
            level: guard.level || "WARN",
            message: guard.message,
            matched
          });
        }
      }
    }

    if (learnedRules && Array.isArray(learnedRules.rules)) {
      for (const rule of learnedRules.rules) {
        if (rule.requireActionable && intent.mode !== "actionable" && !intent.hasConcreteTechAnchor) {
          continue;
        }
        const minKw = rule.min_keyword_hits || ((rule.triggers?.keywords?.length || 0) >= 2 ? 2 : 1);
        const { score, kwHits, patScore, matched } = scoreRuleTriggers(rule.triggers, rulePrompt, {
          minKeywordHits: minKw,
          suppressedTerms: intent.suppressedTerms,
          allowFuzzy: !intent.disableFuzzyTypo,
          fuzzyWords: fuzzyRuleWords
        });
        if (score > 0) {
          if (isNonActionable && patScore === 0 && kwHits < 2) continue;
          const total =
            patScore >= 2 || kwHits >= 2
              ? Number((22 + score * 3.5 + (rule.priority || 9) * 0.5).toFixed(3))
              : Number((16 + (rule.priority || 9) * 0.5).toFixed(3));
          if (merged.has(rule.id)) {
            const existing = merged.get(rule.id);
            existing.score = Number(Math.max(existing.score, total).toFixed(3));
            existing.ruleScore = existing.score;
            existing.source = `${existing.source}+learned`;
          } else {
            merged.set(rule.id, {
              id: rule.id,
              kind: rule.kind || "skill",
              level: rule.level || "SUGGEST",
              reason: rule.reason || "Auto-learned from user feedback",
              score: total,
              ruleScore: total,
              source: "learned",
              matched
            });
          }
        }
      }
    }

    // Evaluate team project policy guardrails from `.search-first.json` if present
    if (workspaceContext?.teamPolicy?.guardrails) {
      for (const guard of workspaceContext.teamPolicy.guardrails) {
        const { score, matched } = scoreRuleTriggers(guard.triggers, enrichedPrompt, {
          allowFuzzy: !intent.disableFuzzyTypo
        });
        if (score > 0) {
          guardrails.push({
            id: guard.id,
            level: guard.level || "WARN",
            message: guard.message,
            matched
          });
        }
      }
    }
  }

  const rawRuleResult = fastPathOnly
    ? {
        enrichedPrompt,
        rulePrompt,
        rawRuleHits: [...merged.values()].map((c) => ({ ...c, matched: [...(c.matched || [])] })),
        rawPlaybooks: playbooks.map((p) => ({ ...p })),
        rawGuardrails: guardrails.map((g) => ({ ...g })),
        evaluatedTeamPolicyGuardrails: Boolean(workspaceContext?.teamPolicy?.guardrails)
      }
    : null;

  const structuredTokens =
    !fastPathOnly && (bm25Index || (Array.isArray(workspaceOverlay) && workspaceOverlay.length > 0))
      ? tokenizeStructured(prompt, { expandArabic: true, intent, knownPostings })
      : [];

  if (bm25Index && !fastPathOnly) {
    const bm25Hits = bm25Search(structuredTokens, bm25Index, limit * 3, { intent });
    for (const hit of bm25Hits) {
      if (merged.has(hit.id)) {
        const existing = merged.get(hit.id);
        existing.score = Number((existing.score + hit.score * 0.35).toFixed(3));
        existing.bm25Score = hit.bm25Score;
        existing.distinctSourceHits = hit.distinctSourceHits;
        existing.distinctDomainHits = hit.distinctDomainHits;
        if (hit.explicitIdMatch) existing.explicitIdMatch = true;
        if (hit.hasAnyIdTokenMatch) existing.hasAnyIdTokenMatch = true;
        existing.source = `${existing.source}+bm25`;
        if (!existing.path && hit.path) existing.path = hit.path;
      } else {
        merged.set(hit.id, hit);
      }
    }

    // Ephemeral workspace `.agents/skills/` overlay with source-word attribution & grounding
    if (Array.isArray(workspaceOverlay) && workspaceOverlay.length > 0 && structuredTokens.length > 0) {
      const nonFuzzyQSet = new Set(structuredTokens.filter((t) => t.kind !== "fuzzy").map((t) => t.term));
      for (const wDoc of workspaceOverlay) {
        const wTokenSet = new Set(wDoc.tokens || []);
        const slotMatches = new Map();
        for (const qItem of structuredTokens) {
          if (isNonActionable && GENERIC_IMPROVEMENT_VERBS.has(qItem.term)) continue;
          if (!wTokenSet.has(qItem.term)) continue;
          const isVerb = ACTION_VERBS.has(qItem.term) || GENERIC_IMPROVEMENT_VERBS.has(qItem.term);
          const isDomain = !isVerb && !COMMON_AMBIGUOUS_NOUNS.has(qItem.term) && qItem.kind !== "fuzzy";
          const prev = slotMatches.get(qItem.srcIdx);
          if (!prev) {
            slotMatches.set(qItem.srcIdx, { term: qItem.term, isDomain });
          } else if (isDomain) {
            prev.isDomain = true;
          }
        }
        const distinctSourceHits = slotMatches.size;
        let distinctDomainHits = 0;
        for (const s of slotMatches.values()) {
          if (s.isDomain) distinctDomainHits += 1;
        }
        const cleanWId = String(wDoc.id || "").replace(/^workspace:/, "").toLowerCase();
        const wParts = cleanWId.split(/[^a-z0-9\u0600-\u06ff]+/).filter((p) => p.length >= 2 && !GENERIC_ID_TOKENS.has(p));
        const hasExactMultiId =
          (cleanWId.includes("-") && nonFuzzyQSet.has(cleanWId)) ||
          (wParts.length >= 2 && wParts.every((p) => nonFuzzyQSet.has(p)));
        const grounded = isNonActionable
          ? hasExactMultiId || distinctDomainHits >= 2
          : hasExactMultiId || (distinctSourceHits >= 2 && distinctDomainHits >= 1);

        if (grounded) {
          const uniqHits = [...new Set([...slotMatches.values()].map((v) => v.term))];
          const sc = Number(Math.min(14.5, Math.max(1, distinctSourceHits) * 3.2).toFixed(3));
          if (!merged.has(wDoc.id)) {
            merged.set(wDoc.id, {
              id: wDoc.id,
              kind: "skill",
              path: wDoc.path,
              workspaceOrigin: true,
              level: "SUGGEST",
              reason: wDoc.description || "Workspace skill",
              score: sc,
              distinctSourceHits,
              distinctDomainHits,
              source: "workspace-overlay",
              matched: uniqHits.slice(0, 5)
            });
          }
        }
      }
    }

    const preSemSkills = [...merged.values()].filter((c) => (c.kind || "skill") === "skill");
    const hadSkillBeforeSemantic = preSemSkills.length > 0;
    const topPreSemanticSkillScore = preSemSkills.reduce((m, c) => Math.max(m, c.score || 0), 0);
    const semHits = semanticSearch(prompt, bm25Index, limit * 2, {
      intent,
      enrichedPrompt,
      hasBm25Hits: bm25Hits.length > 0
    });
    for (const hit of semHits) {
      if (merged.has(hit.id)) {
        const existing = merged.get(hit.id);
        existing.score = Number((existing.score + hit.score * 0.2).toFixed(3));
        existing.semanticScore = hit.semanticScore;
        if (!existing.source.includes("semantic")) existing.source = `${existing.source}+semantic`;
        if (!existing.path && hit.path) existing.path = hit.path;
      } else if (
        !hadSkillBeforeSemantic ||
        (hit.domainIdMatch && hit.semanticScore >= 8.5 && topPreSemanticSkillScore < 13.0)
      ) {
        merged.set(hit.id, hit);
      }
    }
  }

  const ctxSkills = new Set(workspaceContext?.boostSkills || []);
  const ctxTags = new Set(workspaceContext?.tags || []);
  const projectType = workspaceContext?.projectType || "generic";

  // Active-Session Topic Continuity
  const rawTokenCount = tokenize(prompt, { expandArabic: false }).length;
  const isIterativeFollowUp = rawTokenCount <= 6 || ITERATIVE_FOLLOWUP_RE.test(prompt);
  const topCurrentScore = [...merged.values()].reduce((m, c) => Math.max(m, c.score), 0);
  if (
    Array.isArray(activeSessionSkills) &&
    activeSessionSkills.length > 0 &&
    isIterativeFollowUp &&
    topCurrentScore < 25 &&
    !isNonActionable
  ) {
    const anchorId = activeSessionSkills[0];
    if (merged.has(anchorId)) {
      const ex = merged.get(anchorId);
      ex.score = Number((ex.score + 5.5).toFixed(3));
      ex.continuityBoost = true;
    } else if (ITERATIVE_FOLLOWUP_RE.test(prompt) && rawTokenCount <= 5) {
      const doc = getDocById(bm25Index, anchorId);
      const ruleDef = rulesConfig?.rules?.find((r) => r.id === anchorId);
      if (doc || ruleDef) {
        merged.set(anchorId, {
          id: anchorId,
          kind: doc?.kind || ruleDef?.kind || "skill",
          path: doc?.path ? decodeCompactPath(doc.path) : null,
          level: "SUGGEST",
          reason: doc?.description || ruleDef?.reason || "Active session skill continuity",
          score: 14.0,
          source: "continuity",
          matched: ["session-continuity"]
        });
      }
    }
  }

  // Phase 1 — Contract-Fit Evaluation & Anti-Trigger Hard Exclusion
  const weights = resolveRankingWeights(rankingWeights || workspaceContext?.teamPolicy?.rankingWeights || null);
  const prunedByContract = [];
  const hasAnyContract =
    !fastPathOnly &&
    ((Array.isArray(bm25Index?.docs) && bm25Index.docs.some((d) => Boolean(d?.contract))) ||
      (Array.isArray(workspaceOverlay) && workspaceOverlay.some((d) => Boolean(d?.contract))));

  if (hasAnyContract && !isNonActionable) {
    const taskState = buildTaskState(prompt, { cwd, workspaceContext, taskSignals });
    const contractDocMap = new Map();
    for (const d of bm25Index?.docs || []) {
      if (d?.contract) contractDocMap.set(d.id, d);
    }
    for (const d of workspaceOverlay || []) {
      if (d?.contract && !contractDocMap.has(d.id)) contractDocMap.set(d.id, d);
    }

    // Evaluate all contracted docs so file_type/error_pattern triggers match even without description token hits
    for (const [docId, doc] of contractDocMap.entries()) {
      const fit = evaluateContractFit(doc.contract, taskState);
      if (fit.excluded) {
        prunedByContract.push({ id: docId, excludedBy: fit.excludedBy, reason: `anti-trigger: ${fit.excludedBy}` });
        merged.delete(docId);
        continue;
      }
      if (fit.hasTriggerHit && fit.fitScore > 0) {
        const contractPriority = Number(((30 + fit.fitScore) * weights.contractWeight).toFixed(3));
        if (merged.has(docId)) {
          const ex = merged.get(docId);
          ex.score = Number((ex.score * weights.lexicalWeight + contractPriority).toFixed(3));
          ex.contractFitScore = fit.fitScore;
          ex.matchedContractClauses = fit.matchedClauses;
          ex.missingPreconditions = fit.missingPreconditions;
          if (!ex.source.includes("contract")) ex.source = `contract+${ex.source}`;
          if (!ex.path && doc.path) ex.path = decodeCompactPath(doc.path);
          if (doc.contractHash) ex.contractHash = doc.contractHash;
          if (doc.skillHash) ex.skillHash = doc.skillHash;
        } else {
          merged.set(docId, {
            id: docId,
            kind: doc.kind || "skill",
            path: doc.path ? decodeCompactPath(doc.path) : null,
            workspaceOrigin: Boolean(doc.workspaceOrigin),
            level: "SUGGEST",
            reason: doc.description || "Matched skill contract",
            score: contractPriority,
            contractFitScore: fit.fitScore,
            matchedContractClauses: fit.matchedClauses,
            missingPreconditions: fit.missingPreconditions,
            contractHash: doc.contractHash,
            skillHash: doc.skillHash,
            source: "contract",
            matched: fit.matchedClauses
          });
        }
      } else if (merged.has(docId) && fit.missingPreconditions.length > 0) {
        const ex = merged.get(docId);
        ex.missingPreconditions = fit.missingPreconditions;
        ex.contractFitScore = fit.fitScore;
        ex.score = Number((ex.score + fit.fitScore).toFixed(3));
      }
    }

    // Also guard any rule-hit doc that declares an anti-trigger
    for (const [candId] of [...merged.entries()]) {
      const doc = contractDocMap.get(candId);
      if (!doc) continue;
      if (prunedByContract.some((p) => p.id === candId)) merged.delete(candId);
    }
  }

  for (const cand of merged.values()) {
    let delta = 0;
    if (ctxSkills.has(cand.id)) {
      delta += 2.5;
      cand.contextBoost = true;
    } else if (ctxTags.size > 0) {
      const idParts = getIdParts(cand.id);
      if (idParts.some((p) => ctxTags.has(p))) {
        delta += 1.5;
        cand.contextBoost = true;
      }
    }
    if (usageMemory) {
      const habit = computeHabitBoost(usageMemory, cand.id, { projectType });
      if (habit !== 0) {
        delta += habit;
        cand.habitBoost = habit;
      }
    }
    if (Array.isArray(outcomeEvents) && outcomeEvents.length > 0) {
      const adj = computeOutcomeAdjustment(outcomeEvents, cand.id, {
        currentSkillHash: cand.skillHash || getDocById(bm25Index, cand.id)?.skillHash || null,
        taskSignals,
        projectType,
        rankingWeights: weights
      });
      if (adj.outcomeDelta !== 0) {
        delta += adj.outcomeDelta;
        cand.outcomeDelta = adj.outcomeDelta;
      }
    }
    if (delta !== 0) {
      cand.score = Number((cand.score + delta).toFixed(3));
    }
  }

  const allRanked = [...merged.values()]
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  // Strict Lane Eligibility for top-3 `candidates`
  const corpusSize = bm25Index?.docCount || bm25Index?.docs?.length || 0;
  const hasAnySkillRanked = allRanked.some((c) => (c.kind || "skill") === "skill");
  const isPrimaryLaneEligible = (c) => {
    const k = c.kind || "skill";
    if (k === "skill") return true;
    if (
      c.source === "rule" ||
      c.source?.startsWith("rule+") ||
      c.source === "learned" ||
      c.source?.startsWith("learned+") ||
      c.explicitIdMatch
    ) {
      return true;
    }
    if (corpusSize < 50 && !hasAnySkillRanked && c.hasAnyIdTokenMatch) {
      return true;
    }
    return false;
  };

  const primaryRanked = allRanked.filter(isPrimaryLaneEligible);

  // Multi-Intent Sub-Goal Coverage + MMR Family-Prefix Diversity
  const subGoals = isNonActionable ? [] : splitSubGoals(prompt);
  const selected = [];
  const selectedIds = new Set();

  if (primaryRanked.length > 0) {
    selected.push(primaryRanked[0]);
    selectedIds.add(primaryRanked[0].id);
  }

  let subGoalAddedCount = 0;
  if (subGoals.length >= 2 && selected.length < limit) {
    for (const clause of subGoals) {
      if (selected.length >= limit) break;
      const clauseIntent = assessPromptIntent(clause);
      if (clauseIntent.mode !== "actionable" && !clauseIntent.hasConcreteTechAnchor) {
        continue;
      }
      const enrichedClause = enrichNormalizedPromptForRules(clause, {
        intent: clauseIntent,
        knownPostings
      });
      const clauseRulePrompt = buildRulePrompt(enrichedClause, clauseIntent.suppressedTerms);

      let bestClauseHit = null;
      let bestClauseScore = 0;

      const allRulesForSubGoal = [
        ...(rulesConfig?.rules || []),
        ...(learnedRules?.rules || [])
      ];
      const prunedIds = new Set(prunedByContract.map((p) => p.id));
      for (const rule of allRulesForSubGoal) {
        if (prunedIds.has(rule.id)) continue;
        if (rule.requireActionable && clauseIntent.mode !== "actionable" && !clauseIntent.hasConcreteTechAnchor) {
          continue;
        }
        const existingCand = merged.get(rule.id);
        if (existingCand && (existingCand.score <= 0 || (existingCand.habitBoost || 0) <= -2.5)) continue;
        const minKw = rule.min_keyword_hits || 1;
        const { score, kwHits, patScore } = scoreRuleTriggers(rule.triggers, clauseRulePrompt, {
          minKeywordHits: minKw,
          suppressedTerms: clauseIntent.suppressedTerms,
          allowFuzzy: !clauseIntent.disableFuzzyTypo
        });
        if (score > 0) {
          const sc =
            patScore >= 2 || kwHits >= 2
              ? 20 + score * 3 + (rule.priority || 5) * 0.5
              : 15 + (rule.priority || 5) * 0.5;
          if (sc > bestClauseScore) {
            bestClauseScore = sc;
            bestClauseHit = existingCand || {
              id: rule.id,
              kind: rule.kind || "skill",
              level: rule.level || "SUGGEST",
              reason: rule.reason || "",
              score: sc,
              ruleScore: sc,
              source: "subgoal-rule",
              matched: [clause]
            };
          }
        }
      }
      if (!bestClauseHit && bm25Index) {
        const cToks = tokenizeStructured(clause, {
          expandArabic: true,
          intent: clauseIntent,
          knownPostings
        });
        const cHits = bm25Search(cToks, bm25Index, 3, { intent: clauseIntent }).filter((h) => {
          if ((h.kind || "skill") !== "skill") return false;
          const ex = merged.get(h.id);
          return !ex || (ex.score > 0 && (ex.habitBoost || 0) > -2.5);
        });
        if (cHits.length > 0) {
          bestClauseHit = merged.get(cHits[0].id) || cHits[0];
        }
      }
      if (bestClauseHit && isPrimaryLaneEligible(bestClauseHit) && !selectedIds.has(bestClauseHit.id)) {
        selected.push(bestClauseHit);
        selectedIds.add(bestClauseHit.id);
        subGoalAddedCount++;
      }
    }
  }

  // Fill remaining slots with MMR Family-Prefix Diversity
  if (selected.length < limit && primaryRanked.length > selected.length) {
    const usedFamilies = new Set(selected.map((c) => getSkillFamily(c.id)));
    const remaining = primaryRanked
      .filter((c) => !selectedIds.has(c.id))
      .map((c) => {
        const fam = getSkillFamily(c.id);
        const dupPenalty = usedFamilies.has(fam) ? 3.8 : 0;
        return { cand: c, fam, mmrScore: c.score - dupPenalty };
      })
      .sort((a, b) => b.mmrScore - a.mmrScore || a.cand.id.localeCompare(b.cand.id));

    for (const item of remaining) {
      if (selected.length >= limit) break;
      selected.push(item.cand);
      selectedIds.add(item.cand.id);
      usedFamilies.add(item.fam);
    }
  }

  const candidates = selected.slice(0, limit);
  for (const c of candidates) {
    if (!c.path) {
      if (fastPathMap?.paths?.[c.id]) {
        c.path = decodeCompactPath(fastPathMap.paths[c.id]);
      } else if (bm25Index && Array.isArray(bm25Index.docs)) {
        const doc = getDocById(bm25Index, c.id);
        if (doc?.path) c.path = decodeCompactPath(doc.path);
      }
    }
  }
  const topIds = new Set(candidates.map((c) => c.id));
  const matchedPlugins = allRanked.filter((c) => c.kind === "plugin" && !topIds.has(c.id)).slice(0, 2);
  const matchedMcps = allRanked.filter((c) => c.kind === "mcp" && !topIds.has(c.id)).slice(0, 2);

  const top1 = candidates[0];
  const top2 = candidates[1];
  const dominant = Boolean(top1 && top1.score >= 22 && (!top2 || top1.score - top2.score >= 6));
  const explanation = top1 ? explainContractPick(top1, top2 || null, prunedByContract) : "";
  if (top1 && !top1.explanation) top1.explanation = explanation;

  const runHeavyPost = !fastPathOnly || (dominant && top1.score >= 24 && subGoalAddedCount === 0);
  const marketplaceHints = !runHeavyPost || isNonActionable ? [] : detectMarketplaceHints(rulePrompt, bm25Index);
  const scopeInfo = runHeavyPost
    ? assessAmbiguity(prompt, { isFollowUpToPendingGoal })
    : { phase: "PHASE_2_EXECUTE", recommendedTools: [], isAmbiguous: false };

  let level = "NONE";
  for (const c of [...candidates, ...matchedPlugins, ...matchedMcps]) {
    if ((LEVEL_RANK[c.level] || 1) > (LEVEL_RANK[level] || 0)) level = c.level;
  }
  for (const g of guardrails) {
    if ((LEVEL_RANK[g.level] || 2) > (LEVEL_RANK[level] || 0)) level = g.level;
  }

  const out = {
    simpleTurn: false,
    intentMode: intent.mode,
    suppressedTerms: [...intent.suppressedTerms],
    level,
    dominant,
    subGoals: subGoalAddedCount >= 1 ? subGoals : undefined,
    phase: scopeInfo.phase,
    candidates,
    matchedPlugins,
    matchedMcps,
    recommendedTools: scopeInfo.recommendedTools,
    clarification: scopeInfo.isAmbiguous
      ? { domain: scopeInfo.domain, questions: scopeInfo.questions }
      : null,
    playbooks,
    guardrails,
    marketplaceHints,
    projectType,
    explanation: explanation || undefined,
    prunedByContract: prunedByContract.length > 0 ? prunedByContract : undefined,
    breakdown: finalizeBreakdown(candidates, intent, { prunedByContract, explanation }),
    latencyMs: Number((performance.now() - start).toFixed(2))
  };
  if (fastPathOnly) {
    out.precomputedIntent = intent;
    out.precomputedRuleResult = rawRuleResult;
  }
  return out;
}
