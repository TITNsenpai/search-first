/**
 * Safe Script-Aware Normalization, Algorithmic Franco-Arab & Consonant-Skeleton Transliteration,
 * Corpus-Grounded Typo Guard & Structured Tokenization (v13.2.0).
 *
 * Zero external dependencies.
 */

export const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "for", "to", "of", "in", "on", "at", "by", "with",
  "is", "are", "was", "were", "be", "this", "that", "it", "my", "your", "me", "please",
  "can", "you", "want", "wants", "need", "needs", "help", "how", "do", "i", "we", "use", "used", "using", "from",
  "when", "whenever", "where", "which", "what", "who", "whom", "whether", "should", "would", "could",
  "into", "onto", "over", "under", "than", "then", "them", "they", "their", "there", "these", "those",
  "have", "has", "had", "will", "just", "only", "also", "more", "most", "some", "any", "each", "every", "without", "cannot",
  "does", "did", "not", "seem", "seems", "seemed", "appear", "appears",
  "don", "doesn", "didn", "isn", "aren", "wasn", "weren", "won", "couldn", "shouldn", "wouldn", "haven", "hasn", "hadn",
  "everything", "now", "between", "good", "bad", "looks", "think", "smooth", "discuss", "idea", "today", "left", "choice",
  "such", "like", "make", "makes", "made", "user", "users", "asks", "ask", "asked", "about", "across",
  "في", "من", "علي", "الي", "عن", "مع", "ده", "دي", "دا", "اللي", "عشان", "عايز",
  "محتاج", "محتاجه", "لو", "سمحت", "ممكن", "يا", "هل", "ما", "هو", "هي", "انا", "انت", "كل",
  "مش", "جدا", "اكثر", "اكتر", "كمان", "بس", "اي", "حاسك", "الحقني", "قادر", "تشوف",
  "احدد", "امور", "مهمه", "مليانه", "ناقصه", "لسه", "كثير", "كتير", "شويه", "برضه", "دلوقتي"
]);

/**
 * Meta-boilerplate words that appear across hundreds of SKILL.md descriptions
 * ("provides", "useful", "suited", "various", "including") and bloat inverted-index
 * postings without carrying domain routing specificity.
 */
export const INDEX_BOILERPLATE_WORDS = new Set([
  "provides", "provide", "providing", "allows", "allow", "enables", "enable", "useful",
  "suited", "including", "includes", "include", "various", "multiple", "comprehensive",
  "complete", "effective", "efficient", "powerful", "flexible", "seamless", "seamlessly",
  "specifically", "especially", "automatically", "directly", "easily", "quickly",
  "support", "supports", "supporting", "supported", "based", "built", "designed",
  "tailored", "focused", "oriented", "driven", "powered", "hosted", "existing", "new"
]);

/**
 * Common Arabic broken plurals & dialect variants -> canonical singular stem.
 */
const ARABIC_CANONICAL = {
  "مشاكل": "مشكله",
  "اخطاء": "خطا",
  "اعطال": "عطل",
  "مهارات": "مهاره",
  "سكيل": "سكيلز",
  "شعارات": "شعار",
  "لوجوهات": "لوجو",
  "واجهات": "واجهه",
  "تصاميم": "تصميم",
  "تصميمات": "تصميم",
  "مواقع": "موقع",
  "فيديوهات": "فيديو",
  "شرايح": "شرائح",
  "مراجعات": "مراجعه",
  "ثغرات": "ثغره",
  "اختبارات": "اختبار",
  "تعديلات": "تعديل",
  "اضافات": "اضافه",
  "قواعد": "قاعده",
  "جداول": "جدول",
  "ابحاث": "بحث",
  "اوراق": "ورقه",
  "العاب": "لعبه",
  "صفحات": "صفحه",
  "صور": "صوره",
  "ملفات": "ملف",
  "مفاتيح": "مفتاح",
  "استعلامات": "استعلام",
  "رسوم": "رسم",
  "مخططات": "مخطط",
  "مراجع": "مرجع",
  "استشهادات": "استشهاد",
  "مركبات": "مركب",
  "بروتينات": "بروتين",
  "جينات": "جين",
  "سيرفرات": "سيرفر",
  "اعلانات": "اعلان",
  "فواتير": "فاتوره",
  "اشتراكات": "اشتراك"
};

/**
 * Compact unambiguous Arabic technical noun & clear domain-action cognate map.
 * Polysemous single words ("اضافه", "شغل", "حول", "عرض", "فجاه", "دفع", "واي",
 * "بحث", "توكن", "سيره", "مشكله", "خطا", "قاعده", "مفتاح", "سري", "ورقه",
 * "مرجع", "عمل", "تطوير", "تحسين", "طور", "حسن", "ظبط", "صوره", "صوت",
 * "تعليق", "رسم", "مخطط", "كتاب", "جدول") and hardcoded skill IDs
 * ("writing-skills", "skill-creator", "writing") are deliberately excluded.
 */
export const ARABIC_BRIDGE = {
  // Brand, Design & UI/UX
  "لوجو": ["logo", "brand", "mark", "svg"],
  "شعار": ["logo", "brand", "mark", "svg"],
  "هويه": ["brand", "identity", "logo"],
  "واجهه": ["ui", "frontend", "interface", "components"],
  "تصميم": ["design", "ui", "ux"],
  "موقع": ["website", "web", "landing", "frontend", "ui", "components"],
  "صفحه": ["page", "landing", "web", "ui"],
  "داشبورد": ["dashboard", "analytics", "chart"],
  "هبوط": ["landing", "page", "frontend", "conversion"],
  "لاندنج": ["landing", "page", "frontend", "conversion"],
  "ملخبط": ["unslop", "clean", "refactor", "slop"],
  "زحمه": ["unslop", "clean", "minimal", "layout"],
  "وحش": ["unslop", "polish", "redesign", "ui"],
  "تجميل": ["polish", "unslop", "ui"],
  "روق": ["polish", "unslop", "clean", "ui"],

  // Unambiguous Creation & Domain Action Verbs
  "ابني": ["build", "create"],
  "انشئ": ["create", "build"],
  "اعمل": ["create", "make", "build"],
  "صمم": ["design", "create", "ui"],
  "استخرج": ["extract", "parse", "ocr"],
  "لخص": ["summarize", "digest"],

  // Video, Audio, Motion & 3D
  "فيديو": ["video", "remotion", "ffmpeg"],
  "ريل": ["reel", "short", "video", "remotion", "instagram", "tiktok"],
  "ريلز": ["reel", "short", "video", "remotion", "instagram", "tiktok"],
  "انستجرام": ["instagram", "reel", "social"],
  "تيكتوك": ["tiktok", "reel", "short", "video"],
  "مونتاج": ["video", "editing", "ffmpeg"],
  "انيميشن": ["animation", "motion", "gsap"],
  "تحريك": ["animation", "motion", "gsap"],
  "موشن": ["motion", "animation", "remotion"],
  "ترجمه": ["translate", "captions", "subtitles"],
  "موسيقي": ["music", "audio", "soundtrack"],
  "بودكاست": ["podcast", "speech", "audio"],
  "خلفيه": ["background", "wallpaper", "shader"],
  "بوستر": ["poster", "banner", "graphic"],
  "ثري": ["3d", "threejs", "webgl"],
  "شيدر": ["shader", "glsl", "webgl"],
  "بلندر": ["blender", "3d", "glb", "gltf"],
  "لعبه": ["game", "godot", "threejs", "3d"],
  "جودوت": ["godot", "game", "3d", "terrain3d", "jolt"],
  "بكسل": ["pixel", "pixelfx", "sprite", "vfx"],

  // Office & Presentation Cognates
  "وورد": ["docx", "word", "document"],
  "اكسل": ["xlsx", "excel", "spreadsheet"],
  "شيت": ["gsheets", "xlsx", "spreadsheet"],
  "شرائح": ["slides", "presentation", "pptx", "deck"],
  "بوربوينت": ["pptx", "powerpoint", "slides", "presentation"],
  "تقديمي": ["presentation", "slides", "pptx"],

  // Debugging, Testing, Review & Performance
  "مراجعه": ["review", "audit", "pr", "diff"],
  "راجع": ["review", "audit", "pr"],
  "افحص": ["audit", "inspect", "review"],
  "فحص": ["audit", "inspect", "review"],
  "ايرور": ["error", "bug", "debug", "exception"],
  "عطل": ["bug", "crash", "debug", "fix"],
  "بايظ": ["broken", "bug", "debug", "fix"],
  "ضارب": ["crash", "broken", "bug", "debug"],
  "مكسور": ["broken", "fix", "debug"],
  "صلح": ["fix", "debug", "repair"],
  "اختبار": ["test", "tdd", "verify", "playwright"],
  "تست": ["test", "tdd", "verify"],
  "اداء": ["performance", "optimize", "profiling"],
  "تقيل": ["performance", "optimize", "profiling", "slow"],
  "بطيء": ["performance", "optimize", "profiling", "slow"],
  "بيهنج": ["performance", "optimize", "debug", "freeze"],
  "بيعلق": ["performance", "optimize", "debug", "lag"],
  "بيقفل": ["crash", "bug", "debug", "error"],
  "يقفل": ["crash", "bug", "debug", "error"],
  "كراش": ["crash", "bug", "debug", "error"],
  "هنج": ["freeze", "bug", "debug"],
  "فايرستور": ["firestore", "firebase", "database", "rules"],
  "فايربيس": ["firebase", "auth", "hosting"],
  "فايربيز": ["firebase", "auth", "hosting"],

  // Backend, Auth, Cloud, Billing & DevOps
  "تسجيل": ["login", "auth", "authentication", "signup"],
  "دخول": ["login", "auth", "authentication"],
  "مصادقه": ["auth", "authentication", "oauth", "firebase"],
  "صلاحيات": ["permissions", "rbac", "rules", "firestore", "security"],
  "داتابيز": ["database", "firestore", "sql", "schema"],
  "سيرفر": ["server", "backend", "api", "deploy"],
  "استضافه": ["hosting", "deploy", "cloudflare", "netlify", "firebase"],
  "اشتراك": ["subscription", "paywall", "pricing", "stripe"],
  "فاتوره": ["invoice", "billing", "pdf"],
  "كوميت": ["commit", "git"],
  "برنش": ["branch", "git", "merge"],
  "تعارض": ["conflict", "merge", "git"],
  "ميرج": ["merge", "git", "branch"],
  "دوكر": ["docker", "container", "deploy"],

  // Security & Reverse Engineering
  "هندسه": ["reverse", "engineer", "decompile"],
  "تفكيك": ["reverse", "decompile", "binary", "apk"],
  "فكك": ["reverse", "decompile", "apk"],
  "امان": ["security", "audit", "vulnerability", "hardening"],
  "ثغره": ["security", "audit", "vulnerability"],
  "اختراق": ["security", "audit", "vulnerability"],
  "تشفير": ["encryption", "security", "auth"],

  // Mobile, Network, SEO, Marketing & Science
  "موبايل": ["mobile", "flutter", "android", "ios"],
  "فلاتر": ["flutter", "mobile", "dart"],
  "اندرويد": ["android", "mobile", "apk"],
  "ايفون": ["ios", "swift", "swiftui"],
  "راوتر": ["router", "wifi", "lte"],
  "بنج": ["ping", "latency", "wifi", "router"],
  "سيو": ["seo", "sitemap", "schema", "ranking"],
  "تسويق": ["marketing", "campaign", "copywriting", "ads"],
  "اعلان": ["ads", "advertising", "campaign", "marketing"],
  "حمله": ["campaign", "marketing", "ads"],
  "حملات": ["campaigns", "marketing", "ads"],
  "متجر": ["store", "ecommerce", "shop", "shopify", "woocommerce"],
  "متاجر": ["store", "ecommerce", "shop", "shopify", "woocommerce"],
  "تجاره": ["ecommerce", "commerce", "store", "retail"],
  "مبيعات": ["sales", "revenue", "ecommerce", "funnel", "conversion"],
  "عملاء": ["customers", "customer", "crm", "audience", "segmentation", "cohort"],
  "عميل": ["customer", "crm", "client", "audience"],
  "زبائن": ["customers", "customer", "audience", "segmentation"],
  "جمهور": ["audience", "customers", "targeting", "segmentation"],
  "تقسيم": ["segmentation", "segment", "cohort", "cluster", "rfm"],
  "تجزئه": ["segmentation", "segment", "retail", "cohort", "rfm"],
  "اتمته": ["automation", "workflow", "script"],
  "استشهاد": ["citation", "citations", "literature"],
  "بروتين": ["protein", "structure", "alphafold", "pdb"],
  "مركب": ["molecule", "chemistry", "rdkit", "chembl"],
  "كيمياء": ["chemistry", "rdkit", "chembl"],
  "جين": ["gene", "genomics", "variant", "ensembl"],

  // Safety Verbs & Ecosystem Nouns
  "انشر": ["publish", "deploy", "release"],
  "ارفع": ["deploy", "publish", "upload"],
  "احذف": ["delete", "remove", "uninstall"],
  "امسح": ["delete", "remove", "clean"],
  "فرمت": ["wipe", "reset", "delete"],
  "مهاره": ["skill", "skills"],
  "سكيلز": ["skills", "skill"],
  "كانفا": ["canva", "design"],
  "فيجما": ["figma", "design", "ui"],
  "جيميل": ["gmail", "email"],
  "ايميل": ["gmail", "email"],
  "تقويم": ["gcalendar", "calendar", "schedule"]
};

