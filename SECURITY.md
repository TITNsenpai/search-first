# Security & Privacy Policy (v12.0.0)

## Zero-Trust Local-Only Architecture
1. **Zero network calls by default:** `search-first` runs 100% locally using Node.js standard library modules only (`fs`, `path`, `os`, `crypto`, `child_process`, `url`). The optional `embedWithOllama` helper enforces loopback-only (`127.0.0.1` / `localhost` / `::1`), `redirect: "error"`, and a 3s timeout to prevent SSRF or redirect exfiltration.
2. **Pre-Persistence Secret & Credential Redaction (`src/security.mjs`):**
   - Raw user prompts are **never** stored on disk on normal turns (`last-turn.json` stores a SHA/FNV hash + sanitized non-secret domain tokens; Phase 1 `pendingGoal` is secret-redacted and capped to 240 chars, and persistence is skipped completely whenever raw secrets/API keys are detected).
   - `mcp_config.json` indexing strips URL credentials, paths, and query-string API tokens (`protocol + // + hostname` only).
3. **Symlink & Path-Traversal Containment:**
   - Every `SKILL.md` read and `--fix` audit enforces `fs.realpathSync` containment under allowlisted skill roots, blocking `../../` traversal and `.agents/skills/evil/SKILL.md -> ~/.ssh/id_rsa` symlink escapes.
4. **Workspace Poisoning & Indirect Prompt-Injection Firewall:**
   - Workspace `.agents/skills/` are evaluated as an ephemeral in-memory overlay—they **never** write to the global `skill-index.json`, **never** shadow global skills (`workspace:<id>`), and **never** auto-inject `[CORE]` digests into `systemMessage` unless explicitly hash-pinned via `search-first trust`.
   - All `SKILL.md` descriptions and `[CORE]` lines are stripped of Unicode bidi overrides, zero-width chars, astral `U+E0000` tag smuggling, and XML/system delimiter tags (`<` -> `‹`, `>` -> `›`).
5. **At-Rest Privacy & Git Leak Prevention:**
   - Local state files are written atomically with `0o600` permissions inside `0o700` directories, `cwd` scope keys are SHA-256 hashed, `vault-manifest.json` uses `~/` privacy-encoded paths, and `search-first init` automatically writes a self-protecting `.gitignore` inside `<repo>/.agents/skills/search-first/hook/`.

## Reporting a Vulnerability
Please open a private security advisory on GitHub rather than posting exploit details in a public issue.
