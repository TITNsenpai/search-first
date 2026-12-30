<p align="center">
  <b>English</b> &nbsp;|&nbsp; <a href="./README.ar.md">العربية</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg"><img src="assets/readme/hero-dark.svg" alt="search-first — execution-assurance layer for AI-agent skills" width="100%"></picture>
</p>

<p align="center">
  <a href="#install"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-install-light.svg"><img src="assets/readme/action-install-dark.svg" alt="Quick Install" width="23%"></picture></a>
  <a href="#architecture"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-arch-light.svg"><img src="assets/readme/action-arch-dark.svg" alt="Architecture" width="23%"></picture></a>
  <a href="#measured-results"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-bench-light.svg"><img src="assets/readme/action-bench-dark.svg" alt="Benchmarks" width="23%"></picture></a>
  <a href="./LICENSE"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-license-light.svg"><img src="assets/readme/action-license-dark.svg" alt="MIT License" width="23%"></picture></a>
</p>

# search-first (v16.6.1)

**Execution-assurance layer for AI-agent skills:** skills as verifiable contracts, injected just-in-time as compact capsules, checked at completion, and ranked by recorded outcomes — with zero runtime dependencies.

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="search-first execution-assurance pipeline" width="100%"></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="search-first measured metrics: 0 deps, 210/210 tests passing, 84.0% holdout v2 first run, 165 tok Tier C rule" width="100%"></picture>
</p>

## Architecture Principle

`search-first` does **not** think, reason, or learn by itself. It is strictly two things:

1. **A deterministic engine:** indexing, ranking, contract checking, budget arithmetic, guardrails, audit logging, and outcome statistics. No reasoning.
2. **An instruction layer:** a compact protocol telling the agent how to behave.

The engine records, measures, matches, checks, and warns. The agent classifies, asks, chooses, executes, and verifies. The human approves anything destructive.

## What's New in v16.6.1 (and v16.6.0 / v16.5.0 / v16.4.0 / v16.3.0 / v16.2.0 / v16.1.0 / v16.0.0)

- **`custom-skills` Auto-Discovery & Isolated Multi-Agent Vault/Doctor Profiles (`v16.6.1`):** `discoverDynamicSkillDirs` now safely auto-discovers `~/custom-skills`, `~/<dir>/custom-skills`, `~/<dir>/workspace/custom-skills`, and `~/.{config,local/share}/<dir>/custom-skills` strictly inside `$HOME`, plus explicit `~/.muse/custom-skills`, `~/.codex/skill-vault`, `~/.goose/skill-vault`, and `~/.config/goose/{skills,skill-vault}` roots and manifest recovery. Added isolated `SUPPORTED_VAULT_AGENTS` profiles (`antigravity`, `claude-code`, `cursor`, `muse`, `codex`, `goose`, `agents`) in `getVaultPaths`, strict errors on unknown agents (no silent Antigravity fallback), agent-isolated `measureAgentOverheadTokens` (never inheriting `~/.claude.json`), transparent `Paths:` preview lines in `vault optimize`, agent-scoped `doctor` budget badges, and compact `MODEL_FIRST_REPEAT_NUDGE` (98 chars < 144-char first-turn nudge) in both Tier A hooks.

- **Full-Catalog Librarian Edition (Skills + Plugins + MCPs + Tools):** Simplified `--help`, `SKILL.md`, `TIER_C_STANDING_RULE_SNIPPET` (`<= 200` tok), and Tier A hooks around the 3-step Librarian workflow: (1) search your library across skills, plugins, MCPs & tools, (2) propose top 1–3 matches in one line and wait for approval, (3) load only approved items and execute. Every advanced command stays intact under `search-first --help --all`.
- **`--lean` Preserves Plugins/MCPs + Multi-Host Tool Indexing:** `search_capabilities --lean` now returns matched plugins & MCPs alongside skills (never slicing them off behind 3 skills). Indexer discovers plugin manifests & MCP configs across `mcpServers`, VS Code `servers`, and OpenCode `mcp` (including `tools`/`alwaysAllow` names, never reading `env`/`headers` secrets).
- **Multi-Topic Search Rescue & Zero Ngram Noise:** Restricts `charNgramCosine` fallback to short `<= 2`-slot queries (`>= 0.55`), splits comma/slash/`+` queries automatically, rescues multi-topic queries with `specificIdHits >= 1` while honoring `anti_triggers`, and returns honest `noMatch` on unrelated multi-word queries.
- **Automatic Safe `$HOME` Library Discovery:** `discoverDynamicSkillDirs` safely auto-discovers `~/skills`, `~/<dir>/{skills,skill-vault,workspace/skills}`, and `~/.{config,local/share}/<dir>/{skills,skill-vault}` strictly contained inside `$HOME`.

