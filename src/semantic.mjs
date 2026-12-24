/**
 * Local Semantic Engine (v13.2.0 — Structured Semantic Frames & On-the-Fly Char N-Grams).
 *
 * Upgrades v6.0 flat concept bags:
 *  1. Structured `SEMANTIC_FRAMES`: Separates Domain/Artifact Frames (29 canonical bilingual
 *     domain concepts) from Action/Symptom Modifiers (`fix`, `slow`, `ugly`, `create`, `audit`,
 *     `download`, `docs`, `improve`). Modifier-only overlap NEVER passes `scoreSemanticFrames`.
 *  2. Poisoned entries removed (`"اضافه"`, `"docusign"` from `pdf_office`, `"مشكله"` from `debugging`,
 *     `"تطوير"`/`"writing"` from `skill_authoring`).
 *  3. On-the-Fly Character 3/4-Gram Cosine (`computeCharNgramVector`, `charNgramCosine`):
 *     Typo-resilient rescoring on shortlisted `doc.id + doc.description` in <1.2ms without
 *     bloating `skill-index.json`.
 *  4. Preserves `CONCEPT_CLUSTERS`, `computeConceptProfile`, `conceptSimilarity`,
 *     `computeLatinSimHash`, `simHashSimilarity`, `computeLocalVector`, `cosineSimilarity`,
 *     and `embedWithOllama` for full backwards compatibility.
 */

import { normalizeText, tokenize } from "./normalize.mjs";
import { boundPromptForRouting } from "./security.mjs";