/**
 * Pruned unambiguous Franco-Arab technical nouns (open-vocabulary Franco is handled
 * algorithmically by `normalizeFrancoToken`).
 */
export const FRANCO_BRIDGE = {
  "mawke3": ["website", "web", "frontend", "landing"],
  "mawq3": ["website", "web", "frontend", "landing"],
  "mawka3": ["website", "web", "frontend", "landing"],
  "saf7a": ["page", "landing", "web", "ui"],
  "safha": ["page", "landing", "web", "ui"],
  "tasmim": ["design", "ui", "ux"],
  "tasmem": ["design", "ui", "ux"],
  "sammem": ["design", "create", "ui"],
  "samem": ["design", "create", "ui"],
  "sh3ar": ["logo", "brand", "svg"],
  "she3ar": ["logo", "brand", "svg"],
  "sala7": ["fix", "debug", "repair"],
  "salla7": ["fix", "debug", "repair"],
  "fa7s": ["audit", "inspect", "review"],
  "morage3a": ["review", "audit", "pr"],
  "batee2": ["performance", "optimize", "slow"],
  "baty2": ["performance", "optimize", "slow"],
  "te2eel": ["performance", "optimize", "slow"],
  "te2il": ["performance", "optimize", "slow"],
  "byhaneg": ["performance", "optimize", "freeze", "debug"],
  "le3ba": ["game", "godot", "threejs", "3d"],
  "lo3ba": ["game", "godot", "threejs", "3d"],
  "thaghra": ["security", "audit", "vulnerability"],
  "aman": ["security", "audit", "hardening"],
  "dakhool": ["login", "auth", "firebase"],
  "tasgeel": ["login", "auth", "signup"],
  "ekhtebar": ["test", "tdd", "verify"],
  "a3mel": ["create", "make", "build"],
  "ebny": ["build", "create"]
};

/**
 * Multilingual Developer Intent Bridge (Spanish, French, German, Portuguese, Turkish, Russian, Persian).
 */
export const MULTILINGUAL_BRIDGE = {
  // Spanish & Portuguese
  "diseno": ["design", "ui", "ux"],
  "diseño": ["design", "ui", "ux"],
  "logotipo": ["logo", "brand", "svg"],
  "pagina": ["page", "landing", "web"],
  "página": ["page", "landing", "web"],
  "sitio": ["website", "web", "frontend"],
  "seguridad": ["security", "audit", "vulnerability"],
  "rendimiento": ["performance", "optimize", "slow"],
  "depurar": ["debug", "fix", "error"],
  "prueba": ["test", "tdd", "verify"],
  "juego": ["game", "godot", "threejs", "3d"],
  // French
  "conception": ["design", "ui", "ux"],
  "securite": ["security", "audit", "vulnerability"],
  "sécurité": ["security", "audit", "vulnerability"],
  "deboguer": ["debug", "fix", "error"],
  "corriger": ["fix", "debug", "repair"],
  "siteweb": ["website", "web", "frontend"],
  "presentation": ["slides", "presentation", "pptx"],
  // German
  "entwurf": ["design", "ui", "ux"],
  "sicherheit": ["security", "audit", "vulnerability"],
  "leistung": ["performance", "optimize", "profiling"],
  "fehler": ["bug", "error", "debug", "fix"],
  "webseite": ["website", "web", "frontend"],
  "spiel": ["game", "godot", "threejs", "3d"],
  // Turkish
  "tasarim": ["design", "ui", "ux"],
  "tasarım": ["design", "ui", "ux"],
  "guvenlik": ["security", "audit", "vulnerability"],
  "güvenlik": ["security", "audit", "vulnerability"],
  "hata": ["bug", "error", "debug", "fix"],
  "performans": ["performance", "optimize", "profiling"],
  "oyun": ["game", "godot", "threejs", "3d"],
  // Russian
  "дизайн": ["design", "ui", "ux"],
  "логотип": ["logo", "brand", "svg"],
  "ошибка": ["bug", "error", "debug", "fix"],
  "безопасность": ["security", "audit", "vulnerability"],
  "производительность": ["performance", "optimize", "profiling"],
  "сайт": ["website", "web", "frontend"],
  "игра": ["game", "godot", "threejs", "3d"],
  "тест": ["test", "tdd", "verify"],
  // Persian / Farsi
  "طراحی": ["design", "ui", "ux"],
  "لوگو": ["logo", "brand", "svg"],
  "امنیت": ["security", "audit", "vulnerability"],
  "عملکرد": ["performance", "optimize", "profiling"],
  "وبسایت": ["website", "web", "frontend"],
  "بازی": ["game", "godot", "threejs", "3d"],
  // German compounds & verbs
  "sicherheitslücken": ["security", "audit", "vulnerability"],
  "sicherheitslucken": ["security", "audit", "vulnerability"],
  "sicherheitslücke": ["security", "audit", "vulnerability"],
  "schwachstellen": ["security", "audit", "vulnerability"],
  "prüfe": ["audit", "review", "check"],
  "prufe": ["audit", "review", "check"],
  "überprüfe": ["audit", "review", "check"],
  // English everyday phrasing -> canonical skill vocabulary
  "flaky": ["bug", "failure", "debug", "test"],
  "randomly": ["unexpected", "failure"],
  "crash": ["bug", "error", "debug", "failure"],
  "crashes": ["bug", "error", "debug", "failure"],
  "crashing": ["bug", "error", "debug", "failure"],
  "freezes": ["bug", "unexpected", "debug"],
  "hangs": ["bug", "unexpected", "debug"],
  "exception": ["bug", "error", "debug"],
  "traceback": ["bug", "error", "debug"],
  "stacktrace": ["bug", "error", "debug"],
  "regression": ["bug", "failure", "debug"],
  "slow": ["performance", "optimize", "profiling"],
  "laggy": ["performance", "optimize", "profiling"],
  "latency": ["performance", "optimize", "profiling"],
  "bundle": ["performance", "optimize", "frontend"],
  "vulnerabilities": ["security", "audit", "vulnerability"],
  "vulnerable": ["security", "audit", "vulnerability"],
  "injection": ["security", "audit", "vulnerability"],
  "xss": ["security", "audit", "vulnerability"],
  "csrf": ["security", "audit", "vulnerability"]
};

