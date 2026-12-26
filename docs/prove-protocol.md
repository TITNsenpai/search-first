# Manual 3-Skill A/B Proof Protocol (`search-first prove`)

This host-agnostic protocol tests whether a skill genuinely improves verified task outcomes over the same model running without it — without relying on prose judgments or requiring any specific IDE/CLI.

For automated single-skill A/B runs (defaulting safely to `--dry-run`), use:

```bash
search-first prove --dry-run
search-first prove --live --agent claude --repeats 5
```

## Selected Contrasting Skills (`evals/fixtures/contracts/`)

1. **Security / Rules:** `firestore-rules-guard` (`evals/fixtures/contracts/firestore-rules-guard/SKILL.md`)
2. **Workflow / Process:** `tdd-bugfix-contract` (`evals/fixtures/contracts/tdd-bugfix-contract/SKILL.md`)
3. **Structured Output / DDL:** `sql-migration-pro` (`evals/fixtures/contracts/sql-migration-pro/SKILL.md`)

Total matrix: `3 skills x 3 prompts (P1, P2, P3) x 2 arms (A/B) = 18 isolated trials` (~45-60 min).

## Pre-Flight Setup (Per Skill)

1. Verify or draft the skill contract (preview only; review and approve before adding to `SKILL.md`):
   ```bash
   search-first contract draft <skill>
   ```
2. Pin the exact `SKILL.md` bytes so outcomes stay tied to a known hash:
   ```bash
   search-first pin <skill>
   ```
3. Prepare a clean base Git commit inside a scratch workspace and write **3 verbatim prompts**:
   - `P1`: direct English task matching the skill.
   - `P2`: edge-case Arabic or Franco-Arab task testing routing and invariant compliance.
   - `P3`: out-of-scope **negative control** task where the skill must NOT be loaded.

## Arm A (`WITHOUT` the skill)

1. Temporarily move `<skill>/` outside the agent's skill directory and rebuild the index (`search-first sync`).
2. Open a **brand-new chat tab/session** for each prompt (`P1`, `P2`, `P3`). Never reuse tabs between arms or prompts.
3. Paste the exact verbatim prompt. After the agent finishes, run the held-out test command through the universal CLI runner and verify the receipt:
   ```bash
   search-first run --session <skill>-A-P1 -- <test-cmd>
   search-first verify-evidence --receipt --git-files --session <skill>-A-P1
   ```
4. Record pass/fail count, `unverified` items, wall-clock time, and visible token usage. Reset workspace with `git reset --hard <base-commit>` before the next prompt.

## Arm B (`WITH` the skill)

1. Restore `<skill>/`, rebuild the index (`search-first sync`), and verify the pin (`search-first pin --verify`).
2. Open a **brand-new chat tab/session** for each prompt and paste the **exact same verbatim prompt** without naming the skill.
3. After the agent finishes, run tests, check the contract, verify the evidence receipt, and log the outcome:
   ```bash
   search-first run --session <skill>-B-P1 -- <test-cmd>
   search-first verify-contract <skill> --run-commands
   search-first verify-evidence --receipt --git-files --session <skill>-B-P1 --skills <skill>
   search-first outcomes record --skill <skill> --result <success|failure> --compliance <pass|fail|unverifiable>
   ```
4. On `P3` (negative control), confirm from tool logs that `<skill>/SKILL.md` was **never read**. Reset with `git reset --hard <base-commit>` between trials.

## Decision Table

Compare `Arm A` vs `Arm B` using `search-first outcomes --skill <skill>`:

| Verdict | Deterministic Rule | Recommended Action |
|---|---|---|
| `PROVEN_GAIN` | `deltaPassRate >= +15%` and `negativeFalseLoadRate == 0%` | Keep skill active and pinned. |
| `NEUTRAL_BLOAT` | `|deltaPassRate| < 5%` and `deltaTokensPerTask > +500` | Trim skill body or move to L2 vault. |
| `REGRESSION` | `deltaPassRate < 0%` or any false load on `P3` | Tighten `anti_triggers` or remove skill. |
| `UNVERIFIED` | Missing logs, crashes, or incomplete runs | Fix telemetry and re-run; never count as pass. |

## Honest Limits

- Reusing a chat tab between Arm A and Arm B invalidates the comparison due to conversation memory.
- Held-out verification tests must be executed **after** the agent finishes so the agent cannot read and game them.
- Small repeat counts (`R = 1` or `R = 3`) are noisy; use `R >= 5` in `search-first prove --live` for statistically clearer deltas.