- **Agent-First Intent Protocol & Honest Partial-Match Confidence:** The agent analyzes user intent first and passes concise canonical domain keywords (preferring English technical terms) to `search_capabilities` instead of relying on brittle keyword dictionaries. Removed brand/polysemous injections (`shopify`/`woocommerce` from `متجر`, `instagram`/`tiktok` from `ريل`/`ريلز`, standalone `تقسيم`) and made `confidence()` coverage-aware (`partialMatch: true`, score capped `<= 40` when `<60%` of multi-slot queries match without a contract hit).
- **Deep Multi-Host Indexing & `sync --diagnose`:** Bounded recursive discovery (depth `3` across global/vault/custom roots, depth `6` across `~/.claude/plugins`, `~/.muse/plugins`, `~/.cursor/plugins`, `~/.agents/plugins`, plus `~/.config/{muse,agents,opencode,claude}/skills`, lowercase `skill.md`, and contained symlinked category dirs). Run `search-first sync --diagnose [--json]` to inspect indexed, duplicate, unreadable, and blocked-symlink roots with exact `search-first up --skills-dir` hints.
- **Parameterized Contract Templates (`--var`, `--target`) & Stable Check IDs (`id:` / `معرف:`):** `contract from-rules` accepts `{{var}}` / `{{target}}` templates and explicit stable IDs (`id:`, `check-id:`, `معرف:`, `كود:`) on both engine and attested rules so rewording prose never breaks CI IDs. `verify-contract` validates `--var key=value` / `--target <path>` strictly (blocking shell injection/traversal and isolating cached evidence per var map).

- **Standalone CI `contract from-rules` & Skipped-Command Warnings (`--no-skill-read`, `--require-skill-read`):** Generated `skill-loaded` (`skill_read`) checks now default to `required: false` so standalone/CI `verify-contract --run-commands` exits `0` (`pass`) when all real engine checks pass without requiring an in-session `skill_read` event. Pass `--no-skill-read` to omit `skill_read` entirely or `--require-skill-read` for strict in-session gating. Running `verify-contract` without `--run-commands` now sets `skippedCommandCount` in JSON and prints an unmistakable `WARNING: N engine command check(s) were SKIPPED ... Exit 2 = UNVERIFIABLE (NOT passed)` banner.
- **Subcommand `--help` / `-h` & Honest `doctor` Over-Budget Badge:** `search-first <subcommand> --help` / `-h` and `search-first help <subcommand>` (e.g. `up --help`, `contract --help`, `verify-contract --help`, `doctor --help`) now print focused usage help and exit `0` (while `run`/`sandbox` still pass flags after `--` to the child process). `search-first doctor` now prints `WARN` (never `OK`) when `customization-budget` is over budget.
- **Nested Category Skills, Cross-Root Global Symlinks & Expanded Arabic Commerce/Reels/Segmentation Bridge:** `scanCapabilities` and `resolveSkillFile` now index depth-2 nested category folders (`<root>/<category>/<skill>/SKILL.md`), add `~/.muse/skill-vault`, `~/.codex/skills`, `~/.cline/skills`, `~/.roo/skills`, `~/.kilocode/skills`, `~/.opencode/skills`, `~/.copilot/skills`, `~/.goose/skills`, and `~/.kiro/skills`, and allow symlinks strictly between configured global skill roots (while workspace `.agents/skills/` stays strictly isolated). Expanded `ARABIC_BRIDGE` for commerce (`متجر`/`تجارة`/`مبيعات`), customer segmentation (`تقسيم`/`تجزئة`/`عملاء`/`جمهور`), and short-form social video (`ريلز`/`إنستجرام`/`تيكتوك`).
- **Synced `skill-rules.json` & Expanded `SKILL.md`:** Synced `skills/search-first/hook/skill-rules.json` version with `SEARCH_FIRST_VERSION` (enforced by automated test) and documented universal/from-rules/CI workflows in `skills/search-first/SKILL.md`.
- **Toolchain-Conditional Test Skips Note:** Optional `PY1` (Python >= 3.9) and `RUST1` (Rust binary or `cargo`) tests skip cleanly on hosts without Python 3.9+ or Cargo (e.g. `v16.3.0` ran `219/219` with Cargo + Python present, and `218 pass + 1 skipped` on hosts without Cargo).

