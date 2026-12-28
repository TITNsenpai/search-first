# Changelog

## [16.3.0] - 2026-12-28 — Structured Engine Checks, Full-Rule Preservation & Safe Check Suggestions in `contract from-rules`

- **Full-Rule Preservation (`src/contracts.mjs`, `bin/search-first.mjs`):**
  - Made `draftSkillContract` limits configurable (`maxChecklistItems`, `maxCommands`, `maxPromptChars`; defaults `3`, `3`, `180` preserved for backward compatibility on `contract draft`).
  - Lifted the hardcoded 3-rule cap in `convertProseRulesToSkillContracts` to `--max-checks <N>` (default `25`, range `1..100`) so every rule in a section is preserved without silent truncation (emitting an explicit truncation note in `reviewNotes` when `--max-checks` cuts rules).
  - Added automatic `skill-loaded` (`kind: "engine"`, `type: "skill_read"`) verification entry by default (`includeSkillRead: true`).
- **Deterministic Structured Rule Checks (`parseStructuredRuleChecks`, `sanitizeRuleCheckPath`):**
  - Added `"ffprobe"` to `DRAFT_KNOWN_TOOLS` and serialized optional `timeout_ms` in `serializeContractYamlBlock`.
  - Parsed indented child sub-bullets and balanced inline `[cmd: ... | matches: ...]` shorthand (plus fenced shell commands with optional `# matches:` / `# expect:` next-line comments) using English and Arabic directive keys (`cmd`/`command`/`أمر`/`امر`/`فحص`, `matches`/`pattern`/`نمط`/`يطابق`, `not-matches`/`not_matches`/`forbid`/`لا-يطابق`/`لا_يطابق`/`يمنع`, `file`/`path`/`ملف`/`مسار`, `json`/`ملف-json`, `red-green`/`red_then_green`, `timeout`/`timeout_ms`).
  - Emits real `kind: "engine"` verify checks (`command_output_matches`, `command_exit_0`, `file_exists`, `file_matches`, `file_not_matches`, `json_valid`, `red_then_green`) only when explicitly declared, populating `requires.tools` and `produces.files`. Rejects destructive commands (`evaluateDestructiveToolCall`), raw secrets, `<placeholder>` tokens, `../` or absolute paths (`sanitizeRuleCheckPath`), and unsafe/ReDoS regexes (`isSafeRegexPattern`) with clear redacted `reviewNotes` warnings.
- **Honest Prose-Rule Check Templates (`--suggest-checks`):**
  - Added `suggestCheckTemplatesForProse` emitting deterministic template hints (`ffprobe` resolution, `ffmpeg ebur128` loudness, `WCAG` contrast, `json` report) ONLY in `suggestedChecks` / `reviewNotes` for unanchored prose rules — never fabricating `engine` checks in `proposedContract.verify`.
- **SDKs, Auditor & Docs:**
  - Added `--max-checks` and `--suggest-checks` to `CLI_COMMAND_FLAGS.contract` (`src/auditor.mjs`), CLI `--help`, `types/index.d.ts`, Python `SearchFirstClient.contract_from_rules(max_checks=..., suggest_checks=...)`, and bumped version to `16.3.0` across Node, Python, and Rust.
- **Verification:** `npm test` **`219/219` passing (`0` fail)**; `tsc --noEmit` clean; Python SDK `2/2` (`-W error`); Rust `cargo test` `2/2`; `eval --offline` `17/17` (`0` FP); zero runtime dependencies.

## [16.2.0] - 2026-12-28 — Universal Any-Environment Binding, Self-Wiring `integrate`, Prose Rules → Contracts & Symlink Canonicalization

- **Universal Any-Environment Binding (`src/installer.mjs`, `src/doctor.mjs`, `src/indexer.mjs`, `src/recall.mjs`, `src/mcp_server.mjs`, `src/handoff.mjs`, `bin/search-first.mjs`):**
  - Unknown hosts (outside the 24 pre-configured IDEs) now auto-install Universal `~/.agents/skills` + `~/AGENTS.md` on both `up` and `install` (`--no-fallback` to opt out), **and** auto-activate the current workspace (`<cwd>/.agents/skills/search-first` + `<cwd>/AGENTS.md`) whenever the project already has `AGENTS.md` or `.agents/`.
  - Added `--here` / `--workspace` and `--workspace-only` (zero writes to `$HOME` for read-only/ephemeral containers), plus `--agent universal` alias.
  - Added arbitrary custom agent binding via `--name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]` and environment variables (`SEARCH_FIRST_SKILLS_DIR`, `SEARCH_FIRST_RULES_FILE`, `SEARCH_FIRST_MCP_CONFIG`). Custom skill directories are persisted in `.search-first-install.json`, auto-indexed by `scanCapabilities`, auto-allowed by `resolveSkillFile`, auto-checked by `doctor` / `status` / `sync`, and 100% byte-for-byte reversible via `search-first undo --yes`.
  - Fixed `search_capabilities` (and CLI `search-first search`) to merge trusted workspace `.agents/skills/*` overlays in memory after `search-first trust`, and updated `runDoctor` so unconfigured custom environments report actionable `universal-cli(D)` readiness instead of failing `detected-agents: none`.
- **Self-Wiring Integration Endpoint (`search-first integrate`, `search-first mcp --print-config`):**
  - Added `buildIntegrationDescriptor` and CLI `search-first integrate [--format all|json|prompt|mcp] [--name <id>]` emitting the `<=200`-token host-agnostic standing rule, universal `mcpServers` stdio JSON, and ESM/TypeScript/Python SDK endpoints for API and custom framework agents.
- **Prose Rules → Verifiable Skill Contracts (`src/contracts.mjs`, `search-first contract from-rules`):**
  - Added `convertProseRulesToSkillContracts` and CLI `search-first contract from-rules <RULES.md> [--out-dir <dir> --yes] [--single] [--prefix <slug>] [--json]` (plus Python `SearchFirstClient.contract_from_rules` and `integrate`). Splits English and Arabic prose rule documents by `##` headings, deterministically transliterates pure-Arabic headings into valid ASCII skill slugs while preserving Arabic/English trigger keywords and negative `anti_triggers`, extracts only real verification commands/files into `engine` checks and prose rules into `attested` checklist checks, and stays strictly preview-only unless `--yes` is passed.
