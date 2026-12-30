<p align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <b>العربية</b>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg"><img src="assets/readme/hero-dark.svg" alt="search-first — طبقة ضمان تنفيذ المهارات لوكلاء الذكاء الاصطناعي" width="100%"></picture>
</p>

<p align="center">
  <a href="#install"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-install-light.svg"><img src="assets/readme/action-install-dark.svg" alt="التثبيت السريع" width="23%"></picture></a>
  <a href="#architecture"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-arch-light.svg"><img src="assets/readme/action-arch-dark.svg" alt="المعمارية" width="23%"></picture></a>
  <a href="#measured-results"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-bench-light.svg"><img src="assets/readme/action-bench-dark.svg" alt="النتائج المقاسة" width="23%"></picture></a>
  <a href="./LICENSE"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-license-light.svg"><img src="assets/readme/action-license-dark.svg" alt="رخصة MIT" width="23%"></picture></a>
</p>

<div dir="rtl">

# search-first (v16.6.1)

**طبقة ضمان تنفيذ المهارات (`execution-assurance layer for skills`)**: مهارات بعقود قابلة للتحقق الآلي، تُحقن في لحظة الحاجة ككبسولات مضغوطة (`capsule`)، وتُفحص عند الإنهاء، وتُرتَّب حسب النتائج المسجّلة — **بدون أي مكتبات خارجية (`0 dependencies`)**.

## مبدأ المعمارية

`search-first` **لا يفكّر ولا يقرّر ولا يتعلّم من تلقاء نفسه**. هو بالضبط شيئان فقط:
1. **محرّك حتمي (`deterministic engine`):** فهرسة، ترتيب، فحص عقود، حساب توكنز، حواجز أمان، سجل تدقيق، وإحصائيات نتائج.
2. **طبقة تعليمات (`instruction protocol`):** بروتوكول مختصر يوضّح للوكيل كيف يتصرّف.

الوكيل يصنّف ويسأل ويختار وينفّذ ويتحقّق. الإنسان يوافق على أي خطوة مدمّرة.

## ما الذي أضافته v15.0.0 – v16.6.1

