# Security & Privacy Policy (v14.3.0)

## Zero-Trust Local-Only Architecture
1. **Zero network calls by default:** `search-first` runs 100% locally using Node.js standard library modules only (`fs`, `path`, `os`, `crypto`, `child_process`, `url`). The optional `embedWithOllama` helper enforces loopback-only (`127.0.0.1` / `localhost` / `::1`), `redirect: "error"`, and a 3s timeout to prevent SSRF or redirect exfiltration.
2. **Pre-Persistence Secret & Credential Redaction (`src/security.mjs`):**
   - Raw user prompts are **never** stored on disk on normal turns (`last-turn.json` stores a SHA/FNV hash + sanitized non-secret domain tokens; Phase 1 `pendingGoal` is secret-redacted and capped to 240 chars, and persistence is skipped completely whenever raw secrets/API keys are detected).
   - `mcp_config.json` indexing strips URL credentials, paths, and query-string API tokens (`protocol + // + hostname` only).
   - Append-only **`audit-events.jsonl`** recursively redacts API keys, JWTs, PATs, PEM blocks, and Bearer tokens before writing and rotates automatically at `2 MB`.
3. **Symlink, Special-File & Path-Traversal Containment:**
   - Every `SKILL.md` read and `--fix` audit enforces `fs.realpathSync` containment under allowlisted skill roots, blocking `../../` traversal and `.agents/skills/evil/SKILL.md -> ~/.ssh/id_rsa` symlink escapes.
   - **`auditSkillBundle` (`search-first audit [--strict]`):** Recursively walks skill bundles without following symlinks and flags any `symlink-in-bundle` or `special-file-in-bundle` (FIFO/socket/device). `--strict` adds NOCA skill metadata compliance checks (`name` matches folder, lowercase kebab `<= 64` chars, `description <= 1024` chars, valid `kind`).
4. **Exact-Call Approvals & Evidence-Gated Completion (NOCA-Inspired Controls):**
   - Single-use SHA-256 approvals (`approvals.json`, `search-first approve --tool <name> --command "<exact cmd>"`) bind human authorization to the exact canonical tool name + arguments/command string. Mutating a single flag invalidates the approval, and consumed approvals cannot be replayed.
   - `verify_completion` / `search-first verify-evidence` requires recorded `ok: true` evidence items in `audit-events.jsonl` and zero unresolved `pre_tool_blocked` or failed-check entries before reporting completion.
5. **Workspace Poisoning & Indirect Prompt-Injection Firewall:**
   - Workspace `.agents/skills/` are evaluated as an ephemeral in-memory overlay—they **never** write to the global `skill-index.json`, **never** shadow global skills (`workspace:<id>`), and **never** auto-inject `[CORE]` digests into `systemMessage` unless explicitly hash-pinned via `search-first trust`. Loading an untrusted workspace skill via `get_skill_instructions` prepends an explicit `[UNTRUSTED WORKSPACE SKILL]` banner.
   - All `SKILL.md` descriptions and `[CORE]` lines are stripped of Unicode bidi overrides, zero-width chars, astral `U+E0000` tag smuggling, and XML/system delimiter tags (`<` -> `‹`, `>` -> `›`).
6. **At-Rest Privacy & Git Leak Prevention:**
   - Local state files are written atomically with `0o600` permissions inside `0o700` directories, `cwd` scope keys are SHA-256 hashed, `vault-manifest.json` uses `~/` privacy-encoded paths, and `search-first init` automatically writes a self-protecting `.gitignore` inside `<repo>/.agents/skills/search-first/hook/`.

## Where the Boundary Ends (Enforcement by Runtime)

Following NVIDIA NOCA's transparent boundary model, this table states which controls are **deterministic code** outside the model vs **advisory** inside the prompt for each runtime:

| Runtime / Agent | Prompt Guardrails | `PreToolUse` Hard Block (Exact-Call Hash) | `PostToolUse` Evidence Capture | MCP Tools (`verify_completion`, paged `read`) | Bundle / Vault Containment |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** | Hook (`UserPromptSubmit`) | **Deterministic** (`Bash` `PreToolUse` deny JSON + `approvals.json`) | **Deterministic** (`Read`) | Full MCP + CLI | `realpathSync` + `audit --strict` |
| **Antigravity** | Hook (`PreInvocation`) | Advisory only (no `PreToolUse` deny contract wired) | **Deterministic** (`read_file` -> `{}`) | Full MCP (`eager` scout/read) + CLI | `realpathSync` + `audit --strict` |
| **Cursor / Windsurf / Gemini CLI** | Rule file / Advisory | Advisory only | MCP `get_skill_instructions` only | Full MCP + CLI | `realpathSync` + `audit --strict` |
| **NOCA (`NOCA_SKILLS_DIR`)** | Native planner/executor | NOCA OpenShell / host relay | Native runtime + `verify_completion` | Compatible (`kind`, `profiles`, `## Verification`) | `realpathSync` + `audit --strict` |
| **CLI-only agents** | `AGENTS.md` / Advisory | Optional manual `approve` + `verify-evidence` | CLI `read` records `skill_read` | CLI (`search`, `read`, `verify-evidence`) | `realpathSync` + `audit --strict` |

> **Honest limit:** `search-first` runs in the user's host account without OS-level container/VM sandboxing (unlike NVIDIA OpenShell). A compromised shell with direct write access to `~/.claude/` or `~/.gemini/` is outside `search-first`'s trust boundary.

## Reporting a Vulnerability
Please open a private security advisory on GitHub rather than posting exploit details in a public issue.
