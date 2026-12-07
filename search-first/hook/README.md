# search-first planner hook

A deterministic pre-reply capability planner (community research idea 4,
`evals/community-ideas-research.md` §3). It matches the user's prompt
against `skill-rules.json` — keywords + intent patterns, Arabic phrasings
included — before the model sees it, and injects at most 3 capability
candidates as one line of additional context.

## Files

- `skill-rules.json` — the rules: one entry per skill/connector/memory
  fact (`id`, `kind`, `level`, `priority`, `memory_named`, `reason`,
  `triggers` with `keywords` + `intent_patterns`), plus `guardrails`
  (standing rules, e.g. never publish without «انشر»).
- `plan_capabilities.py` — the matcher. Python 3, stdlib only. No
  network, no file writes, no model call. Reads only `skill-rules.json`
  next to itself.

## Scoring

Keyword hit = 1 point, intent-pattern hit = 2, memory-named entry = +2.
Sorted by score, then priority, then id (deterministic). Top 3 max.
Levels: BLOCK (memory-named skill or standing rule covers the task) >
WARN (conflict with a standing rule or past correction) > SUGGEST
(normal case). The output level is the highest level among the
candidates and guardrails.

## Honest limit

`UserPromptSubmit` only injects context — it cannot exit-code-block a
tool call (that needs a `PreToolUse` hook). BLOCK here is a mandatory
instruction in the injected context; the agent treats it as an order.
The skill text (`SKILL.md`, "The planner hook" section) says the same.

## Install (Claude Code only)

Copy `skill-rules.json` + `plan_capabilities.py` to `~/.claude/hooks/`
and add a `UserPromptSubmit` entry to `~/.claude/settings.json`
pointing at the script. The self-install kit (`search-first-kit`,
`hooks/planner/`) documents the same steps. Nothing here is installed
anywhere real by this repo — kit and skill directory only.

## Test

```sh
python3 plan_capabilities.py "اعملي كارت لبوست عن أداة ذكاء اصطناعي جديدة"
echo '{"prompt": "صباح الخير"}' | python3 plan_capabilities.py
```

A matching prompt prints the `UserPromptSubmit` JSON; a non-matching
one (e.g. a greeting) prints nothing and exits 0.

## Changelog

- 1.1.0 (2026-12-04, post-iteration-13): dropped bare «بوست» from the
  arageek-post-structure keywords — it over-triggered on text-only post
  prompts (eval 1); evals 9/12/19 still fire on «كارت»/card patterns.
  Added a website-build intent pattern to the figma rule at lower
  priority than lovable — eval 6's Figma route was invisible under hook
  routing (outcome still held via Lovable + code).
