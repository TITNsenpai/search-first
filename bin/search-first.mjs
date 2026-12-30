#!/usr/bin/env node
/**
 * search-first v16.6.1 CLI — The Capability Librarian for AI Agents
 * Commands: up | search | read | doctor | sync | vault | undo | (--help --all for advanced)
 */

import fs from "fs";
import path from "path";
import os from "os";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import { scanCapabilities, scanWorkspaceOverlay, buildFastPathMap } from "../src/indexer.mjs";
import { matchCapabilities } from "../src/matcher.mjs";
import {
  getT2Session,
  recordT2PruneAndLoad,
  startT2Phase,
  overrideT2Session,
  resetT2Session
} from "../src/clarifier.mjs";
import { detectWorkspaceContext } from "../src/context.mjs";
import { loadLearnedRules, loadUsageMemory, learnFromMiss, recordSkillUsage, recordSkillPenalty } from "../src/memory.mjs";
import {
  AGENT_CAPABILITY_TIERS,
  buildCustomAdapterSpec,
  buildIntegrationDescriptor,
  detectAgents,
  installAll,
  uninstallAll,
  initProject
} from "../src/installer.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { auditAllSkills, auditGlobalRules } from "../src/auditor.mjs";
import {
  lintSkillContracts,
  verifySkillContract,
  parseSkillContract,
  arbitrateConflicts,
  draftSkillContract,
  convertProseRulesToSkillContracts
} from "../src/contracts.mjs";
import { evaluateJitEvent } from "../src/jit.mjs";
import {
  recordOutcomeEvent,
  readOutcomeEvents,
  aggregateSkillOutcomes,
  recordCorrectionEvalCase,
  loadFeedbackEvalCases
} from "../src/outcomes.mjs";
import { startMcpStdioServer, resolveDataPaths, createMcpHandler } from "../src/mcp_server.mjs";
import { resolveSkillFile, extractSkillCore, splitEnvSkillDirs } from "../src/recall.mjs";
import { formatRoutingCapsule, estimateTokens, SEARCH_FIRST_VERSION, SEARCH_FIRST_SHORT_VERSION } from "../src/capsule.mjs";
import { computeRoi, formatRoiMarkdown } from "../src/roi.mjs";
import {
  SUPPORTED_VAULT_AGENTS,
  analyzeCustomizationBudget,
  optimizeVault,
  rebalanceVault,
  restoreVault,
  autoHealActiveVault
} from "../src/vault.mjs";
import { detectSimilarSkillClusters, mergeSimilarClusters, restoreMergedClusters } from "../src/consolidator.mjs";
import { buildInsightsReport } from "../src/telemetry.mjs";
import { pinSkillVersion, verifyPinnedSkills, rollbackPinnedSkill, listPinnedSkills, unpinSkill } from "../src/pinning.mjs";
import { buildHandoffPacket, writeHandoffPacket } from "../src/handoff.mjs";
import { runProveBenchmark, parseProveCliArgs, formatProveReport } from "../src/prove.mjs";
import { getAcceleratorStatus, buildRustAccelerator, benchmarkAccelerators } from "../src/accel.mjs";
import {
  redactSecretsAndPII,
  writeAtomicSecure,
  trustWorkspace,
  untrustWorkspace,
  isWorkspaceTrusted,
  issueExactCallApproval,
  listExactCallApprovals,
  readAuditEvents,
  verifyAuditLogIntegrity,
  readVerificationEvents,
  observedSkillIds,
  recordCompletionEvidence,
  recordToolObservation,
  verifyCompletionEvidence,
  buildEvidenceReceipt,
  formatEvidenceReceiptMarkdown
} from "../src/security.mjs";

const rawCliArgs = process.argv.slice(2);
const cmd = rawCliArgs[0];
const args = [];
let explicitDataDir = process.env.SEARCH_FIRST_DATA_DIR || null;
for (let i = 1; i < rawCliArgs.length; i++) {
  if (["run", "sandbox"].includes(cmd) && rawCliArgs[i] === "--") {
    args.push(...rawCliArgs.slice(i));
    break;
  }
  if (rawCliArgs[i] === "--data-dir" && rawCliArgs[i + 1]) {
    explicitDataDir = path.resolve(rawCliArgs[i + 1]);
    i++;
    continue;
  }
  args.push(rawCliArgs[i]);
}

