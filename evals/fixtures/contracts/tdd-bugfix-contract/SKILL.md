---
name: tdd-bugfix-contract
description: "Fix bugs with a failing reproduction test first, minimal patch, and green suite."
license: MIT
---

# TDD Bugfix Contract

Reproduce defects deterministically with a failing automated test before editing production code.

```yaml contract
version: "1.0"
precedence: 70
triggers:
  keywords: ["bugfix", "regression test", "failing test", "صلح باج", "salla7 bug", "fix crash"]
  file_types: [".test.mjs", ".test.js", ".spec.ts"]
  error_patterns: ["TypeError:", "ReferenceError:", "AssertionError", "SyntaxError:"]
  signals: ["debugging", "testing"]
anti_triggers:
  keywords: ["logo", "svg brand", "لوجو", "شعار"]
  file_types: [".svg"]
  patterns: []
requires:
  files: []
  tools: []
  permissions: []
  skills: []
produces:
  files: []
  artifacts: ["failing-test-repro", "minimal-fix", "passing-suite-output"]
verify:
  - id: tests-pass
    kind: engine
    type: command_exit_0
    command: "npm test"
    timeout_ms: 30000
  - id: red-green-attested
    kind: attested
    type: checklist
    prompt: "Provide evidence that the regression test failed before the fix and passed after."
conflicts: []
```

## Core Execution Rules
- Do NOT edit production code before reproducing the defect with a failing test.
- Keep the patch minimal and scoped strictly to the root cause.
- Re-run the full relevant test suite and report exact counts.

## Verification
- Automated test command exits with code `0`.
- Attest red-then-green reproduction evidence.