| المرحلة | الميزة |
| :--- | :--- |
| **1 — العقود** | صيغة `yaml contract` / `json contract` قابلة للتحقق الآلي (`triggers` شاملة العربي والفرانكو، `anti_triggers` استبعاد صارم، `requires`، `produces`، `verify` آلي ومُثبت، `conflicts`) + أمر `contract lint`. |
| **2 — التحقق والأحكام** | `verify-contract` يفرّق بين الفحص الآلي وتأكيد الوكيل (`pass` / `fail` / `unverifiable`)؛ `verify_completion` يوقف الإغلاق لو فيه عقد فاشل بدون `override_reason` مسجّل؛ وتحكيم التعارض (`قواعد المستخدم > العقد المحدد > المهارة العامة`). |
| **3 — الحقن اللحظي والكبسولات** | `jit` يعيد البحث عند فشل أداة أو تغيّر مجال/نوع ملف أو مرحلة (بحدود معدل تمنع الإزعاج)؛ وتحميل `section: "capsule"` وفّر **`90.1%`** عبر `913` ملف `SKILL.md` حقيقي. |
| **4 — الترتيب حسب النتائج** | سجل محلي منقّح (`outcomes.jsonl`) بترتيب عادل للمهارات الجديدة (`cold-start fairness`) وتلاشي مع الوقت ومع تغيّر hash المهارة + تحويل التصحيحات لحالات `feedback-evals.json` تُقاس منفصلة في `eval`. |
| **5 — التوافق الشامل (Tiers A–D)** | دعم رسمي لـ **Muse** (`~/.muse`) و`generic-tier-c` بقاعدة دائمة **`165` توكن** (`146` بدون علامات)؛ `up --dry-run` و`up` للقراءة فقط على مهارات المستخدم؛ و`undo --yes` يسترجع الملفات بالبايت عبر `.search-first-install.json`. |
| **6 — التحصين** | فحص أمني لـ 6 فئات في `audit --strict` و`trust` (تقرير فقط بدون إيجابيات كاذبة على النصوص الدفاعية)، دعم عربي/فرانكو مباشر في `search_capabilities`، تثبيت واسترجاع بالبايت (`pin` / `rollback --yes`)، وحزمة تسليم بين الوكلاء (`handoff`). |
| **v15.1.0 — إثبات التنفيذ و100 اختبار** | بوابة Tier 2 (`t2`)، إيصالات أدلة عامة لأي إيجنت (`run` + `verify-evidence --receipt --git-files`)، مسودة عقود معاينة فقط (`contract draft`)، بنشمارك التفعيل الثلاثي (`eval --activation --dry-run`)، اختبار A/B لمهارة واحدة (`prove --dry-run\|--live`) + بروتوكول يدوي لـ 3 مهارات ([docs/prove-protocol.md](./docs/prove-protocol.md))، وحزمة 100 اختبار (`holdout_v3.json` + `stress-100.test.mjs`). |
| **v15.2.0 — تثبيت مستهدف وتحقق بالجلسة والترتيب** | `--agent` المتكرر لـ `up`/`install`/`doctor`، نسخ الملفات المنشورة فقط، فحص `skill_read` و`--require-skill`/`--require-command` بترتيب زمني في الجلسة (مع ربط تلقائي لآخر جلسة هوك في Tier A)، دعم العربية والفرانكو المختلط وعقود أدق، وحفظ حدود `argv` في `run` مع دعم shims `.cmd`/`.bat` على Windows. |
| **v16.0.0 — البحث المختصر، السياق التلقائي، مخطط العمل ولوحة عربية** | `search --lean` ومؤشر ثقة (`ask` عند فارق `<= 7%`) واختبار `eval --offline` (`17/17` مع تقليص `4,068 → 841` توكن)، وضع القراءة التلقائي `section: "auto"` مع `--budget` و`--known-key`، محرك `workflow plan\|check\|next\|verify\|fail\|choose\|status`، بصمات سلامة المشروع `workspaceDigest` (`stale`)، تفضيلات `project` وتقارير `quality`/`costs` ولوحة HTML عربية (`dashboard`)، وعزل Linux اختياري (`sandbox`). راجع [دليل التشغيل](./docs/workflows.md). |
| **v16.1.0 — إثبات RED→GREEN، ختم HMAC، تسريع 17x ودعم TypeScript + Python + Rust** | إثبات حتمي لتكرار الخطأ ثم إصلاحه (`red_then_green` و`--require-red-green`) مع إلغاء الإنذار الكاذب في `jit` عند `exitCode === 0`، ختم سجلات `audit-events.jsonl` بتوقيع HMAC-SHA256 محلي (`audit-log --verify`) وفحص `version-drift` في `doctor`، مدقّق `audit --strict` للروابط المكسورة وهروب `../` والملفات اليتيمة وانجراف CLI، مشغّل مستقل في `~/.local/bin/search-first` لـ `24` وكيل، فهرسة تفاضلية أسرع **`17.3x`** (`3,302ms → 191ms`)، تعريفات **TypeScript** رسمية (`types/index.d.ts`)، حزمة **Python SDK** بصفر مكتبات ([python/README.md](./python/README.md))، ومسرّع **Rust** اختياري بصفر Crates أسرع **`6.52x`** لبصمة المشاريع الكبيرة (`search-first accel`). |
| **v16.2.0 — دعم شامل لأي بيئة أو وكيل مخصّص وتحويل القواعد النصية لعقود** | ربط أي بيئة خارج الـ 24 وكيل المعروفين: تثبيت Universal تلقائي (`~/.agents/skills` + `~/AGENTS.md`) مع تفعيل المشروع الحالي تلقائياً لو فيه `AGENTS.md`، وضع `--here --workspace-only` للحاويات والسحابة بدون لمس `$HOME`، ربط أي مسارات مخصصة عبر `--name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]` ومتغير `SEARCH_FIRST_SKILLS_DIR` (مع استرجاع بالبايت عبر `undo --yes` وعدم فشل `doctor` بـ `detected-agents: none`)، أمر `search-first integrate` لتوليد Prompt وMCP JSON لأي إطار عمل/SDK، وأمر `contract from-rules <RULES.md>` لتحويل قواعد الإنتاج المكتوبة نصياً (بالعربية أو الإنجليزية) إلى مهارات وعقود `SKILL.md` قابلة للتحقق الآلي (معاينة افتراضية بدون كتابة إلا بـ `--yes`) + توحيد مسارات الـ Symlinks على macOS (`canonicalWorkspacePath`). |
| **v16.3.0 — فحوصات `engine` حقيقية وحفظ كل قواعد القسم في `contract from-rules`** | إلغاء سقف الـ 3 قواعد في `contract from-rules` (الافتراضي `--max-checks 25` حتى `100`) + إضافة `skill_read` تلقائياً، تحويل توجيهات الفحص الصريحة (`cmd:`/`matches:`/`not-matches:`/`file:`/`json:` ومفاتيح عربية `أمر:`/`نمط:`/`ملف:`/`مسار:` أو `[cmd: ... | matches: ...]` أو أوامر fenced مع `# matches:`) إلى فحوصات `engine` حقيقية تشمل `ffprobe` و`ffmpeg` و`jq` ومسارات نسبية آمنة مع بقاء القواعد الكلامية `attested` بأمانة، وخيار `--suggest-checks` لاقتراح قوالب `ffprobe`/`ebur128`/`WCAG`/`json` جاهزة بـ `<path>` دون تزييف أي فحص. |
| **v16.4.0 — إصلاحات الملاحظات الواقعية (CI مستقل، مساعدة الأوامر، تحذير الميزانية، الفهرسة المتداخلة والعربية)** | جعل فحص `skill_read` المولّد من `from-rules` بقيمة `required: false` افتراضياً لتنجح بوابات CI المستقلة بـ `exit 0` (مع `--no-skill-read` و`--require-skill-read`) + تحذير واضح عند تخطي أوامر بدون `--run-commands` (`exit 2 = UNVERIFIABLE`)؛ دعم `<subcommand> --help` / `-h` و`help <subcommand>`؛ طباعة `WARN` بدل `OK` عند تجاوز ميزانية التوكنز في `doctor`؛ مزامنة نسخة `skill-rules.json` مع اختبار يمنع انجرافها وتحديث `SKILL.md`؛ فهرسة مجلدات المهارات المتداخلة (`depth 2`) والـ symlinks الآمنة بين الجذور العامة + توسيع الجذور وجسر العربية (المتاجر، الريلز، تقسيم العملاء). ملاحظة أمانة: اختبارات `PY1` و`RUST1` الاختيارية تتخطى تلقائياً عند غياب Python 3.9+ أو Cargo (مثلاً `v16.3.0` كانت `219/219` مع Cargo و`218 pass + 1 skipped` بدونه). |
| **v16.5.0 — بروتوكول فهم الطلب أولاً، ثقة صادقة للنتائج الجزئية، فهرسة عميقة + `sync --diagnose`، متغيرات `--var` ومعرّفات `id:` ثابتة** | تحديث `SKILL.md` و`TIER_C_STANDING_RULE_SNIPPET` و`search_capabilities` ليحلّل الوكيل الطلب أولاً ويرسل كلمات مجال دقيقة بدل الاعتماد على قواميس كلمات؛ حذف حقن البراندات/الكلمات الملتبسة من `ARABIC_BRIDGE` (`shopify`/`woocommerce` من `متجر`، و`instagram`/`tiktok` من `ريلز`، و`تقسيم` المنفردة)؛ ربط `confidence()` بنسبة تغطية الكلمات (`partialMatch: true` وسقف `<= 40` عند تغطية `<60%`)؛ فهرسة متداخلة حتى عمق `3` (و`6` في مجلدات plugins متعددة الوكلاء + `~/.config/*/skills` + `skill.md` بالحروف الصغيرة + الـ symlinked categories الآمنة) مع أمر `search-first sync --diagnose [--json]` لكشف المجلدات المحجوبة واقتراح `--skills-dir`؛ دعم قوالب `{{var}}` و`--var key=value`/`--target <path>` المعزولة بالأمان والهاش في `verify-contract` ومعرّفات ثابتة `id:`/`معرف:` لا تتغيّر عند إعادة صياغة القاعدة. |
| **v16.6.0 — نسخة أمين المكتبة الكامل (مهارات + بلاجينز + MCPs + تولز)** | تبسيط `--help` و`SKILL.md` و`TIER_C_STANDING_RULE_SNIPPET` والهوكات لدور أمين المكتبة في 3 خطوات (يبحث في المهارات والبلاجينز وMCPs والتولز ← يعرض أنسب 1–3 في سطر واحد ويستنى موافقة ← يحمّل المعتمد بس وينفّذ)، مع إبقاء كل الأوامر المتقدمة تحت `search-first --help --all`؛ إصلاح `search --lean` عشان ميقصّش البلاجينز وMCPs بعد 3 مهارات + فهرسة `mcpServers`/`servers`/`mcp` وأسماء الأدوات (`tools`/`alwaysAllow`)؛ إنقاذ البحث متعدد المواضيع ومنع اقتراحات الـ trigram الغريبة؛ واكتشاف تلقائي آمن لمجلدات المهارات داخل `$HOME`. |
| **v16.6.1 — اكتشاف `custom-skills` وعزل بروفايلات `vault` و`doctor`** | اكتشاف تلقائي آمن لمجلدات `custom-skills` داخل `$HOME` (`~/custom-skills`، `~/<dir>/custom-skills`، `~/<dir>/workspace/custom-skills`، `~/.{config,local/share}/<dir>/custom-skills`) ومسارات `~/.muse/custom-skills` ومخازن `codex`/`goose`/`.config/goose` واستعادة الأوصاف من `vault-manifest.json`؛ عزل بروفايلات `SUPPORTED_VAULT_AGENTS` (`antigravity`, `claude-code`, `cursor`, `muse`, `codex`, `goose`, `agents`) مع رفض صريح لأي `agent` غير مدعوم وعزل قياس `measureAgentOverheadTokens` وعرض `Paths:` في معاينة `vault optimize` وربط `doctor` بالوكيل المكتشف فعلياً؛ وإصلاح طول `MODEL_FIRST_REPEAT_NUDGE` (`98` حرفاً مقابل `144`) في هوكات Tier A. |

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

