<p align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <b>العربية</b>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg"><img src="assets/readme/hero-dark.svg" alt="search-first — موجه مهارات وMCP بدون أي dependencies لتقليل استهلاك توكنز وكلاء الذكاء الاصطناعي" width="100%"></picture>
</p>

<p align="center">
  <a href="#install"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-install-light.svg"><img src="assets/readme/action-install-dark.svg" alt="التثبيت السريع" width="23%"></picture></a>
  <a href="#architecture"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-arch-light.svg"><img src="assets/readme/action-arch-dark.svg" alt="المعمارية" width="23%"></picture></a>
  <a href="#measured-results"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-bench-light.svg"><img src="assets/readme/action-bench-dark.svg" alt="النتائج المقاسة" width="23%"></picture></a>
  <a href="./LICENSE"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-license-light.svg"><img src="assets/readme/action-license-dark.svg" alt="رخصة MIT" width="23%"></picture></a>
</p>

<div dir="rtl">

# search-first (v14.0.0)

أداة **بدون أي مكتبات خارجية (`0 dependencies`)** توجّه كل رسالة إلى المهارة أو الـ Plugin أو سيرفر الـ MCP المناسب، وتقلّل استهلاك التوكنز الناتج عن وجود مئات المهارات داخل وكلاء الذكاء الاصطناعي.

</div>

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="معمارية التوجيه المزدوج MCP + Hook في search-first" width="100%"></picture>
</p>

<p align="center" id="measured-results">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="نتائج القياس الفعلية: 0 deps، 89 اختبار ناجح، 92.0% دقة holdout v2، زمن توجيه 8-10ms" width="100%"></picture>
</p>

<div dir="rtl">

## المشكلة

لما تثبّت مئات من ملفات `SKILL.md`، الوكيل بيدفع تمنهم في كل رسالة:

- **حرق التوكنز:** وصف كل مهارة بيتحمّل في الـ system prompt كل دورة.
- **قصّ صامت (Silent Truncation):** Antigravity بيحدّ الكتالوج بـ `20,000` توكن ويستبعد الباقي — مكتبة حقيقية وصلت `171,743` توكن ومع أكتر من `1,000` مهارة مستبعدة.
- **تجاهل الطلبات غير الإنجليزية أو الغامضة:** رسائل زي `"الموقع تقيل"` أو `"mi app se cierra sola"` مبتوصلش للمهارة المناسبة.
- **زحمة وتكرار:** عشرات المهارات المتشابهة بتتنافس على نفس الرسالة.

## الحل

| الميزة | اللي بتاخده |
| :--- | :--- |
| **توجيه Model-First (3 مستويات)** | الـ hooks بتشتغل افتراضياً بنظام **Model-First** (تلميح `~34 tok` / `134` حرف، بدون قراءة `skill-index.json`): **T0** دردشة عادية تجاوب مباشرة؛ **T1** طلب صغير ينادي `search_capabilities ← get_skill_instructions (1–2)`؛ **T2** مشروع كبير يعمل **Scout** (+`search_marketplace`) ← يستدعي **`ask_question` في نفس الدور** ← **Prune** ويحذف الزيادة ← يحمّل آخر `1–3` مهارات فقط. تقدر ترجع للوضع القديم عبر `SEARCH_FIRST_MODE=legacy`. |
| **MCP متوازن من 3 مسارات** | `search_capabilities` بيشتغل بـ BM25 إنجليزي صافي (ويرجع للعربي لو مفيش كلمات ASCII)، وبيرجّع `lanes` متوازنة (`skills` / `plugins` / `mcps`) مع حدود جودة متكيّفة وتذكير `nextStep` لفصل الاستكشاف عن التحميل. |
| **الخزنة (Vault)** | بتنقل المهارات قليلة الاستخدام بره الكتالوج النشط وتختصر الوصف، لكنها تفضل قابلة للبحث والتحميل عند الطلب. |
| **الدمج (Merge)** | بيدمج المهارات المتشابهة في مهارة واحدة `*-suite` مع الاحتفاظ بالأصول في `references/`. |
| **حواجز أمان (Guardrails)** | بتنبّه أو توقف قبل النشر، المسح، `git reset --hard`، أو لصق أي أسرار/مفاتيح. |
| **تقرير العائد (ROI)** | أمر `search-first roi` بيقيس التوكنز قبل وبعد وتقدير التوفير الشهري. |

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