export const ACTION_VERBS = new Set([
  "create", "build", "make", "design", "edit", "fix", "debug", "review", "audit",
  "convert", "extract", "analyze", "decompile", "deploy", "publish", "optimize",
  "test", "generate", "translate", "summarize", "search", "find", "plan", "refactor",
  "render", "cut", "trim", "merge", "split", "scrape", "diagnose", "install", "resize",
  "improve", "upgrade", "develop", "enhance", "update", "modify", "change", "add",
  "polish", "verify", "harden", "migrate", "animate"
]);

const FILLER_WORDS = new Set([
  "that", "this", "it", "worked", "works", "work", "so", "much", "very", "really", "nice", "awesome", "perfect", "good",
  "job", "you", "thx", "ty", "got", "is", "was", "all", "right", "fine", "sounds", "looks", "bye", "goodbye",
  "يا", "باشا", "جدا", "كتير", "يسطا", "يعم", "يصديقي", "حبيبي", "بطل", "ده", "دي", "كده", "حلو", "جميل", "ممتاز", "تسلم", "ايدك", "الله", "يخليك", "برافو", "عاش"
]);

const SIMPLE_WORDS = new Set([
  "hi", "hello", "hey", "thanks", "thank", "ok", "okay", "yes", "no", "cool", "great", "done", "continue",
  "morning", "evening", "afternoon",
  "اه", "ايوه", "نعم", "لا", "تمام", "ماشي", "شكرا", "تسلم", "ازيك", "اهلا", "سلام", "اكمل", "كمل", "نفذ", "ابدا", "طيب",
  "صباح", "مساء", "الخير", "النور", "فهمت"
]);

/**
 * General closed-class & high-frequency Arabic/Egyptian conversational vocabulary
 * immune from fuzzy edit-distance mutation.
 */
const IMMUNE_ARABIC_WORDS = new Set([
  "خلص", "لسه", "تاني", "برضه", "برضو", "عادي", "ازاي", "امتي", "فين", "ليه", "كده",
  "حاجه", "حاجة", "خالص", "اصلا", "فعلا", "يعني", "تقريبا", "اكيد", "بجد", "كسب", "اكسب",
  "سيء", "سيئه", "نقطه", "جزئيه", "كلمات", "حافظ", "حافظها", "مراحل", "فلوس", "شايف",
  "راي", "رايك", "رايكم", "تفتكر", "تفتكروا", "ممكن", "لازم", "عشان", "علشان", "بتاع", "بتاعه",
  "نفس", "كثير", "كتير", "شويه", "قوي", "اوي", "جدا", "كويس", "كويسه", "حلو", "حلوه",
  "جميل", "جميله", "ممتاز", "ممتازه", "افضل", "احسن", "اكبر", "اصغر", "جديد", "جديده",
  "قديم", "قديمه", "صغير", "صغيره", "كبير", "كبيره", "طويل", "قصير", "سهل", "سهله",
  "صعب", "صعبه", "مهم", "مهمه", "قليل", "بعض", "معظم", "دايما", "ابدا", "مفيش", "مافيش",
  "بدون", "بلاش", "طيب", "تمام", "ماشي", "حاضر", "شكرا", "عفوا", "اهلا", "سلام",
  "النهارده", "بكره", "امبارح", "دلوقتي", "بعدين", "قبل", "بعد", "فوق", "تحت", "يمين", "شمال",
  "هنا", "هناك", "مين", "ايه", "كام", "زي", "مثل", "غير", "سوي", "لكن", "ولكن", "حتي", "لما",
  "اذا", "انه", "انها", "انهم", "كان", "كانت", "يكون", "تكون", "صار", "اصبح", "ليس", "ليست",
  "عند", "عندي", "عندك", "عنده", "عندنا", "عندهم", "معايا", "معاك", "معاه", "فيها", "فيه",
  "منه", "منها", "منهم", "عليه", "عليها", "عليهم", "اليه", "اليها", "لها", "له", "لهم",
  "بين", "خلال", "اثناء", "ضد", "نحو", "تجاه", "يقعد", "يطابق", "كلام", "كلماتي", "موضوع",
  "فكره", "سؤال", "جواب", "رد", "مثال", "سبب", "نتيجه", "طريقه", "اسلوب", "وضع", "حاله",
  "وقت", "مره", "مرات", "يوم", "ايام", "سنه", "سنين", "شهر", "شهور", "ناس", "شخص", "احد",
  "بصراحه", "عموما", "طبعا", "صحيح", "غلط", "مظبوط", "تماما", "بتاتا", "يخلي", "تخلي",
  "يقول", "تقول", "اقول", "نقول", "يشوف", "تشوف", "اشوف", "نشوف", "شوف", "ياخد", "تاخد",
  "يدي", "تدي", "يجيب", "تجيب", "يروح", "تروح", "يجي", "تيجي", "يفهم", "تفهم", "افهم", "فاهم",
  "عارف", "يعرف", "تعرف", "اعرف", "يقدر", "تقدر", "اقدر", "يريد", "تريد", "اريد", "يحب", "تحب",
  "يحتاج", "تحتاج", "احتاج", "عاوز", "عاوزه", "محتاجين", "عايزين", "شغال", "شغاله",
  "موجود", "موجوده", "متاح", "متاحه", "واضح", "واضحه", "مفيد", "مفيده", "ضروري",
  "مناسب", "مناسبه", "كامل", "كامله", "فاضي", "فاضيه", "مليان", "مليانه",
  "تصليح", "تصليحات", "تطويرات", "تحسينات", "اضافه", "اضافات", "مشاكل", "مشكله",
  "اخطاء", "خطا", "حاسس", "بقي", "خلاص", "يلا", "معلش", "اسف",
  "عمل", "شغل", "حول", "عرض", "فجاه", "دفع", "واي", "بحث", "توكن", "توكنز", "سيره",
  "قاعده", "مفتاح", "سري", "ورقه", "مرجع", "صوره", "صوت", "تعليق", "رسم", "مخطط", "كتاب", "جدول",
  "كود", "لخص", "نلخص", "وقت", "سرعه", "بسرعه", "عموما", "قول", "قولي", "حصل", "عايزين"
]);

/**
 * High-frequency English vocabulary immune from edit-distance mutation
 * (prevents e.g. "website" -> German "webseite", "money" -> ..., etc.).
 */
const IMMUNE_ENGLISH_WORDS = new Set([
  "website", "websites", "web", "site", "page", "pages", "app", "apps", "code", "file", "files",
  "folder", "data", "text", "word", "words", "line", "lines", "time", "times", "work", "works",
  "working", "thing", "things", "way", "ways", "part", "parts", "point", "points", "case", "cases",
  "problem", "problems", "issue", "issues", "question", "questions", "answer", "answers",
  "idea", "ideas", "thought", "thoughts", "opinion", "opinions", "money", "cash", "earn", "profit",
  "price", "cost", "free", "paid", "good", "bad", "best", "better", "worse", "worst", "nice",
  "great", "fine", "okay", "cool", "sure", "true", "false", "real", "fake", "right", "wrong",
  "same", "different", "other", "another", "first", "second", "third", "last", "next", "prev",
  "previous", "new", "old", "big", "small", "long", "short", "high", "low", "fast", "slow",
  "hard", "easy", "simple", "complex", "clean", "dirty", "open", "close", "closed", "start",
  "stop", "end", "begin", "keep", "hold", "wait", "stay", "move", "turn", "show", "tell",
  "talk", "chat", "read", "write", "look", "seem", "feel", "think", "know", "mean", "want",
  "need", "like", "love", "hate", "give", "take", "come", "back", "here", "there", "today",
  "tomorrow", "yesterday", "always", "never", "often", "maybe", "really", "actually",
  "basically", "probably", "definitely", "professional", "personal", "general", "special",
  "normal", "regular", "standard", "custom", "default", "current", "local", "global", "public",
  "private", "static", "dynamic", "string", "number", "boolean", "object", "array", "function",
  "method", "class", "value", "result", "output", "input", "error", "warning", "message",
  "status", "state", "props", "config", "option", "options", "setting", "settings", "feature",
  "features", "button", "screen", "window", "panel", "modal", "dialog", "header", "footer",
  "sidebar", "navbar", "layout", "style", "color", "colors", "font", "fonts", "icon", "icons",
  "image", "images", "video", "audio", "table", "chart", "graph", "list", "card", "grid",
  "form", "field", "label", "title", "name", "email", "phone", "address", "account", "profile",
  "login", "logout", "signup", "admin", "owner", "member", "team", "group", "client", "server",
  "service", "system", "engine", "module", "package", "library", "framework", "tool", "tools",
  "plugin", "plugins", "skill", "skills", "agent", "agents", "model", "models", "prompt",
  "prompts", "token", "tokens", "context", "memory", "cache", "index", "search", "query",
  "filter", "sort", "limit", "order", "score", "match", "rules", "rule", "check", "checks",
  "test", "tests", "debug", "build", "run", "running", "deploy", "release", "version",
  "update", "upgrade", "improve", "fix", "fixed", "repair", "patch", "change", "changes",
  "modify", "edit", "remove", "delete", "clear", "reset", "save", "load", "fetch", "send",
  "post", "push", "pull", "merge", "branch", "commit", "diff", "review", "audit", "report", "logs",
  "everything", "now", "between", "good", "bad", "looks", "think", "smooth", "discuss", "idea", "today", "left", "choice"
]);

