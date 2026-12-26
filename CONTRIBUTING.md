# Contributing to `search-first`

Thanks for helping make `search-first` faster, safer, and more accurate across AI coding agents.

## Prerequisites
- **Node.js `>=18.0.0`** (ESM `.mjs`, zero external runtime or dev dependencies).

## Development Setup & Checks

```bash
git clone https://github.com/TITNsenpai/search-first.git
cd search-first

# Run the unit, security, vault, merger, MCP, and hook test suite
npm test

# Verify CLI entrypoint and published tarball allowlist
node ./bin/search-first.mjs --help
npm pack --dry-run
```

On a machine with local agent skills installed, you can also run:

```bash
npm run eval          # Local routing benchmark
npm run eval:holdout  # Local multilingual benchmark
npm run doctor        # Live hook probes and customization budget check
```

## Core Design Principles
1. **Zero external npm runtime dependencies:** Keep everything in Node.js standard library modules.
2. **No brittle word-list bloat:** Do not add ever-growing word dictionaries or hardcode fixes for individual benchmark prompts. Improve ranking, intent grammar, or structural signals cleanly.
3. **Safety and reversibility:** Vault and merge operations must stay 100% reversible (`search-first undo --yes`), never delete user data silently, and never store raw prompts, secrets, or tokens on disk.
4. **Windows & POSIX parity:** Always test with `node:path` (`fs.realpathSync` when comparing temp paths on macOS), and pass both `USERPROFILE` and `HOME` when spawning child processes with an isolated home directory.

## Submitting Pull Requests
- Keep PRs focused and include regression tests in `tests/search-first.test.mjs`.
- Ensure `npm test` passes cleanly on Linux, macOS, and Windows (Node 18, 20, 22 and 24) via GitHub Actions CI.