export const SEMANTIC_FRAMES = {
  domains: [
    {
      id: 0,
      name: "logo",
      terms: ["logo", "brand", "wordmark", "monogram", "favicon", "svg", "identity", "brandmark", "لوجو", "شعار", "هويه", "براند", "لوغو", "логотип", "logotipo"]
    },
    {
      id: 1,
      name: "ui_frontend",
      terms: ["ui", "ux", "frontend", "interface", "landing", "dashboard", "layout", "css", "tailwind", "shadcn", "unslop", "component", "components", "responsive", "navbar", "hero", "واجهه", "تصميم", "موقع", "داشبورد", "هبوط", "لاندنج", "ملخبط", "وحش", "زحمه", "صفحه", "تجميل", "روق", "дизайн", "tasarim", "diseno"]
    },
    {
      id: 2,
      name: "video_motion",
      terms: ["video", "reel", "reels", "short", "shorts", "remotion", "ffmpeg", "motion", "animate", "animation", "captions", "subtitle", "subtitles", "storyboard", "timeline", "فيديو", "ريل", "ريلز", "مونتاج", "موشن", "تحريك", "انيميشن"]
    },
    {
      id: 3,
      name: "pdf_office",
      terms: ["pdf", "docx", "word", "document", "form", "forms", "redact", "merge", "split", "ocr", "acrobat", "وورد", "مستند"]
    },
    {
      id: 4,
      name: "slides",
      terms: ["slides", "presentation", "deck", "keynote", "pptx", "powerpoint", "pitch", "gslides", "عرض", "شرائح", "برزنتيشن", "بوربوينت"]
    },
    {
      id: 5,
      name: "debugging",
      terms: ["debug", "debugger", "bug", "crash", "crashes", "crashing", "exception", "stacktrace", "traceback", "diagnose", "crashlytics", "breakpoint", "segfault", "deadlock", "deadlocks", "unhandled", "rejection", "rejections", "typeerror", "referenceerror", "syntaxerror", "خطا", "عطل", "باج", "ديباج", "كراش", "بيقفل", "يقفل", "بايظ", "ضارب"]
    },
    {
      id: 6,
      name: "code_review",
      terms: ["review", "diff", "branch", "pr", "pull-request", "refactor", "slop", "lint", "linter", "codebase", "مراجعه", "راجع", "افحص", "فحص", "تنظيف"]
    },
    {
      id: 7,
      name: "perf",
      terms: ["performance", "optimize", "optimization", "profiling", "profiler", "fps", "latency", "throughput", "bottleneck", "bundle", "lag", "laggy", "freeze", "freezes", "hangs", "slow", "تقيل", "بطيء", "بيهنج", "بيعلق", "اداء"]
    },
    {
      id: 8,
      name: "security",
      terms: ["security", "vulnerability", "vulnerabilities", "vulnerable", "xss", "csrf", "sqli", "injection", "auth", "authentication", "encrypt", "encryption", "pentest", "hardening", "owasp", "امان", "امني", "امنيه", "ثغره", "ثغرات", "اختراق", "تشفير", "حمايه", "مصادقه", "اوواسب", "اواسب", "sicherheit", "securite", "faille", "failles", "seguridad", "безопасность"]
    },
    {
      id: 9,
      name: "reverse_eng",
      terms: ["reverse-engineer", "reverse-engineering", "reverse", "decompile", "decompiler", "apk", "asar", "electron", "macho", "disassemble", "disassembly", "ghidra", "ida", "hopper", "rea", "هندسه", "عكسيه", "تفكيك", "فكك"]
    },
    {
      id: 10,
      name: "testing",
      terms: ["test", "tests", "tdd", "unit", "e2e", "playwright", "vitest", "jest", "pytest", "assert", "verify", "coverage", "spec", "اختبار", "تست", "تحقق", "тест", "prueba"]
    },
    {
      id: 11,
      name: "3d_webgl",
      terms: ["3d", "threejs", "webgl", "shader", "shaders", "glsl", "blender", "glb", "gltf", "mesh", "raymarch", "caustics", "pbr", "ثري", "بلندر", "مجسم", "شيدر"]
    },
    {
      id: 12,
      name: "games_vfx",
      terms: ["game", "games", "godot", "arpg", "combat", "enemy", "sprite", "pixel", "vfx", "terrain3d", "لعبه", "بكسل", "جودوت", "spiel", "oyun", "игра"]
    },
    {
      id: 13,
      name: "audio_speech",
      terms: ["audio", "speech", "tts", "voice", "voiceover", "music", "narration", "podcast", "wispr", "elevenlabs", "صوت", "موسيقي", "نطق", "تعليق", "بودكاست"]
    },
    {
      id: 14,
      name: "image_design",
      terms: ["image", "photo", "illustration", "poster", "thumbnail", "upscale", "inpaint", "canva", "figma", "mobbin", "صوره", "بوستر", "كانفا", "فيجما"]
    },
    {
      id: 15,
      name: "data_bi",
      terms: ["analytics", "chart", "charts", "visualization", "metrics", "looker", "bigquery", "bi", "تحليل", "تقرير", "احصائيات", "رسم", "مخطط"]
    },
    {
      id: 16,
      name: "db_firebase",
      terms: ["database", "sql", "postgres", "postgresql", "mysql", "sqlite", "firestore", "firebase", "alloydb", "spanner", "bigtable", "migration", "schema", "داتابيز", "فايرستور", "فايربيس", "فايربيز"]
    },
    {
      id: 17,
      name: "seo_search",
      terms: ["seo", "sitemap", "ranking", "serp", "geo", "aeo", "canonical", "opengraph", "سيو", "ارشفه"]
    },
    {
      id: 18,
      name: "ship_deploy",
      terms: ["publish", "deploy", "release", "npm", "github", "hosting", "docker", "container", "kubernetes", "helm", "cloudflare", "netlify", "انشر", "نشر", "اطلاق", "استضافه", "دوكر"]
    },
    {
      id: 19,
      name: "delete_clean",
      terms: ["delete", "remove", "uninstall", "wipe", "purge", "احذف", "امسح", "فرمت"]
    },
    {
      id: 20,
      name: "network_wifi",
      terms: ["wifi", "router", "network", "ping", "lte", "5g", "dns", "vpn", "واي", "راوتر", "شبكه", "بنج"]
    },
    {
      id: 21,
      name: "python",
      terms: ["python", "uv", "ruff", "pip", "virtualenv", "conda", "بايثون"]
    },
    {
      id: 22,
      name: "skill_authoring",
      terms: ["skills-audit", "skill-creator", "writing-skills", "skill.md", "frontmatter", "مهاره", "مهارات", "سكيلز"]
    },
    {
      id: 23,
      name: "bio_chem_lit",
      terms: ["pubmed", "arxiv", "biorxiv", "medrxiv", "openalex", "europepmc", "citation", "citations", "chembl", "rdkit", "pubchem", "ic50", "molecule", "smiles", "taxonomy", "uberon", "ورقه", "علمي", "مرجع", "استشهاد", "مركب", "كيمياء"]
    },
    {
      id: 24,
      name: "workspace_google",
      terms: ["gmail", "gcalendar", "gdocs", "gdrive", "gsheets", "calendar", "meeting", "email", "inbox", "جيميل", "تقويم", "اجتماع", "ايميل"]
    },
    {
      id: 25,
      name: "spreadsheet",
      terms: ["excel", "xlsx", "spreadsheet", "spreadsheets", "csv", "gsheets", "workbook", "worksheet", "pivot", "اكسل", "جدول", "شيت"]
    },
    {
      id: 26,
      name: "bio_pdb",
      terms: ["pdb", "rcsb", "protein", "proteins", "alphafold", "crystallography", "crystal", "biomolecular", "biomolecule", "hemoglobin", "uniprot", "foldseek", "interpro", "pymol", "molstar", "بروتين"]
    },
    {
      id: 27,
      name: "bio_variants",
      terms: ["clinvar", "gnomad", "dbsnp", "ensembl", "genomics", "variant", "variants", "allele", "brca1", "pathogenic", "alphagenome", "gtex", "jaspar", "ucsc", "encode", "جين", "جينات"]
    },
    {
      id: 28,
      name: "docusign",
      terms: ["docusign", "esignature", "envelope", "envelopes", "signer", "signers"]
    }
  ],
  modifiers: {
    fix: ["fix", "repair", "solve", "patch", "resolve", "صلح", "ظبط", "تصليح", "تصليحات", "حل"],
    slow: ["slow", "lag", "laggy", "freeze", "hang", "sluggish", "بطيء", "تقيل", "بيهنج", "بيعلق", "سرعه", "بسرعه", "سرعته", "سرعتها"],
    ugly: ["ugly", "slop", "generic", "messy", "cluttered", "وحش", "ملخبط", "زحمه", "عشوائي"],
    create: ["create", "build", "make", "generate", "design", "write", "اعمل", "ابني", "انشئ", "صمم", "اكتب"],
    audit: ["audit", "check", "inspect", "review", "scan", "analyze", "verifier", "افحص", "فحص", "راجع", "مراجعه", "شوف"],
    download: ["download", "fetch", "get", "retrieve", "pull", "export", "حمل", "نزل", "استخرج", "جيب"],
    docs: ["docs", "documentation", "reference", "references", "api", "guide", "manual", "example", "examples", "توثيق", "شرح"],
    improve: ["improve", "upgrade", "enhance", "better", "develop", "optimize", "تطوير", "تحسين", "طور", "حسن", "افضل"],
    error: ["error", "issue", "problem", "failure", "fail", "fails"],
    binary: ["binary", "binaries"]
  }
};

