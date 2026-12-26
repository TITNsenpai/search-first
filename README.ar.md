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

# search-first (v15.1.0)

**طبقة ضمان تنفيذ المهارات (`execution-assurance layer for skills`)**: مهارات بعقود قابلة للتحقق الآلي، تُحقن في لحظة الحاجة ككبسولات مضغوطة (`capsule`)، وتُفحص عند الإنهاء، وتُرتَّب حسب النتائج المسجّلة — **بدون أي مكتبات خارجية (`0 dependencies`)**.

## مبدأ المعمارية

`search-first` **لا يفكّر ولا يقرّر ولا يتعلّم من تلقاء نفسه**. هو بالضبط شيئان فقط:
1. **محرّك حتمي (`deterministic engine`):** فهرسة، ترتيب، فحص عقود، حساب توكنز، حواجز أمان، سجل تدقيق، وإحصائيات نتائج.
2. **طبقة تعليمات (`instruction protocol`):** بروتوكول مختصر يوضّح للوكيل كيف يتصرّف.

الوكيل يصنّف ويسأل ويختار وينفّذ ويتحقّق. الإنسان يوافق على أي خطوة مدمّرة.

## ما الذي أضافته v15.0.0 – v15.1.0

| المرحلة | الميزة |
| :--- | :--- |
| **1 — العقود** | صيغة `yaml contract` / `json contract` قابلة للتحقق الآلي (`triggers` شاملة العربي والفرانكو، `anti_triggers` استبعاد صارم، `requires`، `produces`، `verify` آلي ومُثبت، `conflicts`) + أمر `contract lint`. |
| **2 — التحقق والأحكام** | `verify-contract` يفرّق بين الفحص الآلي وتأكيد الوكيل (`pass` / `fail` / `unverifiable`)؛ `verify_completion` يوقف الإغلاق لو فيه عقد فاشل بدون `override_reason` مسجّل؛ وتحكيم التعارض (`قواعد المستخدم > العقد المحدد > المهارة العامة`). |
| **3 — الحقن اللحظي والكبسولات** | `jit` يعيد البحث عند فشل أداة أو تغيّر مجال/نوع ملف أو مرحلة (بحدود معدل تمنع الإزعاج)؛ وتحميل `section: "capsule"` وفّر **`90.1%`** عبر `913` ملف `SKILL.md` حقيقي. |
| **4 — الترتيب حسب النتائج** | سجل محلي منقّح (`outcomes.jsonl`) بترتيب عادل للمهارات الجديدة (`cold-start fairness`) وتلاشي مع الوقت ومع تغيّر hash المهارة + تحويل التصحيحات لحالات `feedback-evals.json` تُقاس منفصلة في `eval`. |
| **5 — التوافق الشامل (Tiers A–D)** | دعم رسمي لـ **Muse** (`~/.muse`) و`generic-tier-c` بقاعدة دائمة **`196` توكن** (`177` بدون علامات)؛ `up --dry-run` و`up` للقراءة فقط على مهارات المستخدم؛ و`undo --yes` يسترجع الملفات بالبايت عبر `.search-first-install.json`. |
| **6 — التحصين** | فحص أمني لـ 6 فئات في `audit --strict` و`trust` (تقرير فقط بدون إيجابيات كاذبة على النصوص الدفاعية)، دعم عربي/فرانكو مباشر في `search_capabilities`، تثبيت واسترجاع بالبايت (`pin` / `rollback --yes`)، وحزمة تسليم بين الوكلاء (`handoff`). |
| **v15.1.0 — إثبات التنفيذ و100 اختبار** | بوابة Tier 2 (`t2`)، إيصالات أدلة عامة لأي إيجنت (`run` + `verify-evidence --receipt --git-files`)، مسودة عقود معاينة فقط (`contract draft`)، بنشمارك التفعيل الثلاثي (`eval --activation --dry-run`)، اختبار A/B لمهارة واحدة (`prove --dry-run\|--live`) + بروتوكول يدوي لـ 3 مهارات ([docs/prove-protocol.md](./docs/prove-protocol.md))، وحزمة 100 اختبار (`holdout_v3.json` + `stress-100.test.mjs`). |

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

</div>

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="معمارية search-first" width="100%"></picture>
</p>

<p align="center" id="measured-results">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="نتائج القياس الفعلية: 0 deps، 166/166 اختبار ناجح، 84.0% أول تشغيل holdout v2، زمن توجيه 6-7ms" width="100%"></picture>
</p>

<div dir="rtl">

## مصفوفة التوافق (المُلزَم مقابل المُرشَد)

