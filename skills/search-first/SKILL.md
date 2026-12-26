---
name: search-first
description: "Use before acting on any non-trivial task to route Skills, Plugins & MCPs with minimal tokens."
license: MIT
---

# Search First (v15.2.0 — Execution-Assurance Layer for Skills)

## Architecture Principle

`search-first` does **not** reason, think, or decide on its own. It is strictly:
1. A **deterministic engine** — indexing, ranking, contract checking, budget math, guardrails, audit logging, and outcome statistics.
2. An **instruction protocol** — rules that tell the agent how to classify, scout, ask, verify, and report.

The agent thinks and decides. The human approves anything destructive.

## 3-Tier Execution-Assurance Workflow

- **Tier 0 — Simple turn** (greeting, opinion, general factual Q, short confirmation): answer directly with no lookup (`0` hook tokens).
- **Tier 1 — Small specific task:**
  `Analyze → search_capabilities (or CLI search-first search) → obey anti-triggers → load 1–2 via get_skill_instructions (section: "capsule" | "core" | "verification" | "full") → Execute → verify_completion / verify-contract → Deliver`.
- **Tier 2 — Broad / team-sized build:**
  1. **Analyze** the goal and underspecified decisions.
  2. **Team Scout** (cheap, no full `SKILL.md` reads yet): `search_capabilities` with multi-role `queries: [...]` and `mode: "scout"` (or CLI `search-first search --role ... --mode scout`), inspect `recommendedInstalls`.
  3. **Clarify immediately:** ask 2–4 high-impact multiple-choice questions with `(Recommended)` defaults in the same turn using your interactive question tool (or numbered options inline if none exists).
  4. **Re-check & Prune** unused picks once the user answers; re-search if new domains appear.
  5. **Load capsules & execute:** load only the final 1–3 skills (`get_skill_instructions({ skill_ids, section: "capsule" })` or `search-first read <id> --section capsule`), honor conflict precedence (`user rules > specific contract > general skill`).
  6. **JIT re-search:** on tool/command failure, new domain/file type, phase shift, or contract precondition failure, search before continuing and announce any newly loaded skill in one line.
  7. **Verify & Deliver:** run `verify_completion` / `search-first verify-contract` (failed contracts block completion unless overridden with a recorded `override_reason >= 8` chars); report tested vs. untested honestly; record corrections via `record_skill_feedback` or `search-first outcomes record`.

## Deterministic Controls & Legacy Mode

- For a verifiable run, use the same unique session ID and project directory for search, read, execution and verification. Pass `--session <id>` to CLI commands or `session_id` to MCP tools. Run checks via `search-first run --session <id> -- <program> <args...>` on hosts without hooks.
- Use `verify-evidence --receipt --session <id> --require-skill <skill>` or MCP `verify_completion` with `required_skills` to check observed reads. A read proves only that instructions were loaded. Report the actual command results and any missing contract checks separately.
- Engine-side controls enforce `BLOCK`/`WARN` guardrails, Claude Code `PreToolUse` single-use SHA-256 approvals (`search-first approve`), redacted `audit-events.jsonl`, `PostToolUse` rate-limited JIT triggers, content security scans (`audit --strict`), SHA-256 hash pinning/rollback (`pin` / `rollback`), and handoff packets (`handoff`).
- Set `SEARCH_FIRST_MODE=legacy` only for the old heuristic BM25 hook injector.
- **Receipt Line (Only When a Skill Was Loaded):** Include `Skills used: <names>` **only** when at least one skill was actually loaded (or `Skill lookup skipped: <reason>` if lookup was bypassed on a non-trivial task). Omit this line when no skill was loaded.

```yaml contract
version: "1.0"
precedence: 60
triggers:
  keywords: ["search-first", "skill routing", "skill vault", "customization budget", "20000 tokens", "توجيه المهارات", "توكنز المهارات", "خزنة المهارات", "tarteb maharat"]
  file_types: [".search-first.json"]
  error_patterns: ["Customization token budget exceeded", "excluded from context"]
  signals: ["search-first"]
anti_triggers:
  keywords: ["chocolate chip cookies", "oven temperature", "وصفة طبخ", "اكتب مهارة جديدة", "author a skill"]
  file_types: []
  patterns: []
requires:
  files: []
  tools: []
  permissions: []
  skills: []
produces:
  files: []
  artifacts: ["routing-loadout", "verification-report"]
verify:
  - id: skill-loaded
    kind: engine
    type: skill_read
  - id: loadout-announced
    kind: attested
    type: checklist
    prompt: "Confirm 'Skills used: <names>' appears only when a skill was actually loaded (or 'Skill lookup skipped: <reason>' if task lookup was bypassed), with no boilerplate when zero skills were loaded."
conflicts: []
```