- **Structured Engine Checks & Full-Rule Preservation in `contract from-rules` (`--max-checks`, `--suggest-checks`):** Removes the old 3-rule cap on `contract from-rules` (default `--max-checks 25`, configurable `1..100`) so every rule in a section is preserved without silent truncation, adds `skill_read` (`kind: "engine"`) by default, and compiles explicit check directives (indented sub-bullets, inline `[cmd: ... | matches: ...]`, Arabic keys `أمر:`/`نمط:`/`لا-يطابق:`/`ملف:`/`مسار:`, and fenced shell commands with optional `# matches:` comments) into real `kind: "engine"` verify checks (`command_output_matches`, `command_exit_0`, `file_exists`, `file_matches`, `file_not_matches`, `json_valid`, `red_then_green`) supporting `ffprobe`, `ffmpeg`, `jq`, and safe workspace-relative paths. Pure prose rules stay honestly `attested`, and `--suggest-checks` emits ready-to-paste `ffprobe`/`ffmpeg ebur128`/`WCAG`/`json` templates in `reviewNotes` without fabricating engine checks.

- **Universal Any-Environment Binding (`--here`, `--workspace-only`, `--skills-dir`, `--rules-file`, `--mcp-config`, `integrate`):** Works in **any** agent runtime, container, cloud sandbox, or custom framework — not just the 24 pre-configured IDEs. Unknown hosts automatically install Universal `~/.agents/skills` + `~/AGENTS.md` **and** auto-activate the current project workspace when `AGENTS.md` is present; `--here --workspace-only` runs cleanly inside read-only/ephemeral `$HOME` containers; `--name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]` (plus `SEARCH_FIRST_SKILLS_DIR`) binds arbitrary custom folder layouts (100% byte-for-byte reversible via `undo --yes`); `doctor` & `status` never fail with `detected-agents: none`; and `search-first integrate [--format json|prompt|mcp]` (plus `mcp --print-config`) prints ready-to-wire system-prompt, MCP JSON, and SDK descriptors.
- **Prose Rules → Verifiable Skill Contracts (`contract from-rules <RULES.md>`):** Deterministically converts existing English or Arabic prose production rules (`PRODUCTION_RULES.md`, `AGENTS.md`, release checklists — including pure-Arabic headings and negative clauses) into portable `SKILL.md` bundles with machine-checkable `yaml contract` blocks (preview-only by default; writes only when `--out-dir <dir> --yes` is explicitly approved).
- **macOS/POSIX Symlinked Workspace Canonicalization (`canonicalWorkspacePath`):** Unifies symlinked/junction workspace paths (such as macOS `/var` → `/private/var`) across `projectDir`, `outcomes.jsonl`, `t2-state.json`, and `readVerificationEvents` Evidence Receipts.