const ACTIVE_HOME = process.env.SEARCH_FIRST_HOME || os.homedir();
if (["read", "get", "search", "verify-contract", "verify-evidence", "run"].includes(cmd)) {
  const sessionIdx = args.indexOf("--session");
  const separator = args.indexOf("--");
  if (sessionIdx >= 0 && (separator < 0 || sessionIdx < separator) &&
      (!args[sessionIdx + 1]?.trim() || args[sessionIdx + 1].startsWith("--"))) {
    console.error("--session needs a session ID.");
    process.exit(1);
  }
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const REPO_HOOK_DIR = path.join(REPO_ROOT, "skills", "search-first", "hook");
const LIVE_HOOK_DIR = resolveDataPaths({ homeDir: ACTIVE_HOME, cwd: process.cwd(), dataDir: explicitDataDir });
const HOOK_DIR = explicitDataDir || (fs.existsSync(LIVE_HOOK_DIR) ? LIVE_HOOK_DIR : path.join(ACTIVE_HOME, ".search-first"));
const RULES_PATH = fs.existsSync(path.join(HOOK_DIR, "skill-rules.json"))
  ? path.join(HOOK_DIR, "skill-rules.json")
  : path.join(REPO_HOOK_DIR, "skill-rules.json");
const LEARNED_PATH = path.join(HOOK_DIR, "learned-rules.json");
const USAGE_PATH = path.join(HOOK_DIR, "usage-memory.json");
const INDEX_PATH = path.join(HOOK_DIR, "skill-index.json");
const TELEMETRY_PATH = path.join(HOOK_DIR, "telemetry.json");
const TRUST_PATH = path.join(HOOK_DIR, "trusted-workspaces.json");
const APPROVALS_PATH = path.join(HOOK_DIR, "approvals.json");
const AUDIT_PATH = path.join(HOOK_DIR, "audit-events.jsonl");
const T2_STATE_PATH = path.join(HOOK_DIR, "t2-state.json");
const OUTCOMES_PATH = path.join(HOOK_DIR, "outcomes.jsonl");
const FEEDBACK_EVAL_PATH = path.join(HOOK_DIR, "feedback-evals.json");
const BENCHMARK_PATH = path.join(REPO_ROOT, "evals", "benchmark.json");
const LEDGER_PATH = path.join(REPO_ROOT, "evals", "ledger.md");

function loadJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function runTokenProfile(index = null) {
  const cases = loadJsonSafe(BENCHMARK_PATH) || [];
  const rulesConfig = loadJsonSafe(RULES_PATH);
  const bm25Index = index || loadJsonSafe(INDEX_PATH);
  const homeDir = ACTIVE_HOME;

  let taskCount = 0;
  let simpleCount = 0;
  let firstTurnTokensSum = 0;
  let repeatTurnTokensSum = 0;
  let maxFirstTurnTokens = 0;
  const rows = [];

  for (const tc of cases) {
    const res = matchCapabilities(tc.prompt, { rulesConfig, bm25Index });
    if (res.simpleTurn) {
      simpleCount++;
      rows.push({ name: tc.name, firstTokens: 0, repeatTokens: 0, step2Tokens: 0, chars: 0 });
      continue;
    }
    taskCount++;
    const top = res.candidates[0];
    let coreDigest = "";
    const minRecallScore = (bm25Index?.docCount || 100) >= 50 ? 9.5 : 1.5;
    if (!res.clarification && top && top.kind === "skill" && top.score >= minRecallScore && top.source !== "semantic") {
      const sf = resolveSkillFile(top.id, { docPath: top.path, homeDir });
      coreDigest = extractSkillCore(sf, { maxChars: 180, compact: true });
    }
    const firstCapsule = formatRoutingCapsule(res, { version: SEARCH_FIRST_SHORT_VERSION, coreDigest, alreadyRecalledTop: false });
    const repeatCapsule = formatRoutingCapsule(res, { version: SEARCH_FIRST_SHORT_VERSION, coreDigest: "", alreadyRecalledTop: true });
    const firstTok = estimateTokens(firstCapsule);
    const repeatTok = estimateTokens(repeatCapsule);

    firstTurnTokensSum += firstTok;
    repeatTurnTokensSum += repeatTok;
    if (firstTok > maxFirstTurnTokens) maxFirstTurnTokens = firstTok;
    rows.push({
      name: tc.name,
      dominant: Boolean(res.dominant),
      firstTokens: firstTok,
      repeatTokens: repeatTok,
      step2Tokens: 0,
      chars: firstCapsule.length
    });
  }

  const avgFirst = Number((firstTurnTokensSum / Math.max(1, taskCount)).toFixed(1));
  const avgRepeat = Number((repeatTurnTokensSum / Math.max(1, taskCount)).toFixed(1));

  // 5-Turn Real Coding Session Simulation (5 prompts in same domain x 6 tool invocations per turn = 30 PreInvocations)
  const naive30Calls = 30 * 520; // 15,600 tokens (uncached verbose hook on every PreInvocation)
  const v9MultiTabThrash = 30 * 145; // 4,350 tokens (when 2 parallel chats evict 1-slot turn-cache.json)
  const v9SingleTab = 5 * 145; // 725 tokens
  const v10Session = Math.round(avgFirst + 4 * avgRepeat); // 1 first-recall + 4 session-memory pointers + 25 zero-token tool steps

  return {
    benchmarkCases: cases.length,
    taskCases: taskCount,
    simpleCases: simpleCount,
    avgFirstTurnTokens: avgFirst,
    maxFirstTurnTokens,
    avgSessionRepeatTokens: avgRepeat,
    multiStepToolLoopTokens: 0,
    greetingTurnTokens: 0,
    fiveTurn30StepSession: {
      naiveHookTokens: naive30Calls,
      v9ParallelTabsTokens: v9MultiTabThrash,
      v9SingleTabTokens: v9SingleTab,
      v10Tokens: v10Session,
      savedVsNaivePct: Number((((naive30Calls - v10Session) / naive30Calls) * 100).toFixed(2)),
      savedVsV9SingleTabPct: Number((((v9SingleTab - v10Session) / v9SingleTab) * 100).toFixed(1)),
      savedVsV9ParallelTabsPct: Number((((v9MultiTabThrash - v10Session) / v9MultiTabThrash) * 100).toFixed(1))
    },
    rows
  };
}

const [, , _unusedCmd] = process.argv;
void _unusedCmd;

function formatExplainLines(res, { indent = "" } = {}) {
  const bd = res.breakdown || {};
  const suppressed = bd.suppressedTerms || res.suppressedTerms || [];
  const lines = [
    `${indent}intentMode=${bd.intentMode || res.intentMode || "unknown"} (techAnchor=${Boolean(bd.hasConcreteTechAnchor)}, imperative=${Boolean(bd.hasImperativeTask)}, disableFuzzy=${Boolean(bd.disableFuzzyTypo)})`,
    `${indent}suppressedTerms=[${suppressed.join(", ")}]`
  ];
  if (bd.explanation || res.explanation) {
    lines.push(`${indent}explanation=${bd.explanation || res.explanation}`);
  }
  if (Array.isArray(bd.prunedByContract) && bd.prunedByContract.length > 0) {
    lines.push(
      `${indent}prunedByContract=[${bd.prunedByContract.map((p) => `${p.id}:${p.excludedBy}`).join(", ")}]`
    );
  }
  const cands = bd.candidates || [];
  if (cands.length === 0) {
    lines.push(`${indent}candidates=[]`);
  } else {
    for (const c of cands) {
      const cMeta = c.contractFitScore !== undefined ? ` contractFit=${c.contractFitScore}` : "";
      const oMeta = c.outcomeDelta !== undefined && c.outcomeDelta !== 0 ? ` outcomeDelta=${c.outcomeDelta}` : "";
      lines.push(
        `${indent}- ${c.id} (${c.kind}, source=${c.source}, score=${c.score})${cMeta}${oMeta} | distinctSourceHits=${c.distinctSourceHits ?? "-"} distinctDomainHits=${c.distinctDomainHits ?? "-"} | ruleScore=${c.ruleScore ?? "-"} bm25Score=${c.bm25Score ?? "-"} semanticScore=${c.semanticScore ?? "-"} habitBoost=${c.habitBoost ?? "-"} contextBoost=${c.contextBoost ?? "-"} | matched=[${(c.matched || []).join(", ")}]`
      );
    }
  }
  return lines;
}

function resolveDefaultVaultAgent() {
  const detected = detectAgents().map((a) => a.id);
  for (const ag of ["antigravity", "claude-code", "cursor", "muse", "codex", "goose"]) {
    if (detected.includes(ag)) return ag;
  }
  return "antigravity";
}

const MAIN_HELP = `search-first v${SEARCH_FIRST_VERSION} — The Capability Librarian for Skills, Plugins, MCPs & Tools (0 dependencies)

Core Librarian Workflow:
  search-first up [--here]               Index your Skills, Plugins, MCPs & Tools and connect your agent(s)
  search-first search "<keywords>" --lean
                                         Ask the Librarian for the best matching skills, plugins, MCPs & tools
                                         (--role "<q>" repeatable for multi-part tasks)
  search-first read <id|path>...         Open approved skill instructions (--section auto keeps all rules with minimal tokens)

Library Health & Token Budget:
  search-first doctor                    Check agent bindings, hook health & customization token budget
  search-first sync [--diagnose]         Rebuild index (--diagnose shows every scanned folder & any blocked symlinks)
  search-first vault optimize [--yes]    Fix "20,000 Customization Token Budget Exceeded" (0 excluded; preview by default)
  search-first undo [--yes]              Reverse all search-first changes cleanly (preview by default)

Subcommand & Advanced Help:
  search-first <command> --help          Focused usage for any command
  search-first --help --all              Show all advanced commands (contracts, verification, workflows, receipts, prove, SDKs)`;

const FULL_ADVANCED_HELP = `search-first v${SEARCH_FIRST_VERSION} — Full Command Reference (Librarian + Execution Assurance)

Quickest Start (Works in ANY Environment — IDE, Custom Agent, Container, or SDK):
  search-first up [--here] [--workspace-only] [--agent <id>] [--dry-run]
                                         Auto-detects known hosts OR configures Universal ~/.agents/skills + ~/AGENTS.md
                                         Custom agent? Pass --name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]
  search-first integrate [--format json|prompt|mcp]
                                         Print ready-to-wire system prompt (<=200 tok), universal MCP JSON, & SDK endpoints
  search-first contract from-rules <RULES.md> [--out-dir .agents/skills --yes] [--max-checks N] [--suggest-checks] [--no-skill-read|--require-skill-read]
                                         Convert prose production rules (EN/AR) + structured checks into SKILL.md contracts (preview by default)
  search-first search "<keywords>"       CLI capability scout (--session <id>, --role "<q>" repeatable, --mode auto|scout|direct, --kind all|skill|plugin|mcp, --skill-kind planning|execution, --profile <name>, --limit N)
  search-first read <id|path>...         --section auto|capsule|core|verification|full --budget N --session ID --json --known-key KEY
  search-first search "..." --lean       Minimal shortlist with confidence and possible gaps
  search-first workflow plan "goal" [--role query] [--skill id] --session ID
  search-first workflow check id... | next | verify --require-command "..." | fail | choose id | status
  search-first project show | prefer ID | avoid ID | forget ID
  search-first usage record --session ID --skill ID --model ID --input N --output N [--cost USD]
  search-first quality | costs | dashboard --out report.html
  search-first eval --offline
  search-first sandbox [--input file] -- program args...
  search-first verify-contract <id> --sandbox [--input file]
  search-first contract lint [--dir <path>] [--strict] [--json]
                                         Validate skill contracts, verify items & anti-trigger coverage
  search-first contract draft <skill|path> [--json]
                                         Preview-only deterministic contract draft (never writes without human approval)
  search-first verify-contract <skill> [--session <id>] [--cwd <dir>] [--attest <id>=<evidence>] [--run-commands] [--json]
                                         Run engine checks & collect attested evidence (pass/fail/unverifiable)
  search-first jit [--error "..."] [--file "..."] [--phase "..."] [--command "..."] [--cwd <dir>] [--scope <id>] [--json]
                                         Evaluate rate-limited event-driven JIT capsule injection
  search-first t2 <status|prune|phase|load-none|override|reset> [--session <id>] [--phase <name>] [--dropped a,b] [--loaded x,y] [--reason "..."]
                                         Inspect or manage Tier 2 gated state machine (override/reset blocked inside agent Bash)
  search-first outcomes [--skill <id>] [--json] | record --skill <id> --result success|failure|correction [--compliance pass|fail|unverifiable] [--correct-skill <id>] [--prompt "..."]
                                         Local outcome ledger statistics & correction-to-eval recording
  search-first pin <skill|path> | --list | --verify | --unpin <skill> [--json]
                                         SHA-256 pin skill files to detect silent mutation
  search-first rollback <skill> [--yes|--dry-run] [--json]
                                         Byte-for-byte rollback to pinned snapshot (preview unless --yes)
  search-first handoff [--prompt "..."] [--skills id1,id2] [--pruned id:reason] [--out <file>] [--cwd <dir>] [--json]
                                         Export cross-agent handoff packet (signals, picks, pruned, budget, pending verify)
  search-first approve --tool <name> --command "<exact cmd>" [--ttl N] | --list
                                         Single-use SHA-256 exact-call approval for PreToolUse gate
  search-first audit-log [--verify] [--limit N] [--event <type>]
                                         Inspect or HMAC-verify redacted append-only audit-events.jsonl trail
  search-first run [--session <id>] [--cwd <dir>] -- <command...>
                                         Universal command runner: records redacted exitCode & output for Evidence Receipt on any agent
  search-first verify-evidence [--require <ref>...] [--require-skill <id>...] [--require-command "<cmd>"...] [--require-red-green "<cmd>"...] [--record <type>:<ref>:<ok>] [--receipt] [--git-files] [--session <id>] [--markdown]
                                         Evidence-gated completion check against recorded observations
  search-first prove [skill|spec.json] [--dry-run|--live] [--repeats N] [--agent claude|codex|gemini] [--record-outcomes] [--json]
                                         Single-skill with/without A/B harness (safe dry-run by default; held-out tests injected post-run)
  search-first vault optimize [--yes]    (preview by default) Eliminate "20,000 Customization Token Budget Exceeded" (0 excluded skills!)
  search-first merge --dry-run           Preview overlapping skill clusters to merge into unified Super-Skills!

Commands:
  search-first undo [--yes]               Reverse EVERYTHING (merge + vault + hooks); preview unless --yes
  search-first roi [--price N] [--turns N] [--json]   Token + dollar savings report you can show a client
  search-first merge [--yes|--dry-run] [--cluster <id>] [--min-size N] | restore [--cluster <id>]
                                         Losslessly merge similar skills into unified Super-Skills (100% reversible!)
  search-first dedup [--min-size N]      Detect overlapping/duplicate skill clusters & catalog token waste
  search-first insights                  Closed-loop telemetry: fast-path hit rate, verified reads, stubs & merge ROI
  search-first vault [status|optimize|rebalance|restore] [--keep N] [--agent <id>] [--dry-run]
                                         Adaptive LRU L1/L2 Skill Vault across Antigravity, Claude Code & Cursor
  search-first trust [--revoke]          Approve (or revoke) SHA-256 hash trust for workspace .agents/skills/
  search-first tokens                    Run empirical token-savings profiler across all benchmark scenarios
  search-first status                    Instant dashboard: agents, index KB, capabilities & token footprint
  search-first sync                      Build macro-compressed Inverted Index (Skills + Plugins + MCPs)
  search-first audit [--fix] [--strict]  Diagnose (& auto-repair!) broken SKILL.md YAML + strict bundle/reference/CLI-drift validator
  search-first mcp                       Run zero-dependency stdio MCP Server
  search-first init [--dry-run]          Initialize search-first inside the current Git repo for teams
  search-first install [--agent <id>] [--dry-run]   Install selected adapters without indexing
  search-first uninstall [--dry-run]     Remove search-first cleanly
  search-first test "<prompt>" [--explain] Dry-run 4-lane matcher + Phase 1/2 scoping & score breakdown
  search-first eval [--holdout] [--explain] [--activation [--dry-run]]  Run benchmark or 3-setup activation bench
  search-first doctor [--agent <id>]     Check installation, live hook probes & index health
  search-first accel [status|build|bench] [--json]   Inspect, build or benchmark optional zero-crate Rust native accelerator
  search-first miss "<prompt>" --expected <skill>   Log miss AND auto-learn rule immediately
  search-first reject <skill>            Penalize a noisy skill in habit memory
  search-first memory                    Show learned rules & habit-boosted/penalized skills`;

const SUBCOMMAND_HELP = {
  up: `Usage: search-first up [options]
Auto-detect known hosts OR bind Universal ~/.agents/skills + ~/AGENTS.md, audit read-only, build BM25 index, and run doctor.

Options:
  --here, --workspace       Also install workspace adapter into ./.agents/skills and ./AGENTS.md
  --workspace-only          Install ONLY into the current project workspace (no writes to $HOME)
  --agent <id>              Target a specific detected agent ID (repeatable)
  --name <id>               Custom adapter ID (use with --skills-dir / --rules-file)
  --skills-dir <dir>        Custom agent skills directory
  --rules-file <file>       Custom agent standing-rules file
  --mcp-config <json>       Custom agent MCP config JSON file
  --dry-run, --preview      Show plan without writing any files
  --no-fallback             Do not fall back to generic Tier C adapter when no known host is detected`,
  install: `Usage: search-first install [--agent <id>] [--here] [--workspace-only] [--name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>]] [--dry-run|--preview] [--no-fallback]
Install search-first adapters without rebuilding the index.`,
  doctor: `Usage: search-first doctor [--agent <id>] [--here] [--workspace-only] [--name <id> --skills-dir <dir> --rules-file <file>]
Run health diagnostics: detected agents, live hook probes, BM25 index, global-rule dedup, customization budget (WARN when over budget), tier enforcement, version drift, contract coverage, and outcome ledger.`,
  contract: `Usage:
  search-first contract lint [--dir <path>] [--strict] [--json]
  search-first contract draft <skill|path> [--json]
  search-first contract from-rules <RULES.md> [--out-dir <dir> --yes] [--single] [--prefix <slug>] [--max-checks N] [--suggest-checks] [--no-skill-read|--require-skill-read] [--dry-run] [--json]

Notes:
  - from-rules is preview-only unless --yes is passed (without --dry-run).
  - By default, skill-loaded (skill_read) is emitted with required: false so standalone/CI verify-contract --run-commands exits 0 when real checks pass.
  - Use --no-skill-read to omit skill_read entirely, or --require-skill-read for strict in-session gating.`,
  "verify-contract": `Usage: search-first verify-contract <skill|path> [--session <id>] [--cwd <dir>] [--var key=value] [--target <path>] [--attest <checkId>=<evidence>] [--run-commands] [--sandbox [--input <file>]] [--json]
Verify a skill's machine-checkable contract against the workspace/evidence.
Pass --var key=value (repeatable) or --target <path> for {{var}} contract templates.
Exit codes: 0 = pass, 1 = fail, 2 = unverifiable (e.g. skipped commands without --run-commands, missing --var, or missing attestation).`,
  sync: `Usage: search-first sync [--diagnose] [--json]
Build macro-compressed Inverted Index across Skills, Plugins & MCPs.
Pass --diagnose to inspect indexed, duplicate, unreadable, and blocked-symlink roots.`,
  "verify-evidence": `Usage: search-first verify-evidence [--require <ref>...] [--require-skill <id>...] [--require-command "<cmd>"...] [--require-red-green "<cmd>"...] [--skills <a,b>] [--cwd <dir>] [--session <id>] [--since-ms <ts>] [--attest <id>=<ev>] [--override-reason "..."] [--record <type>:<ref>:<ok>] [--run-commands] [--receipt] [--markdown] [--git-files]
Verify task completion against recorded tool/command observations and loaded skill contracts.`,
  search: `Usage: search-first search "<keywords>" [--role "<q>"] [--lean] [--mode auto|scout|direct] [--kind all|skill|plugin|mcp] [--skill-kind planning|execution] [--profile <name>] [--limit N] [--session <id>]
Search indexed skills, plugins, and MCP servers.`,
  read: `Usage: search-first read <id|path>... [--section auto|capsule|core|verification|full] [--query "<q>"] [--budget N] [--offset N] [--known-key KEY] [--session <id>] [--json]
Load only the needed section of a skill with token-budget accounting.`,
  integrate: `Usage: search-first integrate [--format json|prompt|mcp] [--name <server-name>] [--json]
Print ready-to-wire system prompt (<=200 tokens), universal MCP stdio JSON, and SDK integration endpoints.`,
  run: `Usage: search-first run [--session <id>] [--cwd <dir>] -- <command...>
Run a command and record its redacted exit code & output snippet for Evidence Receipts on any agent.`,
  workflow: `Usage: search-first workflow <plan|check|next|verify|fail|choose|status> [options]
Manage multi-step dependent skill execution workflows.`,
  vault: `Usage: search-first vault [status|optimize|rebalance|restore] [--keep N] [--agent <id>] [--yes] [--dry-run]
Adaptive L1/L2 Skill Vault to eliminate 20,000-token customization budget overflow (preview unless --yes).`,
  merge: `Usage: search-first merge [--dry-run|--yes] [--cluster <id>] [--min-size N] | restore [--cluster <id>]
Detect and losslessly merge overlapping skills into unified Super-Skills (100% reversible).`,
  audit: `Usage: search-first audit [--fix] [--strict]
Diagnose (and optionally repair with --fix) SKILL.md frontmatters, global-rule duplicates, content security patterns, and CLI-drift findings.`,
  eval: `Usage: search-first eval [--offline] [--json] [--holdout] [--file <eval.json>] [--no-feedback] [--explain] [--activation [--dry-run]]
Run offline safety/contract evals, retrieval benchmarks, or 3-setup activation bench.`,
  prove: `Usage: search-first prove [skill|spec.json] [--dry-run|--live] [--repeats N] [--agent claude|codex|gemini] [--record-outcomes] [--json]
Single-skill with/without A/B benchmark harness (safe dry-run by default).`,
  undo: `Usage: search-first undo [--yes] [--dry-run] [--here] [--workspace-only]
Reverse merge + vault + hook/rule installations (preview unless --yes).`,
  uninstall: `Usage: search-first uninstall [--dry-run] [--exact] [--here] [--workspace-only]
Remove search-first adapters cleanly.`
};

const dashPosForHelp = args.indexOf("--");
const preDashArgsForHelp = (cmd === "run" || cmd === "sandbox") && dashPosForHelp >= 0 ? args.slice(0, dashPosForHelp) : args;
if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(args.includes("--all") ? FULL_ADVANCED_HELP : MAIN_HELP);
  process.exit(0);
}
if (cmd === "help") {
  const topic = args[0];
  if (topic === "all" || args.includes("--all")) {
    console.log(FULL_ADVANCED_HELP);
  } else {
    console.log((topic && SUBCOMMAND_HELP[topic]) || MAIN_HELP);
  }
  process.exit(0);
}
if (preDashArgsForHelp.includes("--help") || preDashArgsForHelp.includes("-h")) {
  console.log(SUBCOMMAND_HELP[cmd] || MAIN_HELP);
  process.exit(0);
}