| المستوى | الوكلاء | ما هو مُلزَم برمجيًا (حتمي) | ما هو إرشادي (بروتوكول فقط) |
| :--- | :--- | :--- | :--- |
| **Tier A** | Antigravity، Claude Code | هوك بداية الدور و`PostToolUse` (+ بوابة `PreToolUse` بـ SHA-256 في Claude Code)، سيرفر MCP بـ 8 أدوات | تصنيف T0/T1/T2، الأسئلة، التأكيد، المراجعة الذاتية |
| **Tier B** | Cursor، Windsurf، Gemini CLI | سيرفر MCP بـ 8 أدوات، احتواء المسارات، `audit --strict` | لا توجد هوكس للمضيف — إعادة البحث و`verify_completion` إرشادية |
| **Tier C** | **Muse**، Codex، Cline، Roo Code، OpenCode، `generic-tier-c` | أوامر CLI الحتمية فقط عند استدعائها (`search`, `read`, `jit`, `verify-contract`, `outcomes`, `pin`, `handoff`) | قاعدة دائمة مضغوطة (`196` توكن) + بحث أصلي + إعلان واضح. **لا توجد بوابة آلية من المضيف.** |
| **Tier D** | CLI / CI فقط | `contract lint --strict`, `verify-contract`, `verify-evidence`, `audit --strict`, `eval` | لا يوجد |

## التثبيت السريع

</div>

```bash
# معاينة أولاً (لا ينقل ولا يعدّل مهارات المستخدم)
npx search-first-agent up --dry-run
npx search-first-agent up

# أو من المصدر
git clone https://github.com/TITNsenpai/search-first.git
cd search-first
node ./bin/search-first.mjs up --dry-run
npm run up
```

<div dir="rtl">

## النتائج المقاسة (Windows 11 — لقطة مرجعية)

لقطة من جهاز واحد (`Windows 11`، `Node v25.2.1`، مكتبة مهارات المؤلف). **النتائج تعتمد مباشرة على المهارات والـ Plugins وسيرفرات الـ MCP المثبّتة على جهازك** — أي إضافة أو حذف أو تعديل يغيّر الاختيارات وأرقام التوكنز.

| القياس | النتيجة | طريقة القياس |
| :--- | :--- | :--- |
| الاختبارات الآلية | **`166/166` ناجح (`0` فشل)** | `npm test` |
| `evals/holdout_v3.json` — **أول تشغيل (blind، قبل أي ضبط)** | **`41/50` (`82.0%`)**، Top-1 `20/32` (`62.5%`)، `0` FP، متوسط `10.12ms` | أول تشغيل خام (`v15.1.0`) |
| `evals/holdout_v3.json` — **بعد الضبط (post-tuning regression)** | **`50/50` (`100.0%` بعد الضبط)**، Top-1 `25/32` (`78.1%`)، `0` FP، متوسط `6.64ms` | In-memory (`1,172` doc / `746.5 KB`) |
| `evals/holdout_v2.json` — **أول تشغيل (blind، قبل أي ضبط في `v13.3.0`)** | **`42/50` (`84.0%`)**، Top-1 `30/36` (`83.3%`)، `2` FP | `CHANGELOG.md` (`v13.3.0`) |
| `evals/holdout_v2.json` — **بعد الضبط (post-tuning regression، ليست مجموعة عمياء)** | **`50/50` (`100.0%` بعد الضبط)**، Top-1 `32/36` (`88.9%`)، `0` FP، متوسط `4.33ms` | In-memory (`1,172` doc / `746.5 KB`) |
| `evals/holdout.json` — **بعد الضبط** (أول تشغيل في `v13.2.0`: `65.4%`) | `52/52` (`100.0%` بعد الضبط)، Top-1 `39/47` (`83.0%`)، `0` FP، متوسط `3.46ms` | In-memory (`1,172` doc / `746.5 KB`) |
| `evals/benchmark.json` — **مجموعة تطوير مضبوطة** (`legacy` BM25) | `32/32` (`100.0%` بعد الضبط)، Top-1 `23/24` (`95.8%`)، `0` FP، متوسط `4.90ms` | In-memory (`1,172` doc / `746.5 KB`) |
| توفير الكبسولة (المستودع + 4 أمثلة عقود) | `2,868 → 1,028` توكن (**توفير `1,840` توكن — `64.2%`**) | `measureCapsuleSavings` |
| توفير الكبسولة (`913` مهارة مثبّتة حقيقية) | `1,939,451 → 192,106` توكن (**توفير `1,747,345` توكن — `90.1%`**) | `measureCapsuleSavings` |
| حجم قاعدة Tier C الدائمة | `197` توكن شاملة العلامات (`178` للنص فقط، `747` حرف) | `estimateTokens` |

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
