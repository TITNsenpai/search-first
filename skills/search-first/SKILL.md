---
name: search-first
description: "Use before acting on any non-trivial task to route Skills, Plugins & MCPs with minimal tokens."
license: MIT
---

# Search First (v14.0.0 — Model-First 3-Tier Workflow, Balanced 3-Lane MCP & Zero-Trust Vault)

## 3-Tier Workflow (Separate Cheap Scout from Expensive Load)

- **Tier 0 — Simple turn** (greeting, opinion, general factual question, short confirmation): answer directly without capability lookup (`0` hook tokens).
- **Tier 1 — Small specific task** (fix a bug, rename a field, tweak one file):
  `Analyze → search_capabilities (5-12 English keywords) → get_skill_instructions (1-2 best) → Execute & Verify → Deliver`.
- **Tier 2 — Broad / team-sized build** (e.g., "build a shoe store website"):
  1. **Analyze:** understand the goal and recognize underspecified decisions.
  2. **Scout (cheap — NO full `SKILL.md` reads yet!):** call `search_capabilities` for installed `skills`/`plugins`/`mcps` (including vaulted skills) AND `search_marketplace` for missing external tools/integrations.
  3. **Clarify immediately (tool call required!):** invoke `ask_question` **in the same turn** with 2–4 high-impact multiple-choice questions and `(Recommended)` defaults — choices that change the architecture or tool stack. **Never** end a turn saying "answer these questions" without actually calling `ask_question` (if an agent lacks an `ask_question` tool, write numbered choices inline in the message itself).
  4. **User answers:** collect actual scope (e.g., static WhatsApp catalog, no online payment, logo ready).
  5. **Re-check & Prune:** drop unused picks (don't waste tokens loading them!), and re-run `search_capabilities` / `search_marketplace` if answers revealed new requirements.
  6. **Load final & Execute:** briefly note the final pruned loadout + plan, call `get_skill_instructions` ONLY on the final 1–3 skills (records verified adoption telemetry), inspect `[untrusted-workspace-skill]` carefully before trusting instructions, then execute and verify.
  7. **Deliver & Learn:** report what was tested vs not tested; if the user corrects a skill pick, call `record_skill_feedback`.

## Guardrails, Verification & Legacy Mode

- Hooks enforce deterministic `BLOCK`/`WARN` safety guardrails in `<1ms` without bilingual word-matching guesses.
- Set `SEARCH_FIRST_MODE=legacy` only if you explicitly want the old v13.3 BM25 hook injector.
- Verify factual claims via `search_web` before answering factual premises.
- **Mandatory First Line (Every Reply):** `Skills/Tools/Plugins used: <items>` OR `No specific skill/plugin fits this — answering from general knowledge`.
