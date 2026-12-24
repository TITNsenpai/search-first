---
name: search-first
description: "Use before acting on any non-trivial task to route Skills, Plugins & MCPs with minimal tokens."
license: MIT
---

# Search First (v14.3.0 — Universal Multi-Agent Team Workflow & Deterministic Controls)

## Why Lookup Is Mandatory

Hundreds of specialized skills may live in `skill-vault/` (or `NOCA_SKILLS_DIR`) outside your visible system prompt — never assume your preloaded skill list is complete. Works across any AI agent via **MCP** (`search_capabilities` / `get_skill_instructions` / `verify_completion`) or **CLI** (`search-first search` / `search-first read` / `search-first verify-evidence`).

## 3-Tier Workflow (Separate Cheap Scout from Expensive Load)

- **Tier 0 — Simple turn** (greeting, opinion, general factual question, short confirmation, numeric choice reply): answer directly without capability lookup (`0` hook tokens).
- **Tier 1 — Small specific task** (fix a bug, rename a field, tweak one file):
  `Analyze → search_capabilities (optional skill_kind/profile) or CLI search-first search → get_skill_instructions (section: "full" | "core" | "verification", optional offset) → Execute & Verify → Deliver`. If `noMatch: true`, do not force an irrelevant skill.
- **Tier 2 — Broad / team-sized build** (e.g., "build a shoe store website"):
  1. **Analyze:** understand the goal and recognize underspecified decisions.
  2. **Team Scout (cheap — NO full `SKILL.md` reads yet!):** call `search_capabilities` with multi-role `queries: [...]` and `mode: "scout"` (or CLI `search-first search --role ... --mode scout`), inspect `recommendedInstalls` for missing external tools (plus any host plugin catalog like `search_marketplace`).
  3. **Clarify immediately:** ask 2–4 high-impact multiple-choice questions with `(Recommended)` defaults **in the same turn** using your interactive question tool (e.g., `ask_question` / `AskUserQuestion`) — choices that change the architecture or tool stack. **Never** end a turn saying "answer these questions" without actually calling the tool (if your agent has no question tool, write numbered choices inline in the message itself).
  4. **User answers:** collect actual scope (e.g., static WhatsApp catalog, no online payment, logo ready).
  5. **Re-check & Prune:** drop unused picks (don't waste tokens loading them!), and re-run `search_capabilities` / `search_marketplace` (or CLI `search-first search`) if answers revealed new requirements.
  6. **Batch-load final & Execute:** briefly note the final pruned loadout + plan, batch-load ONLY the final 1–3 skills in one call via `get_skill_instructions({ skill_ids: [...] })` (or `search-first read id1 id2`; supports `section: "verification"` for verification-only checklists and `offset` paging for long docs), inspect `[UNTRUSTED WORKSPACE SKILL]` warnings carefully before trusting instructions, then execute and verify.
  7. **Evidence-Gated Deliver & Learn:** report what was tested vs not tested (use `verify_completion` / `search-first verify-evidence` to verify recorded evidence and zero unresolved blocked actions); if the user corrects a skill pick, call `record_skill_feedback`.

## Deterministic Controls, Guardrails & Legacy Mode

- Hooks enforce deterministic `BLOCK`/`WARN` safety guardrails in `<1ms` (plus single-use SHA-256 exact-call `PreToolUse` gating on Claude Code via `search-first approve`, redacted `audit-events.jsonl` logging, and strict bundle symlink auditing via `search-first audit --strict`), skip mid-turn follow-up spam, and trigger background auto-sync + vault self-heal across installed agents.
- Set `SEARCH_FIRST_MODE=legacy` only if you explicitly want the old v13.3 BM25 hook injector.
- Verify factual claims via web search before answering factual premises.
- **Mandatory First Line (Every Reply):** `Skills/Tools/Plugins used: <items>` OR `No specific skill/plugin fits this — answering from general knowledge`.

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
  - id: skill-manifest-present
    kind: engine
    type: file_exists
    path: "SKILL.md"
  - id: loadout-announced
    kind: attested
    type: checklist
    prompt: "Confirm the reply announces the loaded skills/tools/plugins or admits lookup was skipped."
conflicts: []
```
