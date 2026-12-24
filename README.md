<p align="center">
  <b>English</b> &nbsp;|&nbsp; <a href="./README.ar.md">العربية</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg"><img src="assets/readme/hero-dark.svg" alt="search-first — zero-dependency MCP and hook router, L2 skill vault, and auto-skill merger for AI agents" width="100%"></picture>
</p>

<p align="center">
  <a href="#install"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-install-light.svg"><img src="assets/readme/action-install-dark.svg" alt="Quick Install" width="23%"></picture></a>
  <a href="#architecture"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-arch-light.svg"><img src="assets/readme/action-arch-dark.svg" alt="Architecture" width="23%"></picture></a>
  <a href="#measured-results"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-bench-light.svg"><img src="assets/readme/action-bench-dark.svg" alt="Benchmarks" width="23%"></picture></a>
  <a href="./LICENSE"><picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/action-license-light.svg"><img src="assets/readme/action-license-dark.svg" alt="MIT License" width="23%"></picture></a>
</p>

# search-first (v14.3.0)

Routes each prompt to the right AI-agent skill, plugin or MCP server, and cuts the token cost of carrying hundreds of skills.

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="search-first dual MCP and hook routing architecture" width="100%"></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="search-first measured metrics: 0 deps, 94/94 tests passing, 100.0% holdout v2, 6-7ms warm router avg" width="100%"></picture>
</p>

## The problem

Install a few hundred `SKILL.md` files and your agent pays for them on every turn:

- **Token burn.** Every skill description is loaded into the system prompt each turn.
- **Silent truncation.** Antigravity caps the skill catalog at 20,000 tokens and excludes the rest. One real library measured 171,743 tokens with over 1,000 skills excluded.
- **Wrong or missing skill.** Vague or non-English prompts ("الموقع تقيل", "mi app se cierra sola") never reach the skill that could help.
- **Clutter.** Dozens of near-duplicate skills compete for the same prompt.

## What it does

| Feature | What you get |
|---|---|
| **Model-First 3-Tier Router** | Universal across MCP and CLI agents: **T0** chat answers directly; **T1** specific tasks run `search_capabilities → get_skill_instructions (1–2)`; **T2** broad builds run multi-role **Team Scout** (`queries[]`, `mode: "scout"`, offline `recommendedInstalls` + host marketplace), ask 2–4 scoping Qs in the same turn, **Re-check & Prune** (stateful `[SF \| STEP 5 PRUNE]` handoff), then batch-load only the final 1–3 skills. Set `SEARCH_FIRST_MODE=legacy` for v13.3 heuristic BM25 hook injection. |
| **Role-Aware 3-Lane MCP & Paging** | `search_capabilities` balances `skills`, `plugins`, and `mcps` lanes, filters by `skill_kind` (`planning`/`execution`) and `profile`, abstains cleanly with `noMatch: true` on unrelated queries, and indexes `NOCA_SKILLS_DIR`. `get_skill_instructions` supports batch `skill_ids`, `section: "full" \| "core" \| "verification"`, and `offset` pagination. |
| **NOCA-Inspired Deterministic Controls** | Single-use SHA-256 **exact-call approvals** (`approvals.json`, `search-first approve`) with deterministic `PreToolUse` (`Bash`) gating on Claude Code, recursive secret-redacted **`audit-events.jsonl`** (`search-first audit-log`), **`verify_completion`** evidence-gated checks (`search-first verify-evidence`), and strict symlink/special-file bundle auditing (`audit --strict`). |
| **Vault** | Measures real `skills`, `mcp`, and `subagents` token overhead on disk, moves rarely used skills to `skill-vault/`, and adaptively slims frontmatters (`105 → 76 → 62` chars) while keeping untouched originals byte-for-byte in `vault-manifest.json`. |
| **Merge** | Combines overlapping skills into one `*-suite` skill; originals are kept under `references/` and routing tables stay indexed. |
| **Guardrails** | Warns or blocks before publishing, deleting, force-resetting git, or pasting secrets (hard-denied on Claude Code `PreToolUse`). |
| **ROI report** | `search-first roi` shows measured tokens per turn before and after, and an estimated monthly dollar saving. |

## Install

```bash
# Quickest (npm / npx, zero dependencies)
npx search-first-agent up

# Or from source
git clone https://github.com/TITNsenpai/search-first.git
cd search-first
npm run up        # install hooks for detected agents, build the index, run diagnostics
```

`up` never moves or edits your skills. The vault and merge steps are separate and opt-in.

## Safe by default

`vault optimize`, `vault rebalance` and `merge` **only preview** until you add `--yes`.

```bash
search-first vault optimize          # preview: shows tokens before/after
search-first vault optimize --yes    # apply
search-first merge                   # preview clusters
search-first merge --yes             # apply
search-first undo                    # preview a full reversal
search-first undo --yes              # restore merged skills, vaulted skills and remove hooks
```

Originals are restored byte for byte (covered by automated tests). Nothing is sent over the network; all state stays in your home directory.

## Measured results

Numbers below come from runs on the author's Windows 11 machine. They are a snapshot, not a guarantee for your library.