function runSyncAndPropagate({
  homeDir = ACTIVE_HOME,
  cwd = process.cwd(),
  fallbackUnknownToTierC = false,
  onlyAgents = null,
  includeInstalled = true,
  includeWorkspace = false,
  workspaceOnly = false,
  customAdapters = [],
  includeDiagnostics = false,
  quiet = false
} = {}) {
  const targetHookDirs = [];
  if (explicitDataDir || (!onlyAgents && cmd === "sync")) {
    targetHookDirs.push(HOOK_DIR);
  }
  const seenSkillDirs = new Set();
  const targetAgentList = [];
  for (const agent of detectAgents(homeDir, {
    fallbackUnknownToTierC,
    onlyAgents,
    includeInstalled,
    cwd,
    includeWorkspace,
    workspaceOnly,
    customAdapters
  })) {
    const installedSkillDir = path.join(agent.skillsDir, "search-first");
    if (!seenSkillDirs.has(installedSkillDir) && fs.existsSync(installedSkillDir)) {
      seenSkillDirs.add(installedSkillDir);
      const hDir = path.join(installedSkillDir, "hook");
      targetHookDirs.push(hDir);
      targetAgentList.push({ id: agent.id, hookDir: hDir, isWorkspace: Boolean(agent.isWorkspace) });
    }
  }
  const writeCachePaths = [...new Set(targetHookDirs)].map((d) => path.join(d, "skill-scan-cache.json"));
  const readCachePath = writeCachePaths.find((p) => fs.existsSync(p)) || null;
  const extraDirs = customAdapters.map((c) => c.skillsDir).filter(Boolean);
  let index = scanCapabilities({
    homeDir,
    cwd,
    extraDirs,
    includeWorkspace: false,
    includeDiagnostics,
    cachePath: readCachePath,
    writeCachePaths
  });
  // In --workspace-only containers with an empty $HOME, index search-first's own skill bundle
  // without indexing untrusted workspace .agents/skills/* (which require `search-first trust`).
  if (index.docCount === 0 && fs.existsSync(path.join(REPO_ROOT, "skills", "search-first", "SKILL.md"))) {
    index = scanCapabilities({
      homeDir,
      cwd,
      extraDirs: [...extraDirs, path.join(REPO_ROOT, "skills")],
      includeWorkspace: false,
      includeDiagnostics,
      cachePath: readCachePath,
      writeCachePaths
    });
  }
  const fastPaths = buildFastPathMap(index, { homeDir });
  const { cacheStats: _omitCacheStats, diagnostics: rawDiagnostics, ...persistedIndex } = index;
  void _omitCacheStats;
  const payload = JSON.stringify(persistedIndex);
  const fastPayload = JSON.stringify(fastPaths);
  if (explicitDataDir || (!onlyAgents && cmd === "sync")) {
    writeAtomicSecure(path.join(HOOK_DIR, "skill-index.json"), payload);
    writeAtomicSecure(path.join(HOOK_DIR, "skill-paths.json"), fastPayload);
  }
  const kb = (Buffer.byteLength(payload, "utf8") / 1024).toFixed(1);
  const fastKb = (Buffer.byteLength(fastPayload, "utf8") / 1024).toFixed(1);
  if (!quiet) {
    console.log(
      `Synced ${index.docCount} deduplicated capabilities (${JSON.stringify(index.countsByKind)}) into ${kb} KB + ${fastKb} KB fast-path map (avgDocLen=${index.avgDocLen})`
    );
  }
  for (const t of targetAgentList) {
    writeAtomicSecure(path.join(t.hookDir, "skill-index.json"), payload);
    writeAtomicSecure(path.join(t.hookDir, "skill-paths.json"), fastPayload);
    if (!quiet) {
      console.log(`  -> [${t.id}] updated skill-index.json (${kb} KB) + skill-paths.json (${fastKb} KB)`);
    }
  }
  return { index: persistedIndex, diagnostics: rawDiagnostics, kb, fastKb };
}

function parseInstallOptions() {
  const valid = ["A", "B", "C"].flatMap((tier) => AGENT_CAPABILITY_TIERS[tier].agents);
  const selected = new Set();
  let includeWorkspace = false;
  let workspaceOnly = false;
  let noFallback = false;
  let customName = "";
  let customSkillsDir = process.env.SEARCH_FIRST_SKILLS_DIR || "";
  let customRulesFile = process.env.SEARCH_FIRST_RULES_FILE || "";
  let customMcpConfig = process.env.SEARCH_FIRST_MCP_CONFIG || "";
  let hasExplicitCustom = Boolean(customRulesFile || customMcpConfig);

  const takeValue = (idx, flagLabel, inlinePrefix) => {
    const tok = args[idx];
    const isInline = inlinePrefix && tok.startsWith(inlinePrefix);
    const val = isInline ? tok.slice(inlinePrefix.length).trim() : (args[idx + 1] || "").trim();
    if (!val || (!isInline && val.startsWith("--"))) {
      console.error(`Error: ${flagLabel} requires a value.`);
      process.exit(1);
    }
    return { val, next: isInline ? idx : idx + 1 };
  };

  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (["--yes", "--dry-run", "--preview", "--fallback-tier-c"].includes(flag)) continue;
    if (flag === "--no-fallback") { noFallback = true; continue; }
    if (flag === "--here" || flag === "--workspace") { includeWorkspace = true; continue; }
    if (flag === "--workspace-only") { includeWorkspace = true; workspaceOnly = true; continue; }
    if (flag === "--name" || flag.startsWith("--name=")) {
      const r = takeValue(i, "--name", "--name="); customName = r.val; i = r.next; hasExplicitCustom = true; continue;
    }
    if (flag === "--skills-dir" || flag.startsWith("--skills-dir=")) {
      const r = takeValue(i, "--skills-dir", "--skills-dir="); customSkillsDir = r.val; i = r.next; hasExplicitCustom = true; continue;
    }
    if (flag === "--rules-file" || flag.startsWith("--rules-file=")) {
      const r = takeValue(i, "--rules-file", "--rules-file="); customRulesFile = r.val; i = r.next; hasExplicitCustom = true; continue;
    }
    if (flag === "--mcp-config" || flag.startsWith("--mcp-config=")) {
      const r = takeValue(i, "--mcp-config", "--mcp-config="); customMcpConfig = r.val; i = r.next; hasExplicitCustom = true; continue;
    }
    const id = flag === "--agent" ? (args[++i] || "") : flag.startsWith("--agent=") ? flag.slice(8) : null;
    if (!id || id.startsWith("--") || !valid.includes(id)) {
      console.error(
        `Invalid target or option "${id || flag}". Use --agent <id>, --here [--workspace-only], or --name <id> --skills-dir <dir> --rules-file <file> [--mcp-config <json>].`
      );
      process.exit(1);
    }
    selected.add(id);
  }
  const customSkillParts = splitEnvSkillDirs(customSkillsDir);
  const customAdapters = hasExplicitCustom
    ? [
        buildCustomAdapterSpec({
          name: customName || "custom-agent",
          skillsDir: customSkillParts[0] || null,
          rulesFile: customRulesFile || null,
          mcpJson: customMcpConfig || null,
          homeDir: ACTIVE_HOME,
          cwd: process.cwd()
        })
      ]
    : [];
  return {
    onlyAgents: selected.size ? [...selected] : null,
    includeWorkspace,
    workspaceOnly,
    noFallback,
    customAdapters
  };
}

const installOpts = ["up", "install", "doctor"].includes(cmd)
  ? parseInstallOptions()
  : { onlyAgents: null, includeWorkspace: false, workspaceOnly: false, noFallback: false, customAdapters: [] };
const onlyAgents = installOpts.onlyAgents;