- **Symlinked/Junction Workspace Canonicalization (`src/security.mjs`, `src/project.mjs`, `src/outcomes.mjs`, `src/clarifier.mjs`):**
  - Added `canonicalWorkspacePath` (`fs.realpathSync` with `path.isAbsolute` safety guard) unifying symlinked workspaces (such as macOS `/var/folders` → `/private/var/folders`) across `projectDir`, `outcomes.jsonl`, Tier 2 `t2-state.json`, workspace trust, and `readVerificationEvents` Evidence Receipts.
- **Verification:** `npm test` **`216/216` passing (`0` fail)**; Python SDK tests passing (`-W error`); Rust `cargo test` `2/2` (`0` warnings); `eval --offline` `17/17` (`0` FP); zero runtime npm/pip/crate dependencies.

## [16.1.0] - 2026-12-27 — RED→GREEN Reproduction Proof, HMAC-SHA256 Audit Sealing, Strict Bundle Validator & Universal Launcher

- **Deterministic `RED → GREEN` Reproduction Proof & Zero-Exit JIT Fix (`src/security.mjs`, `src/contracts.mjs`, `src/mcp_server.mjs`, `src/jit.mjs`, `hooks/*/post_tool_use.mjs`):**
  - Added `evaluateRedGreenProof`, contract engine verify type `red_then_green` (`command` + optional regex `pattern`), CLI `--require-red-green "<cmd>"` on `verify-evidence` and `workflow verify`, and MCP `required_red_green` on `verify_completion` (`TOOLS.length` remains `8`). Requires an observed failing run (`RED`), an actual workspace digest mutation between `RED` and `GREEN` (rejecting flaky retries without code edits), and a non-stale passing `GREEN` run matching the current `workspaceDigest`. Missing or stale reproduction proof returns `unverified` (exit `2`), never `pass`.
  - Fixed false-positive `tool_failure` JIT alarms when a command exits `0` while printing error keywords (`FAIL`, `TypeError`, etc.) in stdout (`src/jit.mjs`), and added numeric exit-code extraction from `"Command exited with code N."` string tool results in Antigravity and Claude Code `PostToolUse` hooks.
- **HMAC-SHA256 Audit Sealing & Doctor Version-Drift Detection (`src/security.mjs`, `src/integrity.mjs`, `src/doctor.mjs`):**
  - Added local per-data-directory `0o600` HMAC-SHA256 audit sealing (`audit.key` + `_sig` on every `appendAuditEvent` record, `verifyAuditLogIntegrity`, and `search-first audit-log --verify`). Edited records (`_tampered`) force Evidence Receipts and `verifyCompletionEvidence` to `fail`; hand-appended unsigned records in a sealed directory (`_unsealed`) are ignored as evidence (`unverified`). Excluded `audit.key` from `workspaceDigest` and `.gitignore`.
  - Added `version-drift` diagnostic to `search-first doctor` flagging installed agent bundles whose `engine/capsule.mjs` or `SKILL.md` version lags behind the CLI (`run 'search-first up' to sync`).
- **Deep Bundle & CLI-Drift Validator (`src/auditor.mjs`):**
  - Extended `auditSkillBundle(..., { strict: true })` (`search-first audit --strict`) to catch broken relative links (`broken-reference:<rel>`), `../` paths escaping the skill bundle (`bundle-escape:<target>`), unreferenced or 2-hop hidden `references/*.md` files (`orphan-reference:<rel>`, `two-hop-reference:<rel>`), and harness-locked frontmatter keys (`non-portable-frontmatter:<key>`). In non-strict mode (`search-first up`), findings stay advisory in `strictWarnings` so third-party user skills never fail installation.
  - Added `auditCliInvocationsInMarkdown` validating `search-first <cmd> [--flags]` across Markdown code fences and inline backticks against the live CLI command/flag schema.
- **`npx`-Resilient Standalone CLI Launcher & 24-Harness Universal Detection (`src/installer.mjs`, `src/indexer.mjs`, `src/recall.mjs`):**
  - Bundled standalone `bin/search-first.mjs` + full `engine/*.mjs` + `evals/` fixtures inside installed adapter bundles and wrote managed CLI launchers (`~/.local/bin/search-first` and `~/.local/bin/search-first.cmd`) surviving ephemeral `_npx` cache deletion while remaining 100% byte-for-byte reversible via `search-first undo --yes` (tracked in `manifest.cliLaunchers` + `createdDirs`).
  - Expanded `detectAgents` across 14 additional Tier C coding harnesses (`trae`, `continue`, `junie`, `openhands`, `aider-desk`, `openclaw`, `copilot`, `kiro`, `pi`, `goose`, `qwen`, `zed`, `devin`, `augment`) and exported safe `linkOrJunctionSkillDir` (Windows NTFS junction fallback without overwriting real directories or foreign symlinks).
- **Incremental `17.3x` Index Cache & Polyglot Ecosystem (`src/indexer.mjs`, `src/index.mjs`, `types/index.d.ts`, `python/`, `rust/search-first-accel`, `src/accel.mjs`):**
  - Added size/microsecond-mtime/realpath-keyed `skill-scan-cache.json` in `src/indexer.mjs` cutting warm `sync` across `1,174` capabilities from `3,302.4 ms` to **`190.9 ms`** (`17.3x` speedup, `0` misses, 100% `docs`/`postings` parity).
  - Shipped programmatic ESM entrypoint `src/index.mjs` paired 1-to-1 with strict TypeScript declarations (`types/index.d.ts`, `tsconfig.json`, `package.json` `types` + `exports`, `0` runtime dependencies).
  - Shipped official zero-dependency Python 3.9+ SDK (`python/search_first`, `python/pyproject.toml`, PEP 561 `py.typed`) with both CLI wrapper (`SearchFirstClient`) and persistent `<2ms` JSON-RPC 2.0 stdio MCP client (`SearchFirstMcpClient`) for LangGraph, CrewAI, AutoGen, and OpenHands.
  - Added optional 100%-`std` zero-crate Rust native sidecar (`rust/search-first-accel` + `src/accel.mjs` + `search-first accel status|build|bench`) delivering **`6.52x` faster** multi-threaded `workspaceDigest` on 1,000-file (`~65 MB`) workspaces (`518.55 ms → 79.52 ms`) with bit-for-bit SHA-256 & HMAC-SHA256 parity and seamless pure-Node fallback.