</div>

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="معمارية search-first" width="100%"></picture>
</p>

<p align="center" id="measured-results">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="نتائج القياس الفعلية: 0 deps، 210/210 اختبار ناجح، 84.0% أول تشغيل holdout v2، قاعدة Tier C بحجم 165 توكن" width="100%"></picture>
</p>

<div dir="rtl">

## مصفوفة التوافق (المُلزَم مقابل المُرشَد)

| المستوى | الوكلاء | ما هو مُلزَم برمجيًا (حتمي) | ما هو إرشادي (بروتوكول فقط) |
| :--- | :--- | :--- | :--- |
| **Tier A** | Antigravity، Claude Code | هوك بداية الدور و`PostToolUse` (+ بوابة `PreToolUse` بـ SHA-256 في Claude Code)، سيرفر MCP بـ 8 أدوات | تصنيف T0/T1/T2، الأسئلة، التأكيد، المراجعة الذاتية |
| **Tier B** | Cursor، Windsurf، Gemini CLI | سيرفر MCP بـ 8 أدوات، احتواء المسارات، `audit --strict` | لا توجد هوكس للمضيف — إعادة البحث و`verify_completion` إرشادية |
| **Tier C** | **Muse**، Codex، Cline، Roo Code، OpenCode، Trae، Continue، Junie، OpenHands، Aider Desk، OpenClaw، Copilot، Kiro، Pi، Goose، Qwen، Zed، Devin، Augment، `generic-tier-c` | أوامر CLI الحتمية فقط عند استدعائها (`search --lean`, `read --section auto|capsule`, `workflow`, `jit`, `verify-contract`, `outcomes`, `pin`, `handoff`) | قاعدة دائمة مضغوطة (`165` توكن) + بحث أصلي + إعلان واضح. **لا توجد بوابة آلية من المضيف.** |
| **Tier D** | CLI / CI فقط | `contract lint --strict`, `verify-contract`, `verify-evidence`, `audit --strict`, `eval`, `eval --offline` | لا يوجد |

