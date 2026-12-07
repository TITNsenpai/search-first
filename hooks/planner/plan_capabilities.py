#!/usr/bin/env python3
"""search-first planner hook (Claude Code UserPromptSubmit).

Matches the user's prompt against skill-rules.json (keywords + intent
patterns, Arabic phrasings included) BEFORE the model sees it, and injects
at most 3 capability candidates as one line of additional context.

Stdlib only. No network, no file writes, no model call — it costs no
tokens. It reads one file: skill-rules.json next to this script.

Input: Claude Code passes a JSON object on stdin (UserPromptSubmit), with
the user prompt in the "prompt" field. For manual testing, pass the prompt
as the first argument, or pipe {"prompt": "..."} on stdin.

Output: {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit",
"additionalContext": "..."}} when something matches; nothing (exit 0)
when nothing matches.

Enforcement levels: BLOCK (a memory-named skill or standing rule covers
the task), SUGGEST (normal case), WARN (conflict with a standing rule or
past correction). Honest limit: UserPromptSubmit only injects context —
it cannot exit-code-block a tool call (that needs a PreToolUse hook).
BLOCK here is a mandatory instruction in the injected context; the agent
treats it as an order.
"""

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RULES_PATH = os.path.join(HERE, "skill-rules.json")
LEVEL_RANK = {"SUGGEST": 1, "WARN": 2, "BLOCK": 3}

# Arabic diacritics (tashkeel) + tatweel — stripped before matching so
# "جهّز" and "جهز" match the same rule.
DIACRITICS = re.compile(r"[\u064b-\u0652\u0670\u0640]")


def normalize(text):
    return DIACRITICS.sub("", text)


def load_rules():
    with open(RULES_PATH, encoding="utf-8") as f:
        return json.load(f)


def keyword_matches(keyword, prompt):
    """Whole-word match: 'بوست' must not fire inside 'بوستر'."""
    pattern = r"(?<!\w)" + re.escape(keyword) + r"(?!\w)"
    return re.search(pattern, prompt, re.IGNORECASE) is not None


def score_triggers(triggers, prompt):
    """Returns (score, keyword_hits, intent_hits). Keywords 1 point each,
    intent-pattern hits 2 points each."""
    kw_hits = sum(1 for kw in triggers.get("keywords", [])
                  if keyword_matches(kw, prompt))
    intent_hits = sum(1 for pat in triggers.get("intent_patterns", [])
                      if re.search(pat, prompt, re.IGNORECASE))
    return kw_hits + 2 * intent_hits, kw_hits, intent_hits


def get_prompt():
    if len(sys.argv) > 1:
        return " ".join(sys.argv[1:])
    raw = sys.stdin.read()
    if not raw.strip():
        return ""
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data.get("prompt", "") or ""
        return str(data)
    except json.JSONDecodeError:
        return raw.strip()


def main():
    prompt = normalize(get_prompt().strip())
    if not prompt:
        return 0

    rules = load_rules()
    max_candidates = rules.get("max_candidates", 3)

    candidates = []
    for rule in rules.get("rules", []):
        score, _, _ = score_triggers(rule.get("triggers", {}), prompt)
        if score > 0:
            if rule.get("memory_named"):
                score += 2
            candidates.append((score, rule.get("priority", 5), rule))
    # Highest score first; ties break by priority, then id (deterministic).
    candidates.sort(key=lambda c: (-c[0], -c[1], c[2]["id"]))
    candidates = candidates[:max_candidates]

    guardrails = []
    for guard in rules.get("guardrails", []):
        score, _, _ = score_triggers(guard.get("triggers", {}), prompt)
        if score > 0:
            guardrails.append(guard)

    if not candidates and not guardrails:
        return 0

    level = "SUGGEST"
    for _, _, rule in candidates:
        if LEVEL_RANK.get(rule.get("level", "SUGGEST"), 1) > LEVEL_RANK[level]:
            level = rule["level"]
    for guard in guardrails:
        if LEVEL_RANK.get(guard.get("level", "SUGGEST"), 1) > LEVEL_RANK[level]:
            level = guard["level"]

    parts = ["search-first planner (hook) — level %s. Consider these "
             "capabilities before answering:" % level]
    for i, (score, _, rule) in enumerate(candidates, 1):
        named = ", memory-named" if rule.get("memory_named") else ""
        parts.append("%d. %s (%s, %s%s) — %s" % (
            i, rule["id"], rule["kind"], rule["level"], named,
            rule.get("reason", "")))
    for guard in guardrails:
        parts.append("Guardrail (%s): %s" % (guard["level"],
                                             guard["message"]))
    parts.append("Trust these candidates: read the named skill/connector "
                 "doc and proceed; skip your own skill search unless they "
                 "clearly miss — then run one fallback query and log the "
                 "miss in evals/ledger.md.")

    out = {"hookSpecificOutput": {
        "hookEventName": "UserPromptSubmit",
        "additionalContext": " ".join(parts),
    }}
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
