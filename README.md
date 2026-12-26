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

# search-first (v15.2.0)

**Execution-assurance layer for AI-agent skills:** skills as verifiable contracts, injected just-in-time as compact capsules, checked at completion, and ranked by recorded outcomes — with zero runtime dependencies.

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="search-first execution-assurance pipeline" width="100%"></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="search-first measured metrics: 0 deps, 179/179 tests passing, 84.0% holdout v2 first run, 6-7ms warm router avg" width="100%"></picture>
</p>

## Architecture Principle

`search-first` does **not** think, reason, or learn by itself. It is strictly two things:

1. **A deterministic engine:** indexing, ranking, contract checking, budget arithmetic, guardrails, audit logging, and outcome statistics. No reasoning.
2. **An instruction layer:** a compact protocol telling the agent how to behave.

The engine records, measures, matches, checks, and warns. The agent classifies, asks, chooses, executes, and verifies. The human approves anything destructive.

## The Four Flaws v15.x Targets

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
| **Tier C** | **Muse** (`~/.muse`), Codex, Cline, Roo Code, OpenCode, `generic-tier-c` | CLI commands **only when invoked** (`search`, `read --section capsule`, `jit`, `verify-contract`, `outcomes`, `pin`, `handoff`) | Compact `<= 200`-token standing rule (`197` tok w/ markers), native search, visible loadout, self-audit. **No automatic host gate.** |
| **Tier D** | CLI-only / CI | `contract lint --strict`, `verify-contract`, `verify-evidence`, `audit --strict`, `eval`, `pin --verify` | None |

### Tier C Standing-Rule Snippet (`197` tokens with markers / `178` body-only)

```markdown
<!-- search-first:standing-rule -->
- **Search-First:** **T0** chat: reply directly. **T1** task: search first, load 1-2. **T2** broad build: scout, ask 2-4 Qs, prune, load 1-3.
- **Search & JIT:** Search via `search_capabilities`, native skill search, or `search-first search` (obey anti-triggers); load via `get_skill_instructions` or `search-first read <id> --section capsule`. On failure or domain shift, search before continuing; announce any new skill in one line.
- **Verify & Audit:** User rules > contract > skill. Run `verify_completion` or `search-first verify-contract` and self-audit first. State `Skills used: <names>` only when a skill was loaded (or `Skill lookup skipped: <reason>` if skipped).
<!-- search-first:standing-rule -->
```

See [SECURITY.md](./SECURITY.md) for the full enforced vs. instructed breakdown, 6-category content security scanner, and honest runtime limits.

## Install