## التثبيت السريع

</div>

```bash
# الأسرع عبر npx (بدون dependencies)
npx search-first-agent up

# أو من المصدر مباشرة
git clone https://github.com/TITNsenpai/search-first.git
cd search-first
npm run up        # تثبيت الـ hooks وبناء الفهرس وتشغيل الفحص
```

<div dir="rtl">

الأمر `up` مش بيحرّك ولا يعدّل أي مهارة عندك. خطوات `vault` و`merge` اختيارية وبالـ `--yes` فقط.

## آمن افتراضيًا (معاينة قبل التطبيق)

</div>

```bash
search-first vault optimize          # معاينة فقط
search-first vault optimize --yes    # تطبيق
search-first merge                   # معاينة المجموعات
search-first merge --yes             # تطبيق
search-first undo --yes              # استرجاع كامل بالبايت وإزالة الـ hooks
```

<div dir="rtl">

## النتائج المقاسة (جهاز Windows 11 — لقطة مرجعية)

| القياس | النتيجة | طريقة القياس |
| :--- | :--- | :--- |
| حجم الكتالوج | `~15,608 / 20,000` توكن (`78%`، `0` مستبعد، `896` مخزن؛ `1,144` قدرة مفهرسة) | `npm run doctor` |
| دقة التوجيه (tuned — `legacy`) | `32/32` (`100.0%`)، Top-1 `23/24` (`95.8%`)، `0` FP | `npm run eval` |
| دقة التوجيه (holdout سابق — `legacy`) | `52/52` (`100.0%`)، Top-1 `38/47` (`80.9%`)، `0` FP | `npm run eval:holdout` |
| دقة التوجيه (holdout v2 معزول — `legacy`) | `46/50` (`92.0%`)، Top-1 `31/36` (`86.1%`)، `1` FP | `eval --file evals/holdout_v2.json` |
| زمن التوجيه الدافئ (Warm) | `7.65–10.01 ms` متوسط (`p95 30.62–37.74 ms`) | اختبارات `eval` |
| زمن الـ hook البارد (`model-first` مقابل `legacy`) | `87.7–96.8 ms` مقابل `202–232 ms` في `legacy` (شامل فتح `node.exe`) | `SEARCH_FIRST_STATELESS=1` |
| حجم تلميح `model-first` | `134` حرف (`~34` توكن) في المهام، و`0` توكن في التحيات والخطوات المتكررة | قياس الهوك لايف |
| الاختبارات وCI | **`89/89` ناجح (`0` فشل)** · **9/9 CI أخضر** | `npm test` · run `#51270041619` (`ubuntu`/`windows`/`macos` × Node `18`/`20`/`22`) |

## الوكلاء المدعومون والحدود المعروفة

- **Antigravity:** تم التحقق من `PreInvocation` hook والقواعد العالمية وسيرفر MCP (7 أدوات) عبر JSON-RPC. شات الـ GUI التفاعلي لم يُختبر آليًا.
- **Claude Code:** تم التحقق من hook وتثبيت المهارة و`mcp list` (`Connected`). تنفيذ `claude.exe -p` توقف بسبب hook قديم في إعدادات الجهاز.
- **Cursor, Windsurf, Gemini CLI, Codex, Cline, Roo Code, OpenCode:** مربوطة عبر MCP وملفات القواعد ومغطاة باختبارات المثبّت (غير مجرّبة حيًا داخل كل منتج).
- منشورة على `npm` باسم [`search-first-agent`](https://www.npmjs.com/package/search-first-agent)؛ **CI ناجح `9/9`** على Linux وmacOS وWindows (Node `18`/`20`/`22`)، والتجربة التفاعلية على Windows 11 مع Node `v25.2.1`.
- بعد أي تحديث، اعمل Reload للـ IDE / MCP server عشان العملية الشغالة في الذاكرة تحمّل `v14.0.0`.

## المساهمة والأمان والترخيص

راجع [CONTRIBUTING.md](./CONTRIBUTING.md) و[SECURITY.md](./SECURITY.md) و[LICENSE](./LICENSE) (رخصة MIT).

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
