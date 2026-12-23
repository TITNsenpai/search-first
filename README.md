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

# search-first (v14.0.0)

Routes each prompt to the right AI-agent skill, plugin or MCP server, and cuts the token cost of carrying hundreds of skills.

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/search-first-agent)](https://www.npmjs.com/package/search-first-agent)

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="search-first dual MCP and hook routing architecture" width="100%"></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="search-first measured metrics: 0 deps, 89/89 tests passing, 92.0% holdout v2, 8-10ms warm router avg" width="100%"></picture>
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
| **Model-First 3-Tier Router** | Hooks default to **Model-First** (`~34 tok` / `134`-char nudge, zero `skill-index.json` parsing): **T0** chat answers directly; **T1** specific tasks call `search_capabilities → get_skill_instructions (1–2)`; **T2** broad builds **Scout** installed tools + `search_marketplace`, call **`ask_question` in the same turn**, **Re-check & Prune** unused picks, then load only the final 1–3 skills. Set `SEARCH_FIRST_MODE=legacy` to opt back into v13.3 heuristic BM25 hook injection. |
| **Balanced 3-Lane MCP** | `search_capabilities` runs pure-English BM25 (Arabic fallback only when 0 ASCII words exist), surfaces balanced `skills`, `plugins`, and `mcps` lanes with corpus-scaled thresholds (`minScore: 5.5` for `N>=50`, `2.0` small, `minMatchedSlots: 2`), and returns a `nextStep` Scout-before-Load reminder. `get_skill_instructions` tracks `verifiedSkillReads`. |
| **Vault** | Moves rarely used skills out of the catalog and shortens descriptions. They stay searchable and are loaded on demand. |
| **Merge** | Combines overlapping skills into one `*-suite` skill; originals are kept under `references/`. |
| **Guardrails** | Warns or blocks before publishing, deleting, force-resetting git, or pasting secrets. |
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
| Skill catalog size | `~15,608 / 20,000` tokens (`78%`, `0` excluded, `896` vaulted; `1,144` capabilities indexed) | `npm run doctor` (`customization-budget`, `bm25-index`) |
| Routing accuracy, tuned set (`legacy` BM25) | `32/32` (`100.0%`), Top-1 `23/24` (`95.8%`), `0` FP | `npm run eval` (written alongside the code, so optimistic) |
| Routing accuracy, prior held-out set (`legacy` BM25) | `52/52` (`100.0%`), Top-1 `38/47` (`80.9%`), `0` FP | `npm run eval:holdout` |
| Routing accuracy, isolated held-out v2 (`legacy` BM25) | `46/50` (`92.0%`), Top-1 `31/36` (`86.1%`), `1` FP | `node ./bin/search-first.mjs eval --file evals/holdout_v2.json` |
| Warm in-process router latency | `7.65–10.01 ms` avg (`p95 30.62–37.74 ms`) | `eval`, `eval:holdout`, `evals/holdout_v2.json` |
| Windows cold hook latency (`model-first` vs `legacy`) | `87.7–96.8 ms` wall time vs `202–232 ms` in `legacy` (incl. Node.js spawn) | `SEARCH_FIRST_STATELESS=1` hook benchmark |
| Model-First hook nudge size | `134` chars (`~34` tok) on task turns; `0` tok on greetings & Steps `2..N` | Live `search_first_pre_invocation.mjs` probe |
| Tests & CI | `89/89` passing (`0` fail) · **9/9 CI jobs green** | `npm test` · GitHub Actions run `#51270041619` (`ubuntu`/`windows`/`macos` × Node `18`/`20`/`22`) |

About the benchmark sets: `evals/holdout.json` drove earlier fixes in v13.2 and is no longer held out (`52/52`). `evals/holdout_v2.json` measures the `legacy` BM25 engine (`46/50`, `92.0%`, `1` FP).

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
| `audit [--fix]` | Find and repair broken `SKILL.md` frontmatter |
| `test "<prompt>"` | Show what the router would pick |
| `eval [--file path]` | Run a benchmark file (Top-1, Top-3, false positives) |
| `miss "<prompt>" --expected <skill>` | Teach the router a missed prompt |
| `reject <skill>` | Penalize a noisy skill |
| `trust [--revoke]` | Pin hashes of workspace skills you trust |
| `insights` | Local usage telemetry |
| `mcp` | Start the stdio MCP server |
| `init [--dry-run]` | Add search-first to a team repo |

## Supported agents

- **Antigravity:** Hooks (`PreInvocation`), global rule deployment (`~/.gemini/config/GEMINI.md`), and the 7-tool stdio MCP server are verified. Direct stdio JSON-RPC probes passed; `agy.EXE -p` invoked `search_capabilities` on a task prompt (under `--dangerously-skip-permissions`, hitting a 45s timeout before streaming final post-MCP text) and skipped lookup on a general factual question. Antigravity IDE GUI interactive chat was not automated.
- **Claude Code:** Hooks (`UserPromptSubmit`), skill installation, `claude.exe mcp list` (`Connected`), and direct stdio JSON-RPC MCP probes all passed. Live `claude.exe -p` model execution was blocked before reaching the model by a pre-existing broken user hook in `~/.claude/settings.json` (`plan_capabilities.py` with unquoted Windows backslashes).
- **Cursor, Windsurf, Gemini CLI, Codex, Cline, Roo Code, and OpenCode:** Wired through MCP and rules files; covered by installer tests, not run live inside each product.

## Known limits

- Automated CI passes **9/9** across `ubuntu-latest`, `windows-latest`, and `macos-latest` on Node `18`, `20`, and `22` (run `#51270041619`); interactive desktop runs were exercised on Windows 11 with Node `v25.2.1`.
- In `Model-First` mode, hooks remind the model (`~34 tok`) and enforce deterministic guardrails (`BLOCK`/`WARN`), rather than hard-locking UI tool calls; reload your IDE/MCP server after upgrading so the resident MCP process loads `v14.0.0`.
- `SEARCH_FIRST_MODE=legacy` uses lexical plus structured semantic frames; non-cognate foreign adjectives (for example Spanish `"lento"`) rely on the model translating keywords into English for `search_capabilities`.
- Antigravity IDE GUI interactive chat and `claude.exe -p` end-to-end model turns remain untested in automation (see Supported agents).
- Dollar figures are estimates.
- Published on npm as [`search-first-agent`](https://www.npmjs.com/package/search-first-agent).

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