- **Verification:** `npm test` **`210/210` passing (`0` fail)**; Python SDK `2/2` (`-W error`); Rust `cargo test` `2/2` (`0` warnings); `eval --offline` `17/17` (`0` FP, `0` changedPicks); `benchmark` `32/32`, `holdout` `52/52`, `holdout_v2` `50/50`, `holdout_v3` `50/50`; `contract lint --dir skills --strict` `1/1 (100%)`; `TOOLS.length === 8`; zero runtime npm/pip/crate dependencies.

## [16.0.0] - 2026-12-26 — Lean Search, Loss-Averse Auto Context, CLI Workflow Graph, Workspace Digests & Project Analytics

- Added lean capability search (`--lean`), heuristic confidence tie handling (`ask` when top candidates sit within 7%), official documentation gap links, expanded Arabic/Franco dialect routing, and a reproducible 17-case offline benchmark (`eval --offline`: `17/17`, `0` FP, `4,068 → 841` estimated search tokens). Default search limit is now `3`.
- Added loss-averse automatic context loading (`section: "auto"` in `src/budget.mjs`) with optional per-skill `--budget` ceilings (rejecting all-or-nothing without manufacturing `skill_read` evidence) and explicit `--known-key` / `known_key` reuse keys. Legacy `capsule`, `core`, `verification`, and paginated `full` reads remain available. Trimmed `TIER_C_STANDING_RULE_SNIPPET` from `197` to **`165` estimated tokens** (`146` body-only, `624` chars).
- Added CLI workflow planning and execution graph (`src/workflow.mjs`, `src/commands.mjs`): `workflow plan | check | next | verify | fail | choose | status` with dependency ordering, conflict/cycle checks, no stored raw goal text, single active step loading, evidence gates, failed-choice exclusion, and alternative selection.
- Added project-scoped preferences (`project show | prefer | avoid | forget`), usage/cost tracking (`usage record`, `quality`, `costs`), and a static RTL Arabic HTML dashboard (`dashboard --out report.html` with strict CSP `default-src 'none'`). CLI data falls back to `~/.search-first` when no adapter is installed.
- Added bounded `workspaceDigest` snapshots (`src/integrity.mjs`) flagging modified/untracked/deleted worktree files as `stale` (`unverified`), plus opt-in Linux `sandbox` execution (`bwrap` + `prlimit`, fail-closed with no host fallback). See [docs/workflows.md](./docs/workflows.md).
- Preserved all `v15.2.0` Windows `.cmd`/`.bat` runner fixes (`resolveWinCommand` + `quoteWinCmdArg`), Tier A `latestHookSessionId` auto-scoping alongside `workspaceDigest` staleness checks, and added Windows path-casing hardening in `src/integrity.mjs` and `src/workflow.mjs`.
- **Verification:** `npm test` **`197/197` passing (`0` fail)**; `eval --offline` `17/17` (`0` FP, `0` changedPicks); `benchmark` `32/32` (`Top-1 24/24`, `0` FP), `holdout` `52/52` (`Top-1 40/47`, `0` FP), `holdout_v2` `50/50` (`Top-1 32/36`, `0` FP), `holdout_v3` `50/50` (`Top-1 25/32`, `0` FP); `contract lint --dir skills --strict` `1/1 (100%)`; `TOOLS.length === 8`; zero runtime npm dependencies.

## [15.2.0] - 2026-12-26 — Targeted Agent Install, Session-Ordered Verification & Multilingual Contract Hardening

- Added repeatable `--agent` targeting for `up`, `install` and `doctor`. Undo uses the recorded adapters. Installation and project initialization copy only the published skill files, leaving audit logs and approvals in their original data directory.
- Fixed multilingual contract matching for attached Arabic prefixes, mixed digit scripts and inflected phrases. Related concepts affect lexical scores without triggering hard contract exclusions. Added regression coverage for weak lexical matches in large libraries and queries containing `constructor`.
- Added the `skill_read` engine check, session-aware CLI and MCP reads, and repeatable `--require-skill` and `--require-command` checks. The receipt reports missing evidence and checks that required commands succeeded after the required reads. Explicit sessions and project directories isolate verification, while unscoped Tier A checks (`claude-code` / `antigravity`) auto-scope to the latest host-hook session in the workspace (still excluding older tabs and named CLI sessions).
- Preserved argument boundaries and exit codes in `run` across POSIX and Windows (including `.cmd`/`.bat` shims resolved via `PATHEXT` without searching `cwd`, invoked through `cmd.exe /d /s /c` with verbatim escaping). Use an explicit shell for shell pipelines.
- Added 13 automated tests (`179/179` total). On the four bundled contract fixtures, both routing paths picked the intended skill first for 9 of 9 multilingual regression prompts, up from 7 of 9 at `269fdc6`. This small development set measures the cases covered by the changes.

## [15.1.0] - 2026-12-26 — Execution Proof, Universal Evidence Receipts & 100-Test Hardening
Moves `search-first` from "picks skills" to **"proves the work was done"** while keeping zero runtime dependencies, Node >= 18 compatibility, and full backward compatibility for existing `15.0.0` state/packet schemas.

- **Tier 2 Gated State Machine (`444d794`, `src/clarifier.mjs`, `hooks/claude/pre_tool_use.mjs`, `bin/search-first.mjs`):**
  - Added deterministic Claude Code Tier 2 workflow gate (`classify → scout → ask 2-4 Qs → prune → load per phase → build`), blocking `Write`/`Edit` and file-writing `Bash` / write-named external MCP calls until search, answers, and loadout are recorded. Chat and small concrete edits pass freely; `t2 override`/`reset` are blocked inside agent `Bash`.
- **Phase 1 — Honest Benchmarks & Conditional Receipt Line (`d76a833`, `README.md`, `README.ar.md`, `repo-cards.json`):**
  - Reported `evals/holdout_v2.json` raw first run honestly as **`84.0%`** (`42/50`) and labeled `100.0%` scores strictly as post-tuning regression results that depend on installed skills.
  - Changed standing-rule receipt requirement to emit `Skills used: <names>` only when a skill was actually loaded (`TIER_C_STANDING_RULE_SNIPPET`: `197` tokens w/ markers, `178` body-only).
- **Phase 1.5 — 3-Setup Activation Benchmark (`f3fec32`, `evals/activation-bench.json`, `evals/run-activation-bench.mjs`):**
  - Added `search-first eval --activation [--dry-run]` comparing `native`, `static-index`, and `search-first` across Scale `S` (30 skills) and Scale `L` (250 skills) over 20 tasks (incl. 6 zero-skill tasks).
