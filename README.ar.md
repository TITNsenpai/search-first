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

# search-first (v13.3.0)

أداة **بدون أي مكتبات خارجية (`0 dependencies`)** توجّه كل رسالة إلى المهارة أو الـ Plugin أو سيرفر الـ MCP المناسب، وتقلّل استهلاك التوكنز الناتج عن وجود مئات المهارات داخل وكلاء الذكاء الاصطناعي.

</div>

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="معمارية التوجيه المزدوج MCP + Hook في search-first" width="100%"></picture>
</p>

<p align="center" id="measured-results">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="نتائج القياس الفعلية: 0 deps، 86 اختبار ناجح، 84.0% دقة holdout v2، زمن توجيه 11-14ms" width="100%"></picture>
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
| **التوجيه واكتشاف MCP** | عمل مزدوج **MCP + Hook**: في المهام الفعلية بيتم استدعاء `search_capabilities` + `get_skill_instructions`، ومعاها hook محلي سريع بيبحث بـ BM25 وإطارات دلالية (عربي، إنجليزي، فرانكو). الدردشة العادية بتعدّي بـ `0` توكنز. |
| **الخزنة (Vault)** | بتنقل المهارات قليلة الاستخدام بره الكتالوج النشط وتختصر الوصف، لكنها تفضل قابلة للبحث والتحميل عند الطلب. |
| **الدمج (Merge)** | بيدمج المهارات المتشابهة في مهارة واحدة `*-suite` مع الاحتفاظ بالأصول في `references/`. |
| **حواجز أمان (Guardrails)** | بتنبّه أو توقف قبل النشر، المسح، `git reset --hard`، أو لصق أي أسرار/مفاتيح. |
| **تقرير العائد (ROI)** | أمر `search-first roi` بيقيس التوكنز قبل وبعد وتقدير التوفير الشهري. |

## التثبيت السريع

</div>

```bash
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
| حجم الكتالوج | `~17,897 / 20,000` توكن (`89.5%`، `0` مستبعد، `870` مخزن؛ `1,145` قدرة مفهرسة) | `npm run doctor` |
| دقة التوجيه (tuned) | `32/32` (`100.0%`)، Top-1 `24/24`، `0` FP | `npm run eval` |
| دقة التوجيه (holdout سابق) | `52/52` (`100.0%`)، Top-1 `42/47` (`89.4%`)، `0` FP | `npm run eval:holdout` |
| دقة التوجيه (holdout v2 معزول) | `42/50` (`84.0%`)، Top-1 `30/36` (`83.3%`)، `2` FP | `eval --file evals/holdout_v2.json` |
| زمن التوجيه الدافئ (Warm) | `10.75–14.10 ms` متوسط (`p95 43.12–56.02 ms`) | اختبارات `eval` |
| زمن الـ hook البارد على Windows | `129–389 ms` (منها `~101.66 ms` فتح `node.exe`؛ التنفيذ الداخلي `37–57 ms`) | `SEARCH_FIRST_STATELESS=1` |
| الاختبارات الآلية | `86` ناجح (`0` فشل) | `npm test` |

## الوكلاء المدعومون والحدود المعروفة

- **Antigravity:** تم التحقق من `PreInvocation` hook والقواعد العالمية وسيرفر MCP (7 أدوات) عبر JSON-RPC. شات الـ GUI التفاعلي لم يُختبر آليًا.
- **Claude Code:** تم التحقق من hook وتثبيت المهارة و`mcp list` (`Connected`). تنفيذ `claude.exe -p` توقف بسبب hook قديم في إعدادات الجهاز.
- **Cursor, Windsurf, Gemini CLI, Codex, Cline, Roo Code, OpenCode:** مربوطة عبر MCP وملفات القواعد ومغطاة باختبارات المثبّت (غير مجرّبة حيًا داخل كل منتج).
- غير منشورة على `npm` بعد، واختُبرت على Windows 11 مع Node `v25.2.1` (مع إعداد CI لـ Linux وmacOS وWindows).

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