// Polysemous single-word terms that must NEVER corroborate a domain frame alone without a 2nd domain token
const WEAK_SINGLE_DOMAIN_TERMS = new Set([
  "reverse", "electron", "form", "forms", "word", "short", "shorts", "pitch",
  "branch", "review", "test", "tests", "verify", "spec", "unit", "mesh",
  "game", "image", "photo", "chart", "metrics", "sql", "publish", "release",
  "delete", "remove", "network", "email", "meeting", "calendar", "hook", "hooks",
  "slow", "freeze", "hangs", "lag", "bundle", "error", "امني", "امنيه"
]);

// Backwards-compatible cluster array aligned 1:1 with SEMANTIC_FRAMES.domains
export const CONCEPT_CLUSTERS = SEMANTIC_FRAMES.domains.map((f) => f.terms);

// Token -> list of domain frame indices & modifier names (lazy-initialized on first frame call)
let _tokenConcepts = null;
let _tokenModifiers = null;

function ensureFrameTables() {
  if (_tokenConcepts && _tokenModifiers) {
    return { tokenConcepts: _tokenConcepts, tokenModifiers: _tokenModifiers };
  }
  const tc = new Map();
  for (const frame of SEMANTIC_FRAMES.domains) {
    for (const w of frame.terms) {
      const nw = normalizeText(w);
      if (!nw) continue;
      const list = tc.get(nw) || [];
      if (!list.includes(frame.id)) list.push(frame.id);
      tc.set(nw, list);
    }
  }
  const tm = new Map();
  for (const [modName, terms] of Object.entries(SEMANTIC_FRAMES.modifiers)) {
    for (const w of terms) {
      const nw = normalizeText(w);
      if (!nw) continue;
      const list = tm.get(nw) || [];
      if (!list.includes(modName)) list.push(modName);
      tm.set(nw, list);
    }
  }
  _tokenConcepts = tc;
  _tokenModifiers = tm;
  return { tokenConcepts: _tokenConcepts, tokenModifiers: _tokenModifiers };
}

