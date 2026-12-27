# Search First 16.1 · دليل التشغيل

<div dir="rtl">

## البدء السريع

تحتاج Node.js 18 أو أحدث بدون أي مكتبات خارجية (`0 dependencies`). شغّل الأوامر من مجلد المشروع المستهدف (وعند التشغيل من نسخة مستنسخة من المستودع استبدل `search-first` بـ `node /absolute/path/to/search-first/bin/search-first.mjs`).

</div>

```sh
search-first eval --offline
search-first up --agent codex --dry-run
search-first up --agent codex
```

<div dir="rtl">

استبدل `codex` بمعرّف الوكيل المناسب (`antigravity`, `claude-code`, `cursor`, `windsurf`, `gemini-cli`, `muse`, `codex`, `cline`, `roo-code`, `opencode`, `trae`, `continue`, `junie`, `openhands`, `aider-desk`, `openclaw`, `copilot`, `kiro`, `pi`, `goose`, `qwen`, `zed`, `devin`, `augment`, `generic-tier-c`). استخدم `up --dry-run` دائمًا للمعاينة قبل التثبيت. يثبّت الأمر `up` أيضًا مشغّلًا محليًا مستقلًا في `~/.local/bin/search-first` (و`search-first.cmd` على Windows) لا يتأثر بمسح كاش `npx` ويمكن التراجع عنه بالكامل عبر `search-first undo --yes`.

## إزاي توفّر من غير ما تضيّع التفاصيل

١. الأسئلة العادية لا تحتاج بحثًا. لمهمة محدّدة، ابدأ بـ `search-first search "ترحيل SQL آمن" --lean`. النتيجة المختصرة تعرض أفضل الترشيحات. إذا كان الفرق صغيرًا، استخدم تفاصيل مهمة المستخدم للفصل بين الاختيارات. اسأله فقط لو الاختيار مهم والمعلومات ناقصة.

٢. اقرأ مهارة المرحلة الحالية عبر `search-first read ID --query "rollback" --json`. احتفظ بمفتاح `key` فقط طالما النص نفسه ظاهر للوكيل. أرسل `--known-key KEY` عند الحاجة لإعادة الفحص. لو اختفى النص من السياق، اطلبه مجددًا من غير المفتاح.

٣. القراءة التلقائية تحتفظ بالأقسام الأساسية والعقود. قد تؤجّل أمثلة ومراجع، وتُظهر تنبيهًا عند حصول ذلك. أضف `--section full` للتفاصيل واستخدم `--offset` للصفحات التالية. `--budget 900` حد تقديري اختياري لكل مهارة. إذا كانت التعليمات الضرورية أكبر من الحد، تتوقف القراءة وتوضح المطلوب.

٤. للأعمال المتعددة، ابدأ بخطة. الوكيل يختار وينفّذ، والمحرك يفحص التبعيات والتعارضات. `manual` تعني أن هذه المرحلة تحتاج عملًا مباشرًا من الوكيل أو مهارة أخرى. الاقتراحات روابط مرجعية فقط. لا يتم التثبيت تلقائيًا.

</div>

```sh
search-first workflow plan "اعملي متجر إلكتروني باستخدام Next.js وSupabase وStripe" --session shop
search-first workflow status --session shop
search-first workflow next --session shop
```

<div dir="rtl">

استخدم قيمة `active.session` التي أرجعها الأمر الأخير في أمر الاختبار. ارجع إلى اسم الخطة `shop` للتحقق والتقدّم. استخدم أمر اختبار مشروعك الفعلي. لا تقدّم إقرارًا بفحص لم تنفّذه.

</div>

```sh
search-first run --session STEP_ID -- node --test
search-first workflow verify --session shop --require-command "node --test"
search-first workflow next --session shop
```

<div dir="rtl">

عند التعادل استخدم `workflow choose ID --session shop` أو `choose skip` للمعالجة اليدوية. لو أخفقت مهارة وقررت تغييرها، استخدم `workflow fail --session shop` لمراجعة البدائل المتوافقة. لا يُعاد اقتراح الفاشل في نفس الخطة. لإعادة التخطيط المقصودة استخدم جلسة مختلفة أو `plan --replace`. لتقييم الاستهلاك استعمل `quality` و`costs` و`dashboard --out report.html`. التقرير صفحة محلية تفاعلية، وتقديرات النص المؤجّل منفصلة عن استهلاك النموذج الفعلي.

</div>

## Agent integration

The default standing rule asks the agent to start with a short search. Direct CLI and MCP consumers can request detailed metadata by omitting `--lean` or `lean: true`. Search defaults to a shortlist of three. Detailed multi-role requests can return extra matches for role and tool coverage. Use `search_capabilities` with `queries` to scout multiple roles. `confidence.score` is a heuristic from lexical coverage, contract matches, missing prerequisites and the gap to the next eligible result. A relative gap of 7% or less returns `ask`. The score is not a probability.