- **Deterministic `RED → GREEN` reproduction proof (`red_then_green`, `--require-red-green`):** Proves a bugfix test failed first (`RED`), workspace code mutated (`workspaceDigest`), and the same check now passes against the current workspace (`GREEN`) — rejecting vacuous tests, flaky retries without code edits, and stale post-edit results (`unverified`, exit `2`). Also suppresses false `tool_failure` JIT capsules when commands exit `0` while printing error keywords in stdout.
- **HMAC-SHA256 audit sealing & `version-drift` doctor check (`audit-log --verify`, `doctor`):** Seals every `audit-events.jsonl` entry with a per-directory `0o600` `audit.key` (`_sig`), refusing hand-edited (`fail`) or unsigned (`unverified`) audit records, and flags outdated installed agent bundles in `search-first doctor`.
- **Deep `audit --strict` bundle & CLI-drift validator (`src/auditor.mjs`):** Detects broken relative links, `../` bundle escapes, orphan or 2-hop hidden `references/*.md` files, harness-locked frontmatter keys (`allowed-tools`, `context`, `hooks`, `model`), and stale `search-first` CLI commands/flags across Markdown docs.
- **`npx`-resilient standalone CLI launcher & 24-harness detection (`src/installer.mjs`):** Installs `~/.local/bin/search-first` (`.cmd` on Windows) backed by a self-contained engine bundle surviving `_npx` cache eviction (100% reversible via `search-first undo --yes`), plus Tier C auto-detection for `trae`, `continue`, `junie`, `openhands`, `aider-desk`, `openclaw`, `copilot`, `kiro`, `pi`, `goose`, `qwen`, `zed`, `devin`, and `augment`.
- **Incremental `17.3x` index cache & polyglot SDKs (`types/index.d.ts`, `python/`, `rust/search-first-accel`):** Cuts warm `sync` across `1,174` capabilities from `3,302 ms` to **`191 ms`**, ships official strict **TypeScript** declarations (`src/index.mjs` + `types/index.d.ts`, `0` runtime deps), a zero-dependency **Python 3.9+ SDK** ([python/README.md](./python/README.md) with persistent `<2ms` MCP stdio client for LangGraph/CrewAI/AutoGen/OpenHands), and an optional zero-crate **12-thread Rust native accelerator** ([rust/search-first-accel/README.md](./rust/search-first-accel/README.md), **`6.52x` faster** `workspaceDigest` on 1,000-file / 65 MB worktrees with bit-for-bit Node fallback parity via `search-first accel`).
- **Lean search & offline regression (`search --lean`, `eval --offline`):** Default shortlist of `3` with heuristic `confidence` tie prompts (`ask` within `7%`), official doc links for gaps, expanded Arabic/Franco dialects, and a fixed 17-case offline suite (`17/17`, `0` FP, `4,068 → 841` est. search tokens).
- **Loss-averse auto context (`section: "auto"`, `src/budget.mjs`):** Preserves rules, warnings, fenced blocks, and full contracts; defers only supplementary sections; supports optional `--budget` (all-or-nothing, no fake `skill_read`) and `--known-key` / `known_key` reuse keys. Legacy `capsule`, `core`, `verification`, and paginated `full` reads remain available.
- **CLI workflow graph (`src/workflow.mjs`):** `workflow plan | check | next | verify | fail | choose | status` checks dependencies/conflicts, loads one active step at a time, enforces evidence gates, and excludes failed picks from retries.
- **Workspace digests & optional Linux sandbox (`src/integrity.mjs`, `src/sandbox.mjs`):** Detects edits/untracked/deleted files after checks (`stale` → `unverified`), keeps Windows `.cmd`/`.bat` runner and Tier A host-hook auto-scoping, and adds fail-closed Linux `bwrap`/`prlimit` sandboxing.
- **Project analytics & Arabic dashboard (`src/project.mjs`, `src/dashboard.mjs`):** Scoped `project` preferences, `usage record`, `quality`, `costs`, and static CSP-hardened RTL HTML `dashboard`. See [docs/workflows.md](./docs/workflows.md).

## The Four Flaws v15.x–v16 Targets

1. **Early guessing** → replaced by **event-driven JIT injection** (`src/jit.mjs`): re-routes on tool failure, domain/file-type shift, phase transition, or precondition failure (rate-limited: 10 min dedup, 30s cooldown, max 4 / 15 min).
2. **Lexical-only ranking** → replaced by **Skill Contracts + Outcome-Weighted Routing** (`src/contracts.mjs`, `src/outcomes.mjs`): contract fit beats description score, anti-triggers hard-exclude candidates, and cold-start-fair decay statistics sink skills that repeatedly fail in similar contexts.
3. **Whole-skill loading** → replaced by **Capsule Loading** (`section: "capsule"`): loads `[CONTRACT]` + `[CORE]` + best task-matched section + `## Verification`, cutting `90.1%` of tokens across 913 real installed `SKILL.md` files.
4. **Zero follow-through** → replaced by **Compliance Verification & Conflict Arbitration**: `verify-contract` / `verify_completion` distinguish engine-checkable checks from agent-attested checks (returning `pass` / `fail` / `unverifiable`), block completion on failed contracts without a recorded `override_reason`, and surface equal-precedence conflicts to the human.

## Skill Contract Format

Skills stay 100% backward compatible — contract-less skills keep working as before. Add a fenced ```` ```yaml contract ```` (or ```` ```json contract ```` / frontmatter `contract:`) block to opt in:

````markdown
```yaml contract
version: "1.0"
precedence: 75
triggers:
  keywords: ["sql migration", "postgres", "ترحيل sql", "migration db"]
  file_types: [".sql"]
  error_patterns: ["relation \".+\" does not exist"]
  signals: ["sql", "postgres", "database"]
anti_triggers:
  keywords: ["firestore", "فايرستور", "nosql"]
  file_types: [".rules", "firestore.rules"]
  patterns: ["\\bservice\\s+cloud\\.firestore\\b"]
requires:
  files: []
  tools: []
  permissions: []
  skills: []
produces:
  files: []
  artifacts: ["migration-sql", "rollback-plan"]
verify:
  - id: migration-sql-present
    kind: engine
    type: file_exists
    path: "migration.sql"
  - id: migration-has-transaction
    kind: engine
    type: file_matches
    path: "migration.sql"
    pattern: "BEGIN;"
  - id: rollback-attested
    kind: attested
    type: checklist
    prompt: "Confirm down-migration / rollback SQL was reviewed before deployment."
conflicts:
  - with: "firestore-rules-guard"
    reason: "Relational SQL migrations and Firestore rules should not apply to the same store."
    precedence: "unresolved"
```
````