const ARABIC_CHAR_RE = /[\u0600-\u06ff]/;
const COMPOUND_PREFIXES = ["وال", "بال", "لال", "فال", "كال", "لل", "ال"];
const SINGLE_CLITICS = ["و", "ف", "ب", "ل"];
const PRONOUN_SUFFIXES = ["لي", "لنا", "لك", "ها", "هم", "كم", "هن", "نا"];
const PLURAL_SUFFIXES = ["ات", "ين", "ون"];

/**
 * Safe canonical Arabic rule/domain words allowed as typo-correction targets
 * (even when removed from ARABIC_BRIDGE lexical expansion).
 */
const SAFE_TYPO_CANONICAL_TARGETS = [
  "تطوير", "تحسين", "تعديل", "مراجعه", "اختبار", "تصليح", "مهاره"
];

// Length-bucketed lookup tables for <0.15ms Damerau-Levenshtein<=1 typo tolerance across ALL scripts (lazy-initialized)
let _allBridgeKeys = null;
let _allBridgeSet = null;

function getBridgeLookup() {
  if (_allBridgeKeys && _allBridgeSet) {
    return { allBridgeKeys: _allBridgeKeys, allBridgeSet: _allBridgeSet };
  }
  const keysMap = new Map();
  const keySet = new Set();
  for (const key of new Set([
    ...Object.keys(ARABIC_BRIDGE),
    ...Object.keys(FRANCO_BRIDGE),
    ...Object.keys(MULTILINGUAL_BRIDGE),
    ...SAFE_TYPO_CANONICAL_TARGETS
  ])) {
    const cpLen = [...key].length;
    if (cpLen < 3) continue;
    keySet.add(key);
    const arr = keysMap.get(cpLen) || [];
    arr.push(key);
    keysMap.set(cpLen, arr);
  }
  _allBridgeKeys = keysMap;
  _allBridgeSet = keySet;
  return { allBridgeKeys: _allBridgeKeys, allBridgeSet: _allBridgeSet };
}

/**
 * Checks whether a token is immune from fuzzy edit-distance mutation.
 * Covers stopwords, boilerplate, action verbs, corpus postings, high-frequency English,
 * and Arabic/Egyptian conversational vocabulary (including common inflectional stems).
 */