| Metric | Result | How measured |
|---|---|---|
| Skill catalog size | `~16,608 / 20,000` tokens (`83%`, `0` excluded \| `skills=12,605`, `mcp=3,848`, `subagents=155`, `vaulted=896`; `1,171` capabilities indexed) | `npm run doctor` (`customization-budget`, `bm25-index`) |
| Routing accuracy, tuned set (`legacy` BM25) | `32/32` (`100.0%`), Top-1 `23/24` (`95.8%`), `0` FP | `npm run eval` |
| Routing accuracy, prior held-out set (`legacy` BM25) | `52/52` (`100.0%`), Top-1 `38/47` (`80.9%`), `0` FP | `npm run eval:holdout` |
| Routing accuracy, held-out v2 (`legacy` BM25) | `50/50` (`100.0%`), Top-1 `31/36` (`86.1%`), `0` FP | `node ./bin/search-first.mjs eval --file evals/holdout_v2.json` |
| Warm in-process router latency | `5.81–7.26 ms` avg (`p95 23.35–35.38 ms`) | `eval`, `eval:holdout`, `evals/holdout_v2.json` |
| Index footprint | `711.0 KB` inverted index + `91.3 KB` fast-path map | `npm run up` |
| Tests & CI | `94/94` passing (`0` fail) · prior `v14.0.0` CI run `#51270041619` green (`9/9`) | `npm test` · GitHub Actions (`ubuntu`/`windows`/`macos` × Node `18`/`20`/`22`) |

About the benchmark sets: `evals/holdout.json` (`52/52`) and `evals/holdout_v2.json` (`50/50`) informed earlier precision fixes in v13.2–v14.2, so treat them as regression suites rather than blind held-out sets (`134/134`, `0` FP across all 3 suites).

## ROI report

```bash
search-first roi --price 3 --turns 100      # $3 per 1M input tokens, 100 turns/day
search-first roi --json
```

Token counts are measured from files on disk. Dollars are an estimate; prompt caching can lower real billing, and Antigravity's 20,000-token cap means its main benefit is skills becoming usable again rather than lower spend.

## Commands

| Command | Description |
|---|---|
| `up` | Install hooks, build index, run diagnostics |
| `doctor` | Check hooks, index and token budget |
| `roi [--price N] [--turns N] [--json]` | Token and dollar savings report |
| `vault [status\|optimize\|rebalance\|restore] [--yes]` | Manage the skill vault |
| `merge [--yes] \| restore` | Merge overlapping skills (reversible) |
| `undo [--yes]` | Reverse merge, vault and hooks |
| `dedup` | List overlapping skill clusters |
| `search "<keywords>" [--role ...] [--mode scout]` | CLI capability scout with `--skill-kind` / `--profile` filters |
| `read <id\|path>... [--section full\|core\|verification]` | Load single or batch `SKILL.md` with `--offset` pagination |
| `approve --tool Bash --command "..." \| --list` | Issue or list single-use SHA-256 exact-call approvals |
| `audit-log [--limit N] [--event <type>]` | Inspect redacted append-only `audit-events.jsonl` |
| `verify-evidence [--require <ref>...] [--record ...]` | Evidence-gated completion check |
| `audit [--fix] [--strict]` | Repair `SKILL.md` frontmatter and audit bundles (`--strict` NOCA spec) |
| `test "<prompt>"` | Show what the router would pick |
| `eval [--file path]` | Run a benchmark file (Top-1, Top-3, false positives) |
| `miss "<prompt>" --expected <skill>` | Teach the router a missed prompt |
| `reject <skill>` | Penalize a noisy skill |
| `trust [--revoke]` | Pin hashes of workspace skills you trust |
| `insights` | Local usage telemetry |
| `mcp` | Start the stdio MCP server |
| `init [--dry-run]` | Add search-first to a team repo |

## Supported agents

- **Antigravity:** Hooks (`PreInvocation` + `PostToolUse` `read_file` verifier), global rule deployment (`~/.gemini/config/GEMINI.md`), and the **8-tool** stdio MCP server (`eager` `search_capabilities` & `get_skill_instructions`) are configured and tested locally. Reload Window after upgrading to refresh resident MCP schemas and Customization Token Budget UI.
- **Claude Code:** Hooks (`UserPromptSubmit`, `PostToolUse` `Read` evidence capture, and deterministic **`PreToolUse` `Bash` exact-call gate**), skill installation, and the 8-tool MCP server are wired and covered by standalone hook tests; live interactive `claude.exe -p` turns were not re-run in this release.
- **NOCA (`NOCA_SKILLS_DIR`), Cursor, Windsurf, Gemini CLI, Codex, Cline, Roo Code, and OpenCode:** Supported via MCP/CLI (`kind`, `profiles`, `## Verification`, `audit --strict`) and installer rules; covered by automated tests rather than live desktop sessions inside every product.

## Known limits

- Automated tests pass **`94/94`** locally on Windows 11 (`Node v25.2.1`); prior `v14.0.0` CI passed **9/9** across `ubuntu-latest`, `windows-latest`, and `macos-latest` on Node `18`, `20`, and `22` (run `#51270041619`).
- See the **"Where the Boundary Ends"** matrix in [SECURITY.md](./SECURITY.md) for deterministic vs advisory enforcement per runtime; `search-first` runs in your host account without OS container/VM sandboxing.
- Reload your IDE/MCP server after upgrading so the resident MCP process loads `v14.3.0`.
- Dollar figures are estimates.
- Published on npm as [`search-first-agent`](https://www.npmjs.com/package/search-first-agent) (`14.3.0`).

## Contributing & Security

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md). For security details and local privacy guarantees, see [SECURITY.md](./SECURITY.md).

## License

MIT — see [LICENSE](./LICENSE).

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