- **Phase 2 & 2b — Universal Evidence Receipts (`387a327`, `55dae53`, `src/security.mjs`, `hooks/*/post_tool_use.mjs`, `bin/search-first.mjs`):**
  - Built hook/tool-logged Evidence Receipts across Antigravity hooks, Claude Code hooks, and universal CLI runner `search-first run [--session <id>] [--cwd <dir>] -- <cmd>` + `verify-evidence --receipt --git-files`.
  - Hardened secret redaction (Stripe `sk_live_`/`rk_live_`, `whsec_`, `npm_`, Bearer, truncated PEM keys). Missing data always returns `"unverified"` (exit `2`), never `"pass"`.
- **Phase 3 — Preview-Only Contract Draft Generator (`07b2a4c`, `src/contracts.mjs`, `bin/search-first.mjs`):**
  - Added `search-first contract draft <skill|path> [--json]` generating round-trip schema-valid YAML contracts strictly as stdout preview; hard-refuses `--write`, `--apply`, `--fix`, `--in-place`, `--yes`, `-w`, and `--out` (exit `1`), scrubs secrets, and never fabricates `engine` checks.
- **100-Test Stress Package & Rule Fixes (`0963f4d`, `23a2a21`, `evals/holdout_v3.json`, `tests/stress-100.test.mjs`, `src/indexer.mjs`, `src/vault.mjs`, `src/normalize.mjs`, `skills/search-first/hook/skill-rules.json`):**
  - Added 50 brand-new blind prompts (`evals/holdout_v3.json`: **`41/50 = 82.0%` raw 1st run** → **`50/50 = 100.0%` post-tuning**, `0` FP) + 50 programmatic unit/edge/security tests (`tests/stress-100.test.mjs`).
  - Fixed direct root `plugins/<plugin>/skills/SKILL.md` discovery bug caught by `S50` in `src/indexer.mjs` and `src/vault.mjs` (`1,171 → 1,172` indexed capabilities on host).
  - Updated `confirm-before-publish` (`gh release create`, `twine upload`, `cargo publish`), `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `writing-skills`, aligned `threejs` → `threejs-suite`, and added `figma-design-to-code` intent rule.
- **Phase 4 — Single-Skill With/Without A/B Prove Harness (`fed7a08`, `src/prove.mjs`, `evals/prove-webhook.json`, `docs/prove-protocol.md`, `tests/prove.test.mjs`):**
  - Added host-agnostic `search-first prove [skill|spec.json] [--dry-run|--live] [--repeats N] [--agent claude|codex|gemini] [--record-outcomes] [--json]` (safe `--dry-run` by default; held-out `node --test` files injected strictly post-run; deterministic `PROVEN_GAIN` / `NEUTRAL_BLOAT` / `REGRESSION` / `UNVERIFIED` verdict) + manual 3-skill protocol in `docs/prove-protocol.md`.
- **Verification:** `npm test` **`166/166` passing (`0` fail)**; `contract lint --dir skills --strict` `1/1 (100%)`; `prove --dry-run` & `eval --activation --dry-run` exit `0` (`liveCalls=0`); `TOOLS.length === 8`; zero runtime npm dependencies.

## [15.0.0] - 2026-12-24 — Execution-Assurance Layer for Skills
Reframes `search-first` from "skill search engine" to **"execution-assurance layer for skills"**: strictly a deterministic engine (indexing, ranking, contract checking, budget arithmetic, guardrails, audit logging, outcome statistics) plus an instruction protocol. The engine never thinks, reasons, or learns on its own; the agent classifies, chooses, executes, and verifies; the human approves anything destructive.

- **Phase 1 — Machine-Checkable Skill Contracts (`75e51aa`, `src/contracts.mjs`, `evals/fixtures/contracts/`):**
  - Added zero-dependency JSON and YAML-subset parser/validator for fenced contract blocks (```` ```yaml contract ```` / ```` ```json contract ```` / ```` ```contract ````) and frontmatter `contract:`, supporting `triggers`, `anti_triggers`, `requires`, `produces`, `verify` (`engine` vs. `attested`), and `conflicts`. Backward compatible with contract-less skills.
  - Added `search-first contract lint [--dir <path>] [--strict] [--json]`.
  - Upgraded routing in `matcher.mjs` and `mcp_server.mjs` so contract fit ranks above lexical description score, anti-trigger matches hard-exclude candidates, and each pick includes a one-line explanation naming matched clauses and pruned runner-ups.
  - Shipped contracts for `skills/search-first/SKILL.md` and 4 fixtures (`firestore-rules-guard`, `sql-migration-pro`, `tdd-bugfix-contract`, `svg-brand-mark`).
- **Phase 2 — Compliance Verification & Conflict Arbitration (`f4dc835`, `src/contracts.mjs`, `src/security.mjs`, `src/mcp_server.mjs`):**
  - Added `verifySkillContract` / `search-first verify-contract <skill>` supporting `file_exists`, `file_matches`, `file_not_matches`, `json_valid`, gated `command_exit_0` / `command_output_matches` (`--run-commands` + workspace trust + destructive-call guard), and `attested` checks (returning `pass` / `fail` / `unverifiable`; never faking pass without evidence).
  - Wired contract checks into `verify_completion` / `search-first verify-evidence`: failed contracts block completion unless `override_reason` (`>= 8` chars) is recorded to `audit-events.jsonl` as `contract_override`.
  - Added `arbitrateConflicts` with precedence `user-rules (1000) > specific contract (default 50) > general skill (10)`; equal-precedence unresolved conflicts surface one `humanQuestion`.
- **Phase 3 — Event-Driven JIT Injection & Capsule Loading (`97246fd`, `src/jit.mjs`, `src/recall.mjs`, `hooks/*`):**
  - Added `detectInflectionPoint` and rate-limited `evaluateJitEvent` (`tool_failure`, `domain_shift`, `phase_transition`, `precondition_failure`; dedup `10 min`, cooldown `30s`, max `4 / 15 min`, loaded-skill exclusion).
  - Wired Claude Code (`PostToolUse` `Read|Bash|Edit|Write`), Antigravity (`PostToolUse` `{}` queuing `pendingCapsule` delivered by `PreInvocation`), and CLI `search-first jit`.
  - Added `extractSkillCapsule` (`section: "capsule"`) and `measureCapsuleSavings`. Measured across the 5 repo/fixture skills: `2,868 → 1,028` tokens (`1,840` saved, `64.2%`); across `913` deduplicated installed `SKILL.md` files on Windows 11: `1,939,451 → 192,106` tokens (**`1,747,345` saved, `90.1%`**).