`get_skill_instructions` defaults to `auto`. The optional MCP fields are `query`, `budget` and `known_key`. The single-read key is in `_meta.key`. Reusing an unchanged key issues no new read receipt. A supplied offset or legacy `max_chars` alone selects paginated full text. Explicit capsule, core and verification reads retain their older extraction behavior. Use full text when an example, linked resource, unusual heading or omitted detail matters. Auto uses Markdown headings and warning markers, so it cannot guarantee semantic completeness. The soft target grows with task terms and mandatory content. Estimated counts use the built-in character heuristic. No provider is called.

## Planning and verification

```sh
search-first workflow check schema-writer api-builder --tool node --permission local-write
search-first workflow plan --skill schema-writer --skill api-builder --session build1
search-first workflow plan --role "schema migration" --role "backend API" --session build2
search-first workflow next --session build2 --query "rollback"
search-first workflow verify --session build2 --attest "review=Describe the completed check here"
```

IDs, role names, check IDs and commands above are examples. Use installed skills and actual evidence. Repeated `--skill` selects explicit roots. Repeated `--role` supplies independent search terms. The default decomposition uses subgoals, with a specialized nine-role template for store builds. Verification and delivery remain the agent's responsibility. The contract graph expands `requires.skills` first and rejects cycles, missing prerequisites, conflicting outputs and declared conflicts. List producers before consumers or encode their dependency in the contract. Tool and permission declarations on the plan are capability descriptions only. They cannot grant permissions or override host restrictions.

Only the active step returns instructions. Repeating `next` returns a short pointer until `--reload` is requested. The plan stores IDs, hashes, compact candidate paths, scope flags and status locally. It never stores the goal text. A changed selected file requires re-planning. The one-hour evidence window uses the active step's unique session. Rerun `next --reload` and checks after context loss or expiry. Verification requires evidence of the read, contract checks, declared outputs and any required commands. Steps without substantive checks need an explicit `--require-command`. The agent still needs to run an appropriate end-to-end check before delivery. Manual phases keep automatic completion false. A failed verification leaves the step open for repair. `fail` explicitly abandons it and filters alternatives. An unavailable dependency requires a new plan.

The optional CLI workflow does not replace host gates or install additional MCP tools. Claude Code's existing Tier 2 gate still requires its own scout, questions and phase load in the host session. Use the original MCP protocol for that gate.

## Project history, quality and cost

```sh
search-first project prefer api-builder
search-first project avoid old-builder
search-first project show
search-first project forget api-builder
search-first usage record --session build2 --model example --skill api-builder --input 2500 --output 600 --input-rate 1 --output-rate 4
search-first usage record --session another --model example --skill schema-writer --input 700 --output 20 --cost 0.002
search-first quality
search-first costs
search-first dashboard --out report.html
```

Use actual deltas once per model call. Input and output rates are USD per million tokens. `--cost` supplies a reported USD amount instead. Never attribute the same whole-task bill to several skills. Unknown prices remain unpriced. The dashboard stores a static snapshot without external resources. Use `--replace` to refresh an existing report. The task grouping key is the first 12 hex characters of SHA-256 of the supplied session ID.

New outcomes and preferences are scoped by absolute working directory. Legacy unscoped outcomes remain visible to ranking, while the project report counts only scoped records. Preference multipliers apply after matching. `avoid` is a demotion. `forget` removes a preference. Older global feedback and rule memory remain separate. Quality combines twice-weighted successes, compliance passes and a neutral prior. Estimated text efficiency adjusts that value by at most five percent. No outcomes means no quality score. The report reads up to 2,000 count events and 1,000 scoped outcomes from active logs. Token estimates cover loaded instruction bodies and deferred sections, excluding provider overhead, cache discounts and later rereads.

## Validation and isolation

```sh
search-first eval --offline --json
search-first sandbox --input check.mjs -- node check.mjs
search-first verify-contract my-check --sandbox --input sample.json --json
```

The offline regression compares the same ranker with detailed and lean scout output on four bundled fixtures. Paths are normalized for reproducibility. It checks first picks and negative controls. It does not measure live agent task quality, latency or API billing.

Successful observed test commands, CLI runs and contract commands can carry a digest of the current workspace. Git covers tracked and non-ignored untracked files under the working directory. Outside Git the bounded fallback skips `node_modules` and `.git`. Symlink targets are recorded as links. Ignored dependencies, environment changes and external services remain outside this assurance. Use a dedicated data directory outside the project. Missing or oversized snapshots can require a rerun in a smaller scope. Earlier audit entries without digests retain their legacy semantics.

Sandbox mode needs Linux with Bubblewrap and prlimit. It exposes the system runtime under `/usr`, Node and read-only copies of up to 64 regular files totaling 16 MiB. It isolates the network and home, bounds output, CPU time and temporary space and refuses execution if isolation fails. Only pass reviewed inputs. This is process isolation with a shared kernel. Review output before sharing it. A sandbox result is scoped to the supplied inputs and never becomes host command evidence. See [SECURITY.md](../SECURITY.md).
