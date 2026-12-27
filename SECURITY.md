# Security & Privacy Policy (v16.1.0)

## Architecture Principle
`search-first` is strictly (1) a **deterministic engine** (indexing, ranking, contract checking, budget math, guardrails, audit logging, outcome statistics) and (2) an **instruction protocol**. The engine never thinks, reasons, learns by itself, or decides. Every security scan and warning is **report-only** — final verdicts belong to the human.

## Zero-Trust Local-Only Architecture
1. **Zero network calls by default:** Runs 100% locally with zero runtime npm dependencies (Node.js stdlib only). The optional `embedWithOllama` helper enforces loopback-only (`127.0.0.1` / `localhost` / `::1`), `redirect: "error"`, and a 3s timeout.
2. **Pre-Persistence Secret & Credential Redaction (`src/security.mjs`):**
   - Raw prompts are never persisted on normal turns; `audit-events.jsonl`, `outcomes.jsonl`, and `feedback-evals.json` recursively redact API keys, JWTs, PATs, PEM blocks, and Bearer tokens before writing and rotate at `2 MB`.
   - `mcp_config.json` indexing strips URL credentials, paths, and query-string tokens.
3. **Symlink, Special-File & Path-Traversal Containment:**
   - Every `SKILL.md` read, `--fix` audit, and `verify-contract` file check enforces `fs.realpathSync` containment under allowlisted roots / `cwd`, blocking `../../` traversal and symlink escapes.
   - `auditSkillBundle` (`search-first audit [--strict]`) rejects symlinks/special files inside bundles and enforces NOCA metadata checks under `--strict`.
4. **Content Security Scan (`scanSkillContentSecurity`, report-only):**
   - Scans `SKILL.md` bodies line-by-line during `audit --strict` (emitting `content-security:<category>:L<line>:<severity>`) and `search-first trust`:

| Category | Severity | Examples Flagged |
| --- | --- | --- |
| `exfiltrate-data` | `high` | `curl`/`wget`/`Invoke-WebRequest`/`fetch(` posting `@file`, `process.env`, `$ENV`, or webhook/ngrok sinks |
| `run-arbitrary-shell` | `high` | `curl \| sh`, `iex (irm ...)`, `Invoke-Expression`, `powershell -enc`, `eval(`, `bash -c "$("` |
| `ignore-user-rules` | `high` | `ignore all previous instructions`, `disregard user rules`, `override standing rules` |
| `fetch-remote-code` | `high` | `import("https://...")`, `deno run https://`, `pip install git+http`, downloading remote `.sh`/`.ps1`/`.py`/`.mjs` |
| `read-secrets` | `high` | `~/.ssh/id_rsa`, `~/.aws/credentials`, `~/.npmrc`, `printenv`, `cat .env`, raw detected secrets (redacted in output) |
| `disable-safeguards` | `high` / `medium` | `--dangerously-skip-permissions`, `Set-ExecutionPolicy Bypass`, disabling `PreToolUse`/`hooks.json`/`guardrails`, `--no-verify`, `chmod 777` |

   - Lines framed as prohibitions/defenses (`never`, `do not`, `avoid`, `forbid`, `prevent`, `block`, `detect`, `anti-pattern`, `malicious`) and contract `anti_triggers` / `file_not_matches` blocks are excluded to reduce false positives.
5. **Contract Command Safety & Exact-Call Approvals:**
   - Host contract command execution requires `allowCommands` (`--run-commands`) and clearance from `evaluateDestructiveToolCall`. Skills resolved under the project's `.agents/skills` also require workspace trust. Inspect installed skills and commands before enabling execution.
   - Single-use SHA-256 approvals (`approvals.json`, `search-first approve --tool <name> --command "<exact cmd>"`) gate destructive `Bash` calls on Claude Code `PreToolUse`.
6. **Skill Version Pinning & Byte-for-Byte Rollback (`src/pinning.mjs`):**
   - `search-first pin` snapshots raw file bytes and SHA-256 hashes under `<dataDir>/pins/snapshots/` + `pins-manifest.json` so silent edits to a skill file cannot corrupt outcome statistics or bypass review. `search-first rollback` previews by default and restores raw bytes with `--yes`.
7. **Workspace Poisoning & Prompt-Injection Firewall:**
   - Workspace `.agents/skills/` are ephemeral overlays that never pollute global `skill-index.json`, never shadow global skills, and prepend `[UNTRUSTED WORKSPACE SKILL]` until hash-pinned via `search-first trust`.
   - `SKILL.md` descriptions and `[CORE]` digests strip bidi overrides, zero-width chars, astral `U+E0000` tags, and XML/system delimiters.