Validate a skill library with `search-first contract lint [--dir <path>] [--strict] [--json]`.

## Outcome-Weighted Routing Formula

Configurable via `.search-first.json` (`rankingWeights`) — zero hidden reasoning, pure arithmetic over recorded events in local `outcomes.jsonl`:

```text
d_i          = 2^(-ageDays_i / halfLifeDays)            [default halfLifeDays = 30]
c_i          = contextMatchBoost (1.5) if signals/files/projectType overlap, else 1.0
h_i          = staleHashFactor (0.25) if currentSkillHash !== event.skillHash, else 1.0
w_i          = d_i * c_i * h_i
mu0          = priorAlpha / (priorAlpha + priorBeta)    [default 2 / 3 = 0.6667]
pSuccess     = (priorAlpha + sum(w_i * I(success))) / (priorAlpha + priorBeta + sum(w_i))
pCompliance  = (priorAlpha + sum_c(w_i * I(pass)))  / (priorAlpha + priorBeta + sum_c(w_i))
confidence   = min(1, (sum(w_i) + sum_c(w_i)) / 4.0)
outcomeDelta = outcomeWeight * (0.65*(pSuccess - mu0) + 0.35*(pCompliance - mu0)) * confidence
```

Brand-new skills have `totalWeight = 0` → `outcomeDelta = 0` (cold-start fairness). Every recorded correction becomes a deduplicated regression eval case in `feedback-evals.json` (`forbidTop1` + `wrongPick`/`correctPick`), and `search-first eval` reports scores both **without** and **with** feedback cases.

## Universal Compatibility Matrix (Tiers A–D)

| Tier | Agents | Enforced (Deterministic Code) | Instructed (Protocol Only) |
| --- | --- | --- | --- |
| **Tier A** | Antigravity, Claude Code | Turn-start hook, `PostToolUse` JIT/containment (+ Claude `PreToolUse` `Bash` SHA-256 gate), 8-tool MCP server, `realpathSync` containment | T0/T1/T2, scoping Qs, attestation, self-audit |
| **Tier B** | Cursor, Windsurf, Gemini CLI | 8-tool MCP server, `realpathSync` containment, `audit --strict`, `pin`/`rollback` | No host turn/tool hooks; JIT re-search & `verify_completion` are instructed |
| **Tier C** | **Muse** (`~/.muse`), Codex, Cline, Roo Code, OpenCode, Trae, Continue, Junie, OpenHands, Aider Desk, OpenClaw, Copilot, Kiro, Pi, Goose, Qwen, Zed, Devin, Augment, `generic-tier-c` | CLI commands **only when invoked** (`search`, `read --section auto|capsule`, `workflow`, `jit`, `verify-contract`, `outcomes`, `pin`, `handoff`) | Compact `<= 200`-token standing rule (`165` tok w/ markers), native search, visible loadout, self-audit. **No automatic host gate.** |
| **Tier D** | CLI-only / CI | `contract lint --strict`, `verify-contract`, `verify-evidence`, `audit --strict`, `eval`, `eval --offline`, `pin --verify` | None |

### Tier C Standing-Rule Snippet (`165` tokens with markers / `146` body-only)

```markdown
<!-- search-first:standing-rule -->
- Search-First T0 chat needs no lookup. T1 search_capabilities (lean) or search-first search --lean. T2 scout roles, clarify material gaps, prune.
- Obey anti-triggers. Load only this step via get_skill_instructions (auto) or search-first read. Expand for missing detail. Reuse visible instructions. Search on failure or domain shift.
- User rules > contract > skill. Verify completion via verify_completion or search-first verify-contract. Report Skills used: <names> only when a skill was loaded (or Skill lookup skipped: <reason> for skipped tasks).
<!-- search-first:standing-rule -->
```

See [SECURITY.md](./SECURITY.md) for the full enforced vs. instructed breakdown, 6-category content security scanner, and honest runtime limits.

## Install

