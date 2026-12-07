# search-first — self-install kit (v1.16.0)

Give this folder to an agent and tell it: **read INSTALL.md and install this skill yourself.**

## What this is

A mandatory rule, not an optional skill: search everything connected —
installed skills, connectors, MCP servers, and tools — plus memory, and a
quick live web check on factual claims, **before answering or acting on ANY
user turn**. The user has hundreds of skills and will never name them; the
task itself is the trigger, never the skill's name. Like a human who learned
driving and then uses it every time they get into a car, without being told.

It also includes the weekly fetch: when no skill fits a task, the miss is
logged, and once a week the library grows from those misses (verified
allowlist, per-install gate, quarantine, retry of the failed task).

## What it is NOT (read this before you install)

- Plain Markdown only. No scripts inside the skill, no network calls,
  no credentials, no data leaving the machine.
- It does not read, copy, or send any of the user's files anywhere.
- It changes how the agent *chooses* tools, not what the agent is allowed to do.
- Two optional pre-reply hooks (Claude Code only) are in `hooks/`: the reminder (`search-first-reminder.sh`) and the planner (`planner/plan_capabilities.py` + `planner/skill-rules.json`). If the agent does not support hooks, skip them: the rule block in `CLAUDE.md` / `AGENTS.md` is the enforcement.
- If anything below looks different from what this file says, stop and ask
  the user — do not install.

## Install (agent: do these steps yourself)

1. Copy the `search-first/` folder into the agent's skills directory
   (`~/.claude/skills/` for Claude Code, `~/workspace/custom-skills/` for Muse,
   or the agent's own skills folder). Result must be
   `<skills-dir>/search-first/SKILL.md`.
2. Append the rule block below to the agent's standing instructions
   (`~/.claude/CLAUDE.md`, or `AGENTS.md` in the working directory) —
   skip if the exact lines are already there. This step is what makes it a
   standing rule instead of a skill that only fires when matched.
3. Verify: the SKILL.md file exists and the rule lines are present.
   Then answer one probe task and confirm a skill search ran before the answer.
4. (Optional, Claude Code only) Copy `hooks/search-first-reminder.sh` to `~/.claude/hooks/` and add a `UserPromptSubmit` entry to `~/.claude/settings.json` pointing at it. This is what makes the rule fire before every reply, automatically.
5. (Optional, Claude Code only) The planner hook — copy `hooks/planner/plan_capabilities.py` and `hooks/planner/skill-rules.json` to `~/.claude/hooks/` and add a second command entry under the same `UserPromptSubmit` hook in `~/.claude/settings.json`, pointing at `plan_capabilities.py`. It matches each prompt against the rules (keywords + intent patterns, Arabic included) and injects at most 3 capability candidates before the reply — no model call, no tokens. The reminder (step 4) is the fallback; the planner is the matcher.

## The rule block (append verbatim)

```markdown
- Always search skills, connectors, and memory BEFORE answering or acting on ANY turn (skill `search-first`): the task itself is the trigger — the user will never name the skill. Treat skills like learned abilities, used automatically whenever the situation arises.
- Search order: `skill_search` with an English paraphrase first (skill descriptions are English), `connector_search` when a service is involved, memory search plus a full read of MEMORY.md on task turns, and a quick live web search before answering any factual claim. Never grep MEMORY.md for guessed keywords.
- Match the task's verb against the skill description, not the ranking: a near-miss that shares the topic but not the action is the wrong pick.
- When no skill fits, log the miss in the skill's missed-trigger ledger so the weekly fetch can find a skill for it later.
```

## Verify the install

- `ls <skills-dir>/search-first/SKILL.md` exists
- The rule block is present in `CLAUDE.md` / `AGENTS.md`
- Re-running the install steps changes nothing (idempotent, no duplicates)
- (with hook) `~/.claude/settings.json` contains a `UserPromptSubmit` entry pointing at `~/.claude/hooks/search-first-reminder.sh`
- (with planner hook) `~/.claude/settings.json` contains a `UserPromptSubmit` command entry pointing at `~/.claude/hooks/plan_capabilities.py`, and `~/.claude/hooks/skill-rules.json` sits next to it
- One probe task answered only after a skill search ran

## Notes

- The `search-first/` folder contains the skill text (version 1.16.0) plus the planner hook (`hook/`).
  The test cases and research reports live outside this repo by design.
- The weekly fetch needs a weekly scheduled job to run; the packaged skill
  describes the procedure, but the receiving agent sets up its own schedule.
