---
name: firestore-rules-guard
description: "Author and audit Cloud Firestore security rules against privilege escalation."
license: MIT
---

# Firestore Rules Guard

Author least-privilege Firestore Security Rules with default-deny boundaries and emulator verification.

```yaml contract
version: "1.0"
precedence: 80
triggers:
  keywords: ["firestore", "firestore rules", "فايرستور", "قواعد فايرستور", "salah firestore"]
  file_types: [".rules", "firestore.rules"]
  error_patterns: ["PERMISSION_DENIED", "Missing or insufficient permissions"]
  signals: ["firebase", "firestore"]
anti_triggers:
  keywords: ["sql migration", "postgres", "ترحيل sql"]
  file_types: [".sql"]
  patterns: ["\\bSELECT\\s+\\*\\s+FROM\\b"]
requires:
  files: ["firestore.rules"]
  tools: []
  permissions: []
  skills: []
produces:
  files: ["firestore.rules"]
  artifacts: ["rules-audit-summary"]
verify:
  - id: rules-file-present
    kind: engine
    type: file_exists
    path: "firestore.rules"
  - id: no-open-wildcard-allow
    kind: engine
    type: file_not_matches
    path: "firestore.rules"
    pattern: "allow\\s+read,\\s*write\\s*:\\s*if\\s+true"
  - id: auth-boundary-attested
    kind: attested
    type: checklist
    prompt: "Confirm every collection enforces request.auth ownership or role checks with evidence."
conflicts:
  - with: "sql-migration-pro"
    reason: "Firestore document rules and relational SQL migrations target different data stores."
    precedence: "unresolved"
```

## Core Execution Rules
- Default-deny every unmatched path: `allow read, write: if false;`.
- Validate `request.auth != null` and ownership (`request.auth.uid == resource.data.ownerId`) on every mutation.
- Never allow wildcard `allow read, write: if true;` outside isolated local test emulators.

## Verification
- Confirm `firestore.rules` exists and contains no open wildcard `allow read, write: if true;`.
- Attest auth boundary coverage across all collections.