```bash
# 1. Auto-detect known IDEs OR install Universal ~/.agents/skills + ~/AGENTS.md (+ active workspace if AGENTS.md exists)
npx search-first-agent up --dry-run
npx search-first-agent up

# 2. Container / Cloud / Workspace-only agent (zero writes to $HOME)
npx search-first-agent up --here --workspace-only

# 3. Custom / In-House / Proprietary agent (bind ANY skills folder, rules file & optional MCP JSON)
npx search-first-agent up --name my-agent --skills-dir ./skills --rules-file ./PRODUCTION_RULES.md --mcp-config ./mcp.json

# 4. API / Framework / SDK agent (print system prompt <=200 tok, universal MCP JSON, or full self-wiring JSON)
npx search-first-agent integrate --format json

# 5. Convert existing prose production rules (EN/AR) + structured checks into verifiable SKILL.md contracts (preview first!)
npx search-first-agent contract from-rules ./PRODUCTION_RULES.md --suggest-checks
npx search-first-agent contract from-rules ./PRODUCTION_RULES.md --out-dir ./.agents/skills --max-checks 25 --yes
```

`up` performs a **read-only** audit, installs the right Tier A/B/C adapter (unknown homes receive `generic-tier-c`), records pre-install byte snapshots in `.search-first-install.json`, builds the index, and runs `doctor`. `search-first undo --yes` restores touched files **byte-for-byte**. `vault` and `merge` are separate opt-in commands requiring `--yes`.

### Select agents from this checkout

Use Node.js 18 or newer. Run the preview first, then repeat the command without `--dry-run` to apply it.

```bash
node ./bin/search-first.mjs up --agent codex --dry-run
node ./bin/search-first.mjs up --agent codex
node ./bin/search-first.mjs doctor --agent codex
```

Repeat `--agent` for multiple targets, for example `--agent codex --agent cursor`. An explicit target can be configured before its first launch. The installer checks all IDs before writing. It still indexes the shared skill library. Codex, Cline, Roo Code, OpenCode and the generic adapter share `~/.agents/skills` and keep separate rules. With no selection, `up` auto-detects agents. Use `undo` to preview a rollback of **all** managed installs, merges and vault operations.

### Verify a skill read and a test run

In a project with a test script, choose an installed skill, replace `my-skill` with its ID, and use a fresh session ID for each task. Run all commands from the same project directory with the same search-first data directory.

```bash
search-first search "داتابيز الـSQL" --session task-42
search-first read my-skill --section capsule --session task-42
# Apply the skill instructions and make your changes here.
search-first run --session task-42 -- npm test
search-first verify-evidence --receipt --session task-42 --require-skill my-skill --require-command "npm test"
```

For a source checkout, replace `search-first` with `node ./bin/search-first.mjs`. Both requirement flags are repeatable. The receipt checks for a successful run of the full logged command after the first observed read of each required skill. It also evaluates the loaded skills' contracts. The default window is one hour. An unscoped check excludes named sessions. Manual `--record` entries and search previews cannot meet the read or command requirements.

| Exit | Receipt | Meaning |
| --- | --- | --- |
| 0 | `pass` | Required evidence and checks passed |
| 1 | `fail` | A command or required check failed, or a conflict remains |
| 2 | `unverified` | Evidence is missing or out of date. Inspect `missingSkills`, `missingCommands` and `notTested` |

MCP clients can use `session_id` with `get_skill_instructions` and `verify_completion`, and pass `required_skills` and `required_commands` as arrays to the latter. Contract authors can use `kind: engine` with `type: skill_read` to require a load of the skill itself. A read establishes that the loader delivered instructions. Review the output and tests to judge how well the agent applied them.

### Multilingual keyword matching

The router recognizes attached Arabic prefixes in `بالـSVG` and Arabic-Indic or Persian digits in Franco-Arabic, such as `sammem sh٣ar`. Related concepts help rank candidates. Contract keywords use direct words, stems or transliterations in order, so `داتابيز SQL` no longer triggers a Firestore exclusion just because both terms relate to databases.

## Measured Results

