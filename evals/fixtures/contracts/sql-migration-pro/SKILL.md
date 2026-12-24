---
name: sql-migration-pro
description: "Write and verify reversible PostgreSQL and SQL schema migrations safely."
license: MIT
---

# SQL Migration Pro

Design backward-compatible relational schema migrations with explicit rollback plans.

```yaml contract
version: "1.0"
precedence: 75
triggers:
  keywords: ["sql migration", "postgres", "schema migration", "ترحيل sql", "داتابيز sql", "migration db"]
  file_types: [".sql"]
  error_patterns: ["relation \".+\" does not exist", "syntax error at or near"]
  signals: ["sql", "postgres", "database"]
anti_triggers:
  keywords: ["firestore", "فايرستور", "nosql"]
  file_types: [".rules", "firestore.rules"]
  patterns: ["\\bservice\\s+cloud\\.firestore\\b"]
requires:
  files: []
  tools: []
  permissions: []
  skills: []
produces:
  files: []
  artifacts: ["migration-sql", "rollback-plan"]
verify:
  - id: migration-sql-present
    kind: engine
    type: file_exists
    path: "migration.sql"
  - id: migration-has-transaction
    kind: engine
    type: file_matches
    path: "migration.sql"
    pattern: "BEGIN;"
  - id: rollback-attested
    kind: attested
    type: checklist
    prompt: "Confirm down-migration / rollback SQL was reviewed before deployment."
conflicts:
  - with: "firestore-rules-guard"
    reason: "Relational SQL migrations and Firestore rules should not apply to the same store."
    precedence: "unresolved"
```

## Core Execution Rules
- Wrap DDL statements in `BEGIN; ... COMMIT;` when supported by the target engine.
- Prefer expand-and-contract migrations over destructive column drops.
- Always include an explicit rollback / down-migration note.

## Verification
- Confirm `migration.sql` exists and wraps changes in a transaction (`BEGIN;`).
- Attest rollback plan review.