const NGRAM_STOPWORDS = new Set([
  "the", "and", "for", "with", "use", "used", "using", "when", "this", "that",
  "from", "into", "your", "you", "can", "are", "was", "have", "has", "not", "all"
]);

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Extracts structured domain-frame & modifier-frame signals from arbitrary text.
 * Domain scoring NEVER uses `expandArabic: true` explosion so one word cannot inflate 5x;
 * only direct domain/stem tokens (with single-hit fallback for Franco/transliterated tokens) count.
 */
export function extractFrameSignals(text) {
  const norm = normalizeText(boundPromptForRouting(text, 2000));
  if (!norm) {
    return { domainProfile: [], domainNames: [], domainHits: new Map(), modifierNames: [], modifierHits: new Map() };
  }

  const { tokenConcepts, tokenModifiers } = ensureFrameTables();
  const baseTokens = tokenize(norm, { expandArabic: false });
  // Also preserve dotted/compound tokens (e.g. `skill.md`, `next.js`) for exact frame lookup
  const rawParts = norm.split(/[\s,;()[\]{}"']+/).filter((t) => t.length >= 2);
  const candidateTokens = [...new Set([...baseTokens, ...rawParts])];
  if (/\breverse\s+engineer(?:ing|ed|s)?\b/.test(norm)) {
    candidateTokens.push("reverse-engineer");
  }
  if (
    /\b(?:creat(?:e|ing)|edit(?:ing)?|writ(?:e|ing)|author(?:ing)?)\s+(?:new\s+|existing\s+|agent\s+)?skills?\b/.test(
      norm
    )
  ) {
    candidateTokens.push("writing-skills", "skill-creator", "skills-audit", "skill.md", "frontmatter");
  }

  const domainCounts = new Map();
  const domainHits = new Map();
  const modifierHits = new Map();

  for (const tok of candidateTokens) {
    const cList = tokenConcepts.get(tok);
    if (cList) {
      for (const cid of cList) {
        let hitSet = domainHits.get(cid);
        if (!hitSet) {
          hitSet = new Set();
          domainHits.set(cid, hitSet);
        }
        if (!hitSet.has(tok)) {
          hitSet.add(tok);
          domainCounts.set(cid, (domainCounts.get(cid) || 0) + 1);
        }
      }
    } else if (/^[a-z0-9_-]{3,}$/.test(tok)) {
      // Single-hit fallback for Franco-Arab / multilingual transliterated tokens
      const expanded = tokenize(tok, { expandArabic: true });
      let matchedFallback = false;
      for (const expTok of expanded) {
        if (expTok === tok) continue;
        const expList = tokenConcepts.get(expTok);
        if (expList && expList.length > 0) {
          const cid = expList[0];
          let hitSet = domainHits.get(cid);
          if (!hitSet) {
            hitSet = new Set();
            domainHits.set(cid, hitSet);
          }
          if (!hitSet.has(tok)) {
            hitSet.add(tok);
            domainCounts.set(cid, (domainCounts.get(cid) || 0) + 1);
          }
          matchedFallback = true;
          break;
        }
      }
      if (!matchedFallback) {
        for (const expTok of expanded) {
          const mList = tokenModifiers.get(expTok);
          if (mList) {
            for (const m of mList) {
              let ms = modifierHits.get(m);
              if (!ms) {
                ms = new Set();
                modifierHits.set(m, ms);
              }
              ms.add(tok);
            }
          }
        }
      }
    }

    const mList = tokenModifiers.get(tok);
    if (mList) {
      for (const modName of mList) {
        let ms = modifierHits.get(modName);
        if (!ms) {
          ms = new Set();
          modifierHits.set(modName, ms);
        }
        ms.add(tok);
      }
    }
  }

  let domainProfile = [];
  if (domainCounts.size > 0) {
    let normSq = 0;
    for (const val of domainCounts.values()) normSq += val * val;
    const inv = 1 / Math.sqrt(normSq);
    domainProfile = [...domainCounts.entries()]
      .map(([id, val]) => [id, Math.round(val * inv * 1000) / 1000])
      .sort((a, b) => a[0] - b[0]);
  }

  const domainNames = domainProfile.map(([id]) => SEMANTIC_FRAMES.domains[id]?.name || `domain_${id}`);
  const modifierNames = [...modifierHits.keys()].sort();

  return { domainProfile, domainNames, domainHits, modifierNames, modifierHits };
}

/**
 * Extracts active domain concept IDs and their L2-normalized weights as a sparse array.
 * Compact format for JSON index: `[[conceptId, weight], ...]`.
 */
export function computeConceptProfile(text) {
  return extractFrameSignals(text).domainProfile;
}

/**
 * Computes cosine similarity between two sparse concept profiles `[[id, weight], ...]`.
 * Returns `{ similarity, sharedConcepts }`. If `sharedConcepts === 0`, similarity is strictly `0`.
 */
export function conceptSimilarity(profA, profB) {
  if (!Array.isArray(profA) || !Array.isArray(profB) || profA.length === 0 || profB.length === 0) {
    return { similarity: 0, sharedConcepts: 0 };
  }
  let i = 0;
  let j = 0;
  let dot = 0;
  let shared = 0;
  while (i < profA.length && j < profB.length) {
    const [idA, wA] = profA[i];
    const [idB, wB] = profB[j];
    if (idA === idB) {
      dot += wA * wB;
      shared++;
      i++;
      j++;
    } else if (idA < idB) {
      i++;
    } else {
      j++;
    }
  }
  return { similarity: Number(dot.toFixed(4)), sharedConcepts: shared };
}

/**
 * Structured Semantic Frame Evaluator (using precomputed query signals `qSignals`):
 * Requires domain-frame corroboration — modifier-only overlap (e.g. "fix", "improve", "audit")
 * ALWAYS returns `{ score: 0, corroborated: false }`.
 * Accepts `docProfile` as either a sparse `[[id, weight], ...]` array, a `{ concepts }` doc, or raw text.
 */
export function scoreSemanticFramesFromSignals(qSignals, docProfile) {
  if (!qSignals || !Array.isArray(qSignals.domainProfile) || qSignals.domainProfile.length === 0) {
    return {
      score: 0,
      similarity: 0,
      sharedDomains: 0,
      sharedDomainNames: [],
      sharedModifiers: [],
      corroborated: false
    };
  }
  ensureFrameTables();

  let docDomainProfile = [];
  let docModifierNames = [];
  if (Array.isArray(docProfile)) {
    docDomainProfile = docProfile;
  } else if (typeof docProfile === "string") {
    const dSignals = extractFrameSignals(docProfile);
    docDomainProfile = dSignals.domainProfile;
    docModifierNames = dSignals.modifierNames;
  } else if (docProfile && typeof docProfile === "object") {
    if (Array.isArray(docProfile.domainProfile)) docDomainProfile = docProfile.domainProfile;
    else if (Array.isArray(docProfile.concepts)) docDomainProfile = docProfile.concepts;
    else if (Array.isArray(docProfile.domains)) docDomainProfile = docProfile.domains;
    if (Array.isArray(docProfile.modifierNames)) docModifierNames = docProfile.modifierNames;
  }

  const { similarity, sharedConcepts } = conceptSimilarity(qSignals.domainProfile, docDomainProfile);
  if (sharedConcepts === 0) {
    return {
      score: 0,
      similarity: 0,
      sharedDomains: 0,
      sharedDomainNames: [],
      sharedModifiers: [],
      corroborated: false
    };
  }

  const docIds = new Set(docDomainProfile.map(([id]) => id));
  const sharedDomainIds = qSignals.domainProfile.filter(([id]) => docIds.has(id)).map(([id]) => id);
  const sharedDomainNames = sharedDomainIds.map((id) => SEMANTIC_FRAMES.domains[id]?.name || `domain_${id}`);
  const sharedModifiers = qSignals.modifierNames.filter((m) => docModifierNames.includes(m));

  const sharedMatchedTokens = [];
  for (const id of sharedDomainIds) {
    const hitSet = qSignals.domainHits.get(id);
    if (hitSet) sharedMatchedTokens.push(...hitSet);
  }
  const sharedQueryDomainTokens = sharedMatchedTokens.length;
  const hasStrongDomainToken = sharedMatchedTokens.some((t) => !WEAK_SINGLE_DOMAIN_TERMS.has(t));
  const hasModifierCorroboration =
    sharedQueryDomainTokens === 1 &&
    !hasStrongDomainToken &&
    sharedModifiers.length >= 1 &&
    sharedModifiers.some((m) => m === "audit" || m === "fix");

  const corroborated =
    (sharedConcepts >= 2 && similarity >= 0.5 && (sharedQueryDomainTokens >= 2 || hasStrongDomainToken)) ||
    (sharedConcepts >= 1 &&
      similarity >= 0.65 &&
      (sharedQueryDomainTokens >= 2 ||
        hasModifierCorroboration ||
        (hasStrongDomainToken && (similarity >= 0.72 || sharedModifiers.length >= 1 || qSignals.modifierNames.length >= 1))));

  const score = corroborated
    ? Number(Math.min(10.5, similarity * 8.5 + Math.min(2, sharedConcepts - 1) * 1.0 + Math.min(1, sharedModifiers.length * 0.35)).toFixed(3))
    : 0;

  return {
    score,
    similarity,
    sharedDomains: sharedConcepts,
    sharedDomainNames,
    sharedModifiers,
    corroborated
  };
}

/**
 * Structured Semantic Frame Evaluator:
 * Requires domain-frame corroboration — modifier-only overlap (e.g. "fix", "improve", "audit")
 * ALWAYS returns `{ score: 0, corroborated: false }`.
 * Accepts `docProfile` as either a sparse `[[id, weight], ...]` array, a `{ concepts }` doc, or raw text.
 */
export function scoreSemanticFrames(queryText, docProfile) {
  const qSignals = extractFrameSignals(queryText);
  return scoreSemanticFramesFromSignals(qSignals, docProfile);
}

const NGRAM_CHAR_BUF = new Uint8Array(96);

/**
 * Computes an L2-normalized sparse character 3-gram & 4-gram vector (`Map<number, number>`)
 * on normalized Latin/alphanumeric tokens for fast on-the-fly typo-resilient rescoring (<1.2ms for ~50 docs).
 * Uses collision-free base-40 integer packing (zero heap array/string allocations per word).
 */
export function computeCharNgramVector(text) {
  const counts = new Map();
  if (!text) return counts;
  const s = String(text);
  const len = Math.min(s.length, 600);
  let wLen = 0;
  let normSq = 0;

  const flushWord = (startIdx) => {
    if (wLen < 3 || wLen > 92) {
      wLen = 0;
      return;
    }
    if (wLen <= 5 && NGRAM_STOPWORDS.has(s.slice(startIdx, startIdx + wLen).toLowerCase())) {
      wLen = 0;
      return;
    }
    NGRAM_CHAR_BUF[0] = 37;
    NGRAM_CHAR_BUF[wLen + 1] = 38;
    const pLen = wLen + 2;

    for (let i = 0; i <= pLen - 3; i++) {
      const k3 = (NGRAM_CHAR_BUF[i] * 1600 + NGRAM_CHAR_BUF[i + 1] * 40 + NGRAM_CHAR_BUF[i + 2]) * 2;
      const prev = counts.get(k3) || 0;
      const next = prev + 0.85;
      counts.set(k3, next);
      normSq += next * next - prev * prev;
    }
    if (pLen >= 4) {
      for (let i = 0; i <= pLen - 4; i++) {
        const k4 = (NGRAM_CHAR_BUF[i] * 64000 + NGRAM_CHAR_BUF[i + 1] * 1600 + NGRAM_CHAR_BUF[i + 2] * 40 + NGRAM_CHAR_BUF[i + 3]) * 2 + 1;
        const prev = counts.get(k4) || 0;
        const next = prev + 1.15;
        counts.set(k4, next);
        normSq += next * next - prev * prev;
      }
    }
    wLen = 0;
  };

  let wordStart = 0;
  for (let i = 0; i < len; i++) {
    let c = s.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    const b = c >= 97 && c <= 122 ? c - 96 : c >= 48 && c <= 57 ? c - 21 : 0;
    if (b > 0) {
      if (wLen === 0) wordStart = i;
      if (wLen < 92) NGRAM_CHAR_BUF[wLen + 1] = b;
      wLen++;
    } else if (wLen > 0) {
      flushWord(wordStart);
    }
  }
  if (wLen > 0) flushWord(wordStart);

  if (counts.size === 0 || normSq <= 0) return counts;
  const inv = 1 / Math.sqrt(normSq);
  for (const [k, val] of counts.entries()) {
    counts.set(k, val * inv);
  }
  return counts;
}

/**
 * Computes cosine similarity between two L2-normalized character n-gram vectors (`Map<number, number>`).
 */
export function charNgramCosine(vecA, vecB) {
  if (!vecA || !vecB) return 0;
  const mapA = vecA instanceof Map ? vecA : new Map(Object.entries(vecA));
  const mapB = vecB instanceof Map ? vecB : new Map(Object.entries(vecB));
  if (mapA.size === 0 || mapB.size === 0) return 0;

  const [smaller, larger] = mapA.size <= mapB.size ? [mapA, mapB] : [mapB, mapA];
  let dot = 0;
  for (const [g, w] of smaller.entries()) {
    const bw = larger.get(g);
    if (bw !== undefined) dot += w * bw;
  }
  return Number(Math.min(1, Math.max(0, dot)).toFixed(4));
}

/**
 * 32-bit Signed Rademacher SimHash for same-script typo tolerance ("desgin" ~ "design").
 * Uses +1 / -1 random signs per trigram bit so unrelated strings average ~0.5 Hamming (0.0 sim),
 * NEVER +0.88!
 */
export function computeLatinSimHash(text) {
  const norm = normalizeText(boundPromptForRouting(text, 2000));
  const latinWords = norm.match(/[a-z0-9]{3,}/g) || [];
  if (latinWords.length === 0) return 0;

  const acc = new Int32Array(32);
  for (const w of latinWords) {
    const padded = `^${w}$`;
    for (let i = 0; i <= padded.length - 3; i++) {
      const h = fnv1a(padded.slice(i, i + 3));
      for (let bit = 0; bit < 32; bit++) {
        acc[bit] += (h >>> bit) & 1 ? 1 : -1;
      }
    }
  }
  let sig = 0;
  for (let bit = 0; bit < 32; bit++) {
    if (acc[bit] > 0) sig |= 1 << bit;
  }
  return sig >>> 0;
}

export function simHashSimilarity(sigA, sigB) {
  if (!sigA || !sigB) return 0;
  let xor = (sigA ^ sigB) >>> 0;
  let dist = 0;
  while (xor) {
    xor &= xor - 1;
    dist++;
  }
  // Convert Hamming distance [0..32] into signed cosine estimate [-1..1]
  return Number(Math.max(0, 1 - (2 * dist) / 32).toFixed(4));
}

// Backwards-compatible helpers for direct callers/tests
export function computeLocalVector(text) {
  const prof = computeConceptProfile(text);
  const dense = new Array(CONCEPT_CLUSTERS.length).fill(0);
  for (const [id, w] of prof) dense[id] = w;
  return dense;
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Number(dot.toFixed(4));
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export async function embedWithOllama(
  text,
  { model = "nomic-embed-text", host = "http://127.0.0.1:11434", allowRemote = false, timeoutMs = 3000 } = {}
) {
  let parsedUrl;
  try {
    parsedUrl = new URL(host);
  } catch {
    throw new Error("Invalid Ollama host URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Disallowed protocol for Ollama host: ${parsedUrl.protocol}`);
  }
  if (!allowRemote && !LOOPBACK_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    throw new Error(
      `SSRF blocked: embedWithOllama restricts host to loopback (got "${parsedUrl.hostname}"). Pass allowRemote: true only if intentional.`
    );
  }
  const endpoint = new URL("/api/embeddings", parsedUrl.origin);
  const res = await fetch(endpoint.href, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, prompt: boundPromptForRouting(text, 4000) })
  });
  if (!res.ok) throw new Error(`Ollama embedding failed: HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data.embedding) ? data.embedding : [];
}