## التثبيت السريع

</div>

```bash
# 1. تثبيت تلقائي للوكلاء المعروفين أو وضع Universal (~/.agents/skills + ~/AGENTS.md + تفعيل المشروع الحالي لو فيه AGENTS.md)
npx search-first-agent up --dry-run
npx search-first-agent up

# 2. للحاويات والبيئات السحابية أو مشروع واحد فقط بدون لمس $HOME
npx search-first-agent up --here --workspace-only

# 3. لأي وكيل مخصّص (ربط أي مجلد مهارات وملف قواعد وملف MCP اختياري)
npx search-first-agent up --name my-agent --skills-dir ./skills --rules-file ./PRODUCTION_RULES.md --mcp-config ./mcp.json

# 4. لأطر العمل ووكلاء الـ API/SDK (طباعة System Prompt بحجم <=200 توكن وإعدادات MCP JSON)
npx search-first-agent integrate --format json

# 5. تحويل قواعد الإنتاج (عربي أو إنجليزي) + فحوصات مهيكلة إلى عقود SKILL.md (معاينة أولاً!)
npx search-first-agent contract from-rules ./PRODUCTION_RULES.md --suggest-checks
npx search-first-agent contract from-rules ./PRODUCTION_RULES.md --out-dir ./.agents/skills --max-checks 25 --yes
```