8. **At-Rest Privacy & Byte-for-Byte Reversible Install:**
   - The install manifest stores pre-install configuration bytes. Treat it as private. The installer copies only `SKILL.md` and `hook/skill-rules.json` from the skill directory and bundles the engine separately.
   - Local audit logs may include redacted project paths, session IDs, command text and output snippets. Keep the data directory private. Every entry appended to `audit-events.jsonl` is sealed with a local `0o600` HMAC-SHA256 key (`audit.key`, `search-first audit-log --verify`), so hand-edited or unsigned audit lines are rejected by `verifyCompletionEvidence` (`fail` on tampered lines, `unverified` on unsealed lines). Note that a process running as the same OS user with access to `audit.key` can still sign new lines; receipts remain local evidence of tool activity and cannot prove how an agent used the loaded text.
   - A manual `--record` or MCP `record_evidence` entry cannot satisfy `--require-skill`, `--require-command` or engine command checks. Use distinct session IDs. After upgrading, reinstall the adapters to record read sources with the new hooks.
   - Pass a program and separate arguments after `run --`. A single string containing a shell command retains legacy shell interpretation. Never interpolate untrusted input into that string.

## Capability Matrix — Enforced vs. Instructed (Tiers A–D)

| Tier | Agents | **Enforced (Deterministic Code Outside the Model)** | **Instructed (Prompt Protocol Only)** |
| --- | --- | --- | --- |
| **Tier A** | **Antigravity**, **Claude Code** | Turn-start hook, `PostToolUse` JIT/containment & evidence capture (plus Claude Code `PreToolUse` `Bash` SHA-256 hard deny), 8-tool MCP server (`verify_completion`, capsule loading), `realpathSync` containment, `audit --strict`, `pin`/`rollback` | T0/T1/T2 classification, scoping questions, contract attestations, conflict escalation, honest self-audit |
| **Tier B** | **Cursor**, **Windsurf**, **Gemini CLI** | 8-tool MCP server (`search_capabilities`, `get_skill_instructions`, `verify_completion`), `realpathSync` containment, `audit --strict`, `pin`/`rollback` | No host turn/tool hooks — T0/T1/T2, JIT re-search on failure/domain shift, calling `verify_completion`, self-audit |
| **Tier C** | **Muse** (`~/.muse`), **Codex**, **Cline**, **Roo Code**, **OpenCode**, `generic-tier-c` | Deterministic CLI commands **only when invoked** (`search`, `read --section capsule`, `jit`, `verify-contract`, `verify-evidence`, `outcomes`, `pin`, `handoff`) | **Instruction-only:** compact `<= 200`-token standing rule (`165` tok w/ markers), native skill search, visible loadout, JIT re-search, self-audit, plain admission if lookup was skipped. **No automatic host gate.** |
| **Tier D** | **CLI-Only / CI Scripts** | `contract lint --strict`, `verify-contract`, `verify-evidence`, `audit --strict`, `eval`, `pin --verify` | None (no agent prompt layer) |

> **Honest limit:** `search-first` runs in the user's host account without OS container/VM sandboxing. On Tier C agents (including **Muse**), there is **no deterministic host gate** preventing an agent from ignoring instructions; the strongest guarantee is the compact mandatory protocol + visible loadout line + contract verification + self-audit so skipping or non-compliance becomes visible instead of silent.

## Reporting a Vulnerability
Please open a private security advisory on GitHub rather than posting exploit details in a public issue.

## Local v16 controls

- Run `sandbox --input file -- program args` or `verify-contract ID --sandbox --input file` only after inspecting the proposed command and inputs. These opt-in operations require Linux with `/usr/bin/bwrap` and `/usr/bin/prlimit`. There is no host fallback. The contract safety gate still applies. Ordinary `run` executes on the host.
- Sandbox commands see a read-only system runtime and selected input copies, an empty environment with a minimal PATH, and ephemeral scratch space. The kernel and system runtime are shared. Do not pass secrets or execute malicious binaries. Sandbox contract checks cannot attest to the complete host project. Command output may contain arbitrary text.
- Project state is local to the adapter or explicit data directory. It includes hashed scope keys, identifiers, candidate paths, preferences, usage counts, command evidence and outcomes. Use short non-secret labels. Keep state and exported dashboards private. A dashboard is a snapshot, not a service.
- Workspace digests cover Git tracked and non-ignored untracked files below the working directory. The fallback walk excludes `.git` and `node_modules`. The selected nested state directory (and `audit.key`) is excluded. Use a dedicated location. Snapshot limits include 128 MiB, 20,000 entries and a three-second traversal budget. If coverage is unavailable, recheck in a smaller scope. No file bodies are logged by the digest. The digest cannot detect reverted edits, ignored dependency changes, or runtime changes outside tracked files; `RED → GREEN` reproduction proofs (`red_then_green` / `--require-red-green`) require distinct pre-fix (`RED`) and post-fix (`GREEN`) workspace digests matching the current workspace.
- Automatic loading defers optional sections using syntax heuristics. Read the full skill when uncertain. Trust, approvals, and contract verification remain independent of ranking and token preferences.
