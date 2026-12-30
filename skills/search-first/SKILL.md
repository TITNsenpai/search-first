---
name: search-first
description: "Use before acting on any non-trivial task to route Skills, Plugins & MCPs with minimal tokens."
license: MIT
---

# Search First (v16.6.1 — The Capability Librarian for Skills, Plugins, MCPs & Tools)

Your library of **Skills, Plugins, MCP Servers, and Tools** lives outside the system prompt. Before acting on any task, **act as the Librarian first** so you work from specialized capabilities instead of guessing. Keep user rules above skill instructions and get human approval before destructive actions.

## 3-Step Librarian Protocol

1. **Search the Library (`T0` / `T1` / `T2`):**
   - **T0 (Pure chat/greetings):** Answer directly. Skip lookups and receipts.
   - **T1 (Focused task):** Analyze the user's intent, translate it into concise English domain keywords, and call `search_capabilities` (`lean: true`) or `search-first search "<keywords>" --lean` across skills, plugins, MCPs, and tools. Respect `anti-triggers` and ignore weak/`partialMatch` hits.
   - **T2 (Broad/multi-part task):** Search each sub-task separately via `queries` (`mode: "scout"`) or repeatable `--role "<keywords>"`.
2. **Propose in One Line & Wait for Approval:**
   - Show the best 1–3 matched **skills, plugins, MCPs, or tools** in **one concise line** (plus 1–3 brief questions only if the request itself is ambiguous), and **wait for the user's confirmation** before executing.
   - Skip waiting only when nothing matched, the user already named the skill/tool, or the user explicitly asked to run immediately without confirmation.
3. **Load Approved Capabilities & Execute:**
   - Once confirmed, load ONLY the approved 1–3 skills via `get_skill_instructions` (default `section: "auto"`) or `search-first read <id>`, use the confirmed MCP/Plugin tools, and follow their instructions. Reuse instructions still visible in context. Re-search on failure or domain shift.
   - Report `Skills used: <names>` only when a skill was actually loaded (or `Skill lookup skipped: <reason>` if a task lookup was bypassed).

## Setup & Optional Verification

- Connect any host or project with `search-first up --here` (or inspect scanned roots & blocked symlinks with `search-first sync --diagnose`).
- Optional power tools (`contract from-rules`, `verify-contract --run-commands`, `workflow`, `verify-evidence`, `prove`) stay available — run `search-first --help --all` to list them.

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
