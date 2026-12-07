#!/usr/bin/env bash
# Claude Code UserPromptSubmit hook for search-first.
# Runs before every reply. Only prints a reminder as JSON — no network,
# no file reads, no file writes, no side effects of any kind.
cat <<'EOF'
{
  "hookSpecificOutput": {
    "hookEventName": "UserPromptSubmit",
    "additionalContext": "Before answering: search installed skills (skill_search, English paraphrase first), connectors if a service is involved, and memory (read MEMORY.md whole, never grep for guessed keywords). The task itself triggers the skill — the user never names it. See skill search-first."
  }
}
EOF