if (["project", "usage", "costs", "quality", "dashboard", "sandbox", "workflow"].includes(cmd) || (cmd === "eval" && args.includes("--offline"))) {
  try {
    const { runExtension } = await import("../src/commands.mjs");
    process.exitCode = runExtension(cmd, args, { dir: HOOK_DIR, homeDir: ACTIVE_HOME, cwd: process.cwd(), repo: REPO_ROOT });
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
} else if (cmd === "up") {
  const dryRun = args.includes("--dry-run") || args.includes("--preview");
  const useFallback = !installOpts.noFallback;
  console.log("1/4 Previewing installation plan (read-only; user skills are never moved or edited)...");
  const preview = installAll({
    repoRoot: REPO_ROOT,
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    dryRun: true,
    onlyAgents,
    fallbackUnknownToTierC: useFallback,
    includeWorkspace: installOpts.includeWorkspace,
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters
  });
  const tierLabels = (preview.agentDetails || []).map((a) => `${a.id} (Tier ${a.tier})`).join(", ") || "none";
  console.log(`    Detected targets: ${tierLabels}`);
  for (const a of preview.actions) console.log(`    PLAN | ${a}`);
  console.log("    User skills moved/edited: 0 (read-only audit; vault/merge are separate opt-in commands)");
  if (dryRun) {
    console.log("\n[DRY RUN] Nothing was written. Repeat this command without --dry-run or --preview to apply.");
    process.exit(0);
  }

  console.log("2/4 Auditing SKILL.md frontmatters & global rules (read-only — never mutates user skills)...");
  const audit = auditAllSkills({ homeDir: ACTIVE_HOME, cwd: process.cwd(), fix: false });
  const ruleAudit = auditGlobalRules({ homeDir: ACTIVE_HOME, fix: false });
  console.log(
    `    Scanned ${audit.totalScanned} skills (broken=${audit.remainingBrokenCount}) | global-rule leaks=${ruleAudit.issueCount} (~${ruleAudit.savedTokensPerTurn} tok/turn)`
  );
  if (audit.remainingBrokenCount > 0) {
    console.log("    NOTE: Run `search-first audit --fix` manually if you want to repair SKILL.md frontmatters.");
  }

  console.log(`3/4 Installing search-first v${SEARCH_FIRST_SHORT_VERSION} adapter(s) & building index...`);
  const inst = installAll({
    repoRoot: REPO_ROOT,
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    onlyAgents,
    fallbackUnknownToTierC: useFallback,
    includeWorkspace: installOpts.includeWorkspace,
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters
  });
  console.log(`    Agents configured: ${inst.agents.join(", ") || "none"}`);
  const { index, kb } = runSyncAndPropagate({
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    fallbackUnknownToTierC: useFallback,
    onlyAgents,
    includeInstalled: true,
    includeWorkspace: installOpts.includeWorkspace || inst.agents.includes("workspace"),
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters
  });

  console.log("4/4 Running health diagnostics & token profiler...");
  const docDataDir = resolveDataPaths({ homeDir: ACTIVE_HOME, cwd: process.cwd(), dataDir: explicitDataDir });
  const doc = runDoctor({
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    dataDir: onlyAgents || installOpts.customAdapters.length > 0 ? explicitDataDir : docDataDir,
    onlyAgents,
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters
  });
  for (const c of doc.checks) {
    const badge = !c.ok || c.level === "warn" || c.advisory ? "WARN" : "OK  ";
    console.log(`    ${badge} | ${c.name.padEnd(24)} | ${c.detail}`);
  }
  const tp = runTokenProfile(index);
  console.log(
    `\n${doc.healthy ? "Ready!" : "Check warnings above."} ${index.docCount} capabilities in ${kb} KB | First turn avg: ~${tp.avgFirstTurnTokens} tok | Repeat session turn: ~${tp.avgSessionRepeatTokens} tok | Steps 2..N & greetings: 0 tok (${tp.fiveTurn30StepSession.savedVsNaivePct}% saved).`
  );
  process.exit(doc.healthy ? 0 : 1);
} else if (cmd === "tokens") {
  const tp = runTokenProfile();
  for (const r of tp.rows) {
    console.log(
      `${r.name.padEnd(24)} | Turn 1: ${String(r.firstTokens).padStart(3)} tok (${String(r.chars).padStart(3)} chars) | Repeat turn: ${String(r.repeatTokens).padStart(2)} tok | Steps 2..N: 0 tok`
    );
  }
  console.log("\nSummary:", JSON.stringify({ ...tp, rows: undefined }, null, 2));
} else if (cmd === "status") {
  const agents = detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() }).map((a) => a.id);
  const idxExists = fs.existsSync(INDEX_PATH);
  const idx = idxExists ? loadJsonSafe(INDEX_PATH) : null;
  const kb = idxExists ? (fs.statSync(INDEX_PATH).size / 1024).toFixed(1) : "0";
  const learned = loadLearnedRules(LEARNED_PATH);
  const usage = loadUsageMemory(USAGE_PATH);
  const tp = idxExists ? runTokenProfile() : null;
  console.log(
    JSON.stringify(
      {
        version: SEARCH_FIRST_VERSION,
        detectedAgents: agents,
        indexSizeKB: Number(kb),
        capabilities: idx?.countsByKind || null,
        totalCapabilities: idx?.docCount || 0,
        learnedRulesCount: learned.rules?.length || 0,
        trackedHabitsCount: Object.keys(usage.skills || {}).length,
        measuredTokens: tp
          ? {
              avgFirstTurnTokens: tp.avgFirstTurnTokens,
              avgSessionRepeatTokens: tp.avgSessionRepeatTokens,
              steps2ToNTokens: 0,
              greetingTokens: 0,
              fiveTurnSessionSavedPct: tp.fiveTurn30StepSession.savedVsNaivePct
            }
          : null
      },
      null,
      2
    )
  );
} else if (cmd === "sync") {
  if (args.includes("--diagnose")) {
    const jsonFlag = args.includes("--json");
    const { index: diagIdx, diagnostics } = runSyncAndPropagate({
      includeDiagnostics: true,
      quiet: jsonFlag
    });
    const diag = diagnostics || { roots: [], blockedTargetDirs: [], totals: {} };
    if (jsonFlag) {
      console.log(JSON.stringify({ docCount: diagIdx.docCount, countsByKind: diagIdx.countsByKind, diagnostics: diag }, null, 2));
    } else {
      console.log(`\nIndex diagnostics | unique=${diagIdx.docCount} | scanned=${diag.totals.indexed} | duplicates=${diag.totals.duplicates} | blockedSymlinks=${diag.totals.blockedSymlinks} | unreadable=${diag.totals.unreadable}`);
      for (const r of diag.roots) {
        console.log(`  ${r.scope.padEnd(7)} | idx=${String(r.indexed).padStart(4)} dup=${String(r.duplicates).padStart(4)} blk=${String(r.blockedSymlinks).padStart(3)} err=${String(r.unreadable).padStart(2)} | ${r.dir}`);
      }
      if (diag.blockedTargetDirs.length > 0) {
        console.log("\nBlocked external symlink target dir(s):");
        for (const bt of diag.blockedTargetDirs) {
          console.log(`  (${bt.count}) ${bt.dir}`);
          if (!bt.dir.startsWith("(")) {
            console.log(`      -> Trust & index it: search-first up --skills-dir "${bt.dir}" (or set SEARCH_FIRST_SKILLS_DIR)`);
          }
        }
      }
      console.log("\nTip: if skills live in a custom folder outside standard roots, pass: search-first up --skills-dir <dir> or set SEARCH_FIRST_SKILLS_DIR.");
    }
  } else {
    runSyncAndPropagate();
  }
} else if (cmd === "test") {
  const explain = args.includes("--explain");
  const jsonFlag = args.includes("--json");
  const prompt = args.filter((a) => a !== "--explain" && a !== "--json").join(" ").trim();
  if (!prompt) {
    console.error("Error: provide a prompt, e.g. search-first test \"design a logo\"");
    process.exit(1);
  }
  const bm25Index = loadJsonSafe(INDEX_PATH);
  const globalIds = new Set((bm25Index?.docs || []).map((d) => d.id));
  const res = matchCapabilities(prompt, {
    rulesConfig: loadJsonSafe(RULES_PATH),
    learnedRules: loadLearnedRules(LEARNED_PATH),
    bm25Index,
    workspaceOverlay: scanWorkspaceOverlay(process.cwd(), { globalIds }),
    workspaceContext: detectWorkspaceContext(process.cwd()),
    usageMemory: loadUsageMemory(USAGE_PATH)
  });
  if (explain) {
    if (jsonFlag) {
      console.log(JSON.stringify(res.breakdown || res, null, 2));
    } else {
      console.log(`phase=${res.phase} | level=${res.level} | dominant=${Boolean(res.dominant)} | latencyMs=${res.latencyMs}`);
      for (const line of formatExplainLines(res)) console.log(line);
      if (res.matchedPlugins?.length) {
        console.log(`matchedPlugins=[${res.matchedPlugins.map((p) => `${p.id}:${p.score}`).join(", ")}]`);
      }
      if (res.matchedMcps?.length) {
        console.log(`matchedMcps=[${res.matchedMcps.map((m) => `${m.id}:${m.score}`).join(", ")}]`);
      }
      if (res.guardrails?.length) {
        console.log(`guardrails=[${res.guardrails.map((g) => `${g.id}:${g.level}`).join(", ")}]`);
      }
    }
  } else {
    console.log(JSON.stringify(res, null, 2));
  }
} else if (cmd === "eval") {
  if (args.includes("--activation")) {
    const benchMod = await import(pathToFileURL(path.join(REPO_ROOT, "evals", "run-activation-bench.mjs")).href);
    await benchMod.runActivationBenchCli(args.filter((a) => a !== "--activation"), { repoRoot: REPO_ROOT });
    process.exit(0);
  }
  const explain = args.includes("--explain");
  const holdout = args.includes("--holdout");
  const noFeedback = args.includes("--no-feedback");
  const fileIdx = args.indexOf("--file");
  const evalFile =
    fileIdx >= 0
      ? path.resolve(args[fileIdx + 1])
      : holdout
        ? path.join(REPO_ROOT, "evals", "holdout.json")
        : BENCHMARK_PATH;
  const baseCases = loadJsonSafe(evalFile) || [];
  const feedbackCases = noFeedback ? [] : loadFeedbackEvalCases(FEEDBACK_EVAL_PATH);
  const rulesConfig = loadJsonSafe(RULES_PATH);
  const bm25Index = loadJsonSafe(INDEX_PATH);
  const outcomeEvents = readOutcomeEvents(OUTCOMES_PATH, { cwd: process.cwd() });
  const latencies = [];

  const runSuiteCases = (suiteCases) => {
    let p = 0, t1 = 0, t1Tot = 0, fpViol = 0;
    for (const tc of suiteCases) {
      const res = matchCapabilities(tc.prompt, { rulesConfig, bm25Index, outcomeEvents });
      latencies.push(res.latencyMs);
      const ids = res.candidates.map((c) => c.id);
      const guardIds = res.guardrails.map((g) => g.id);
      const pbIds = (res.playbooks || []).map((pb) => pb.id);
      let ok = true;

      if (tc.expectSimple) {
        ok = res.simpleTurn === true && ids.length === 0;
      } else {
        if (tc.expectAny && !tc.expectAny.some((e) => ids.includes(e))) ok = false;
        if (tc.expectAny) { t1Tot++; if (ids.length && tc.expectAny.includes(ids[0])) t1++; }
        if (tc.expectNone && tc.expectNone.some((e) => ids.includes(e))) { ok = false; fpViol++; }
        if (tc.forbidTop1 && ids.length > 0 && tc.forbidTop1.includes(ids[0])) { ok = false; fpViol++; }
        if (tc.wrongPick && tc.correctPick && ids.includes(tc.wrongPick)) {
          const cIdx = ids.indexOf(tc.correctPick);
          const wIdx = ids.indexOf(tc.wrongPick);
          if (cIdx === -1 || wIdx < cIdx) { ok = false; fpViol++; }
        }
        if (tc.expectGuardrail && !guardIds.includes(tc.expectGuardrail)) ok = false;
        if (tc.expectPlaybook && !pbIds.includes(tc.expectPlaybook)) ok = false;
      }
      if (ok) p++;
      console.log(`${ok ? "PASS" : "FAIL"} | ${tc.name.padEnd(24)} | ${res.latencyMs.toFixed(2)}ms | matches=[${ids.join(", ")}]${pbIds.length ? ` playbooks=[${pbIds.join(", ")}]` : ""}${guardIds.length ? ` guards=[${guardIds.join(", ")}]` : ""}`);
      if (explain) {
        for (const line of formatExplainLines(res, { indent: "  " })) console.log(line);
      }
    }
    return { passed: p, total: suiteCases.length, top1: t1, top1Total: t1Tot, noneViolations: fpViol };
  };

  const baseStats = runSuiteCases(baseCases);
  const fbStats = feedbackCases.length > 0 ? runSuiteCases(feedbackCases) : { passed: 0, total: 0, top1: 0, top1Total: 0, noneViolations: 0 };
  const totalPassed = baseStats.passed + fbStats.passed;
  const totalCases = baseStats.total + fbStats.total;
  const top1 = baseStats.top1 + fbStats.top1;
  const top1Total = baseStats.top1Total + fbStats.top1Total;
  const noneViolations = baseStats.noneViolations + fbStats.noneViolations;

  if (top1Total) console.log(`\nTop-1 accuracy: ${top1}/${top1Total} (${((top1 / top1Total) * 100).toFixed(1)}%) | Top-3 (pass) accuracy counted in Score | false-positive violations: ${noneViolations}`);
  if (feedbackCases.length > 0) {
    console.log(
      `Without feedback cases: ${baseStats.passed}/${baseStats.total} (${((baseStats.passed / Math.max(1, baseStats.total)) * 100).toFixed(1)}%) | With feedback cases (${fbStats.total}): ${totalPassed}/${totalCases} (${((totalPassed / Math.max(1, totalCases)) * 100).toFixed(1)}%)`
    );
  }
  const warmLatencies = latencies.slice(1).sort((a, b) => a - b);
  const warmAvg = warmLatencies.reduce((s, v) => s + v, 0) / Math.max(1, warmLatencies.length);
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
  const idxKb = fs.existsSync(INDEX_PATH) ? (fs.statSync(INDEX_PATH).size / 1024).toFixed(1) : "0";
  const tp = runTokenProfile();
  console.log(
    `\nScore: ${totalPassed}/${totalCases} (${((totalPassed / Math.max(1, totalCases)) * 100).toFixed(1)}%) | warm avg: ${warmAvg.toFixed(2)}ms | p95: ${p95.toFixed(2)}ms | index: ${idxKb} KB | avg tokens: ${tp.avgFirstTurnTokens} (turn 1) / ${tp.avgSessionRepeatTokens} (repeat) / 0 (steps 2..N)`
  );
  process.exit(totalPassed === totalCases ? 0 : 1);
} else if (cmd === "doctor") {
  const report = runDoctor({
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    onlyAgents,
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters,
    dataDir: explicitDataDir || (!onlyAgents && !installOpts.workspaceOnly && installOpts.customAdapters.length === 0 && fs.existsSync(LIVE_HOOK_DIR) ? LIVE_HOOK_DIR : undefined)
  });
  for (const c of report.checks) {
    const badge = !c.ok || c.level === "warn" || c.advisory ? "WARN" : "OK  ";
    console.log(`${badge} | ${c.name.padEnd(24)} | ${c.detail}`);
  }
  process.exit(report.healthy ? 0 : 1);
} else if (cmd === "install") {
  const dryRun = args.includes("--dry-run") || args.includes("--preview");
  const fallbackTierC = !installOpts.noFallback;
  const out = installAll({
    repoRoot: REPO_ROOT,
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    dryRun,
    onlyAgents,
    fallbackUnknownToTierC: fallbackTierC,
    includeWorkspace: installOpts.includeWorkspace,
    workspaceOnly: installOpts.workspaceOnly,
    customAdapters: installOpts.customAdapters
  });
  console.log(`${dryRun ? "[DRY RUN] " : ""}Detected agents: ${out.agents.join(", ") || "none"}`);
  for (const a of out.actions) console.log("  " + a);
} else if (cmd === "uninstall") {
  const dryRun = args.includes("--dry-run");
  const wsOnly = args.includes("--workspace-only");
  const includeWs = wsOnly || args.includes("--here") || args.includes("--workspace");
  const out = uninstallAll({ homeDir: ACTIVE_HOME, cwd: process.cwd(), includeWorkspace: includeWs, workspaceOnly: wsOnly, dryRun, exactRestoreNewFiles: args.includes("--exact") });
  console.log(`${dryRun ? "[DRY RUN] " : ""}Cleaned agents: ${out.agents.join(", ") || "none"}`);
  for (const a of out.actions) console.log("  " + a);
} else if (cmd === "miss") {
  const expIdx = args.indexOf("--expected");
  const wrongIdx = args.indexOf("--wrong");
  const expected = expIdx >= 0 ? args[expIdx + 1] : "unknown";
  const wrongPick = wrongIdx >= 0 ? args[wrongIdx + 1] : null;
  const cutIdx = expIdx >= 0 ? expIdx : wrongIdx >= 0 ? wrongIdx : args.length;
  const rawPrompt = args.slice(0, cutIdx).join(" ").trim();
  const safePrompt = redactSecretsAndPII(rawPrompt).replace(/[\r\n]+/g, " ").replace(/\|/g, "/").slice(0, 300);
  const date = new Date().toISOString().slice(0, 10);
  const row = `| ${date} | ${safePrompt} | expected: ${expected}${wrongPick ? ` (wrong: ${wrongPick})` : ""} | hook-miss | open |\n`;
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  if (!fs.existsSync(LEDGER_PATH)) {
    writeAtomicSecure(
      LEDGER_PATH,
      "# Search-First Missed-Trigger Ledger\n\n| Date | Request | Notes | Gap Type | Status |\n|---|---|---|---|---|\n"
    );
  }
  fs.appendFileSync(LEDGER_PATH, row, "utf8");
  const learned = learnFromMiss(LEARNED_PATH, rawPrompt, expected);
  const fbCase = recordCorrectionEvalCase(FEEDBACK_EVAL_PATH, { prompt: rawPrompt, wrongPick, correctPick: expected });
  if (wrongPick) {
    recordOutcomeEvent(OUTCOMES_PATH, { cwd: process.cwd(), skillId: wrongPick, outcome: "correction", correctedTo: expected, source: "cli-miss" });
  }
  for (const agent of detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() })) {
    const installedHookDir = path.join(agent.skillsDir, "search-first", "hook");
    if (fs.existsSync(installedHookDir)) {
      learnFromMiss(path.join(installedHookDir, "learned-rules.json"), rawPrompt, expected);
    }
  }
  console.log(`Logged miss to ${LEDGER_PATH} and auto-learned rule for "${expected}" (${learned?.triggers?.keywords?.join(", ") || "skipped-secret"}) | feedback-eval=${fbCase.added ? "added" : fbCase.reason}`);
} else if (cmd === "memory") {
  const learned = loadLearnedRules(LEARNED_PATH);
  const usage = loadUsageMemory(USAGE_PATH);
  console.log(JSON.stringify({ learnedRules: learned.rules, usageMemory: usage.skills }, null, 2));
} else if (cmd === "use") {
  const skillId = args[0];
  if (!skillId) {
    console.error("Error: provide a skill id, e.g. search-first use logo-design");
    process.exit(1);
  }
  const ctx = detectWorkspaceContext(process.cwd());
  const rec = recordSkillUsage(USAGE_PATH, skillId, { projectType: ctx.projectType });
  console.log(`Recorded usage for "${skillId}":`, rec);
} else if (cmd === "reject") {
  const skillId = args[0];
  if (!skillId) {
    console.error("Error: provide a skill id, e.g. search-first reject cold-email");
    process.exit(1);
  }
  const rec = recordSkillPenalty(USAGE_PATH, skillId);
  for (const agent of detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() })) {
    const installedHookDir = path.join(agent.skillsDir, "search-first", "hook");
    if (fs.existsSync(installedHookDir)) {
      recordSkillPenalty(path.join(installedHookDir, "usage-memory.json"), skillId);
    }
  }
  console.log(`Recorded negative feedback penalty for "${skillId}":`, rec);
} else if (cmd === "audit") {
  const fix = args.includes("--fix");
  const strict = args.includes("--strict");
  const report = auditAllSkills({ homeDir: ACTIVE_HOME, fix, strict });
  const ruleAudit = auditGlobalRules({ homeDir: ACTIVE_HOME, fix });
  console.log(
    `Scanned ${report.totalScanned} SKILL.md files | broken=${report.brokenCount} | fixed=${report.fixedCount} | remaining=${report.remainingBrokenCount} | securityFindings=${report.securityFindingCount || 0}`
  );
  console.log(
    `Global rules audit | leaks=${ruleAudit.issueCount} | fixed=${ruleAudit.fixedCount} | est. system-prompt tokens saved/turn=${ruleAudit.savedTokensPerTurn}`
  );
  if (Object.keys(report.summaryByDefect).length > 0) {
    console.log("Defects breakdown:", JSON.stringify(report.summaryByDefect));
  }
  for (const f of (report.securityFindings || []).slice(0, 20)) {
    console.log(`  SEC  | ${f.severity.toUpperCase()} | ${f.category} | ${f.file}:${f.line} | ${f.snippet}`);
  }
  for (const item of report.issues.slice(0, 30)) {
    console.log(`  ${item.fixed ? "FIXED" : "WARN "} | [${item.defects.join(", ")}] ${item.file}`);
  }
  if (report.issues.length > 30) {
    console.log(`  ... and ${report.issues.length - 30} more`);
  }
  process.exit(report.remainingBrokenCount === 0 ? 0 : 1);
} else if (cmd === "mcp") {
  if (args.includes("--print-config")) {
    const desc = buildIntegrationDescriptor({ repoRoot: REPO_ROOT, homeDir: ACTIVE_HOME, cwd: process.cwd(), dataDir: HOOK_DIR });
    console.log(JSON.stringify(desc.mcpServer.mcpServersJson, null, 2));
  } else {
    startMcpStdioServer({ homeDir: ACTIVE_HOME, dataDir: HOOK_DIR });
  }
} else if (cmd === "integrate") {
  const fmtIdx = args.indexOf("--format");
  const nameIdx = args.indexOf("--name");
  const format = args.includes("--json")
    ? "json"
    : fmtIdx >= 0 && args[fmtIdx + 1]
      ? args[fmtIdx + 1].toLowerCase()
      : "all";
  const serverName = nameIdx >= 0 && args[nameIdx + 1] ? args[nameIdx + 1] : "search-first";
  const desc = buildIntegrationDescriptor({
    repoRoot: REPO_ROOT,
    homeDir: ACTIVE_HOME,
    cwd: process.cwd(),
    dataDir: HOOK_DIR,
    serverName
  });
  if (format === "prompt") {
    console.log(desc.standingRuleSnippet);
  } else if (format === "mcp") {
    console.log(JSON.stringify(desc.mcpServer.mcpServersJson, null, 2));
  } else if (format === "json") {
    console.log(JSON.stringify(desc, null, 2));
  } else {
    console.log(`# search-first v${desc.version} — Universal Environment Integration`);
    console.log(`Active environments: ${desc.detectedEnvironments.map((e) => `${e.id}(${e.tier})`).join(", ") || "universal-cli(D)"}`);
    console.log(`\n## 1. System Prompt Snippet (${desc.standingRuleTokens} tokens — paste into ANY agent instructions):`);
    console.log(desc.standingRuleSnippet);
    console.log("\n## 2. Universal MCP Stdio Config (for ANY MCP client):");
    console.log(JSON.stringify(desc.mcpServer.mcpServersJson, null, 2));
    console.log("\n## 3. Bind Any Custom Folder Layout:");
    console.log(`  ${desc.commands.customEnvironmentBind}`);
    console.log(`  ${desc.commands.workspaceOnlyInstall}`);
    console.log(`  ${desc.commands.convertProseRulesToContracts}`);
  }
} else if (cmd === "dedup") {
  const minIdx = args.indexOf("--min-size");
  const minClusterSize = minIdx >= 0 ? Math.max(2, Number(args[minIdx + 1]) || 3) : 3;
  const rep = detectSimilarSkillClusters({ minClusterSize });
  console.log(
    `Scanned ${rep.scannedSkills} skills | found ${rep.clusterCount} overlapping clusters (${rep.totalSkillsInClusters} skills) | potential savings: ~${rep.totalTokensSaved} catalog tokens`
  );
  for (const c of rep.clusters.slice(0, 20)) {
    console.log(
      `  • ${c.suiteSlug.padEnd(24)} | ${String(c.count).padStart(2)} skills | save ~${String(c.tokensSaved).padStart(4)} tok | [${c.members.slice(0, 5).map((m) => m.slug).join(", ")}${c.count > 5 ? "…" : ""}]`
    );
  }
} else if (cmd === "merge") {
  const sub = args[0] === "restore" ? "restore" : "run";
  // Safety gate: merge moves user skill folders, so it only PREVIEWS unless --yes is passed explicitly.
  const needsConfirm = sub === "run" && !args.includes("--dry-run") && !args.includes("--yes");
  const dryRun = args.includes("--dry-run") || needsConfirm;
  if (needsConfirm) console.log("Safety preview: nothing was changed. Re-run with --yes to apply (undo anytime: search-first merge restore).");
  const clIdx = args.indexOf("--cluster");
  const clusterFilter = clIdx >= 0 ? args[clIdx + 1] : null;
  const minIdx = args.indexOf("--min-size");
  const minClusterSize = minIdx >= 0 ? Math.max(2, Number(args[minIdx + 1]) || 3) : 3;

  if (sub === "restore") {
    const out = restoreMergedClusters({ clusterId: clusterFilter, dryRun });
    const colNote = out.skippedCollisions ? ` (skippedCollisions=${out.skippedCollisions})` : "";
    console.log(
      `${dryRun ? "[DRY RUN] " : ""}Restored ${out.restoredClusters} merged suite(s) (${out.restoredSkills} original skills restored)${colNote}.`
    );
    if (!dryRun && out.restoredSkills > 0) runSyncAndPropagate();
  } else {
    const out = mergeSimilarClusters({ minClusterSize, clusterFilter, dryRun });
    console.log(
      `${dryRun ? "[DRY RUN] " : ""}Super-Skill consolidation | clusters=${out.mergedClusterCount} | skills merged=${out.totalMergedSkills} | catalog tokens saved=~${out.totalTokensSaved}`
    );
    for (const c of out.clusters.slice(0, 20)) {
      console.log(
        `  -> ${c.suiteSlug.padEnd(24)} (${c.targetTier}) | ${String(c.mergedCount).padStart(2)} -> 1 skill | ~${c.tokensBefore} -> ~${c.tokensAfter} tok (saved ~${c.tokensSaved})`
      );
    }
    if (!dryRun && out.mergedClusterCount > 0) runSyncAndPropagate();
  }
} else if (cmd === "undo") {
  // One command that reverses everything search-first changed: merged suites -> vault -> hooks/installs.
  const dry = !args.includes("--yes");
  const wsOnly = args.includes("--workspace-only");
  const includeWs = wsOnly || args.includes("--here") || args.includes("--workspace");
  const m = wsOnly ? { restoredClusters: 0, restoredSkills: 0 } : restoreMergedClusters({ homeDir: ACTIVE_HOME, dryRun: dry });
  let vSkills = 0, vFm = 0;
  if (!wsOnly) {
    for (const ag of SUPPORTED_VAULT_AGENTS) {
      const v = restoreVault({ homeDir: ACTIVE_HOME, agent: ag, dryRun: dry });
      vSkills += v.restoredSkillsCount;
      vFm += v.restoredFrontmattersCount;
    }
  }
  const u = uninstallAll({ homeDir: ACTIVE_HOME, cwd: process.cwd(), includeWorkspace: includeWs, workspaceOnly: wsOnly, dryRun: dry, exactRestoreNewFiles: true });
  console.log(`${dry ? "[PREVIEW - nothing changed; add --yes to apply] " : ""}undo: merged suites restored=${m.restoredClusters} (${m.restoredSkills} skills) | vaulted skills restored=${vSkills} | frontmatters restored=${vFm} | agents cleaned=${u.agents.join(", ") || "none"}`);
} else if (cmd === "search") {
  const sessionIdx = args.indexOf("--session");
  const kindIdx = args.indexOf("--kind");
  const limIdx = args.indexOf("--limit");
  const modeIdx = args.indexOf("--mode");
  const skIdx = args.indexOf("--skill-kind");
  const profIdx = args.indexOf("--profile");
  const kind = kindIdx >= 0 ? args[kindIdx + 1] : "all";
  const limit = limIdx >= 0 ? Number(args[limIdx + 1]) || 3 : 3;
  const mode = modeIdx >= 0 ? args[modeIdx + 1] : "auto";
  const skillKind = skIdx >= 0 ? args[skIdx + 1] : undefined;
  const profile = profIdx >= 0 ? args[profIdx + 1] : undefined;
  const roleQueries = [];
  const queryParts = [];
  for (let i = 0; i < args.length; i++) {
    if (
      args[i] === "--session" ||
      args[i] === "--kind" ||
      args[i] === "--limit" ||
      args[i] === "--mode" ||
      args[i] === "--skill-kind" ||
      args[i] === "--profile"
    ) {
      i++;
      continue;
    }
    if (args[i] === "--role") {
      if (args[i + 1]) roleQueries.push(args[i + 1]);
      i++;
      continue;
    }
    if (args[i] !== "--lean") queryParts.push(args[i]);
  }
  const query = queryParts.join(" ").trim();
  const handleRpc = createMcpHandler({ homeDir: ACTIVE_HOME, dataDir: HOOK_DIR });
  const callArgs = { kind, limit, mode, lean: args.includes("--lean") };
  if (sessionIdx >= 0) callArgs.session_id = args[sessionIdx + 1];
  if (skillKind) callArgs.skill_kind = skillKind;
  if (profile) callArgs.profile = profile;
  if (roleQueries.length > 0) callArgs.queries = roleQueries;
  if (query) callArgs.query = query;
  const resp = handleRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "search_capabilities", arguments: callArgs }
  });
  console.log(resp?.result?.content?.[0]?.text || JSON.stringify(resp));
} else if (cmd === "read" || cmd === "get") {
  const sessionIdx = args.indexOf("--session");
  const maxIdx = args.indexOf("--max-chars");
  const secIdx = args.indexOf("--section");
  const offIdx = args.indexOf("--offset");
  const qIdx = args.indexOf("--query");
  const maxChars = maxIdx >= 0 ? Number(args[maxIdx + 1]) : undefined;
  const section = secIdx >= 0 ? args[secIdx + 1] : undefined;
  const offset = offIdx >= 0 ? Number(args[offIdx + 1]) || 0 : 0;
  const queryOpt = qIdx >= 0 ? args[qIdx + 1] : "";
  const idParts = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") continue;
    if (args[i] === "--budget" || args[i] === "--known-key" || args[i] === "--session" || args[i] === "--max-chars" || args[i] === "--section" || args[i] === "--offset" || args[i] === "--query") {
      i++;
      continue;
    }
    idParts.push(args[i]);
  }
  if (idParts.length === 0) {
    console.error("Usage: search-first read <skill_id|path>... [--section full|core|verification|capsule] [--query \"...\"] [--offset N] [--max-chars N]");
    process.exit(1);
  }
  const handleRpc = createMcpHandler({ homeDir: ACTIVE_HOME, dataDir: HOOK_DIR });
  const callArgs =
    idParts.length > 1
      ? { skill_ids: idParts, section, offset }
      : { skill_id: idParts[0], section, offset };
  if (args.includes("--budget")) callArgs.budget = Number(args[args.indexOf("--budget") + 1]);
  if (args.includes("--known-key")) callArgs.known_key = args[args.indexOf("--known-key") + 1];
  if (queryOpt) callArgs.query = queryOpt;
  if (sessionIdx >= 0) callArgs.session_id = args[sessionIdx + 1];
  if (maxChars && maxChars > 0) callArgs.max_chars = maxChars;
  const resp = handleRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "get_skill_instructions", arguments: callArgs }
  });
  const text = resp?.result?.content?.[0]?.text || "";
  if (resp?.result?.isError) {
    console.error(text);
    process.exit(1);
  }
  process.stdout.write(args.includes("--json") ? JSON.stringify({ text, ...resp.result._meta }) : text);
} else if (cmd === "outcomes") {
  const sub = args[0] === "record" ? "record" : "report";
  const getFlag = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : "";
  };
  if (sub === "record") {
    const skillId = getFlag("--skill");
    const outcome = getFlag("--result") || getFlag("--outcome") || null;
    const compliance = getFlag("--compliance") || null;
    const correctSkill = getFlag("--correct-skill") || null;
    const promptOpt = getFlag("--prompt") || "";
    if (!skillId || (!outcome && !compliance)) {
      console.error('Usage: search-first outcomes record --skill <id> --result success|failure|correction [--compliance pass|fail|unverifiable] [--correct-skill <id>] [--prompt "..."]');
      process.exit(1);
    }
    const bm25Index = loadJsonSafe(INDEX_PATH);
    const doc = bm25Index?.docs?.find((d) => d.id === skillId);
    const ev = recordOutcomeEvent(OUTCOMES_PATH, {
      cwd: process.cwd(),
      skillId,
      contractVersion: doc?.contractVersion || null,
      contractHash: doc?.contractHash || null,
      skillHash: doc?.skillHash || null,
      compliance,
      outcome,
      correctedTo: correctSkill,
      source: "cli"
    });
    let fb = null;
    if (outcome === "correction" && correctSkill && promptOpt) {
      fb = recordCorrectionEvalCase(FEEDBACK_EVAL_PATH, { prompt: promptOpt, wrongPick: skillId, correctPick: correctSkill });
    }
    console.log(JSON.stringify({ recorded: ev, ...(fb ? { feedbackEval: fb } : {}) }, null, 2));
  } else {
    const skillFilter = getFlag("--skill") || null;
    const agg = aggregateSkillOutcomes(OUTCOMES_PATH, { skillId: skillFilter, cwd: process.cwd() });
    if (args.includes("--json")) {
      console.log(JSON.stringify(agg, null, 2));
    } else {
      console.log(`Outcome ledger | events=${agg.totalEvents} | skills=${agg.skillCount} | weights=${JSON.stringify(agg.weights)}`);
      for (const s of agg.skills) {
        console.log(
          `  ${s.skillId.padEnd(28)} | n=${String(s.selections).padStart(3)} | success=${s.successRate ?? "-"}% | compliance=${s.complianceRate ?? "-"}% | trend=${s.trend.padEnd(10)} | delta=${s.outcomeDelta >= 0 ? "+" : ""}${s.outcomeDelta}`
        );
      }
    }
  }
} else if (cmd === "jit") {
  const getFlag = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : "";
  };
  const errText = getFlag("--error");
  const filePath = getFlag("--file");
  const phase = getFlag("--phase");
  const command = getFlag("--command");
  const targetCwd = getFlag("--cwd") ? path.resolve(getFlag("--cwd")) : process.cwd();
  const scopeKey = getFlag("--scope") || targetCwd;
  const jitStatePath = path.join(HOOK_DIR, "jit-state.json");
  const res = evaluateJitEvent(
    {
      toolName: command ? "Bash" : filePath ? "Edit" : "CLI",
      filePath: filePath || null,
      command,
      phase: phase || null,
      output: errText,
      isError: Boolean(errText)
    },
    {
      jitStatePath,
      auditPath: AUDIT_PATH,
      rulesConfig: loadJsonSafe(RULES_PATH),
      index: loadJsonSafe(INDEX_PATH),
      cwd: targetCwd,
      scopeKey
    }
  );
  if (args.includes("--json")) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.triggered) {
    console.log(res.message);
  } else {
    console.log(`JIT skipped (${res.reason})`);
  }
} else if (cmd === "t2") {
  const sub = args[0] || "status";
  const getFlag = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : "";
  };
  const sessionId = getFlag("--session") || getFlag("--scope") || process.cwd();
  const targetCwd = getFlag("--cwd") ? path.resolve(getFlag("--cwd")) : process.cwd();
  const phaseOpt = getFlag("--phase") || (sub === "phase" && args[1] && !args[1].startsWith("--") ? args[1] : "");
  const reasonOpt = getFlag("--reason") || "manual-cli-override";
  const splitList = (v) => v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
  if (sub === "status") {
    const s = getT2Session(T2_STATE_PATH, sessionId, { fallbackCwd: targetCwd, allowRecentFallback: true });
    console.log(JSON.stringify(s || { active: false }, null, 2));
  } else if (sub === "prune") {
    const out = recordT2PruneAndLoad(T2_STATE_PATH, {
      scopeKey: sessionId,
      cwd: targetCwd,
      loadedSkillIds: splitList(getFlag("--loaded")),
      prunedSkillIds: splitList(getFlag("--dropped")),
      phase: phaseOpt || null,
      allowEmptyLoad: args.includes("--allow-empty"),
      auditPath: AUDIT_PATH
    });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.updated ? 0 : 1);
  } else if (sub === "phase") {
    if (!phaseOpt) {
      console.error("Usage: search-first t2 phase <name> [--session <id>]");
      process.exit(1);
    }
    const out = startT2Phase(T2_STATE_PATH, { scopeKey: sessionId, cwd: targetCwd, phase: phaseOpt, auditPath: AUDIT_PATH });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.updated ? 0 : 1);
  } else if (sub === "load-none") {
    const out = recordT2PruneAndLoad(T2_STATE_PATH, {
      scopeKey: sessionId,
      cwd: targetCwd,
      loadedSkillIds: [],
      prunedSkillIds: splitList(getFlag("--dropped")),
      phase: phaseOpt || null,
      allowEmptyLoad: true,
      auditPath: AUDIT_PATH
    });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.updated ? 0 : 1);
  } else if (sub === "override") {
    const out = overrideT2Session(T2_STATE_PATH, {
      scopeKey: sessionId,
      cwd: targetCwd,
      reason: reasonOpt,
      by: "cli",
      auditPath: AUDIT_PATH
    });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.updated ? 0 : 1);
  } else if (sub === "reset") {
    const out = resetT2Session(T2_STATE_PATH, { scopeKey: sessionId, cwd: targetCwd });
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.error(`Unknown t2 subcommand: ${sub} (expected: status | prune | phase | load-none | override | reset)`);
    process.exit(1);
  }
} else if (cmd === "contract") {
  const sub = args[0] || "lint";
  if (sub === "draft") {
    const forbiddenFlags = new Set(["--write", "--apply", "--fix", "--in-place", "--yes", "-w", "--out"]);
    const badFlag = args.slice(1).find((a) => forbiddenFlags.has(a));
    if (badFlag) {
      console.error(
        `Error: 'search-first contract draft' is preview-only and never writes to disk without human approval (rejected ${badFlag}).`
      );
      process.exit(1);
    }
    const jsonFlag = args.includes("--json");
    const skillRef = args.slice(1).find((a) => !a.startsWith("--"));
    if (!skillRef) {
      console.error("Usage: search-first contract draft <skill|path> [--json]");
      process.exit(1);
    }
    let skillFile = null;
    const directAbs = path.resolve(skillRef);
    if (fs.existsSync(directAbs)) {
      const st = fs.statSync(directAbs);
      if (st.isFile()) skillFile = directAbs;
      else if (st.isDirectory() && fs.existsSync(path.join(directAbs, "SKILL.md"))) {
        skillFile = path.join(directAbs, "SKILL.md");
      }
    }
    if (!skillFile) {
      const bm25Index = loadJsonSafe(INDEX_PATH);
      const doc = bm25Index?.docs?.find((d) => d.id === skillRef);
      skillFile = resolveSkillFile(skillRef, { docPath: doc?.path, homeDir: ACTIVE_HOME, cwd: process.cwd() });
    }
    if (!skillFile || !fs.existsSync(skillFile)) {
      console.error(`Skill "${skillRef}" not found.`);
      process.exit(1);
    }
    const rawContent = fs.readFileSync(skillFile, "utf8");
    const skillId = path.basename(path.dirname(skillFile));
    const draft = draftSkillContract(rawContent, { skillId, filePath: skillFile });
    if (jsonFlag) {
      console.log(JSON.stringify(draft, null, 2));
    } else {
      console.log(`# Proposed Contract Draft for "${draft.skillId}" [PREVIEW ONLY — NOT WRITTEN]`);
      console.log(`# Source: ${draft.filePath}`);
      if (draft.alreadyHasContract) {
        console.log(`# Note: Skill already has a contract (valid=${draft.existingContractValid}, hash=${draft.existingContractHash || "none"})`);
      }
      console.log("");
      console.log(draft.yamlBlock);
      console.log("");
      console.log(`Validation: valid=${draft.validation.valid} | errors=${draft.validation.errors.length} | warnings=${draft.validation.warnings.length}`);
      for (const w of draft.validation.warnings) console.log(`  WARN | ${w.message}`);
      for (const n of draft.reviewNotes) console.log(`  NOTE | ${n}`);
      console.log("\nReview and approve manually before adding this block to SKILL.md.");
    }
    process.exit(draft.validation.valid ? 0 : 1);
  }
  if (sub === "from-rules") {
    let jsonFlag = false;
    let yesFlag = false;
    let dryFlag = false;
    let singleFlag = false;
    let suggestChecksFlag = false;
    let noSkillReadFlag = false;
    let requireSkillReadFlag = false;
    let maxChecksOpt = 25;
    let outDirOpt = "";
    let prefixOpt = "";
    let rulesRef = "";
    for (let i = 1; i < args.length; i++) {
      const tok = args[i];
      if (tok === "--json") { jsonFlag = true; continue; }
      if (tok === "--yes") { yesFlag = true; continue; }
      if (tok === "--dry-run") { dryFlag = true; continue; }
      if (tok === "--single") { singleFlag = true; continue; }
      if (tok === "--suggest-checks") { suggestChecksFlag = true; continue; }
      if (tok === "--no-skill-read") { noSkillReadFlag = true; continue; }
      if (tok === "--require-skill-read") { requireSkillReadFlag = true; continue; }
      if (tok === "--max-checks" || tok.startsWith("--max-checks=")) {
        const inline = tok.startsWith("--max-checks=");
        const val = inline ? tok.slice(13).trim() : (args[++i] || "").trim();
        const num = Number(val);
        if (!val || (!inline && val.startsWith("--")) || !Number.isInteger(num) || num < 1 || num > 100) {
          console.error("Error: --max-checks requires an integer between 1 and 100.");
          process.exit(1);
        }
        maxChecksOpt = num;
        continue;
      }
      if (tok === "--out-dir" || tok.startsWith("--out-dir=")) {
        const inline = tok.startsWith("--out-dir=");
        const val = inline ? tok.slice(10).trim() : (args[++i] || "").trim();
        if (!val || (!inline && val.startsWith("--"))) {
          console.error("Error: --out-dir requires a directory path.");
          process.exit(1);
        }
        outDirOpt = val;
        continue;
      }
      if (tok === "--prefix" || tok.startsWith("--prefix=")) {
        const inline = tok.startsWith("--prefix=");
        const val = inline ? tok.slice(9).trim() : (args[++i] || "").trim();
        if (!val || (!inline && val.startsWith("--"))) {
          console.error("Error: --prefix requires a slug prefix.");
          process.exit(1);
        }
        prefixOpt = val;
        continue;
      }
      if (tok.startsWith("--")) {
        console.error(`Error: Unknown option "${tok}" for 'contract from-rules'.`);
        process.exit(1);
      }
      if (!rulesRef) rulesRef = tok;
    }
    if (noSkillReadFlag && requireSkillReadFlag) {
      console.error("Error: Cannot pass both --no-skill-read and --require-skill-read.");
      process.exit(1);
    }
    const shouldWrite = yesFlag && !dryFlag;
    if (!rulesRef) {
      console.error("Usage: search-first contract from-rules <RULES.md> [--out-dir <skills-dir> --yes] [--single] [--prefix <slug>] [--max-checks N] [--suggest-checks] [--no-skill-read|--require-skill-read] [--json]");
      process.exit(1);
    }
    const absRules = path.resolve(rulesRef);
    if (!fs.existsSync(absRules) || !fs.statSync(absRules).isFile()) {
      console.error(`Rules file "${rulesRef}" not found.`);
      process.exit(1);
    }
    const rawMd = fs.readFileSync(absRules, "utf8");
    const effectiveOutDir = outDirOpt ? path.resolve(outDirOpt) : shouldWrite ? path.join(process.cwd(), ".agents", "skills") : null;
    const conv = convertProseRulesToSkillContracts(rawMd, {
      filePath: absRules,
      prefix: prefixOpt,
      single: singleFlag,
      outDir: effectiveOutDir,
      write: shouldWrite,
      maxChecks: maxChecksOpt,
      includeSkillRead: !noSkillReadFlag,
      requireSkillRead: requireSkillReadFlag,
      suggestChecks: suggestChecksFlag
    });
    if (jsonFlag) {
      console.log(JSON.stringify(conv, null, 2));
    } else {
      console.log(
        `# Rules -> Contracts (${conv.skills.length} skill(s)) [${conv.written ? `WRITTEN to ${conv.outDir}` : "PREVIEW ONLY — pass --out-dir <dir> --yes to write"}]`
      );
      for (const s of conv.skills) {
        console.log(`\n## Skill: ${s.skillId} (valid=${s.validation.valid}, engine=${s.engineCheckCount}, attested=${s.attestedCheckCount})`);
        if (s.targetFile) console.log(`Target: ${s.targetFile}`);
        console.log(s.yamlBlock);
        for (const n of s.reviewNotes || []) {
          console.log(`  NOTE | ${n}`);
        }
        if (suggestChecksFlag && Array.isArray(s.suggestedChecks) && s.suggestedChecks.length > 0) {
          console.log("  Suggested check templates (replace <path> and re-run from-rules):");
          for (const sg of s.suggestedChecks) {
            console.log(`    [${sg.category}] ${sg.rule}`);
            for (const tl of sg.template.split("\n")) console.log(`    ${tl}`);
          }
        }
      }
    }
    process.exit(conv.skills.every((s) => s.validation.valid) ? 0 : 1);
  }
  if (sub !== "lint") {
    console.error(`Unknown contract subcommand: ${sub} (expected: lint | draft | from-rules)`);
    process.exit(1);
  }
  const strict = args.includes("--strict");
  const jsonFlag = args.includes("--json");
  const dirs = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--dir" && args[i + 1]) {
      dirs.push(path.resolve(args[i + 1]));
      i++;
    }
  }
  const report = lintSkillContracts({ dirs, strict });
  if (jsonFlag) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Contract lint | scanned=${report.totalSkills} | withContract=${report.withContract} (${report.contractCoveragePct}%) | invalid=${report.invalidCount} | uncheckableVerify=${report.uncheckableVerifyCount} | antiTriggerCoverage=${report.antiTriggerCoveragePct}%`
    );
    for (const issue of report.issues) {
      for (const err of issue.errors) console.log(`  FAIL | ${err}`);
      for (const warn of issue.warnings) console.log(`  WARN | ${warn.message}`);
    }
  }
  process.exit(report.ok ? 0 : 1);
} else if (cmd === "approve") {
  if (args.includes("--list")) {
    console.log(JSON.stringify(listExactCallApprovals(APPROVALS_PATH), null, 2));
  } else {
    const toolIdx = args.indexOf("--tool");
    const cmdIdx = args.indexOf("--command");
    const ttlIdx = args.indexOf("--ttl");
    const toolName = toolIdx >= 0 ? args[toolIdx + 1] : "Bash";
    const command = cmdIdx >= 0 ? args[cmdIdx + 1] : "";
    const ttlMs = ttlIdx >= 0 ? Math.max(1000, (Number(args[ttlIdx + 1]) || 300) * 1000) : 300_000;
    if (!command) {
      console.error('Usage: search-first approve --tool Bash --command "<exact command>" [--ttl 300] | --list');
      process.exit(1);
    }
    const entry = issueExactCallApproval(APPROVALS_PATH, { toolName, argsOrCommand: command, ttlMs });
    for (const agent of detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() })) {
      const hDir = path.join(agent.skillsDir, "search-first", "hook");
      if (fs.existsSync(hDir)) {
        const target = path.join(hDir, "approvals.json");
        if (path.resolve(target) !== path.resolve(APPROVALS_PATH)) {
          issueExactCallApproval(target, { toolName, argsOrCommand: command, ttlMs });
        }
      }
    }
    console.log(JSON.stringify(entry, null, 2));
  }
} else if (cmd === "audit-log") {
  if (args.includes("--verify")) {
    const rep = verifyAuditLogIntegrity(AUDIT_PATH);
    console.log(JSON.stringify(rep, null, 2));
    process.exit(rep.ok ? 0 : 1);
  }
  const limIdx = args.indexOf("--limit");
  const evIdx = args.indexOf("--event");
  const limit = limIdx >= 0 ? Number(args[limIdx + 1]) || 30 : 30;
  const eventType = evIdx >= 0 ? args[evIdx + 1] : null;
  console.log(JSON.stringify(readAuditEvents(AUDIT_PATH, { limit, eventType }), null, 2));
} else if (cmd === "verify-contract") {
  const sessionIdx = args.indexOf("--session");
  const valueFlags = new Set(["--cwd", "--attest", "--session", "--input", "--var", "--target"]);
  const skillRef = args.find((a, i) => !a.startsWith("--") && (i === 0 || !valueFlags.has(args[i - 1])));
  if (!skillRef) {
    console.error('Usage: search-first verify-contract <skill|path> [--cwd <dir>] [--var key=value] [--target <path>] [--attest <checkId>=<evidence>] [--run-commands] [--json]');
    process.exit(1);
  }
  const cwdIdx = args.indexOf("--cwd");
  const targetCwd = cwdIdx >= 0 && args[cwdIdx + 1] ? path.resolve(args[cwdIdx + 1]) : process.cwd();
  const allowCommands = args.includes("--run-commands") || args.includes("--sandbox");
  const jsonFlag = args.includes("--json");
  const attestations = {};
  const vars = {};
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === "--attest" && args[i + 1]) {
      const eq = args[i + 1].indexOf("=");
      if (eq > 0) attestations[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1);
      i++;
    } else if (tok === "--var" || tok.startsWith("--var=")) {
      const rawPair = tok.startsWith("--var=") ? tok.slice(6) : (args[++i] || "");
      const eq = rawPair.indexOf("=");
      if (eq <= 0 || !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(rawPair.slice(0, eq))) {
        console.error(`Error: invalid --var "${rawPair}". Expected --var key=value.`);
        process.exit(1);
      }
      vars[rawPair.slice(0, eq)] = rawPair.slice(eq + 1);
    } else if (tok === "--target" || tok.startsWith("--target=")) {
      const targetVal = tok.startsWith("--target=") ? tok.slice(9) : (args[++i] || "");
      if (!targetVal || (!tok.startsWith("--target=") && targetVal.startsWith("--"))) {
        console.error("Error: --target requires a relative path value.");
        process.exit(1);
      }
      vars.target = targetVal;
    }
  }
  const bm25Index = loadJsonSafe(INDEX_PATH);
  const doc = bm25Index?.docs?.find((d) => d.id === skillRef);
  const skillFile = fs.existsSync(skillRef) && skillRef.toLowerCase().endsWith(".md")
    ? path.resolve(skillRef)
    : resolveSkillFile(skillRef, { docPath: doc?.path, homeDir: ACTIVE_HOME, cwd: targetCwd });
  const targetInput = skillFile || (doc?.contract ? { id: doc.id, contract: doc.contract, workspaceOrigin: doc.workspaceOrigin } : null);
  if (!targetInput) {
    console.error(`Skill "${skillRef}" not found.`);
    process.exit(1);
  }
  const report = verifySkillContract(targetInput, {
    sessionId: sessionIdx >= 0 ? args[sessionIdx + 1] : null,
    skillId: doc?.id || (fs.existsSync(skillRef) ? path.basename(path.dirname(path.resolve(skillRef))) : skillRef),
    cwd: targetCwd,
    auditPath: AUDIT_PATH,
    attestations,
    allowCommands,
    vars,
    sandboxInputs: args.includes("--sandbox") ? args.flatMap((v,i) => v === "--input" ? [args[i+1]] : []) : null,
    workspaceTrusted: isWorkspaceTrusted(TRUST_PATH, targetCwd)
  });
  if (report.hasContract && !args.includes("--sandbox")) {
    recordOutcomeEvent(OUTCOMES_PATH, {
      cwd: targetCwd,
      skillId: report.skillId,
      contractVersion: report.contractVersion || null,
      contractHash: report.contractHash || null,
      skillHash: report.skillHash || null,
      compliance: report.status,
      source: "verify-contract"
    });
  }
  if (jsonFlag) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[${report.status.toUpperCase()}] ${report.skillId} — ${report.summary}`);
    for (const c of report.checks) {
      console.log(`  ${c.status.toUpperCase().padEnd(12)} | ${c.kind}:${c.type} | ${c.id} — ${c.evidence}`);
    }
    if (report.skippedCommandCount > 0) {
      console.log(
        `  WARNING: ${report.skippedCommandCount} engine command check(s) were SKIPPED (not executed). Exit 2 = UNVERIFIABLE (NOT passed) — re-run with --run-commands to execute them.`
      );
    }
  }
  process.exit(report.status === "pass" ? 0 : report.status === "unverifiable" ? 2 : 1);
} else if (cmd === "run") {
  let sessionId = null;
  let targetCwd = process.cwd();
  const dashIdx = args.indexOf("--");
  const flagArgs = dashIdx >= 0 ? args.slice(0, dashIdx) : [];
  const cmdTokens = dashIdx >= 0 ? args.slice(dashIdx + 1) : [];
  if (dashIdx < 0) {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--session" && args[i + 1]) {
        sessionId = args[i + 1];
        i++;
      } else if (args[i] === "--cwd" && args[i + 1]) {
        targetCwd = path.resolve(args[i + 1]);
        i++;
      } else {
        cmdTokens.push(...args.slice(i));
        break;
      }
    }
  } else {
    for (let i = 0; i < flagArgs.length; i++) {
      if (flagArgs[i] === "--session" && flagArgs[i + 1]) {
        sessionId = flagArgs[i + 1];
        i++;
      } else if (flagArgs[i] === "--cwd" && flagArgs[i + 1]) {
        targetCwd = path.resolve(flagArgs[i + 1]);
        i++;
      }
    }
  }
  const commandStr = cmdTokens.join(" ").trim();
  if (!commandStr) {
    console.error("Usage: search-first run [--session <id>] [--cwd <dir>] -- <command...>");
    process.exit(1);
  }
  // Preserve argv exactly, including spaces, quotes and shell metacharacters.
  // Keep the single-string shell syntax for existing compound commands.
  const resolveWinCommand = (prog, cwd, envObj) => {
    const hasSep = /[\\/]/.test(prog);
    const pathVal = envObj.PATH || envObj.Path || process.env.PATH || process.env.Path || "";
    // Never search cwd for bare command names (prevents untrusted cwd binary hijacking).
    const dirs = hasSep ? [cwd] : pathVal.split(path.delimiter).filter(Boolean);
    const exts = (envObj.PATHEXT || process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const lowerProg = prog.toLowerCase();
    const hasKnownExt = exts.some((e) => lowerProg.endsWith(e.toLowerCase())) || /\.(?:mjs|cjs|js)$/i.test(prog);
    for (const d of dirs) {
      const base = hasSep ? path.resolve(cwd, prog) : path.join(d, prog);
      const candidates = hasKnownExt ? [base] : [base, ...exts.map((e) => base + e)];
      for (const c of candidates) {
        try {
          if (fs.existsSync(c) && fs.statSync(c).isFile()) {
            return { file: c, isBatch: /\.(?:cmd|bat)$/i.test(c) };
          }
        } catch {
          // ignore unreadable PATH entry
        }
      }
    }
    return { file: prog, isBatch: /\.(?:cmd|bat)$/i.test(prog) };
  };
  const quoteWinCmdArg = (arg) => {
    let s = String(arg).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
    s = `"${s}"`;
    return s.replace(/[()%!^"<>&|]/g, "^$&");
  };

  let [program, ...argv] = cmdTokens;
  const shell = argv.length === 0 && /\s/.test(program) && !fs.existsSync(path.resolve(targetCwd, program));
  let exec;
  if (!shell && process.platform === "win32") {
    if (/^(npm|npx)(?:\.cmd)?$/i.test(program)) {
      // Node cannot spawn Windows batch shims directly. Use the bundled JS entry point.
      const name = program.toLowerCase().split(".")[0];
      const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", name + "-cli.js");
      if (fs.existsSync(cli)) {
        exec = spawnSync(process.execPath, [cli, ...argv], { shell: false, cwd: targetCwd, encoding: "utf8" });
      }
    }
    if (!exec) {
      const resolved = resolveWinCommand(program, targetCwd, process.env);
      if (resolved.isBatch) {
        const inner = [quoteWinCmdArg(resolved.file), ...argv.map(quoteWinCmdArg)].join(" ");
        exec = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${inner}"`], {
          cwd: targetCwd,
          encoding: "utf8",
          windowsVerbatimArguments: true
        });
      } else {
        exec = spawnSync(resolved.file, argv, { shell: false, cwd: targetCwd, encoding: "utf8" });
      }
    }
  } else {
    exec = spawnSync(program, argv, { shell, cwd: targetCwd, encoding: "utf8" });
  }
  if (exec.stdout) process.stdout.write(exec.stdout);
  if (exec.stderr) process.stderr.write(exec.stderr);
  const exitCode = typeof exec.status === "number" ? exec.status : null;
  const isError = Boolean(exec.error || exec.signal || exitCode !== 0);
  if (exec.error) console.error(exec.error.message);
  recordToolObservation(AUDIT_PATH, {
    toolName: "cli_run",
    command: commandStr,
    exitCode,
    isError,
    output: [exec.stdout, exec.stderr, exec.error?.message].filter(Boolean).join("\n"),
    cwd: targetCwd,
    sessionId,
    source: "cli-runner"
  });
  process.exit(exitCode !== null ? exitCode : 1);
} else if (cmd === "verify-evidence") {
  const reqs = [];
  const requiredSkills = [];
  const expectedChecks = [];
  const requiredRedGreen = [];
  const explicitSkills = [];
  const attestations = {};
  const pendingRecords = [];
  let targetCwd = process.cwd();
  let overrideReason = "";
  let sessionId = null;
  let sinceMs = 3_600_000;
  const allowCommands = args.includes("--run-commands");
  const resolvedConflicts = args.includes("--resolved-conflict");
  const receiptFlag = args.includes("--receipt");
  const markdownFlag = args.includes("--markdown");
  const detectGitFiles = args.includes("--git-files");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--require" && args[i + 1]) {
      reqs.push(args[i + 1]);
      i++;
    } else if (args[i] === "--require-skill" || args[i] === "--require-command" || args[i] === "--require-red-green") {
      const flag = args[i];
      const value = args[++i]?.trim();
      if (!value || value.startsWith("--")) {
        console.error(flag + " needs a value.");
        process.exit(1);
      }
      if (flag === "--require-skill") requiredSkills.push(value);
      else if (flag === "--require-command") expectedChecks.push(value);
      else requiredRedGreen.push(value);
    } else if (args[i] === "--skills" && args[i + 1]) {
      for (const s of args[i + 1].split(",").map((x) => x.trim()).filter(Boolean)) explicitSkills.push(s);
      i++;
    } else if (args[i] === "--cwd" && args[i + 1]) {
      targetCwd = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === "--session" && args[i + 1]) {
      sessionId = args[i + 1];
      i++;
    } else if (args[i] === "--since-ms" && args[i + 1]) {
      sinceMs = Number(args[i + 1]) || 3_600_000;
      i++;
    } else if (args[i] === "--attest" && args[i + 1]) {
      const eq = args[i + 1].indexOf("=");
      if (eq > 0) attestations[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1);
      i++;
    } else if (args[i] === "--override-reason" && args[i + 1]) {
      overrideReason = args[i + 1];
      i++;
    } else if (args[i] === "--record" && args[i + 1]) {
      const parts = args[i + 1].split(":");
      const type = parts[0] || "check";
      const ref = parts[1] || "";
      const ok = parts[2] !== "false";
      pendingRecords.push({ type, ref, ok });
      i++;
    }
  }
  for (const rec of pendingRecords) {
    recordCompletionEvidence(AUDIT_PATH, { ...rec, summary: `CLI recorded ${rec.type}:${rec.ref}`, sessionId, cwd: targetCwd });
  }
  const observed = observedSkillIds(readVerificationEvents(AUDIT_PATH, { sessionId, sinceMs, cwd: targetCwd }));
  const loadedIds = new Set(explicitSkills.length ? explicitSkills : observed);
  for (const id of requiredSkills) if (observed.includes(id)) loadedIds.add(id);
  const bm25Index = loadJsonSafe(INDEX_PATH);
  const wsTrusted = isWorkspaceTrusted(TRUST_PATH, targetCwd);
  const contractResults = [];
  const loadedForArb = [];
  for (const sid of loadedIds) {
    const doc = bm25Index?.docs?.find((d) => d.id === sid);
    const sf = resolveSkillFile(sid, { docPath: doc?.path, homeDir: ACTIVE_HOME, cwd: targetCwd });
    if (!sf && !doc?.contract) {
      contractResults.push({ skillId: sid, status: "unverifiable", summary: "Skill unavailable for verification" });
      continue;
    }
    const ver = verifySkillContract(sf || { id: sid, contract: doc.contract, workspaceOrigin: doc.workspaceOrigin }, {
      skillId: sid,
      cwd: targetCwd,
      auditPath: AUDIT_PATH,
      attestations,
      allowCommands,
      workspaceTrusted: wsTrusted,
      sinceMs,
      sessionId
    });
    if (ver.hasContract) contractResults.push(ver);
    if (sf && fs.existsSync(sf)) {
      const raw = fs.readFileSync(sf, "utf8");
      const pc = parseSkillContract(raw, { skillId: sid, filePath: sf });
      loadedForArb.push({ id: sid, contract: pc.contract, rawContent: raw });
    }
  }
  const arb = arbitrateConflicts(loadedForArb, { rulesConfig: loadJsonSafe(RULES_PATH) });
  const report = verifyCompletionEvidence(AUDIT_PATH, {
    requirements: reqs,
    requiredSkills,
    expectedChecks,
    requiredRedGreen,
    sessionId,
    sinceMs,
    cwd: targetCwd,
    contractResults,
    unresolvedConflicts: resolvedConflicts ? [] : arb.unresolved,
    overrideReason,
    includeReceipt: true,
    requireReceipt: receiptFlag || markdownFlag,
    detectGitFiles
  });
  if (markdownFlag) {
    console.log(formatEvidenceReceiptMarkdown(report.receipt || buildEvidenceReceipt(AUDIT_PATH, { sessionId, sinceMs, cwd: targetCwd, contractResults, detectGitFiles })));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
  if (receiptFlag || requiredSkills.length || expectedChecks.length || requiredRedGreen.length) {
    const st = report.receipt?.status || "unverified";
    process.exit(st === "pass" ? 0 : st === "unverified" ? 2 : 1);
  }
  process.exit(report.complete ? 0 : 1);
} else if (cmd === "roi") {
  const num = (flag, d) => { const i = args.indexOf(flag); return i >= 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : d; };
  const agentIdx = args.indexOf("--agent");
  const r = computeRoi({
    agent: agentIdx >= 0 ? args[agentIdx + 1] : resolveDefaultVaultAgent(),
    pricePerMTok: num("--price", 3),
    turnsPerDay: num("--turns", 100),
    routingTokensPerTurn: runTokenProfile().avgFirstTurnTokens
  });
  console.log(args.includes("--json") ? JSON.stringify(r, null, 2) : formatRoiMarkdown(r));
} else if (cmd === "insights") {
  const bm25Index = loadJsonSafe(INDEX_PATH);
  const usageMemory = loadUsageMemory(USAGE_PATH);
  const clusterReport = detectSimilarSkillClusters({ minClusterSize: 3 });
  const report = buildInsightsReport({ telemetryPath: TELEMETRY_PATH, bm25Index, usageMemory, clusterReport });
  console.log(JSON.stringify(report, null, 2));
} else if (cmd === "vault") {
  const sub = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  // Safety gate: optimize/rebalance move or slim user skill files, so they only PREVIEW unless --yes is passed.
  const needsConfirm = (sub === "optimize" || sub === "rebalance") && !args.includes("--dry-run") && !args.includes("--yes");
  const dryRun = args.includes("--dry-run") || needsConfirm;
  if (needsConfirm) console.log(`Safety preview: nothing was changed. Re-run with --yes to apply (undo anytime: search-first vault restore).`);
  const keepIdx = args.indexOf("--keep");
  const keepHot = keepIdx >= 0 ? Number(args[keepIdx + 1]) || 15 : 15;
  const agentIdx = args.indexOf("--agent");
  const agent = agentIdx >= 0 ? args[agentIdx + 1] : resolveDefaultVaultAgent();
  if (!SUPPORTED_VAULT_AGENTS.includes(agent)) {
    console.error(
      `Unsupported vault agent "${agent}". Supported: ${SUPPORTED_VAULT_AGENTS.join(", ")}`
    );
    process.exit(1);
  }

  if (sub === "status") {
    const report = analyzeCustomizationBudget({ agent, keepHot });
    console.log(JSON.stringify(report, null, 2));
  } else if (sub === "optimize") {
    const out = optimizeVault({ agent, keepHot, dryRun });
    console.log(
      `${dryRun ? "[DRY RUN] " : ""}[${agent}] Vault optimization | moved to L2 vault=${out.movedCount} | slimmed L1/plugin frontmatters=${out.slimmedCount} | pinned L1 hot=${out.pinnedHotSkills.length}`
    );
    console.log(
      `  Paths:  active=${out.paths.activeSkillsDir} | secondary=${out.paths.secondarySkillsDirs.join(", ") || "none"} | vault=${out.paths.vaultDir}`
    );
    console.log(
      `  Before: ~${out.before.currentTotalTokens} / ${out.before.budgetLimit} tok (${out.before.currentBudgetPct}%, ~${out.before.excludedCountEstimate} excluded)`
    );
    const proj = out.after || out.before.projected;
    const afterTok = out.after ? out.after.currentTotalTokens : proj.projectedTotalTokens;
    const afterPct = out.after ? out.after.currentBudgetPct : proj.projectedBudgetPct;
    const afterExc = out.after ? out.after.excludedCountEstimate : proj.projectedExcludedCount;
    console.log(`  After:  ~${afterTok} / ${out.before.budgetLimit} tok (${afterPct}%, ${afterExc} excluded)`);
    if (!dryRun) {
      runSyncAndPropagate();
    }
  } else if (sub === "rebalance") {
    const out = rebalanceVault({ agent, keepHot, dryRun });
    console.log(
      `${dryRun ? "[DRY RUN] " : ""}[${agent}] Adaptive LRU rebalance | promoted to L1=${out.promoted.length} [${out.promoted.join(", ")}] | demoted to L2=${out.demoted.length} [${out.demoted.join(", ")}]`
    );
    if (!dryRun && (out.promoted.length > 0 || out.demoted.length > 0)) runSyncAndPropagate();
  } else if (sub === "restore") {
    const out = restoreVault({ agent, dryRun });
    console.log(
      `${dryRun ? "[DRY RUN] " : ""}[${agent}] Restored ${out.restoredSkillsCount} vaulted skills and ${out.restoredFrontmattersCount} original frontmatters (skippedCollisions=${out.skippedCollisions || 0}).`
    );
    if (!dryRun) {
      runSyncAndPropagate();
    }
  } else {
    console.error(`Unknown vault subcommand: ${sub} (expected: status | optimize | rebalance | restore)`);
    process.exit(1);
  }
} else if (cmd === "pin") {
  const jsonFlag = args.includes("--json");
  if (args.includes("--list")) {
    const pins = listPinnedSkills(HOOK_DIR);
    console.log(jsonFlag ? JSON.stringify(pins, null, 2) : pins.map((p) => `${p.skillId} | ${p.sha256.slice(0, 12)}… | ${p.filePath}`).join("\n") || "No pinned skills.");
  } else if (args.includes("--verify")) {
    const target = args.find((a) => !a.startsWith("--")) || null;
    const res = verifyPinnedSkills(HOOK_DIR, { skillId: target });
    if (jsonFlag) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Pinned skills check | checked=${res.checkedCount} | intact=${res.intactCount} | drifted=${res.driftedCount} | missing=${res.missingCount}`);
      for (const p of res.pins) console.log(`  ${p.status.toUpperCase().padEnd(8)} | ${p.skillId} | ${p.filePath}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else if (args.includes("--unpin")) {
    const uIdx = args.indexOf("--unpin");
    const sid = args[uIdx + 1];
    if (!sid) {
      console.error("Usage: search-first pin --unpin <skill>");
      process.exit(1);
    }
    const res = unpinSkill(HOOK_DIR, { skillId: sid });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else {
    const ref = args.find((a) => !a.startsWith("--"));
    if (!ref) {
      console.error("Usage: search-first pin <skill|path> | --list | --verify | --unpin <skill>");
      process.exit(1);
    }
    const bm25Index = loadJsonSafe(INDEX_PATH);
    const doc = bm25Index?.docs?.find((d) => d.id === ref);
    const filePath =
      fs.existsSync(ref) && ref.toLowerCase().endsWith(".md")
        ? path.resolve(ref)
        : resolveSkillFile(ref, { docPath: doc?.path, homeDir: ACTIVE_HOME, cwd: process.cwd() });
    if (!filePath) {
      console.error(`Skill "${ref}" not found.`);
      process.exit(1);
    }
    const skillId = doc?.id || path.basename(path.dirname(filePath));
    const res = pinSkillVersion(HOOK_DIR, { skillId, filePath });
    console.log(jsonFlag ? JSON.stringify(res, null, 2) : `Pinned "${res.pin.skillId}" (${res.pin.sha256.slice(0, 12)}…, ${res.pin.byteLength} bytes)`);
    process.exit(res.ok ? 0 : 1);
  }
} else if (cmd === "rollback") {
  const jsonFlag = args.includes("--json");
  const yesFlag = args.includes("--yes") && !args.includes("--dry-run");
  const sid = args.find((a) => !a.startsWith("--"));
  if (!sid) {
    console.error("Usage: search-first rollback <skill> [--yes|--dry-run] [--json]");
    process.exit(1);
  }
  const res = rollbackPinnedSkill(HOOK_DIR, { skillId: sid, dryRun: !yesFlag });
  if (jsonFlag) {
    console.log(JSON.stringify(res, null, 2));
  } else if (!res.ok) {
    console.error(`Rollback failed: ${res.error}`);
  } else if (res.dryRun) {
    console.log(`[PREVIEW - add --yes to apply] rollback "${res.skillId}" | wouldChange=${res.wouldChange} | target=${res.filePath}`);
  } else {
    console.log(`Rolled back "${res.skillId}" byte-for-byte (${res.byteLength} bytes, sha256=${res.restoredSha256.slice(0, 12)}…).`);
  }
  process.exit(res.ok ? 0 : 1);
} else if (cmd === "handoff") {
  const getFlag = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : "";
  };
  const promptOpt = getFlag("--prompt");
  const skillsOpt = getFlag("--skills");
  const outOpt = getFlag("--out");
  const targetCwd = getFlag("--cwd") ? path.resolve(getFlag("--cwd")) : process.cwd();
  const extraPruned = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pruned" && args[i + 1]) {
      const col = args[i + 1].indexOf(":");
      extraPruned.push(
        col > 0
          ? { skillId: args[i + 1].slice(0, col), reason: args[i + 1].slice(col + 1) }
          : { skillId: args[i + 1], reason: "pruned by agent" }
      );
      i++;
    }
  }
  const packet = buildHandoffPacket({
    prompt: promptOpt,
    cwd: targetCwd,
    homeDir: ACTIVE_HOME,
    dataDir: HOOK_DIR,
    selectedSkillIds: skillsOpt ? skillsOpt.split(",").map((s) => s.trim()).filter(Boolean) : null,
    extraPruned
  });
  if (outOpt) {
    const written = writeHandoffPacket(outOpt, packet);
    console.log(args.includes("--json") ? JSON.stringify({ outPath: written, packet }, null, 2) : `Handoff packet written to ${written}`);
  } else {
    console.log(JSON.stringify(packet, null, 2));
  }
} else if (cmd === "trust") {
  const revoke = args.includes("--revoke");
  const statusOnly = args.includes("--status");
  if (statusOnly) {
    console.log(JSON.stringify({ cwd: process.cwd(), trusted: isWorkspaceTrusted(TRUST_PATH, process.cwd()) }, null, 2));
  } else if (revoke) {
    const out = untrustWorkspace(TRUST_PATH, process.cwd());
    for (const agent of detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() })) {
      const hDir = path.join(agent.skillsDir, "search-first", "hook");
      if (fs.existsSync(hDir)) untrustWorkspace(path.join(hDir, "trusted-workspaces.json"), process.cwd());
    }
    console.log(`Revoked workspace skill trust for ${process.cwd()} (removed=${out.removed})`);
  } else {
    const out = trustWorkspace(TRUST_PATH, process.cwd());
    for (const agent of detectAgents(ACTIVE_HOME, { includeInstalled: true, cwd: process.cwd() })) {
      const hDir = path.join(agent.skillsDir, "search-first", "hook");
      if (fs.existsSync(hDir)) trustWorkspace(path.join(hDir, "trusted-workspaces.json"), process.cwd());
    }
    if (out.securityWarnings?.length > 0) {
      console.log(`WARN: ${out.securityWarnings.length} content-security finding(s) detected in workspace skills (report only; human decides):`);
      for (const f of out.securityWarnings) {
        console.log(`  SEC | ${f.severity.toUpperCase()} | ${f.category} | ${f.file}:${f.line} | ${f.snippet}`);
      }
    }
    console.log(
      out.trusted
        ? `Pinned SHA-256 trust for ${out.skillCount} workspace skill(s) in ${process.cwd()} (hash=${out.hash.slice(0, 12)}…)`
        : `Nothing to trust: ${out.reason}`
    );
  }
} else if (cmd === "prove") {
  const opts = parseProveCliArgs(args);
  const report = await runProveBenchmark({
    specPath: opts.specPath,
    repoRoot: REPO_ROOT,
    dryRun: opts.dryRun,
    repeats: opts.repeats,
    agent: opts.agent,
    agentBin: opts.agentBin,
    model: opts.model,
    maxTurns: opts.maxTurns,
    taskIds: opts.taskIds,
    priceInput: opts.priceInput,
    priceCacheRead: opts.priceCacheRead,
    priceOutput: opts.priceOutput,
    recordOutcomes: opts.recordOutcomes,
    outcomesPath: opts.recordOutcomes ? OUTCOMES_PATH : null
  });
  if (opts.outFile) {
    fs.writeFileSync(path.resolve(opts.outFile), JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  console.log(opts.json ? JSON.stringify(report, null, 2) : formatProveReport(report));
  process.exit(!opts.dryRun && report.summary?.verdict === "UNVERIFIED" ? 2 : 0);
} else if (cmd === "accel") {
  const sub = args.find((a) => !a.startsWith("--")) || "status";
  const jsonFlag = args.includes("--json");
  if (sub === "status") {
    const st = getAcceleratorStatus({ repoRoot: REPO_ROOT, homeDir: ACTIVE_HOME });
    if (jsonFlag) console.log(JSON.stringify(st, null, 2));
    else console.log(`Native Rust accelerator | active=${st.active} | available=${st.available} | cargo=${st.cargoAvailable} | threads=${st.threads ?? "-"} | binary=${st.binaryPath || "none"} | fallback=${st.fallback}`);
  } else if (sub === "build") {
    const res = buildRustAccelerator({ repoRoot: REPO_ROOT });
    if (jsonFlag) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`Built search-first-accel in ${res.durationMs}ms -> ${res.binaryPath}`);
    else console.error(`Rust accelerator build failed: ${res.error}`);
    process.exit(res.ok ? 0 : 1);
  } else if (sub === "bench") {
    const rep = await benchmarkAccelerators({ cwd: process.cwd(), dataDir: HOOK_DIR, repoRoot: REPO_ROOT, homeDir: ACTIVE_HOME });
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.error(`Unknown accel subcommand: ${sub} (expected: status | build | bench)`);
    process.exit(1);
  }
} else if (cmd === "init") {
  const dryRun = args.includes("--dry-run");
  const out = initProject({ repoRoot: REPO_ROOT, targetDir: process.cwd(), dryRun });
  console.log(`${dryRun ? "[DRY RUN] " : ""}Initialized workspace: ${out.targetDir}`);
  for (const a of out.actions) console.log("  " + a);
} else {
  console.error(`Unknown command: ${cmd}`);
  process.exit(1);
}