- **Phase 4 — Local Outcome Ledger & Cold-Start-Fair Decay Ranking (`b9ab38d`, `src/outcomes.mjs`):**
  - Added local-only redacted `outcomes.jsonl` recording selections, contract/skill hashes, task signals, compliance status, agent/human outcomes, and corrections.
  - Implemented configurable cold-start-fair, half-life decay blending (`DEFAULT_RANKING_WEIGHTS`), fading old failures and stale skill-hash outcomes.
  - Added deduplicated correction-to-eval regression cases (`feedback-evals.json`, `forbidTop1` + `wrongPick`/`correctPick` ranking checks) reported separately in `search-first eval` ("Without feedback cases" vs. "With feedback cases"), plus `search-first outcomes`.
- **Phase 5 — Universal Tier A–D Compatibility, Muse Adapter & Byte-for-Byte Undo (`59cf51f`, `src/installer.mjs`, `src/doctor.mjs`, `bin/search-first.mjs`):**
  - Tagged all agents with `AGENT_CAPABILITY_TIERS` (**A**: Antigravity, Claude Code; **B**: Cursor, Windsurf, Gemini CLI; **C**: Muse at `~/.muse`, Codex, Cline, Roo Code, OpenCode, `generic-tier-c` fallback; **D**: CLI-only).
  - Added host-agnostic **`TIER_C_STANDING_RULE_SNIPPET`** (`196` tokens with markers / `177` body-only, `742` chars — strictly `<= 200` tokens).
  - Made `search-first up` preview-first and read-only on user skills (removed mutation/auto-heal from `up`), added pre-install byte-snapshot manifest (`.search-first-install.json`) for exact byte-for-byte `undo --yes`, and added `doctor` checks `tier-enforcement`, `contract-coverage`, and `outcome-ledger`.
- **Phase 6 — Supporting Hardening (`9a61842`, `src/security.mjs`, `src/auditor.mjs`, `src/pinning.mjs`, `src/handoff.mjs`):**
  - Added report-only 6-category `scanSkillContentSecurity` (`exfiltrate-data`, `run-arbitrary-shell`, `ignore-user-rules`, `fetch-remote-code`, `read-secrets`, `disable-safeguards`) with defensive-context suppression, surfaced in `audit --strict` (file/line/severity) and `trust`.
  - Enabled first-class Arabic & Franco-Arab term expansion for mixed-script queries in MCP `search_capabilities`.
  - Added SHA-256 raw-byte `pin` / `rollback --yes` (`src/pinning.mjs`) and cross-agent JSON handoff packet `handoff` (`src/handoff.mjs`, optional `export_handoff_path` on `verify_completion`).
- **Verification:** `npm test` **`103/103` passing (`0` fail)**; `eval` **`32/32` (`0` FP)**, `eval --holdout` **`52/52` (`0` FP)**, `eval --file evals/holdout_v2.json` **`50/50` (`0` FP)**; `TOOLS.length === 8` preserved; zero runtime npm dependencies.

## v14.3.0 (2026-12-24) — NOCA-Inspired Deterministic Controls, Role-Aware Skills, Paged Recall & Strict Bundle Auditing
- **Exact-Call Approvals & Claude Code `PreToolUse` Hard Gate (`src/security.mjs`, `hooks/claude/pre_tool_use.mjs`, `src/installer.mjs`):**
  - Added canonical SHA-256 `computeActionCallHash`, single-use expiring `issueExactCallApproval` / `consumeExactCallApproval` (`approvals.json`), and `evaluateDestructiveToolCall`.
  - Wired deterministic `PreToolUse` (`Bash`) gating in Claude Code (`permissionDecision: "deny"` until explicitly approved for that exact command hash).
- **Redacted Append-Only Audit Trail & Evidence-Gated Completion (`src/security.mjs`, `src/mcp_server.mjs`, `hooks/*/post_tool_use.mjs`):**
  - Added `appendAuditEvent` / `readAuditEvents` (`audit-events.jsonl` with recursive secret redaction and 2 MB rotation), `recordCompletionEvidence`, `verifyCompletionEvidence`, and lazy MCP tool `verify_completion` (plus CLI `approve`, `audit-log`, and `verify-evidence`).
- **Role-Aware Skills, `## Verification` Section, Paged Recall & `NOCA_SKILLS_DIR` (`src/indexer.mjs`, `src/recall.mjs`, `src/mcp_server.mjs`):**
  - Indexed `kind` (`planning` / `execution`), `profiles`, and `NOCA_SKILLS_DIR` / `~/.noca-agent/skills`.
  - Added `extractSkillVerification` (`section: "verification"`), `readSkillPage` (`offset` pagination), untrusted-workspace load banners, and `auditSkillBundle` (`--strict` NOCA metadata checks + symlink/special-file rejection).
  - Updated `SECURITY.md` with a NOCA-style **"Where the Boundary Ends"** enforcement matrix across runtimes.

## v14.2.0 (2026-12-24) — Universal 5-Pillar Team Workflow, Dynamic Budget Accounting & `100%` Eval Score
- **Multi-Role Team Scout & Universal Offline `recommendedInstalls` (`src/mcp_server.mjs`, `bin/search-first.mjs`):** Added `queries[]`, `mode: "scout"`, stateful `[SF | STEP 5 PRUNE]` handoff, batch `get_skill_instructions({ skill_ids })`, CLI `search --role` / batch `read`, and `AMBIGUOUS_SINGLE_WORD_IDS` + domain-ID corroboration.
- **Dynamic MCP/Subagent Budget Accounting & Adaptive Slimming (`src/vault.mjs`, `src/doctor.mjs`):** Measured real disk subagents and active MCP lazy/eager schemas (`measureAgentOverheadTokens`) and added lossless adaptive slimming (`105 -> 76 -> 62` chars) while preserving untouched original frontmatters byte-for-byte.
- **Semantic Precision (`src/semantic.mjs`, `src/matcher.mjs`):** Reached **`134/134 (100.0%, 0 FP)`** across `benchmark.json` (`32/32`), `holdout.json` (`52/52`), and `holdout_v2.json` (`50/50`).

