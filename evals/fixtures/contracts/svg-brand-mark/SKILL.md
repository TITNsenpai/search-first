---
name: svg-brand-mark
description: "Design crisp geometric SVG logos, wordmarks, and brand marks with clean viewBox."
license: MIT
---

# SVG Brand Mark

Create minimal, scalable vector brand marks exported as clean SVG with explicit `viewBox`.

```yaml contract
version: "1.0"
precedence: 65
triggers:
  keywords: ["svg logo", "brand mark", "monogram", "wordmark", "صمم لوجو", "لوجو svg", "sammem sh3ar", "3ayez logo"]
  file_types: [".svg"]
  error_patterns: []
  signals: ["design", "logo"]
anti_triggers:
  keywords: ["sql", "postgres", "migration", "firestore", "داتابيز"]
  file_types: [".sql", ".rules"]
  patterns: ["\\bDROP\\s+TABLE\\b"]
requires:
  files: []
  tools: []
  permissions: []
  skills: []
produces:
  files: ["logo.svg"]
  artifacts: ["svg-mark"]
verify:
  - id: svg-exists
    kind: engine
    type: file_exists
    path: "logo.svg"
  - id: svg-has-viewbox
    kind: engine
    type: file_matches
    path: "logo.svg"
    pattern: "viewBox="
  - id: contrast-attested
    kind: attested
    type: checklist
    prompt: "Confirm mark stays legible at 16px favicon scale and in monochrome."
conflicts: []
```

## Core Execution Rules
- Always emit a clean `viewBox` attribute and avoid embedded raster bitmaps.
- Keep geometry crisp and recognizable down to 16px favicon scale.
- Provide light and dark contrast variants when requested.

## Verification
- Confirm `logo.svg` exists and defines `viewBox=`.
- Attest legibility at 16px and monochrome contrast.
