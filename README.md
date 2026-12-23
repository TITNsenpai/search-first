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

# search-first (v13.3.0)

Routes each prompt to the right AI-agent skill, plugin or MCP server, and cuts the token cost of carrying hundreds of skills.

[![CI](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml/badge.svg)](https://github.com/TITNsenpai/search-first/actions/workflows/ci.yml)

<p align="center" id="architecture">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/pipeline-light.svg"><img src="assets/readme/pipeline-dark.svg" alt="search-first dual MCP and hook routing architecture" width="100%"></picture>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="assets/readme/metrics-light.svg"><img src="assets/readme/metrics-dark.svg" alt="search-first measured metrics: 0 deps, 86/86 tests passing, 84.0% holdout v2, 11-14ms warm router avg" width="100%"></picture>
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
| **Router & MCP Discovery** | Dual **MCP + Hook** workflow: on tasks, the standing rule directs the model to call `search_capabilities` (with 5–12 English keywords/synonyms) + `get_skill_instructions`, while fast local hooks inject `[SF]` routing hints (BM25 + semantic frames across English, Arabic, Franco-Arab, and other languages). Plain conversation, opinions, and general questions skip lookup (`0` hook tokens). |
| **Vault** | Moves rarely used skills out of the catalog and shortens descriptions. They stay searchable and are loaded on demand. |
| **Merge** | Combines overlapping skills into one `*-suite` skill; originals are kept under `references/`. |
| **Guardrails** | Warns or blocks before publishing, deleting, force-resetting git, or pasting secrets. |
| **ROI report** | `search-first roi` shows measured tokens per turn before and after, and an estimated monthly dollar saving. |

## Install

```bash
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
| Skill catalog size | `~17,897 / 20,000` tokens (`89.5%`, `0` excluded, `870` vaulted; `1,145` capabilities indexed) | `npm run doctor` (`customization-budget`, `bm25-index`) |
| Routing accuracy, tuned set | `32/32` (`100.0%`), Top-1 `24/24` (`100.0%`), `0` FP | `npm run eval` (written alongside the code, so optimistic) |
| Routing accuracy, prior held-out set | `52/52` (`100.0%`), Top-1 `42/47` (`89.4%`), `0` FP | `npm run eval:holdout` |
| Routing accuracy, isolated held-out v2 | `42/50` (`84.0%`), Top-1 `30/36` (`83.3%`), `2` FP | `node ./bin/search-first.mjs eval --file evals/holdout_v2.json` |
| Warm in-process router latency | `10.75–14.10 ms` avg (`p95 43.12–56.02 ms`) | `eval`, `eval:holdout`, `evals/holdout_v2.json` |
| Windows cold hook latency | `129–389 ms` wall time (`~101.66 ms` Node.js spawn floor; `37–57 ms` in-hook execution on matched Tier-1/Tier-2 turns) | `SEARCH_FIRST_STATELESS=1` sequential hook benchmark (`N=10` per case) |
| Tests | `86` passing (`0` fail) | `npm test` |

About the benchmark sets: `evals/holdout.json` drove earlier fixes in v13.2 and is no longer held out (`52/52`). `evals/holdout_v2.json` is an untouched isolated held-out set (`42/50`, `84.0%`, `2` FP) kept separate from tuning.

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

- Only exercised on Windows 11 with Node `v25.2.1`. CI is configured for Linux, macOS, and Windows on Node 18, 20, and 22, and has not been verified here.
- Windows cold hook wall time is `129–389 ms` because bare `node.exe` process creation alone averages `~101.66 ms` on Windows (in-hook execution is `37–57 ms` on matched turns; warm in-process evaluation averages `10.75–14.10 ms`).
- Hook routing is lexical plus structured semantic frames; non-cognate foreign adjectives (for example Spanish `"lento"`, which shares no morphological or consonant root with `"slow"`/`"performance"`) rely on the model translating keywords into English for `search_capabilities` per the standing rule.
- Antigravity IDE GUI interactive chat and `claude.exe -p` end-to-end model turns remain untested in automation (see Supported agents).
- Dollar figures are estimates.
- Not yet published to npm.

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
