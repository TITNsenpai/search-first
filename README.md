# search-first

A mandatory rule — not an optional skill — that makes an AI agent search
everything it has **before answering**: installed skills, connectors, MCP
servers, tools, memory, plus a quick live web check on factual claims.
The task itself is the trigger; the user never names a skill.

Like a human who learned driving once and then just drives every time they
get into a car, without being told.

## Why

You end up with hundreds of skills, plugins, and connectors — and you'll
never name the right one in the moment. Without the rule, the agent answers
from what it already knows, even when a better tool is connected and waiting.

## Measured, not claimed

Tested on 19 real situations, same agent with and without the rule:

- Without the rule: **15 / 19**
- With the rule: **18.5 / 19**
- Standing-rule compliance: **53 / 54** vs 41 / 54
- Cost: ~11 searches per 19 replies

Honest limit: in 12 of the 19 situations the plain agent reached the same
result alone. The difference shows where it matters — when the needed
capability was never named, when the answer needs live verification before
it's said, and when a standing rule has to beat the easy choice.

## Install

Give this folder to an agent and tell it: **read INSTALL.md and install
this skill yourself.**

1. Unzip `search-first.skill` into the agent's skills directory.
2. Append the rule block from `INSTALL.md` to the agent's standing
   instructions (`CLAUDE.md` / `AGENTS.md`) — this is what makes it a
   standing rule instead of a skill that only fires when matched.
3. Verify: `SKILL.md` exists, the rule lines are present, and one probe
   task is answered only after a skill search ran.
4. (Optional, Claude Code only) Install the pre-reply hooks from `hooks/`.

Full steps in [`INSTALL.md`](INSTALL.md).

## What's inside

- `INSTALL.md` — install steps + the rule block to append
- `search-first/` — the skill (`SKILL.md`) + planner hook (`hook/`)
- `hooks/` — optional Claude Code pre-reply hooks: the reminder
  (`search-first-reminder.sh`) and the planner
  (`planner/plan_capabilities.py` + `planner/skill-rules.json`),
  which matches each prompt against the rules and injects at most
  3 capability candidates before the reply — no model call, no tokens

## Notes

- Plain Markdown only. No scripts inside the skill, no network calls,
  no credentials, nothing leaves the machine.
- The hooks are Claude Code only; other agents use the rule block in
  their standing instructions.
- The weekly fetch — growing the library from tasks where no skill fit —
  is described in the skill; the receiving agent sets up its own schedule.
- Version 1.16.0.
- Licensed under the MIT License — see [LICENSE](LICENSE).