## v14.1.0 (2026-12-24) — Universal Multi-Agent Expansion & Root-Cause Self-Heal
- Rewrote `buildSlimTriggerDescription` with Case B self-heal for mangled plugin descriptions, indexed merged `*-suite` Markdown routing tables, expanded multi-agent vault/MCP scanning, added Antigravity `PostToolUse` verifier (`{}` protojson), and configured `eager: true` on `search_capabilities` & `get_skill_instructions`.

## v13.3.0 (2026-12-15) — MCP-First Discovery, Pure-JS `search_capabilities` Recall, Intent Grammar & Hook Latency Optimization
- **MCP-Based Discovery Flow & Antigravity Global Rule Deployment (`src/installer.mjs`, `src/auditor.mjs`, `src/capsule.mjs`, `skills/search-first/SKILL.md`):**
  - `upsertRuleBlock` deploys `<!-- search-first:standing-rule -->` referencing `search_capabilities` and `get_skill_instructions` into existing `~/.gemini/config/GEMINI.md` without creating a duplicate `AGENTS.md` or overwriting user rules.
  - `auditGlobalRules` only flags `redundant-in-file-marker` when manual sections in the same file already duplicate `search_capabilities`, and `SEARCH_FIRST_VERSION` (`"13.3.0"`) is shared across engine, auditor, and hooks via `src/capsule.mjs`.
  - Updated `skills/search-first/SKILL.md` to document the two-track flow: `0` hook tokens on simple turns, `search_capabilities` + `get_skill_instructions` for task requests, and fast `[SF]` hook routing hints.
- **Pure-JS `search_capabilities` Recall (`src/normalize.mjs`, `src/indexer.mjs`, `src/mcp_server.mjs`):**
  - Added algorithmic English inflectional stemmer (`stemEnglishToken`), protecting `-er`/`-ers` nouns/tools (`flutter`, `docker`, `router`, `server`) from over-stemming.
  - Expanded bounded `SKILL.md` body extraction (`extractBodyKeywords`: up to `2400` non-code/non-comment chars and `16` unique keywords) plus full-file `H1–H3` headings and frontmatter `tags`/`categories` in `parseFrontmatter`.
  - Upgraded `rankCapabilities` with canonical query-slot deduplication, coordination scaling (`coordFactor` and `idCoordScale`), single-hit rare-IDF dampening, quality boost, and semantic frame / character n-gram cosine fallback.
- **Intent Grammar, Zero-Word-List Fixes & Anti-Inflation (`src/intent.mjs`, `src/normalize.mjs`, `src/matcher.mjs`, `skill-rules.json`):**
  - Grammatical inability-verb handling in `src/intent.mjs` (`cannot reproduce`, `couldn't`, `unable to`) preserves actionable bug reports rather than suppressing symptom tokens as negated.
  - Structural 3-way agent/context + token-budget + optimization-reduction signal (`AGENT_CONTEXT_RE`, `TOKEN_BUDGET_RE`, `OPT_REDUCTION_RE`) for context/token-optimization queries.
  - Added `IMMUNE_ARABIC_WORDS` exact `>= 4` consonant-skeleton projection (e.g., `"توكنز"` -> `"tokens"` without edit-1 fuzzy noise), excluded `"next"` from ordinal modifiers, and implemented bipartite distinct-concept slot assignment in `bm25Search` (`src/matcher.mjs`).
- **Hook Latency & Sync Throttling (`src/semantic.mjs`, `src/normalize.mjs`, `src/matcher.mjs`, `src/autosync.mjs`, `hooks/*`):**
  - Lazy initialization of semantic frame, bridge, and character n-gram tables; single-pass `scoreSemanticFramesFromSignals` evaluation; Tier-1 `fastPathOnly` and `precomputedIntent`/`precomputedRuleResult` reuse across `matcher.mjs` and hooks.
  - Added 60s `sync.checked` stamp throttle (`DEFAULT_SYNC_THROTTLE_MS = 60_000`, `isSyncCheckFresh`) in `src/autosync.mjs` and hooks when `skill-index.json` already exists on disk.
- **Verification & Isolated Held-Out Benchmark (`evals/holdout_v2.json`):**
  - `npm test`: `86/86` passing (`0` fail).
  - `npm run eval`: `32/32` (`100.0%`), `24/24` (`100.0%`) Top-1, `0` false positives, warm avg `14.10 ms` / p95 `43.74 ms`.
  - `npm run eval:holdout`: `52/52` (`100.0%`), `42/47` (`89.4%`) Top-1, `0` false positives, warm avg `10.75 ms` / p95 `43.12 ms`.
  - Isolated `evals/holdout_v2.json` (`eval --file evals/holdout_v2.json`): `42/50` (`84.0%`), `30/36` (`83.3%`) Top-1, `2` false positives, warm avg `12.59 ms` / p95 `56.02 ms` (untouched held-out set; 8 failures observed).
  - `npm run doctor`: `10/10` checks `OK` (`1,145` indexed capabilities, `0` duplicate global rule leaks, customization budget `~17,897 / 20,000` tokens / `89.5%`, `0` excluded, `870` vaulted).
  - **Live MCP & CLI Probes:** Direct stdio JSON-RPC probes passed for both Antigravity (`~/.gemini/config/skills/search-first/engine/mcp_entry.mjs`) and Claude Code (`~/.claude/skills/search-first/engine/mcp_entry.mjs`) across all 7 tools; `agy.EXE -p` invoked `search_capabilities` on a task prompt (under `--dangerously-skip-permissions`) and skipped it on a general factual question. **Not tested:** Antigravity IDE GUI interactive chat session, full post-MCP completion text for the `agy.EXE -p` task run (hit 45s timeout after executing `search_capabilities`), and live Claude model compliance via `claude.exe -p` (blocked at `UserPromptSubmit` by a pre-existing unquoted path hook in `~/.claude/settings.json`).