<div dir="rtl">

### تثبيت النسخة المحلية لوكيل محدد

استخدم Node.js 18 أو أحدث. من مجلد المشروع، عاين التغييرات أولًا ثم ثبّت المهارة وافحصها.

</div>

```bash
node ./bin/search-first.mjs up --agent codex --dry-run
node ./bin/search-first.mjs up --agent codex
node ./bin/search-first.mjs doctor --agent codex
```

<div dir="rtl">

لاختيار أكثر من وكيل، كرّر الخيار مثل `--agent codex --agent cursor`. يمكنك تحديد الوكيل قبل تشغيله لأول مرة. يفحص المثبّت كل الأسماء قبل الكتابة، ويظل فهرس المهارات مشتركًا. يستخدم Codex وCline وRoo Code وOpenCode والوكيل العام المجلد نفسه `~/.agents/skills` ولكل منهم ملف قواعد منفصل. بدون `--agent` يستمر الاكتشاف التلقائي. يعرض أمر `undo` معاينة للتراجع عن **كل** عمليات التثبيت والدمج والنقل إلى الخزنة التي تديرها الأداة.

### التحقق من قراءة المهارة وتشغيل الاختبارات

في مشروع فيه اختبارات تعمل بأمر `npm test`، استبدل `my-skill` بمعرّف المهارة المثبّتة التي اخترتها. استخدم معرّف جلسة جديدًا لكل مهمة ونفّذ الخطوات من مجلد المشروع نفسه وبنفس مجلد بيانات الأداة.

</div>

```bash
search-first search "داتابيز الـSQL" --session task-42
search-first read my-skill --section capsule --session task-42
# نفّذ التعديلات المطلوبة هنا
search-first run --session task-42 -- npm test
search-first verify-evidence --receipt --session task-42 --require-skill my-skill --require-command "npm test"
```

<div dir="rtl">