Single-machine snapshot (`Windows 11`, `Node v25.2.1`, author's local skill library). **Results depend directly on which skills, plugins, and MCP servers are installed** — adding, removing, or modifying skills changes both routing picks and token totals.

| Metric | Result | How measured |
| --- | --- | --- |
| Automated test suite | **`210/210` passing (`0` fail)** | `npm test` |
| Incremental index sync (`1,174` capabilities) | **`3,302.4 ms → 190.9 ms` (`17.3x` faster, `0` misses)** | `skill-scan-cache.json` (`exactDocsAndPostingsParity=true`) |
| Optional zero-crate Rust native `workspaceDigest` (`1,000` files / `65 MB`) | **`518.55 ms → 79.52 ms` (`6.52x` faster, bit-for-bit SHA-256 parity)** | `search-first accel bench` (12 threads, pure Node fallback) |
| `evals` offline regression (`eval --offline`) | **`17/17` (`0` FP, `0` changedPicks)**, search `4,068 → 841` est. tok | Fixed 4-fixture corpus (`src/offline.mjs`) |
| `evals/holdout_v3.json` — **first run (blind, untouched)** | **`41/50` (`82.0%`)**, Top-1 `20/32` (`62.5%`), `0` FP, warm `10.12ms` | Raw 1st run before fixes (`v15.1.0`) |
| `evals/holdout_v3.json` — **post-tuning (regression suite, not blind)** | **`50/50` (`100.0%` post-tuning)**, Top-1 `25/32` (`78.1%`), `0` FP, warm `13.24ms` | Temp index (`1,174` docs / `748.6 KB`) |
| `evals/holdout_v2.json` — **first run (blind, untouched in `v13.3.0`)** | **`42/50` (`84.0%`)**, Top-1 `30/36` (`83.3%`), `2` FP | `CHANGELOG.md` (`v13.3.0` initial run) |
| `evals/holdout_v2.json` — **post-tuning (regression suite, not blind)** | **`50/50` (`100.0%` post-tuning)**, Top-1 `32/36` (`88.9%`), `0` FP, warm `12.48ms` | Temp index (`1,174` docs / `748.6 KB`) |
| `evals/holdout.json` — **post-tuning** (first run in `v13.2.0`: `65.4%`) | `52/52` (`100.0%` post-tuning), Top-1 `40/47` (`85.1%`), `0` FP, warm avg `12.41ms` | Temp index (`1,174` docs / `748.6 KB`) |
| `evals/benchmark.json` — **tuned dev set** (`legacy` BM25) | `32/32` (`100.0%` post-tuning), Top-1 `24/24` (`100.0%`), `0` FP, warm avg `14.59ms` | Temp index (`1,174` docs / `748.6 KB`) |
| Capsule savings (repo + 4 contract fixtures) | `2,868 → 1,028` tokens (**`1,840` saved, `64.2%`**) | `measureCapsuleSavings` |
| Capsule savings (913 installed `SKILL.md` files) | `1,939,451 → 192,106` tokens (**`1,747,345` saved, `90.1%`**) | `measureCapsuleSavings` |
| Tier C standing-rule snippet size | `165` tokens w/ markers (`146` body-only, `624` chars) | `estimateTokens(TIER_C_STANDING_RULE_SNIPPET)` |
| Index footprint | `748.6 KB` (`1,174` deduplicated docs: `1,112` skills, `33` plugins, `29` MCPs) | `scanCapabilities()` |
| Runtime dependencies | `0` | `package.json` |

## Commands

| Command | Description |
| --- | --- |
| `up [--agent <id>] [--dry-run]` | Preview/install selected adapters, audit, sync index and run `doctor` |
| `undo [--yes]` | Preview or reverse merge, vault & install **byte-for-byte** |
| `contract lint [--dir <p>] [--strict] [--json]` | Validate skill contracts, verify items & anti-trigger coverage |
| `contract draft <skill\|path> [--json]` | Preview-only deterministic contract draft generator (never writes without human approval) |
| `verify-contract <skill> [--session <id>] [--cwd <d>] [--attest k=v] [--run-commands]` | Run engine checks & attestations (`pass` / `fail` / `unverifiable`) |
| `run [--session <id>] [--cwd <d>] -- <cmd>` | Universal command runner: records redacted exitCode & output for Evidence Receipt on any agent |
| `verify-evidence [--receipt] [--git-files] [--session <id>] [--require-skill <id>] [--require-command "<cmd>"] [--require-red-green "<cmd>"]` | Check skill reads, command results, `RED → GREEN` reproduction proofs and contracts. |
| `t2 <status\|prune\|phase\|load-none\|override\|reset>` | Inspect or manage deterministic Tier 2 gated state machine |
| `eval --activation [--dry-run]` | 3-setup activation benchmark (`native`, `static-index`, `search-first`; Scale `S`/`L`) |
| `prove [skill\|spec.json] [--dry-run\|--live] [--repeats N] [--agent ...]` | Single-skill with/without A/B harness (safe dry-run by default; held-out tests injected post-run). See [docs/prove-protocol.md](./docs/prove-protocol.md) for the manual 3-skill protocol. |
| `jit [--error ...] [--file ...] [--phase ...]` | Evaluate rate-limited event-driven JIT capsule injection |
| `outcomes [--skill <id>] [--json] \| record ...` | Local outcome ledger statistics & correction recording |
| `pin <skill\|path> \| --list \| --verify \| --unpin` | SHA-256 raw-byte pinning & silent-mutation detection |
| `rollback <skill> [--yes]` | Preview or execute byte-for-byte rollback to pinned snapshot |
| `handoff [--prompt ...] [--skills ...] [--out <f>]` | Export cross-agent JSON handoff packet |
| `search "<keywords>" [--lean] [--role ...] [--mode scout]` | CLI capability scout (English, Arabic & Franco-Arab; default limit `3`) |
| `eval --offline [--json]` | Compare lean and detailed search on a fixed local 4-fixture corpus |
| `workflow plan / check / next / verify / fail / choose / status` | Plan, check compatibility, advance one active step & verify |
| `project`, `usage record`, `quality`, `costs`, `dashboard` | Scoped preferences, usage/cost ledger & RTL Arabic HTML dashboard |
| `sandbox --input file -- program args` | Fail-closed Linux `bwrap`/`prlimit` sandbox for reviewed inputs |
| `read <id\|path>... [--section auto\|capsule\|core\|verification\|full] [--budget N] [--known-key K]` | Loss-averse auto context, capsules, or paged `SKILL.md` sections |
| `audit [--fix] [--strict]` | Frontmatter repair + bundle symlink/reference/escape/portability/CLI-drift checks + 6-category security scan |
| `doctor [--agent <id>]` | Reports tier enforcement, `version-drift`, contract coverage, outcome ledger, hooks & budget |
| `accel [status\|build\|bench] [--json]` | Inspect, build, or benchmark optional zero-crate Rust native accelerator (`search-first-accel`) |
| `vault [status\|optimize\|rebalance\|restore] [--yes]` | L1/L2 Skill Vault (preview by default) |
| `merge [--yes] \| restore` / `dedup` | Lossless Super-Skill consolidation (preview by default) |
| `approve` / `audit-log [--verify]` / `trust` / `roi` / `insights` / `mcp` / `init` | Approvals, HMAC-sealed redacted audit log, workspace trust, ROI, telemetry, MCP stdio, repo init |

## Honest Limits

- On instruction-only agents (**Tier C**, including **Muse**), there is no deterministic host gate; compliance relies on the compact standing-rule protocol, conditional `Skills used: <names>` line (only when a skill was actually loaded), contract checks, and self-audit so skips are visible instead of silent.
- `search-first` never thinks, reasons, or learns by itself — the engine checks/records, the agent decides, and the human approves anything destructive.
- Benchmarks other than the fixed offline suite (`eval --offline`) depend on the installed skill library; `100.0%` scores on `benchmark.json`, `holdout.json`, `holdout_v2.json`, and `holdout_v3.json` are **post-tuning** regression results (original blind `holdout_v3.json` first run was **`82.0%`**, original blind `holdout_v2.json` first run was **`84.0%`**, original `holdout.json` first run was `65.4%`).
- `search-first` v16.1.0 runs locally with `210/210` automated tests on Windows 11 (`Node v25.2.1`, `Python 3.14.6`, `rustc 1.100.0`); Linux `bwrap`/`prlimit` sandboxing was verified via its fail-closed refusal path on Windows, and live interactive Muse/Claude CLI A/B sessions were not executed here (`claude` CLI not installed on host).

## Contributing, Security & License

See [CONTRIBUTING.md](./CONTRIBUTING.md), [SECURITY.md](./SECURITY.md), and [LICENSE](./LICENSE) (MIT).

<details>
<summary><sub>Support my open-source work (optional)</sub></summary>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/support-light.svg"><img src="assets/readme/support-dark.svg" alt="Optional support methods for search-first" width="100%"></picture>
</p>

| Method | Network | Copy / Link |
| :--- | :--- | :--- |
| **Vodafone Cash** | `Egypt` | `01023662469` |
| **InstaPay** | `Egypt` | [ipn.eg/S/titn.mw1/instapay/261qia](https://ipn.eg/S/titn.mw1/instapay/261qia) |
| **USDT** | `BEP20` | `0xc06a83bdc96a836441de5bd10a61937e120c2e6e` |
| **ETH** | `Ethereum` | `0xc06a83bdc96a836441de5bd10a61937e120c2e6e` |
| **BTC** | `Bitcoin` | `bc1pmzuefw2z5jx9xmmnu696tmtfr4nu9yvvedsvtasfd78wj35m3r8sg8f3ds` |

</details>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/footer-light.svg"><img src="assets/readme/footer-dark.svg" alt="search-first footer — MIT License" width="100%"></picture>
</p>