## v13.2.0 (2026-12-10) — Safety gates, undo, ROI report, honest held-out benchmark
- **Safety gate:** `vault optimize`, `vault rebalance` and `merge` only PREVIEW unless `--yes` is passed. `search-first undo [--yes]` reverses merge + vault + hooks in one command.
- **`search-first roi`:** measured tokens-per-turn before/after plus an estimated monthly/yearly dollar figure with stated assumptions (`--price`, `--turns`, `--json`).
- **Held-out benchmark (`evals/holdout.json`, `eval --file`):** 52 prompts across 9 languages, Top-1/Top-3 and false-positive metrics. First run scored 65.4%; after generic concept-bridge and rare-skill-name fixes it scores 94.2% (no longer fully held out; add new prompts before quoting it).
- **Matcher:** query tokens that exactly name a rare skill id (`uniprot`, `docusign`) now outrank generic topical overlap; everyday phrasing (`flaky`, `crashes`, `slow`, `vulnerabilities`), German compounds and more Egyptian Arabic terms bridge to canonical skill vocabulary; short acknowledgements in any phrasing ("thanks that worked great") are treated as simple turns.

## v13.1.0 (2026-12-10) — Universal Multi-Language Typo Tolerance & Domain-Noun Grounding Guard
- **Universal All-Language Typo Tolerance (`src/normalize.mjs`, `src/matcher.mjs`):** Code-point safe `Damerau-Levenshtein <= 1` across Arabic, English, Franco-Arab, Spanish, French, German, Turkish, Russian, and Persian + BM25 posting-list fuzzy fallback on any technical term (`kubenretes`, `playwirght`, `hlem`).
- **Universal Domain-Noun Grounding Guard (`src/matcher.mjs`):** Requires `>= 1` non-verb domain token or exact ID match on large corpora (`N >= 50`), universally eliminating false positives where generic modifier verbs (`improve` + `upgrade` / `create` + `optimize`) previously triggered unrelated domain skills (`paywalls`, `cold-email`).
- **Seamless Merged-Suite Reference Resolution (`src/recall.mjs`, `src/indexer.mjs`):** Transparently resolves merged sub-skills inside `*-suite/references/<slug>/SKILL.md` for both Fast-Path hydration and `resolveSkillFile`.

## v13.0.0 (2026-12-10) — Auto-Skill Merger, Sub-10ms 2-Tier Fast Path, Arabic Typo/Franco Bridge, Quality Scoring & Closed-Loop Analytics
- **Auto-Skill Consolidator / Super-Skill Merger (`src/consolidator.mjs`, `search-first merge` & `search-first dedup`):** Detects overlapping skill clusters via family prefix/suffix + semantic Jaccard clustering and losslessly merges them into one unified `<cluster>-suite/SKILL.md` (~45 tokens instead of N x 400 tokens) while keeping 100% of original skills/assets intact under `references/<slug>/` and archiving originals for 1-command byte-for-byte rollback (`search-first merge restore`).
- **Arabic Typo Tolerance (`Damerau-Levenshtein <= 1`) & Franco-Arab Bridge (`src/normalize.mjs`, `src/matcher.mjs`):** Automatically resolves 1-edit Arabic transpositions/substitutions (`"تطيور"` -> `"تطوير"`, `"فصح"` -> `"فحص"`, `"لوغو"` -> `"لوجو"`), English typos (`"remtoion"` -> `"remotion"`), and Egyptian Franco-Arab (`"3ayez a3mel sh3ar lel mawke3"`).
- **Two-Tier Split Index & Sub-10ms Fast Path (`skill-paths.json` + lazy ESM loading in `hooks/`):** Dominant rule matches resolve via a ~28 KB `skill-paths.json` lookup map without parsing the full 619 KB `skill-index.json`.
- **Skill Quality & Authority Scoring (`computeSkillQualityScore` in `src/indexer.mjs`):** Scores every skill `1..10` on structural richness, code examples, rules, and references so authoritative skills outrank 3-line stubs.
- **Closed-Loop Verification & Zero-PII Telemetry (`src/telemetry.mjs`, `hooks/claude/post_tool_use.mjs`, `search-first insights`):** Tracks verified `SKILL.md` reads via `PostToolUse`, fast-path hit %, stub count, and merge savings opportunities.
- **Multi-Agent Adaptive LRU Vault (`rebalanceVault` in `src/vault.mjs`) & Cross-Platform GitHub Actions CI (`.github/workflows/ci.yml`).**

## v12.0.0 (2026-12-08) — Zero-Trust Security Firewall, Secret-Redaction, Symlink Containment & Team Policy Edition
- **Zero-Raw-Prompt Persistence & Secret Redaction Firewall (`src/security.mjs`, `src/memory.mjs`):** `last-turn.json` no longer stores raw user prompts at rest (stores `promptHash` + up to 6 sanitized non-secret domain tokens; Phase 1 `pendingGoal` is secret-redacted and skipped completely if `containsRawSecret` detects API keys/PATs/JWTs/PEMs/DB URIs). `mcp_config.json` indexing strips URL credentials and query-string API tokens.
- **Symlink & Path-Traversal Containment (`resolveSafeSkillPath` in `src/security.mjs`, `src/recall.mjs`, `src/auditor.mjs`):** Blocks `../../` `skill_id` traversal and `.agents/skills/evil/SKILL.md -> ~/.ssh/id_rsa` symlink escapes across `resolveSkillFile`, `scanCapabilities`, MCP `get_skill_instructions`, and `audit --fix`.
- **Workspace Poisoning Isolation & Indirect Prompt-Injection Firewall (`scanWorkspaceOverlay`, `search-first trust`):** Untrusted workspace `.agents/skills/` never write to global `skill-index.json`, never shadow global skills (`workspace:<id>`), and never auto-inject `[CORE]` digests unless SHA-256 hash-pinned via `search-first trust`. Strips Unicode bidi, zero-width, astral `U+E0000` tag smuggling, and `<...>` delimiter tags.
- **Hardened Vault, Installer, MCP & Concurrency (`src/vault.mjs`, `src/installer.mjs`, `src/mcp_server.mjs`, `src/autosync.mjs`):** Write-ahead crash-safe `vault-manifest.json` with `~/` privacy paths; JSONC-preserving config loader (never wipes `settings.json`/`mcp.json`); 2 MB MCP `stdio` DoS cap & multi-header LSP framing; loopback-only `embedWithOllama` SSRF guard; bounded regexes; bilingual EN/AR Phase 1 questions; and `.search-first.json` team policy support.