```bash
# Preview first — never moves or edits your skills
npx search-first-agent up --dry-run
npx search-first-agent up

# Or from source
git clone https://github.com/TITNsenpai/search-first.git
cd search-first
node ./bin/search-first.mjs up --dry-run
npm run up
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
| Automated test suite | **`179/179` passing (`0` fail)** | `npm test` |
| `evals/holdout_v3.json` — **first run (blind, untouched)** | **`41/50` (`82.0%`)**, Top-1 `20/32` (`62.5%`), `0` FP, warm `10.12ms` | Raw 1st run before fixes (`v15.1.0`) |
| `evals/holdout_v3.json` — **post-tuning (regression suite, not blind)** | **`50/50` (`100.0%` post-tuning)**, Top-1 `25/32` (`78.1%`), `0` FP, warm `6.64ms` | In-memory (`1,172` docs / `746.5 KB`) |
| `evals/holdout_v2.json` — **first run (blind, untouched in `v13.3.0`)** | **`42/50` (`84.0%`)**, Top-1 `30/36` (`83.3%`), `2` FP | `CHANGELOG.md` (`v13.3.0` initial run) |
| `evals/holdout_v2.json` — **post-tuning (regression suite, not blind)** | **`50/50` (`100.0%` post-tuning)**, Top-1 `32/36` (`88.9%`), `0` FP, warm `4.33ms` | In-memory (`1,172` docs / `746.5 KB`) |
| `evals/holdout.json` — **post-tuning** (first run in `v13.2.0`: `65.4%`) | `52/52` (`100.0%` post-tuning), Top-1 `39/47` (`83.0%`), `0` FP, warm avg `3.46ms` | In-memory (`1,172` docs / `746.5 KB`) |
| `evals/benchmark.json` — **tuned dev set** (`legacy` BM25) | `32/32` (`100.0%` post-tuning), Top-1 `23/24` (`95.8%`), `0` FP, warm avg `4.90ms` | In-memory (`1,172` docs / `746.5 KB`) |
| Capsule savings (repo + 4 contract fixtures) | `2,868 → 1,028` tokens (**`1,840` saved, `64.2%`**) | `measureCapsuleSavings` |
| Capsule savings (913 installed `SKILL.md` files) | `1,939,451 → 192,106` tokens (**`1,747,345` saved, `90.1%`**) | `measureCapsuleSavings` |
| Tier C standing-rule snippet size | `197` tokens w/ markers (`178` body-only, `747` chars) | `estimateTokens(TIER_C_STANDING_RULE_SNIPPET)` |
| Index footprint | `746.5 KB` (`1,172` deduplicated docs: `1,111` skills, `32` plugins, `29` MCPs) | `scanCapabilities()` |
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
| `verify-evidence [--receipt] [--git-files] [--session <id>] [--require-skill <id>] [--require-command "<cmd>"]` | Check skill reads, command results and contracts. Use `--skills` to select contracts explicitly. |
| `t2 <status\|prune\|phase\|load-none\|override\|reset>` | Inspect or manage deterministic Tier 2 gated state machine |
| `eval --activation [--dry-run]` | 3-setup activation benchmark (`native`, `static-index`, `search-first`; Scale `S`/`L`) |
| `prove [skill\|spec.json] [--dry-run\|--live] [--repeats N] [--agent ...]` | Single-skill with/without A/B harness (safe dry-run by default; held-out tests injected post-run). See [docs/prove-protocol.md](./docs/prove-protocol.md) for the manual 3-skill protocol. |
| `jit [--error ...] [--file ...] [--phase ...]` | Evaluate rate-limited event-driven JIT capsule injection |
| `outcomes [--skill <id>] [--json] \| record ...` | Local outcome ledger statistics & correction recording |
| `pin <skill\|path> \| --list \| --verify \| --unpin` | SHA-256 raw-byte pinning & silent-mutation detection |
| `rollback <skill> [--yes]` | Preview or execute byte-for-byte rollback to pinned snapshot |
| `handoff [--prompt ...] [--skills ...] [--out <f>]` | Export cross-agent JSON handoff packet |
| `search "<keywords>" [--role ...] [--mode scout]` | CLI capability scout (English, Arabic & Franco-Arab) |
| `read <id\|path>... [--section capsule\|core\|verification\|full]` | Load compact capsules or paged `SKILL.md` sections |
| `audit [--fix] [--strict]` | Frontmatter repair + bundle symlink check + 6-category content security scan |
| `doctor [--agent <id>]` | Reports tier enforcement, contract coverage, outcome ledger, hooks & budget |
| `vault [status\|optimize\|rebalance\|restore] [--yes]` | L1/L2 Skill Vault (preview by default) |
| `merge [--yes] \| restore` / `dedup` | Lossless Super-Skill consolidation (preview by default) |
| `approve` / `audit-log` / `trust` / `roi` / `insights` / `mcp` / `init` | Approvals, redacted audit log, workspace trust, ROI, telemetry, MCP stdio, repo init |

## Honest Limits

- On instruction-only agents (**Tier C**, including **Muse**), there is no deterministic host gate; compliance relies on the compact standing-rule protocol, conditional `Skills used: <names>` line (only when a skill was actually loaded), contract checks, and self-audit so skips are visible instead of silent.
- `search-first` never thinks, reasons, or learns by itself — the engine checks/records, the agent decides, and the human approves anything destructive.
- All benchmark scores depend on the installed skill library; `100.0%` scores on `benchmark.json`, `holdout.json`, `holdout_v2.json`, and `holdout_v3.json` are **post-tuning** regression results (original blind `holdout_v3.json` first run was **`82.0%`**, original blind `holdout_v2.json` first run was **`84.0%`**, original `holdout.json` first run was `65.4%`).
- `search-first` v15.2.0 runs locally with `179/179` automated tests on Windows 11 (`Node v25.2.1`); live interactive Muse/Claude CLI A/B sessions were not executed here (`claude` CLI not installed on host).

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