export function isImmuneWord(tok, knownPostings = null) {
  if (!tok) return true;
  if (
    STOP_WORDS.has(tok) ||
    FILLER_WORDS.has(tok) ||
    SIMPLE_WORDS.has(tok) ||
    ACTION_VERBS.has(tok) ||
    INDEX_BOILERPLATE_WORDS.has(tok) ||
    IMMUNE_ENGLISH_WORDS.has(tok) ||
    IMMUNE_ARABIC_WORDS.has(tok)
  ) {
    return true;
  }
  if (knownPostings) {
    if (typeof knownPostings.has === "function") {
      if (knownPostings.has(tok)) return true;
    } else if (Object.hasOwn(knownPostings, tok)) {
      return true;
    }
  }
  // Arabic inflectional stem immunity (e.g., "يكسب"/"اكسب" -> "كسب", "خلصت" -> "خلص")
  if (ARABIC_CHAR_RE.test(tok) && tok.length >= 4) {
    const stems = [tok];
    if (/^[يتنابوفلم]/.test(tok) && tok.length >= 4) stems.push(tok.slice(1));
    if (tok.startsWith("ال") && tok.length >= 5) stems.push(tok.slice(2));
    for (const s of [...stems]) {
      for (const suf of ["ه", "ها", "هم", "كم", "نا", "ين", "ون", "ات", "ت", "وا"]) {
        if (s.endsWith(suf) && s.length - suf.length >= 3) {
          stems.push(s.slice(0, -suf.length));
        }
      }
    }
    for (const s of stems) {
      if (IMMUNE_ARABIC_WORDS.has(s) || STOP_WORDS.has(s) || FILLER_WORDS.has(s) || SIMPLE_WORDS.has(s)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Unicode code-point safe O(N) Optimal String Alignment check for edit distance <= 1
 * (works across ALL scripts: Latin, Arabic, Cyrillic, Persian, Turkish, German, French, Spanish, etc.).
 */
export function isWithinDamerau1(a, b) {
  if (a === b) return true;
  const ca = [...String(a || "")];
  const cb = [...String(b || "")];
  const la = ca.length;
  const lb = cb.length;
  const diff = la - lb;
  if (diff < -1 || diff > 1) return false;

  if (diff === 0) {
    let first = -1;
    let second = -1;
    for (let i = 0; i < la; i++) {
      if (ca[i] !== cb[i]) {
        if (first === -1) first = i;
        else if (second === -1) second = i;
        else return false;
      }
    }
    if (second === -1) return true; // 1 substitution
    return second === first + 1 && ca[first] === cb[second] && ca[second] === cb[first]; // 1 transposition
  }

  const shorter = la < lb ? ca : cb;
  const longer = la < lb ? cb : ca;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

export function isAdjacentTransposition(a, b) {
  if (!a || !b) return false;
  const ca = [...String(a)];
  const cb = [...String(b)];
  if (ca.length !== cb.length || ca.length < 3) return false;
  let first = -1;
  let second = -1;
  for (let i = 0; i < ca.length; i++) {
    if (ca[i] !== cb[i]) {
      if (first === -1) first = i;
      else if (second === -1) second = i;
      else return false;
    }
  }
  return second === first + 1 && ca[first] === cb[second] && ca[second] === cb[first];
}

function getBridgeExpansion(key) {
  for (const bridge of [ARABIC_BRIDGE, FRANCO_BRIDGE, MULTILINGUAL_BRIDGE]) {
    if (Object.hasOwn(bridge, key)) return bridge[key];
  }
  return null;
}

const LOANWORD_PHONETIC_SWAPS = {
  "غ": "ج",
  "ج": "غ",
  "ڤ": "ف",
  "ف": "ڤ",
  "پ": "ب",
  "ب": "پ",
  "گ": "ك",
  "ك": "گ"
};

function resolveLoanwordPhonetic(tok, knownPostings = null) {
  if (!ARABIC_CHAR_RE.test(tok) || tok.length < 3) return null;
  const { allBridgeSet } = getBridgeLookup();
  const chars = [...tok];
  for (let i = 0; i < chars.length; i++) {
    const alt = LOANWORD_PHONETIC_SWAPS[chars[i]];
    if (!alt) continue;
    const copy = [...chars];
    copy[i] = alt;
    const candidate = copy.join("");
    if (allBridgeSet.has(candidate)) return candidate;
    if (knownPostings) {
      if (typeof knownPostings.has === "function" ? knownPostings.has(candidate) : Object.hasOwn(knownPostings, candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Hardened script-agnostic typo resolver with corpus/morphological immunity,
 * pre-guard loanword phonetic equivalence (غ<->ج, ڤ<->ف, پ<->ب, گ<->ك),
 * and strict script-safe length thresholds.
 */
export function resolveMultilingualTypo(tok, { knownPostings = null, disableFuzzy = false } = {}) {
  if (disableFuzzy || !tok || getBridgeExpansion(tok) || ARABIC_CANONICAL[tok]) return null;
  if (isImmuneWord(tok, knownPostings)) return null;

  const len = [...tok].length;
  if (len < 3) return null;

  // Loanword phonetic equivalence BEFORE len >= 5 guard (e.g. "لوغو" -> "لوجو")
  const phoneticMatch = resolveLoanwordPhonetic(tok, knownPostings);
  if (phoneticMatch) return phoneticMatch;

  const isArabic = ARABIC_CHAR_RE.test(tok);
  const { allBridgeKeys } = getBridgeLookup();
  const sameLenBucket = allBridgeKeys.get(len) || [];

  // Pass 1: Adjacent transposition
  // Latin/Cyrillic: len >= 4; Arabic: len >= 4 or len === 3 only when !isImmuneWord
  if (len >= 4 || (isArabic && len === 3)) {
    for (const candidate of sameLenBucket) {
      if (isAdjacentTransposition(tok, candidate)) {
        return ARABIC_CANONICAL[candidate] || candidate;
      }
    }
  }

  // Pass 2: 1-char substitution strictly on len >= 5 across ALL scripts
  if (len >= 5) {
    for (const candidate of sameLenBucket) {
      if (isWithinDamerau1(tok, candidate)) {
        return ARABIC_CANONICAL[candidate] || candidate;
      }
    }
  }

  // Pass 3: 1-char insertion/deletion ONLY on long words >= 6
  if (len >= 6) {
    for (const cl of [len - 1, len + 1]) {
      const bucket = allBridgeKeys.get(cl);
      if (!bucket) continue;
      for (const candidate of bucket) {
        if ([...candidate].length >= 6 && isWithinDamerau1(tok, candidate)) {
          return ARABIC_CANONICAL[candidate] || candidate;
        }
      }
    }
  }
  return null;
}

// Backwards-compatible alias
export const resolveArabicTypo = resolveMultilingualTypo;

const ENGLISH_CONTRACTIONS = [
  [/\bdon['’]t\b/gi, "do not"],
  [/\bdoesn['’]t\b/gi, "does not"],
  [/\bdidn['’]t\b/gi, "did not"],
  [/\bisn['’]t\b/gi, "is not"],
  [/\baren['’]t\b/gi, "are not"],
  [/\bwasn['’]t\b/gi, "was not"],
  [/\bweren['’]t\b/gi, "were not"],
  [/\bwon['’]t\b/gi, "will not"],
  [/\bcan['’]t\b/gi, "cannot"],
  [/\bcannot\b/gi, "cannot"],
  [/\bcouldn['’]t\b/gi, "could not"],
  [/\bshouldn['’]t\b/gi, "should not"],
  [/\bwouldn['’]t\b/gi, "would not"],
  [/\bhaven['’]t\b/gi, "have not"],
  [/\bhasn['’]t\b/gi, "has not"],
  [/\bhadn['’]t\b/gi, "had not"],
  [/\blet['’]s\b/gi, "let us"],
  [/\bit['’]s\b/gi, "it is"],
  [/\bthat['’]s\b/gi, "that is"],
  [/\bthere['’]s\b/gi, "there is"],
  [/\bwe['’]re\b/gi, "we are"],
  [/\byou['’]re\b/gi, "you are"],
  [/\bthey['’]re\b/gi, "they are"],
  [/\bi['’]m\b/gi, "i am"],
  [/\bi['’]ve\b/gi, "i have"],
  [/\bwe['’]ve\b/gi, "we have"],
  [/\byou['’]ve\b/gi, "you have"]
];

export function expandContractions(text) {
  if (!text) return "";
  let s = String(text);
  if (!/['’]/.test(s)) return s;
  for (const [re, rep] of ENGLISH_CONTRACTIONS) {
    s = s.replace(re, rep);
  }
  return s;
}

function normalizeScript(text) {
  return expandContractions(text)
    .replace(/[\u064b-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    // Arabic-Indic and Persian digits occur in both Arabizi and technical names.
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    // Keep the identifier intact in forms like بالـPostgres, والـPDF and بـ3D.
    .replace(/(^|[^\p{L}\p{N}_-])(?:[وف]?(?:[بكل]?ال|لل|[بكل])|[وف])(?=[a-z][a-z0-9]|\d+[a-z])/giu, "$1")
    .trim();
}

export function normalizeText(text) {
  return normalizeScript(text).toLowerCase();
}

const STEM_VOWEL_RE = /[aeiouy]/;
const STEM_DOUBLE_CONSONANT_RE = /(bb|dd|ff|gg|mm|nn|pp|rr|tt)$/;

/**
 * Pure algorithmic English inflectional stemmer (zero word lookup lists).
 * Guarded by `^[a-z]+$`, `[aeiouy]` vowel in stem, and minimum stem length >= 3.
 * Double-consonant collapse runs ONLY after stripping `-ing` or `-ed` (never on `-er`/`-ers`).
 */
export function stemEnglishToken(token) {
  if (!token || typeof token !== "string") return "";
  const w = token.toLowerCase();
  if (!/^[a-z]+$/.test(w) || w.length < 4) return w;

  let stem = w;

  // 1. Plurals
  if (stem.endsWith("ies") && stem.length >= 4) {
    const cand = stem.slice(0, -3) + "y";
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  } else if (/(?:sses|xes|ches|shes|zes)$/.test(stem)) {
    const cand = stem.slice(0, -2);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  } else if (stem.endsWith("s") && !/(?:ss|us|is)$/.test(stem) && stem.length >= 4) {
    const cand = stem.slice(0, -1);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  }

  // 2. Verbal, adverbial & nominal inflections
  if (stem.endsWith("ing") && stem.length >= 6) {
    let cand = stem.slice(0, -3);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) {
      if (cand.length >= 4 && STEM_DOUBLE_CONSONANT_RE.test(cand)) {
        cand = cand.slice(0, -1);
      }
      stem = cand;
    }
  } else if (stem.endsWith("ed") && stem.length >= 5) {
    let cand = stem.slice(0, -2);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) {
      if (cand.length >= 4 && STEM_DOUBLE_CONSONANT_RE.test(cand)) {
        cand = cand.slice(0, -1);
      }
      stem = cand;
    }
  } else if (stem.endsWith("ly") && stem.length >= 5) {
    const cand = stem.slice(0, -2);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  } else if (stem.endsWith("ation") && stem.length >= 7) {
    const cand = stem.slice(0, -5);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  } else if (stem.endsWith("tions") && stem.length >= 7) {
    const cand = stem.slice(0, -5);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  } else if (stem.endsWith("tion") && stem.length >= 7) {
    const cand = stem.slice(0, -4);
    if (cand.length >= 3 && STEM_VOWEL_RE.test(cand)) stem = cand;
  }

  return stem;
}

export function stemArabicToken(tok) {
  if (!ARABIC_CHAR_RE.test(tok) || tok.length < 3) return [tok];
  const forms = new Set([tok]);

  const addCanonical = (w) => {
    if (!w || w.length < 2) return;
    forms.add(w);
    if (ARABIC_CANONICAL[w]) forms.add(ARABIC_CANONICAL[w]);
  };

  addCanonical(tok);
  // Dialect request forms (e.g. صمملي, سوّيلي, بتصلحلي). Match only
  // recognized roots to keep technical nouns and names intact.
  if (tok.endsWith("لي")) {
    const root = tok.slice(0, -2);
    for (const stem of [root, root.replace(/^(?:بت|ب|ت|ن|و)/, "")]) {
      if (ARABIC_BRIDGE[stem] || ARABIC_CANONICAL[stem] || /^(?:صمم|صلح|ارسم|ظبط|عدل|اكتب|اعمل|سوي|دير)$/.test(stem)) addCanonical(stem);
    }
  }
  let cur = tok;

  let strippedDef = false;
  for (const pre of COMPOUND_PREFIXES) {
    if (cur.startsWith(pre) && cur.length - pre.length >= 3) {
      cur = cur.slice(pre.length);
      addCanonical(cur);
      strippedDef = true;
      break;
    }
  }

  if (!strippedDef && cur.length >= 5 && SINGLE_CLITICS.includes(cur[0])) {
    const withoutClitic = cur.slice(1);
    addCanonical(withoutClitic);
    cur = withoutClitic;
  }

  for (const suf of PRONOUN_SUFFIXES) {
    if (cur.endsWith(suf) && cur.length - suf.length >= 3) {
      const base = cur.slice(0, -suf.length);
      addCanonical(base);
      if (base.endsWith("ت") && base.length >= 4) {
        addCanonical(base.slice(0, -1) + "ه");
      }
      break;
    }
  }

  for (const psuf of PLURAL_SUFFIXES) {
    if (cur.endsWith(psuf) && cur.length - psuf.length >= 3) {
      const stem = cur.slice(0, -psuf.length);
      addCanonical(stem);
      if (psuf === "ات") addCanonical(stem + "ه");
      break;
    }
  }

  return [...forms].filter((f) => !STOP_WORDS.has(f));
}

// ============================================================================
// Algorithmic Franco-Arab (Arabizi) Normalizer & Stemmer
// ============================================================================

const TECH_DIGIT_ALLOW_RE = /^(?:[23]d|[45]g|[48]k|web[23]|v\d+|ec2|s3|b2[bc]|k8s|i18n|l10n|sha\d+|[a-z]\d+|\d+[a-z])$/i;
const FRANCO_DIGIT_WORD_RE = /^(?=.*[a-z])(?=.*[2356789])[a-z0-9]{3,}$/i;
const FRANCO_MARKER_WORDS = new Set([
  "msh", "el", "ya", "keda", "awi", "gedan", "3shan", "3ashan", "bye3mel", "byhaneg",
  "shaklo", "shakla", "lazem", "momken", "tayeb", "tamam", "tammam", "mafeesh", "mafesh",
  "bghit", "abgha", "beddi", "baddi", "n7eb", "ezay", "emta", "3ayez", "3awez", "lel", "fel"
]);
const CONTEXT_3D_WORDS = new Set([
  "3d", "threejs", "three", "blender", "webgl", "shader", "glsl", "gltf", "glb",
  "polygon", "vertex", "vertices", "geometry", "navmesh", "wireframe", "sculpt"
]);

function hasArabiziDigitToken(tok) {
  return FRANCO_DIGIT_WORD_RE.test(tok) && !TECH_DIGIT_ALLOW_RE.test(tok);
}

function detectFrancoContext(rawTokens) {
  let hasDigitTok = false;
  let hasMarker = false;
  let hasConjunctionW = false;
  let has3d = false;
  for (const t of rawTokens) {
    if (CONTEXT_3D_WORDS.has(t)) has3d = true;
    if (hasArabiziDigitToken(t)) hasDigitTok = true;
    if (FRANCO_MARKER_WORDS.has(t)) hasMarker = true;
    if (t === "w" || t === "we") hasConjunctionW = true;
  }
  return {
    hasFrancoContext: hasDigitTok || hasMarker || (hasConjunctionW && hasDigitTok),
    has3dContext: has3d
  };
}

const FRANCO_STOP_EQUIV = new Map([
  ["msh", "مش"],
  ["3ayez", "عايز"],
  ["3ayz", "عايز"],
  ["3awez", "عايز"],
  ["el", "ال"],
  ["lel", "لل"],
  ["fel", "في"],
  ["fe", "في"],
  ["w", "و"],
  ["we", "و"],
  ["leh", "ليه"],
  ["leeh", "ليه"],
  ["ezay", "ازاي"],
  ["emta", "امتي"],
  ["3shan", "عشان"],
  ["3ashan", "عشان"],
  ["keda", "كده"],
  ["awi", "قوي"],
  ["gedan", "جدا"],
  ["ya", "يا"],
  ["bs", "بس"],
  ["bas", "بس"],
  ["mafeesh", "مفيش"],
  ["mafesh", "مفيش"],
  ["3aref", "عارف"]
]);

// Unambiguous Arabic vocabulary used as validation targets for algorithmic Franco-Arab
const FRANCO_ARABIC_TARGETS = new Set([
  ...Object.keys(ARABIC_BRIDGE),
  "حسن", "ظبط", "صلح", "تطوير", "تحسين", "تعديل", "ازعاج", "شكل", "مشكله", "مشاكل",
  "سريع", "كبير", "صغير", "جديد", "قديم", "سهل", "صعب", "مهاره", "مهارات", "تطبيق", "برنامج"
]);

const ARABIC_TO_SKELETON_LOOSE = {
  "ت": "t", "ط": "t",
  "س": "s", "ص": "s", "ث": "s",
  "د": "d", "ض": "d", "ذ": "d",
  "ز": "z", "ظ": "z",
  "ك": "k", "ق": "k",
  "ج": "g",
  "ه": "h", "ح": "h",
  "ع": "3",
  "خ": "5",
  "غ": "8",
  "ش": "S",
  "ف": "f", "ڤ": "f",
  "ب": "b", "پ": "b",
  "م": "m",
  "ن": "n",
  "ل": "l",
  "ر": "r",
  "و": "w",
  "ي": "y",
  "ا": "a", "ء": "2", "ئ": "2", "ؤ": "2"
};

function computeArabicFrancoSkeletons(arWord) {
  let w = normalizeText(arWord);
  if (!w) return [];
  if (w.endsWith("ه") && w.length >= 4) w = w.slice(0, -1);

  const chars = [...w];
  const looseParts = [];
  const noGlideParts = [];
  const strictParts = [];

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const isInitial = i === 0;
    const isFinal = i === chars.length - 1;
    const mapped = ARABIC_TO_SKELETON_LOOSE[ch];
    if (!mapped) continue;

    // Strict digit distinction for 7 (ح), 6 (ط), 9 (ص), 2 (ء/ق)
    const strictCh =
      ch === "ح" ? "7" : ch === "ط" ? "6" : ch === "ص" ? "9" : ch === "ق" ? "2" : mapped;

    if (ch === "ا") {
      if (isInitial) {
        looseParts.push("a");
        noGlideParts.push("a");
        strictParts.push("a");
      }
      continue;
    }
    if (ch === "ي") {
      if (isInitial) {
        looseParts.push("y");
        noGlideParts.push("y");
        strictParts.push("y");
      }
      continue;
    }
    if (ch === "و") {
      if (isInitial || (i > 0 && i < chars.length - 1)) {
        looseParts.push("w");
        strictParts.push("w");
      }
      continue;
    }
    if ((ch === "ء" || ch === "ئ") && isFinal) {
      looseParts.push("2");
      noGlideParts.push("2");
      strictParts.push("2");
      continue;
    }

    looseParts.push(mapped);
    noGlideParts.push(mapped);
    strictParts.push(strictCh);
  }

  const out = new Set();
  for (const parts of [looseParts, noGlideParts, strictParts]) {
    const s = parts.join("");
    if (s.length >= 2) out.add(s);
  }
  // Also allow strict with q->k in case Franco wrote k/q instead of 2
  const strictK = strictParts.map((c) => (c === "2" && !w.endsWith("ء") ? "k" : c)).join("");
  if (strictK.length >= 2) out.add(strictK);
  return [...out];
}

let _francoSkeletonIndex = null;

function getFrancoSkeletonIndex() {
  if (_francoSkeletonIndex) return _francoSkeletonIndex;
  const idx = new Map();
  for (const arWord of FRANCO_ARABIC_TARGETS) {
    for (const sk of computeArabicFrancoSkeletons(arWord)) {
      const arr = idx.get(sk) || [];
      if (!arr.includes(arWord)) arr.push(arWord);
      idx.set(sk, arr);
    }
  }
  _francoSkeletonIndex = idx;
  return _francoSkeletonIndex;
}

function stripFrancoClitics(tok) {
  const variants = new Set([tok]);
  let cur = tok;
  if (cur.startsWith("el-") && cur.length >= 6) {
    cur = cur.slice(3);
    variants.add(cur);
  } else if ((cur.startsWith("el") || cur.startsWith("al")) && cur.length >= 6) {
    cur = cur.slice(2);
    variants.add(cur);
  }

  let verbPrefix = null;
  for (const vp of ["by", "bi", "ye", "yi", "7a", "ha", "te"]) {
    if (cur.startsWith(vp) && cur.length - vp.length >= 4) {
      verbPrefix = vp;
      const stem = cur.slice(vp.length);
      variants.add(stem);
      break;
    }
  }

  const baseList = [...variants];
  for (const b of baseList) {
    for (const suf of ["hom", "kom", "lo", "ha", "na", "ny", "ak", "ek", "o"]) {
      if (b.endsWith(suf) && b.length - suf.length >= 3) {
        if (suf === "o" && b.length < 5) continue;
        variants.add(b.slice(0, -suf.length));
      }
    }
  }
  return { variants: [...variants], verbPrefix };
}

function francoWordToSkeletons(word) {
  let w = word.toLowerCase();
  // Strip trailing feminine -a/-ah
  if (w.endsWith("ah") && w.length >= 4) w = w.slice(0, -2);
  else if (w.endsWith("a") && w.length >= 4) w = w.slice(0, -1);

  // Collapse repeated letters & long vowel digraphs
  w = w
    .replace(/(.)\1+/g, "$1")
    .replace(/ee|ii/g, "i")
    .replace(/oo|ou|uu/g, "u")
    .replace(/aa/g, "a");

  // Digraphs -> single skeleton symbols
  w = w
    .replace(/sh/g, "S")
    .replace(/ch/g, "S")
    .replace(/kh/g, "5")
    .replace(/gh/g, "8")
    .replace(/th/g, "s")
    .replace(/dh/g, "d")
    .replace(/ph/g, "f");

  const chars = [...w];
  const base = [];
  const alt2AsK = [];
  let hasExplicit7 = false;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const isInitial = i === 0;
    if (ch === "7") hasExplicit7 = true;

    if ("aeiouy".includes(ch)) {
      if (isInitial) {
        base.push("a");
        alt2AsK.push("a");
      }
      continue;
    }
    const mapped =
      ch === "q" || ch === "c" ? "k"
      : ch === "p" ? "b"
      : ch === "v" ? "f"
      : ch === "j" ? "g"
      : ch;
    base.push(mapped);
    alt2AsK.push(mapped === "2" ? "k" : mapped);
  }

  const out = new Set([base.join(""), alt2AsK.join("")]);
  // Allow '2' as 'k' or '2', and if no explicit '7', 'h' matches 'h'
  if (!hasExplicit7) {
    // Also generate variant replacing internal 'w' if any
    const noW = base.filter((c, idx) => idx === 0 || c !== "w").join("");
    if (noW.length >= 2) out.add(noW);
  }
  return [...out].filter((s) => s.length >= 2);
}

/**
 * Normalizes a Franco-Arab (Arabizi) token into canonical Arabic equivalents.
 * Returns `string[]` (empty if token is standard English or unrecognized).
 */
export function normalizeFrancoToken(tok, { hasFrancoContext = false, has3dContext = false, knownPostings = null } = {}) {
  if (!tok || ARABIC_CHAR_RE.test(tok) || !/^[a-z0-9_-]+$/i.test(tok)) return [];
  const lower = tok.toLowerCase();

  // Never treat standard 3D "mesh" as Franco "مش" in 3D context
  if (lower === "mesh") {
    if (hasFrancoContext && !has3dContext) return ["مش"];
    return [];
  }
  if (FRANCO_STOP_EQUIV.has(lower)) {
    return [FRANCO_STOP_EQUIV.get(lower)];
  }

  const hasDigit = hasArabiziDigitToken(lower);
  // Pure-alpha tokens only run Franco decoding when prompt has Franco context
  // AND the token is not already an English word/posting/verb/stopword
  if (!hasDigit) {
    if (!hasFrancoContext) return [];
    if (isImmuneWord(lower, knownPostings)) return [];
  }

  const results = new Set();
  const { variants, verbPrefix } = stripFrancoClitics(lower);

  const francoSkeletonIndex = getFrancoSkeletonIndex();
  for (const v of variants) {
    const skeletons = francoWordToSkeletons(v);
    for (const sk of skeletons) {
      const matches = francoSkeletonIndex.get(sk);
      if (!matches) continue;
      for (const ar of matches) {
        results.add(ar);
        if ((verbPrefix === "by" || verbPrefix === "bi") && ARABIC_BRIDGE["بي" + ar]) {
          results.add("بي" + ar);
        }
      }
    }
  }

  return [...results];
}

// ============================================================================
// Algorithmic Arabic-to-Latin Consonant Skeleton Transliteration
// ============================================================================

const LATIN_COMMON_SHORT_GUARD = new Set([
  "claim", "calm", "form", "from", "time", "term", "part", "port", "sort", "work", "word",
  "card", "mark", "hard", "dark", "make", "take", "code", "mode", "node", "data", "date",
  "list", "test", "post", "best", "fast", "last", "next", "read", "load", "send", "find",
  "help", "plan", "play", "stop", "start", "view", "show", "file", "line", "name", "page",
  "user", "role", "rule", "step", "task", "item", "type", "kind", "size", "side", "area",
  "zone", "base", "case", "core", "edge", "flow", "flux", "grid", "link", "lock", "loop",
  "mail", "main", "mask", "menu", "mesh", "meta", "pack", "path", "pipe", "pool", "push",
  "pull", "root", "seed", "ship", "shop", "sign", "slot", "snap", "spec", "spin", "spot",
  "star", "stay", "sync", "tags", "team", "text", "tier", "tool", "tree", "trim", "true",
  "turn", "unit", "void", "wait", "walk", "wall", "warm", "wave", "wide", "wiki", "wind",
  "wire", "wise", "wish", "wood", "zero", "zoom", "button"
]);

function collapseAdjacent(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    if (i === 0 || str[i] !== str[i - 1]) out += str[i];
  }
  return out;
}

/**
 * Projects a Latin technical term into its normalized consonant skeleton.
 */
export function latinConsonantSkeleton(word) {
  if (!word) return "";
  let w = String(word).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (w.length < 3) return "";
  w = w
    .replace(/ght/g, "t")
    .replace(/ph/g, "f")
    .replace(/th/g, "t")
    .replace(/sh/g, "S")
    .replace(/ch/g, "k")
    .replace(/qu/g, "k")
    .replace(/ck/g, "k")
    .replace(/gh/g, "g")
    .replace(/c([eiy])/g, "s$1")
    .replace(/c/g, "k")
    .replace(/x/g, "ks");

  let sk = "";
  for (let i = 0; i < w.length; i++) {
    const ch = w[i];
    if ("aeiouy".includes(ch)) continue;
    if (ch === "w" && (i === 0 || i === w.length - 1)) {
      if (i === 0) sk += "w";
      continue;
    }
    const mapped =
      ch === "p" ? "b"
      : ch === "v" ? "f"
      : ch === "j" ? "g"
      : ch === "q" ? "k"
      : ch === "z" ? "s"
      : ch === "S" ? "S"
      : ch;
    sk += mapped;
  }
  return collapseAdjacent(sk);
}

/**
 * Projects an Arabic technical loanword (e.g. "فايرستور", "جودوت", "سوبابيز")
 * into its Latin consonant skeleton ("frstr", "gdt", "sbbs").
 */
export function projectArabicToLatinSkeleton(tok) {
  const w = normalizeText(tok);
  if (!w || !ARABIC_CHAR_RE.test(w)) return "";
  const chars = [...w];
  let sk = "";

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    const prev = chars[i - 1];

    if (ch === "ا" || ch === "ي") continue;
    if (ch === "و") {
      // Consonantal 'w' when initial, followed by vowel-glide 'ا'/'ي' (e.g. "اوواسب" -> wsb, "تيلويند" -> tlwnd),
      // or first 'و' of "اووا..." (e.g. "اوواسب" -> wsb matching "owasp")
      if (i === 0 || next === "ي" || next === "ا" || (prev === "ا" && next === "و")) {
        sk += "w";
      }
      continue;
    }
    if (ch === "ه" && i === chars.length - 1) continue;

    const mapped =
      ch === "ب" || ch === "پ" ? "b"
      : ch === "ت" || ch === "ط" || ch === "ث" ? "t"
      : ch === "د" || ch === "ض" || ch === "ذ" ? "d"
      : ch === "ج" || ch === "غ" || ch === "گ" ? "g"
      : ch === "ك" || ch === "ق" ? "k"
      : ch === "ف" || ch === "ڤ" ? "f"
      : ch === "س" || ch === "ص" || ch === "ز" || ch === "ظ" ? "s"
      : ch === "ش" ? "S"
      : ch === "ل" ? "l"
      : ch === "م" ? "m"
      : ch === "ن" ? "n"
      : ch === "ر" ? "r"
      : ch === "ه" || ch === "ح" ? "h"
      : "";
    sk += mapped;
  }
  return collapseAdjacent(sk);
}

const POSTINGS_SKELETON_CACHE = new WeakMap();

function getPostingsSkeletonMap(knownPostings) {
  if (!knownPostings || typeof knownPostings !== "object") return null;
  let skMap = POSTINGS_SKELETON_CACHE.get(knownPostings);
  if (skMap) return skMap;

  skMap = new Map();
  const keys = typeof knownPostings.keys === "function" ? [...knownPostings.keys()] : Object.keys(knownPostings);
  for (const term of keys) {
    if (!/^[a-z][a-z0-9]{3,}$/.test(term)) continue;
    if (STOP_WORDS.has(term) || INDEX_BOILERPLATE_WORDS.has(term) || ACTION_VERBS.has(term)) continue;
    const sk = latinConsonantSkeleton(term);
    if (sk.length < 3) continue;
    const arr = skMap.get(sk) || [];
    arr.push(term);
    skMap.set(sk, arr);
  }
  POSTINGS_SKELETON_CACHE.set(knownPostings, skMap);
  return skMap;
}

function scoreVowelHintCompatibility(arabTok, latinTerm) {
  const hasAy = /[اي]/.test(arabTok);
  const hasOo = /و/.test(arabTok);
  let score = 0;
  if (hasAy && /[iy]/.test(latinTerm)) score += 2;
  if (hasOo && /[ou]/.test(latinTerm)) score += 2;
  if (!hasOo && /^[a-z]*u/.test(latinTerm)) score -= 1;
  score -= Math.abs([...arabTok].length - latinTerm.length) * 0.25;
  return score;
}

/**
 * Matches an Arabic technical loanword against corpus `knownPostings` using
 * consonant skeleton projection (exact on len >= 3, or <= 1 consonant edit on len >= 5).
 */
export function matchConsonantSkeleton(arabTok, knownPostings) {
  if (!arabTok || !knownPostings || !ARABIC_CHAR_RE.test(arabTok)) return [];
  const normTok = normalizeText(arabTok);
  if (normTok.length < 4) return [];

  const isImmuneArabicOnly =
    IMMUNE_ARABIC_WORDS.has(normTok) &&
    !STOP_WORDS.has(normTok) &&
    !FILLER_WORDS.has(normTok) &&
    !SIMPLE_WORDS.has(normTok) &&
    !ARABIC_BRIDGE[normTok];

  if (!isImmuneArabicOnly && isImmuneWord(normTok, knownPostings)) return [];

  // Guard native Arabic words with definite/clitic prefixes (e.g. "الكود" -> "كود")
  let targetTok = normTok;
  for (const pre of COMPOUND_PREFIXES) {
    if (normTok.startsWith(pre)) {
      const stripped = normTok.slice(pre.length);
      if (stripped.length < 4 || isImmuneWord(stripped, knownPostings) || ARABIC_BRIDGE[stripped]) {
        return [];
      }
      targetTok = stripped;
      break;
    }
  }
  // Guard native Arabic imperfect/clitic verbs (ن-, ت-, ي-) whose stem is short or immune (e.g. "نلخص" -> "لخص")
  if (/^[يتن]/.test(normTok)) {
    const verbStem = normTok.slice(1);
    if (verbStem.length < 4 || isImmuneWord(verbStem, knownPostings) || ARABIC_BRIDGE[verbStem]) {
      return [];
    }
  }
  for (const st of stemArabicToken(normTok)) {
    if (st !== normTok && (st.length < 4 || isImmuneWord(st, knownPostings) || ARABIC_BRIDGE[st])) {
      return [];
    }
  }

  const sk = projectArabicToLatinSkeleton(targetTok);
  if (sk.length < 3 || (isImmuneArabicOnly && sk.length < 4)) return [];

  const skMap = getPostingsSkeletonMap(knownPostings);
  if (!skMap) return [];

  const exactCandidates = (skMap.get(sk) || []).filter((term) => {
    if (sk.length >= 4) return true;
    if (LATIN_COMMON_SHORT_GUARD.has(term)) return false;
    // Prevent 3-consonant native Arabic words ("تعديل"->"tidal", "وتطيور"->"water", "كفائت"->"cavity")
    // from colliding with short English words, while keeping long loanwords ("سوبابيز"->"supabase").
    if (normTok.length < 6 || normTok.startsWith("و")) return false;
    return term.length >= 7;
  });
  if (exactCandidates.length > 0) {
    return exactCandidates
      .slice()
      .sort((a, b) => scoreVowelHintCompatibility(arabTok, b) - scoreVowelHintCompatibility(arabTok, a) || a.localeCompare(b))
      .slice(0, 2);
  }

  // Strictly exclude fuzzy edit-1 pass for IMMUNE_ARABIC_WORDS
  if (isImmuneArabicOnly) return [];

  // <= 1 consonant edit ONLY on skeletons of length >= 5
  if (sk.length >= 5) {
    const approx = [];
    for (const [candSk, terms] of skMap.entries()) {
      if (Math.abs(candSk.length - sk.length) > 1 || candSk.length < 5) continue;
      if (isWithinDamerau1(sk, candSk)) {
        for (const t of terms) approx.push(t);
      }
    }
    if (approx.length > 0) {
      return approx
        .sort((a, b) => scoreVowelHintCompatibility(arabTok, b) - scoreVowelHintCompatibility(arabTok, a) || a.localeCompare(b))
        .slice(0, 2);
    }
  }

  return [];
}

/**
 * Enriches a normalized prompt with safe Arabic equivalents of Franco-Arab phrases
 * (while preserving English technical nouns such as "website" and "professional")
 * and safe non-immune typo resolutions for rule/intent matching.
 */
export function enrichNormalizedPromptForRules(rawPrompt, { intent = null, knownPostings = null } = {}) {
  const norm = normalizeText(rawPrompt);
  if (!norm) return "";

  const rawWords = norm.match(/[\p{L}\p{N}_-]+/gu) || [];
  if (rawWords.length === 0) return norm;

  const { hasFrancoContext, has3dContext } = detectFrancoContext(rawWords);
  const disableFuzzy = Boolean(intent?.disableFuzzyTypo);
  const additions = [];
  const seenAdd = new Set(rawWords);
  const seenChecked = new Set();

  for (const w of rawWords) {
    if (w.length < 2 || seenChecked.has(w)) continue;
    seenChecked.add(w);
    if (ARABIC_CHAR_RE.test(w)) {
      if (!disableFuzzy) {
        const stripped = w.startsWith("ال") && w.length >= 5 ? w.slice(2) : w;
        const fixed = resolveMultilingualTypo(stripped, { knownPostings, disableFuzzy });
        if (fixed && fixed !== stripped && !seenAdd.has(fixed)) {
          additions.push(fixed);
          seenAdd.add(fixed);
        }
      }
      continue;
    }

    const francoForms = normalizeFrancoToken(w, { hasFrancoContext, has3dContext, knownPostings });
    for (const ar of francoForms) {
      if (!seenAdd.has(ar)) {
        additions.push(ar);
        seenAdd.add(ar);
      }
    }
    if (francoForms.length === 0 && !disableFuzzy && w.length >= 4) {
      const fixed = resolveMultilingualTypo(w, { knownPostings, disableFuzzy });
      if (fixed && fixed !== w && !seenAdd.has(fixed)) {
        additions.push(fixed);
        seenAdd.add(fixed);
      }
    }
  }

  return additions.length > 0 ? `${norm} ${additions.join(" ")}` : norm;
}

/**
 * Structured tokenizer returning source-attributed, typed, weighted tokens:
 * `Array<{ term, srcIdx, origin, kind: "surface"|"stem"|"translit"|"concept"|"fuzzy", weight }>`
 */
export function tokenizeStructured(
  text,
  { expandArabic = false, forIndex = false, intent = null, knownPostings = null } = {}
) {
  const preLower = normalizeScript(text);
  const rawOrig = preLower.match(/[\p{L}\p{N}_-]+/gu) || [];
  const raw = rawOrig.map((w) => w.toLowerCase());
  const out = [];

  const { hasFrancoContext, has3dContext } = !forIndex
    ? detectFrancoContext(raw)
    : { hasFrancoContext: false, has3dContext: false };
  const suppressedTerms = intent?.suppressedTerms || null;
  const disableFuzzy = Boolean(intent?.disableFuzzyTypo);

  const pushToken = (term, srcIdx, origin, kind, weight) => {
    if (!term || term.length < 2) return;
    if (suppressedTerms && suppressedTerms.has(term)) return;
    out.push({ term, srcIdx, origin, kind, weight });
  };

  const splitCamelParts = (origWord) => {
    if (!origWord || !(/[a-z]/.test(origWord) && /[A-Z]/.test(origWord))) return [];
    if (/^(?:Type|Reference|Syntax|Range|Eval|URI)Error$/i.test(origWord)) return [];
    const parts = origWord
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 2);
    return parts.length >= 2 ? parts : [];
  };

  const pushEnglishStemAndCamel = (origWord, lowerWord, srcIdx, origin) => {
    const stem = stemEnglishToken(lowerWord);
    if (stem && stem !== lowerWord && !STOP_WORDS.has(stem) && (!forIndex || !INDEX_BOILERPLATE_WORDS.has(stem))) {
      pushToken(stem, srcIdx, origin, "stem", 0.85);
    }
    for (const part of splitCamelParts(origWord)) {
      if (part === lowerWord || STOP_WORDS.has(part)) continue;
      if (forIndex && INDEX_BOILERPLATE_WORDS.has(part)) continue;
      pushToken(part, srcIdx, origin, "stem", 0.85);
      const pStem = stemEnglishToken(part);
      if (pStem && pStem !== part && !STOP_WORDS.has(pStem) && (!forIndex || !INDEX_BOILERPLATE_WORDS.has(pStem))) {
        pushToken(pStem, srcIdx, origin, "stem", 0.85);
      }
    }
  };

  for (let srcIdx = 0; srcIdx < raw.length; srcIdx++) {
    const origTok = rawOrig[srcIdx];
    const tok = raw[srcIdx];
    if (!forIndex && raw.length > 1 && /^(?:ابغي|ابي|ابغا|عاوز|عايز|بدي|بغيت|بغينا|نحب|عاوزه|عايزه|محتاج|bghit|abgha|beddi|baddi|n7eb)$/i.test(tok)) continue;
    if (tok.length < 2 || STOP_WORDS.has(tok)) continue;
    if (forIndex && INDEX_BOILERPLATE_WORDS.has(tok)) continue;
    if (suppressedTerms && suppressedTerms.has(tok)) continue;

    if (tok.includes("-")) {
      pushToken(tok, srcIdx, tok, "surface", 1.0);
      const origParts = origTok.split("-");
      const lowerParts = tok.split("-");
      for (let pi = 0; pi < lowerParts.length; pi++) {
        const part = lowerParts[pi];
        const origPart = origParts[pi] || part;
        if (part.length >= 2 && !STOP_WORDS.has(part) && (!forIndex || !INDEX_BOILERPLATE_WORDS.has(part))) {
          pushToken(part, srcIdx, tok, "stem", 0.9);
          pushEnglishStemAndCamel(origPart, part, srcIdx, tok);
        }
      }
      continue;
    }

    if (ARABIC_CHAR_RE.test(tok)) {
      const variants = stemArabicToken(tok);
      if (suppressedTerms && variants.some((v) => suppressedTerms.has(v))) {
        continue;
      }
      let bridgedAny = false;
      for (const v of variants) {
        pushToken(v, srcIdx, tok, v === tok ? "surface" : "stem", v === tok ? 1.0 : 0.9);
        if (expandArabic && ARABIC_BRIDGE[v]) {
          bridgedAny = true;
          for (const en of ARABIC_BRIDGE[v]) {
            pushToken(en, srcIdx, tok, "concept", 0.78);
          }
        }
      }

      if (expandArabic && !bridgedAny) {
        // 1. Try algorithmic Arabic-to-Latin consonant skeleton against corpus postings
        if (knownPostings) {
          for (const v of variants) {
            const skMatches = matchConsonantSkeleton(v, knownPostings);
            if (skMatches.length > 0) {
              bridgedAny = true;
              for (const m of skMatches) pushToken(m, srcIdx, tok, "translit", 0.85);
              break;
            }
          }
        }
        // 2. Hardened typo fallback (skipped when intent disables fuzzy typo)
        if (!bridgedAny && !disableFuzzy) {
          for (const v of variants) {
            const corrected = resolveMultilingualTypo(v, { knownPostings, disableFuzzy });
            if (corrected) {
              pushToken(corrected, srcIdx, tok, "fuzzy", 0.8);
              const exp = getBridgeExpansion(corrected);
              if (exp) {
                for (const en of exp) pushToken(en, srcIdx, tok, "fuzzy", 0.7);
              }
              break;
            }
          }
        }
      }
    } else {
      // Franco-Arab detection (always check "msh" / context-gated "mesh" so it never emits 3D "mesh")
      if (!forIndex) {
        if (tok === "msh" || (tok === "mesh" && hasFrancoContext && !has3dContext)) {
          continue;
        }
        if (expandArabic) {
          const short = hasFrancoContext && /^(?:el|al)(?:logo|sh3ar|bug|design|site|app|code|database|api|sql|server|project|dashboard)$/.test(tok) ? tok.slice(2) : tok;
          if (short !== tok) pushToken(short, srcIdx, tok, "stem", 0.9);
          const francoForms = normalizeFrancoToken(short, { hasFrancoContext, has3dContext, knownPostings });
          if (francoForms.length > 0) {
            const allStop = francoForms.every((ar) => STOP_WORDS.has(ar));
            if (allStop) continue;
            pushToken(tok, srcIdx, tok, "surface", 1.0);
            for (const ar of francoForms) {
              if (STOP_WORDS.has(ar)) continue;
              pushToken(ar, srcIdx, tok, "translit", 0.9);
              if (ARABIC_BRIDGE[ar]) {
                for (const en of ARABIC_BRIDGE[ar]) pushToken(en, srcIdx, tok, "concept", 0.78);
              }
            }
            continue;
          }
        }
      }

      pushToken(tok, srcIdx, tok, "surface", 1.0);
      pushEnglishStemAndCamel(origTok, tok, srcIdx, tok);
      if (expandArabic) {
        const directExp = getBridgeExpansion(tok);
        if (directExp) {
          for (const en of directExp) pushToken(en, srcIdx, tok, "concept", 0.78);
        } else if (!disableFuzzy) {
          const corrected = resolveMultilingualTypo(tok, { knownPostings, disableFuzzy });
          if (corrected) {
            pushToken(corrected, srcIdx, tok, "fuzzy", 0.8);
            const exp = getBridgeExpansion(corrected);
            if (exp) {
              for (const en of exp) pushToken(en, srcIdx, tok, "fuzzy", 0.7);
            }
          }
        }
      }
    }
  }

  return out;
}

export function tokenize(text, opts = {}) {
  return tokenizeStructured(text, opts).map((item) => item.term);
}

export function isSimpleTurn(prompt) {
  const norm = normalizeText(prompt);
  if (!norm) return true;
  const words = norm.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  if (words.length === 0) return true;
  if (words.length <= 2 && words.every((w) => SIMPLE_WORDS.has(w))) {
    return true;
  }
  // Short acknowledgements like "hey, sounds good!" / "thanks that worked great" / "شكرا يا باشا تمام"
  if (words.length <= 6 && words.some((w) => SIMPLE_WORDS.has(w)) && words.every((w) => SIMPLE_WORDS.has(w) || FILLER_WORDS.has(w))) {
    return true;
  }
  return false;
}