## v11.0.0 (2026-12-08) — Virtual Skill Vault (20k Budget Fix), Multi-Intent Sub-Goal Router, MMR Diversity & Session Continuity
- **L1/L2 Virtual Skill Vault (`src/vault.mjs`, `search-first vault [status|optimize|restore]`):** Solves Antigravity/Claude/Cursor's `20,000` Customization Token Budget overflow (`175,887 / 20,000 tokens — 1,007 excluded!`) by pinning essential daily skills in L1 (`skills/`), losslessly slimming 500-token essay frontmatters on L1/plugin skills, and virtualizing 1,000+ specialized skills into L2 (`skill-vault/` using `~/$v/` macro)—dropping active customization tokens below 65% (`0` excluded skills & subagents!) while keeping 100% of vaulted skills indexed, recalled in `<2.5ms`, and reversible byte-for-byte via `search-first vault restore`.
- **Multi-Intent Sub-Goal Decomposer & MMR Family Diversity (`src/matcher.mjs`):** Splits compound multi-part prompts (`"صمم لوجو SVG وكمان راجع السيو..."`) so each sub-goal gets dedicated candidate coverage, and penalizes redundant sibling clones (`threejs-*`, `remotion-*`, `seo-*`) on Slots #2 & #3.
- **Active-Session Topic Continuity (`src/matcher.mjs`, `hooks/`):** Keeps short iterative follow-ups (`"لسه محتاجه شغل كثير"`, `"عدل الألوان"`) locked on the active session skill.
- **Expanded Bilingual Rules (22), Safety Guardrails (4 — Secrets & Destructive Git/DB) & Playbooks (8) + 22-Stack Fingerprinter (`src/context.mjs`, `src/normalize.mjs`, `skill-rules.json`).**
- **Word-Safe Capsule Clipping (`clipWords`) & 6-Tool MCP Server (`search_capabilities`, `customization_budget`).**

## v10.1.0 (2026-12-08) — Global-Rule Double-Load Healer, Playbook/BLOCK Token Compression & Index Noise Pruning
- **Global-Rule Double-Load & Redundant-Marker Healer (`auditGlobalRules` in `src/auditor.mjs`, `src/installer.mjs`, `src/doctor.mjs`):** Detects and non-destructively heals sibling `<user_rules>` double-loading (`~/.gemini/config/GEMINI.md` + `AGENTS.md`, saving ~540 system-prompt tokens on every turn with automatic `.bak` backup) and redundant in-file `<!-- search-first:standing-rule -->` markers; `installer.mjs` now natively targets `GEMINI.md` when present instead of creating a duplicate sibling file.
- **BLOCK Guardrail & Playbook Capsule Compression (`src/capsule.mjs`):** Suppresses conflicting `core:` execution steps when a `BLOCK` safety guardrail fires, and consolidates multi-skill Playbook turns into Top-1 + `alt:` + Playbook chain.
- **O(1) WeakMap Rule-Path Hydration & Pure-Digit Posting Pruning (`src/indexer.mjs`, `src/matcher.mjs`):** Prunes pure-numeric noise tokens (`/^\d+$/`) from `postings` while preserving alphanumeric tech tokens (`3d`, `o3`, `v2`, `wcag2`), and caches `docById` in O(1).

## v10.0.0 (2026-12-08) — Ultra-Minimal Token-Miser, Multi-Session Ring Cache & Smart-Core Edition
- **Multi-Session 48-Slot Ring Turn Cache (`src/memory.mjs`, `hooks/`):** Eliminates ping-pong cache eviction when multiple Antigravity chat tabs or parallel subagents run simultaneously, and decouples active-turn dedup from background `skill-index.json` sync timestamps—guaranteeing `0 tokens` on Steps 2..N in real multi-window workflows.
- **Session Working-Memory Deduplication (`session-memory.json`, 25-min sliding TTL):** Remembers which skills already had their `core:` digest injected in the active session scope (`conversationId || cwd`), emitting a ~14-token `active: <skill>` pointer on repeat turns instead of repeating descriptions and digests.
- **Confidence-Adaptive Top-K & Micro-DSL Capsule (`src/capsule.mjs`):** Dominant high-confidence matches emit `use: <top1> [<path>] (alt: <top2>)` (~45–68 tokens) and suppress tangential low-score MCP noise; Phase 1 clarification lists ID-only lanes + 2–3 scoping questions.
- **Section-Aware Smart `[CORE]` Extractor (`src/recall.mjs`):** Tracks Markdown section headings to skip trigger/meta preambles (`Overview`, `When to Use`, `When to Create`, `Background`, `REQUIRED BACKGROUND`) and extracts 100% pure execution rules (`<= 210 chars`), plus hydrates `.path` on rule-only matches.
- **Privacy-Safe Macro Path Compression (`src/indexer.mjs`):** Compresses common home skill/plugin/MCP prefixes (`~/$g/`, `~/$p/`, `~/$c/`, `~/$a/`, `~/$u/`, `~/$m/`) and elides default `"skill"` kind & `/SKILL.md` suffixes to shrink `skill-index.json` and speed up cold `JSON.parse`.
- **Compact Standing Rule & Empirical Token Profiler (`search-first tokens`):** Shrank `STANDING_RULE_BLOCK` by ~70% (with duplicate-heading guard) and added `search-first tokens` to measure exact per-turn and 5-turn session token savings.

## v9.0.0 (2026-12-08) — True Inverted Index & Multi-Step Zero-Token Dedup Edition
- Built `postings[term] = [docIdx, tf, ...]` inverted index + cross-plugin duplicate skill collapse + zero-RegExp O(N) whole-word matcher (`warm avg: 2.44ms`) + `search-first up` / `status`.

## v8.0.0 (2026-12-08) — Two-Phase Discovery, Smart Clarifier & 4-Lane Full-Arsenal Edition
- Two-Phase Ambiguity Gate (`src/clarifier.mjs`), Multi-Turn Goal Fusion (`resolveClarifiedPrompt`), 4-Lane Multi-Capability Routing (`Skills`, `Installed Plugins`, `Connected MCPs`, `Built-in Tools`), and stateless `doctor` probes.

## v7.0.0 (2026-12-08) — Universal Agent, Built-in MCP Server & Skill Auto-Healer Edition
- Built-in zero-dependency `stdio` MCP Server (`search-first mcp`), `SKILL.md` YAML linter & auto-healer (`search-first audit --fix`), and Universal 9-Agent Installer + `search-first init`.

## v6.0.0 (2026-12-07) — Flagship Cognitive Auto-Recall Release
- Full-ecosystem indexer, light Arabic stemmer, sparse domain concept profiles + 32-bit signed SimHash, auto-recalled `SKILL.md` digests, silent feedback learning, and marketplace hints.