عند التشغيل من المصدر، استبدل `search-first` بـ `node ./bin/search-first.mjs`. يمكنك تكرار `--require-skill` و`--require-command`. يتحقق الإيصال من نجاح الأمر المسجّل كاملًا بعد أول قراءة لكل مهارة مطلوبة، ويفحص عقود المهارات المحمّلة. المدة الافتراضية ساعة. عند غياب معرّف الجلسة يستبعد الفحص الجلسات المسمّاة. معاينة نتائج البحث والتسجيل اليدوي عبر `--record` لا يحققان شرطي القراءة وتشغيل الأمر.

| كود الخروج | الإيصال | المعنى |
| --- | --- | --- |
| 0 | `pass` | توفرت الأدلة المطلوبة ونجحت الفحوص |
| 1 | `fail` | فشل أمر أو فحص مطلوب، أو بقي تعارض دون حل |
| 2 | `unverified` | الدليل ناقص أو قديم. راجع `missingSkills` و`missingCommands` و`notTested` |

مع MCP، مرّر `session_id` نفسه إلى `get_skill_instructions` و`verify_completion`، وأرسل إلى الثانية قائمتَي `required_skills` و`required_commands`. يمكن للعقد اشتراط قراءة المهارة نفسها باستخدام `kind: engine` و`type: skill_read`. سجل القراءة يثبت تسليم التعليمات، وتحتاج جودة تطبيقها إلى مراجعة المخرجات والاختبارات.

### البحث بالعربي والفرانكو والإنجليزي

يتعرّف المحرّك على الكلمات التقنية الملتصقة بحروف عربية مثل `بالـSVG`، وعلى الأرقام العربية والفارسية في الفرانكو مثل `sammem sh٣ar`. تُستخدم الكلمات المتقاربة في المعنى لترتيب النتائج. تعتمد شروط العقود على الكلمات وصيغها وترتيبها، فيتجنب المحرّك استبعاد مهارة SQL في طلب مثل «داتابيز SQL» بسبب ارتباط كلمة «داتابيز» بـ Firestore.

## النتائج المقاسة (Windows 11 — لقطة مرجعية)

لقطة من جهاز واحد (`Windows 11`، `Node v25.2.1`، مكتبة مهارات المؤلف). **النتائج تعتمد مباشرة على المهارات والـ Plugins وسيرفرات الـ MCP المثبّتة على جهازك** — أي إضافة أو حذف أو تعديل يغيّر الاختيارات وأرقام التوكنز.

