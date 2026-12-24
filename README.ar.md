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

# search-first (v14.3.0)

أداة **بدون أي مكتبات خارجية (`0 dependencies`)** توجّه كل رسالة إلى المهارة أو الـ Plugin أو سيرفر الـ MCP المناسب، وتقلّل استهلاك التوكنز الناتج عن وجود مئات المهارات داخل وكلاء الذكاء الاصطناعي.

</div>

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="معمارية التوجيه المزدوج MCP + Hook في search-first" width="100%"></picture>
</p>

<p align="center" id="measured-results">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="نتائج القياس الفعلية: 0 deps، 94 اختبار ناجح، 100.0% holdout v2، زمن توجيه 6-7ms" width="100%"></picture>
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
| **توجيه Model-First (3 مستويات — شامل كل الإيجنتس)** | عبر MCP أو CLI: **T0** دردشة عادية تجاوب مباشرة؛ **T1** طلب صغير يعمل `search_capabilities ← get_skill_instructions (1–2)`؛ **T2** مشروع كبير يعمل **Team Scout** (`queries[]` و`mode: "scout"` + `recommendedInstalls`) ← يسأل 2–4 أسئلة في نفس الدور ← **Prune** (`[SF \| STEP 5 PRUNE]`) ← يحمّل آخر `1–3` مهارات دفعة واحدة. |
| **MCP من 3 مسارات + تقسيم صفحات** | `search_capabilities` يوازن بين `skills`/`plugins`/`mcps` ويدعم `skill_kind` (`planning`/`execution`) و`profile` و`NOCA_SKILLS_DIR` ويمتنع بـ `noMatch: true`. `get_skill_instructions` يدعم `section: "full" \| "core" \| "verification"` و`offset` للصفحات الطويلة. |
| **ضوابط حتمية مستوحاة من NOCA** | موافقات SHA-256 لمرة واحدة (`search-first approve`) مع بوابة `PreToolUse` (`Bash`) في Claude Code، سجل **`audit-events.jsonl`** منقّح من الأسرار (`audit-log`)، تحقق إغلاق بدليل **`verify_completion`** (`verify-evidence`)، وفحص حزم المهارات ضد الـ symlinks (`audit --strict`). |
| **الخزنة (Vault)** | تقيس توكنز `skills` و`mcp` و`subagents` فعلياً من الهارد، تنقل المهارات قليلة الاستخدام لـ `skill-vault/`، وتقلّص الوصف بتكيّف (`105 → 76 → 62`) مع استرجاع حرفي byte-for-byte. |
| **الدمج (Merge)** | بيدمج المهارات المتشابهة في مهارة واحدة `*-suite` مع الاحتفاظ بالأصول في `references/` وفهرسة جداول التوجيه. |
| **حواجز أمان (Guardrails)** | بتنبّه أو توقف قبل النشر، المسح، `git reset --hard`، أو لصق أي أسرار (ومنْع حتمي على Claude Code `PreToolUse`). |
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
| حجم الكتالوج | `~16,608 / 20,000` توكن (`83%`، `0` مستبعد \| `skills=12,605`، `mcp=3,848`، `subagents=155`، `vaulted=896`؛ `1,171` قدرة مفهرسة) | `npm run doctor` |
| دقة التوجيه (tuned — `legacy`) | `32/32` (`100.0%`)، Top-1 `23/24` (`95.8%`)، `0` FP | `npm run eval` |
| دقة التوجيه (holdout — `legacy`) | `52/52` (`100.0%`)، Top-1 `38/47` (`80.9%`)، `0` FP | `npm run eval:holdout` |
| دقة التوجيه (holdout v2 — `legacy`) | `50/50` (`100.0%`)، Top-1 `31/36` (`86.1%`)، `0` FP | `eval --file evals/holdout_v2.json` |
| زمن التوجيه الدافئ (Warm) | `5.81–7.26 ms` متوسط (`p95 23.35–35.38 ms`) | اختبارات `eval` |
| حجم الفهرس | `711.0 KB` فهرس معكوس + `91.3 KB` fast-path | `npm run up` |
| الاختبارات وCI | **`94/94` ناجح (`0` فشل)** · CI سابق على `v14.0.0`: `9/9` أخضر | `npm test` · run `#51270041619` |

## الوكلاء المدعومون والحدود المعروفة

- **Antigravity:** `PreInvocation` و`PostToolUse` (`read_file`) وسيرفر MCP (8 أدوات، `eager` للبحث والتحميل) مُعدّة ومختبرة محلياً. اعمل **Reload Window** بعد التحديث.
- **Claude Code:** `UserPromptSubmit` و`PostToolUse` (`Read`) وبوابة **`PreToolUse` (`Bash`)** الحتمية بـ SHA-256 وسيرفر MCP (8 أدوات) مختبرة عبر اختبارات الهوك المعزولة.
- **NOCA (`NOCA_SKILLS_DIR`), Cursor, Windsurf, Gemini CLI, Codex, Cline, Roo Code, OpenCode:** مدعومة عبر MCP وCLI (`search`/`read`/`approve`/`audit-log`/`verify-evidence`) وملفات القواعد؛ راجع جدول **"Where the Boundary Ends"** في [SECURITY.md](./SECURITY.md).
- منشورة على `npm` باسم [`search-first-agent`](https://www.npmjs.com/package/search-first-agent) (**`14.3.0`**).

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