| القياس | النتيجة | طريقة القياس |
| :--- | :--- | :--- |
| الاختبارات الآلية | **`210/210` ناجح (`0` فشل)** | `npm test` |
| الفهرسة التفاضلية السريعة (`1,174` عنصر) | **`3,302.4 ms → 190.9 ms` (أسرع `17.3x` بتطابق 100%)** | `skill-scan-cache.json` |
| مسرّع Rust الاختياري لبصمة الملفات (`1,000` ملف / `65 MB`) | **`518.55 ms → 79.52 ms` (أسرع `6.52x` وتطابق بت-مقابل-بت مع Node)** | `search-first accel bench` |
| اختبار المقارنة المعزول (`eval --offline`) | **`17/17` (`0` FP، `0` تغيّر بالنتيجة)**، توكن البحث `4,068 → 841` | 4 عقود ثابتة (`src/offline.mjs`) |
| `evals/holdout_v3.json` — **أول تشغيل (blind، قبل أي ضبط)** | **`41/50` (`82.0%`)**، Top-1 `20/32` (`62.5%`)، `0` FP، متوسط `10.12ms` | أول تشغيل خام (`v15.1.0`) |
| `evals/holdout_v3.json` — **بعد الضبط (post-tuning regression)** | **`50/50` (`100.0%` بعد الضبط)**، Top-1 `25/32` (`78.1%`)، `0` FP، متوسط `13.24ms` | فهرس مؤقت (`1,174` doc / `748.6 KB`) |
| `evals/holdout_v2.json` — **أول تشغيل (blind، قبل أي ضبط في `v13.3.0`)** | **`42/50` (`84.0%`)**، Top-1 `30/36` (`83.3%`)، `2` FP | `CHANGELOG.md` (`v13.3.0`) |
| `evals/holdout_v2.json` — **بعد الضبط (post-tuning regression، ليست مجموعة عمياء)** | **`50/50` (`100.0%` بعد الضبط)**، Top-1 `32/36` (`88.9%`)، `0` FP، متوسط `12.48ms` | فهرس مؤقت (`1,174` doc / `748.6 KB`) |
| `evals/holdout.json` — **بعد الضبط** (أول تشغيل في `v13.2.0`: `65.4%`) | `52/52` (`100.0%` بعد الضبط)، Top-1 `40/47` (`85.1%`)، `0` FP، متوسط `12.41ms` | فهرس مؤقت (`1,174` doc / `748.6 KB`) |
| `evals/benchmark.json` — **مجموعة تطوير مضبوطة** (`legacy` BM25) | `32/32` (`100.0%` بعد الضبط)، Top-1 `24/24` (`100.0%`)، `0` FP، متوسط `14.59ms` | فهرس مؤقت (`1,174` doc / `748.6 KB`) |
| توفير الكبسولة (المستودع + 4 أمثلة عقود) | `2,868 → 1,028` توكن (**توفير `1,840` توكن — `64.2%`**) | `measureCapsuleSavings` |
| توفير الكبسولة (`913` مهارة مثبّتة حقيقية) | `1,939,451 → 192,106` توكن (**توفير `1,747,345` توكن — `90.1%`**) | `measureCapsuleSavings` |
| حجم قاعدة Tier C الدائمة | `165` توكن شاملة العلامات (`146` للنص فقط، `624` حرف) | `estimateTokens` |

## الحدود الصريحة

- في وكلاء التعليمات فقط (**Tier C** ومن ضمنهم **Muse**)، لا توجد بوابة آلية تمنع الوكيل من تجاوز القواعد؛ أقوى ضمان هو البروتوكول المختصر + سطر `Skills used: <names>` (يُطلَب **فقط عندما يتم تحميل مهارة فعليًا**) + فحص العقود + المراجعة الذاتية حتى يصبح التخطي مرئيًا وليس صامتًا.
- جميع أرقام الدقة تعتمد على مكتبة المهارات المثبّتة، ونسب `100.0%` هي **بعد الضبط (`post-tuning`)** وليست اختبارات عمياء (أول تشغيل `holdout_v3.json` كان **`82.0%`**، وأول تشغيل `holdout_v2.json` كان **`84.0%`**، وأول تشغيل `holdout.json` كان **`65.4%`**).
- راجع [SECURITY.md](./SECURITY.md) و[LICENSE](./LICENSE) (رخصة MIT).

</div>

<details>
<summary><sub>دعم استمرار تطوير المشاريع مفتوحة المصدر (اختياري)</sub></summary>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/support-light.svg"><img src="assets/readme/support-dark.svg" alt="وسائل دعم search-first الاختيارية" width="100%"></picture>
</p>

| الوسيلة | الشبكة | النسخ / الرابط |
| :--- | :--- | :--- |
| **Vodafone Cash** | `Egypt` | `01023662469` |
| **InstaPay** | `Egypt` | [ipn.eg/S/titn.mw1/instapay/261qia](https://ipn.eg/S/titn.mw1/instapay/261qia) |
| **USDT** | `BEP20` | `0xc06a83bdc96a836441de5bd10a61937e120c2e6e` |
| **ETH** | `Ethereum` | `0xc06a83bdc96a836441de5bd10a61937e120c2e6e` |
| **BTC** | `Bitcoin` | `bc1pmzuefw2z5jx9xmmnu696tmtfr4nu9yvvedsvtasfd78wj35m3r8sg8f3ds` |

</details>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/footer-light.svg"><img src="assets/readme/footer-dark.svg" alt="تذييل صفحة search-first — رخصة MIT" width="100%"></picture>
</p>
