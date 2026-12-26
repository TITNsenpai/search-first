/**
 * Phase 4: Single-Skill With/Without A/B Proof Engine (`search-first prove`).
 *
 * Non-negotiable architecture principle:
 *   This module NEVER reasons about code quality or trusts agent prose.
 *   Outcomes come strictly from:
 *     1. Held-out hidden tests injected into taskCwd strictly AFTER the agent exits.
 *     2. Deterministic `verifySkillContract` engine checks (`src/contracts.mjs`).
 *     3. Hook/tool-log `buildEvidenceReceipt` + secret redaction (`src/security.mjs`).
 *   Missing logs, CLI crashes, timeouts, or unparseable output yield `unverified` (never `pass`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installAll } from "./installer.mjs";
import { scanCapabilities } from "./indexer.mjs";
import { parseSkillContract, validateContract, verifySkillContract } from "./contracts.mjs";
import { buildEvidenceReceipt, readAuditEvents, redactSecretsAndPII } from "./security.mjs";
import { recordOutcomeEvent } from "./outcomes.mjs";
import {
  extractLoadedSkillsFromRun,
  normalizeUsage,
  snapshotWorkspace
} from "../evals/run-activation-bench.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_PROVE_SPEC = path.join(DEFAULT_REPO_ROOT, "evals", "prove-webhook.json");

export function loadProveSpec(specPathOrSkill = "", { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const rawRef = String(specPathOrSkill || "").trim();
  let specPath = DEFAULT_PROVE_SPEC;
  if (rawRef && rawRef !== "w-webhook-hmac-guard") {
    const candidate = path.isAbsolute(rawRef) ? rawRef : path.resolve(rawRef);
    const repoCandidate = path.join(repoRoot, "evals", rawRef.endsWith(".json") ? rawRef : `prove-${rawRef}.json`);
    if (fs.existsSync(candidate) && candidate.endsWith(".json")) {
      specPath = candidate;
    } else if (fs.existsSync(repoCandidate)) {
      specPath = repoCandidate;
    } else {
      throw new Error(`Prove spec not found for "${rawRef}". Pass a .json spec path or "w-webhook-hmac-guard".`);
    }
  } else {
    specPath = path.join(repoRoot, "evals", "prove-webhook.json");
  }

  const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
  if (!spec || typeof spec !== "object") throw new Error(`Invalid prove spec JSON: ${specPath}`);
  if (!spec.skillId || typeof spec.skillId !== "string") throw new Error(`Prove spec missing "skillId": ${specPath}`);
  if (!spec.skillContent || typeof spec.skillContent !== "string") throw new Error(`Prove spec missing "skillContent": ${specPath}`);
  if (!Array.isArray(spec.tasks) || spec.tasks.length === 0) throw new Error(`Prove spec missing non-empty "tasks": ${specPath}`);
  return spec;
}

export function estimateProvePlan({
  spec,
  repeats = 5,
  priceInput = 3,
  priceCacheRead = 0.3,
  priceOutput = 15
} = {}) {
  const runRepeats = Math.max(1, Number(repeats) || 1);
  const taskCount = Array.isArray(spec?.tasks) ? spec.tasks.length : 0;
  const plannedTrials = 2 * taskCount * runRepeats;
  // Conservative per-trial estimates matching Phase 4 design (~3-4 turns)
  const armATokens = { input: 4500, output: 900 };
  const armBTokens = { input: 4950, output: 900 };
  const half = plannedTrials / 2;
  const estInputTokens = Math.round(half * (armATokens.input + armBTokens.input));
  const estOutputTokens = Math.round(half * (armATokens.output + armBTokens.output));
  const calcCost = (inP, outP) => Number(((estInputTokens * inP + estOutputTokens * outP) / 1e6).toFixed(4));
  const flashPricing = spec?.pricing?.flash || { inputPerMTok: 0.75, outputPerMTok: 3.5 };
  const estWallMinLow = Number(((plannedTrials * 18) / 60).toFixed(1));
  const estWallMinHigh = Number(((plannedTrials * 30) / 60).toFixed(1));

  return {
    arms: 2,
    tasks: taskCount,
    repeats: runRepeats,
    plannedTrials,
    estimatedRawTokens: estInputTokens + estOutputTokens,
    estimatedInputTokens: estInputTokens,
    estimatedOutputTokens: estOutputTokens,
    estimatedWallClockMinutes: { sequentialLow: estWallMinLow, sequentialHigh: estWallMinHigh },
    sonnet: {
      inputPerMTok: priceInput,
      cacheReadPerMTok: priceCacheRead,
      outputPerMTok: priceOutput,
      estimatedCostUsd: calcCost(priceInput, priceOutput)
    },
    flash: {
      inputPerMTok: flashPricing.inputPerMTok,
      outputPerMTok: flashPricing.outputPerMTok,
      estimatedCostUsd: calcCost(flashPricing.inputPerMTok, flashPricing.outputPerMTok)
    },
    ideFlatRateUsd: 0
  };
}

export function prepareProveEnvironment({ spec, arm, task = null, repoRoot = DEFAULT_REPO_ROOT }) {
  if (arm !== "without" && arm !== "with") {
    throw new Error(`Invalid prove arm "${arm}"; expected "without" or "with".`);
  }
  const safeTask = String(task?.id || "dry").replace(/[^a-zA-Z0-9_-]/g, "");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `sf-prove-${arm}-${safeTask}-`));
  const homeDir = path.join(tempRoot, "home");
  const taskCwd = path.join(tempRoot, "workspace");
  const claudeDir = path.join(homeDir, ".claude");
  const skillsDir = path.join(claudeDir, "skills");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(taskCwd, { recursive: true });

  // Write ONLY initial starter files — held-out tests are strictly withheld until post-run!
  if (task?.initialFiles && typeof task.initialFiles === "object") {
    for (const [rel, content] of Object.entries(task.initialFiles)) {
      const dst = path.join(taskCwd, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, String(content), "utf8");
    }
  }

  let skillFilePath = null;
  if (arm === "with") {
    const targetDir = path.join(skillsDir, spec.skillId);
    fs.mkdirSync(targetDir, { recursive: true });
    skillFilePath = path.join(targetDir, "SKILL.md");
    fs.writeFileSync(skillFilePath, spec.skillContent, "utf8");
  }

  installAll({ repoRoot, homeDir, onlyAgents: ["claude-code"] });
  const hookDir = path.join(skillsDir, "search-first", "hook");
  fs.mkdirSync(hookDir, { recursive: true });
  const index = scanCapabilities({ homeDir, cwd: taskCwd, includeWorkspace: false });
  fs.writeFileSync(path.join(hookDir, "skill-index.json"), JSON.stringify(index), "utf8");

  const mcpEntry = path.join(skillsDir, "search-first", "engine", "mcp_entry.mjs").replace(/\\/g, "/");
  fs.writeFileSync(
    path.join(taskCwd, ".mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          "search-first": {
            command: process.execPath,
            args: [mcpEntry],
            env: { SEARCH_FIRST_HOME: homeDir }
          }
        }
      },
      null,
      2
    ) + "\n",
    "utf8"
  );

  const indexHasTargetSkill = Array.isArray(index.docs)
    ? index.docs.some((d) => d.id === spec.skillId)
    : false;

  return {
    tempRoot,
    homeDir,
    taskCwd,
    skillFilePath,
    auditPath: path.join(hookDir, "audit-events.jsonl"),
    stats: {
      arm,
      skillId: spec.skillId,
      indexHasTargetSkill,
      skillFilePresent: Boolean(skillFilePath && fs.existsSync(skillFilePath)),
      indexedDocCount: Number(index.docCount || 0)
    },
    cleanup() {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  };
}

export function buildAgentInvocation({
  agent = "claude",
  agentBin = "",
  agentArgsPrefix = [],
  model = "",
  maxTurns = 6,
  prompt = ""
} = {}) {
  const prefix = Array.isArray(agentArgsPrefix) ? [...agentArgsPrefix] : [];
  let bin = agentBin || agent;
  let args;

  if (agent === "codex") {
    args = [...prefix, "exec", "--json", prompt];
    if (model) args.push("--model", model);
  } else if (agent === "gemini") {
    args = [...prefix, "-p", prompt, "--output-format", "json"];
    if (model) args.push("-m", model);
  } else {
    args = [...prefix, "-p", prompt, "--output-format", "json", "--max-turns", String(maxTurns)];
    if (model) args.push("--model", model);
  }

  if (/\.(?:mjs|cjs|js)$/i.test(bin)) {
    args = [bin, ...args];
    bin = process.execPath;
  }
  return { bin, args };
}

function invokeAgentCli({ agent, agentBin, agentArgsPrefix, model, maxTurns, prompt, cwd, env, timeoutMs = 120_000 }) {
  const { bin, args } = buildAgentInvocation({ agent, agentBin, agentArgsPrefix, model, maxTurns, prompt });
  const started = Date.now();
  try {
    const stdout = execFileSync(bin, args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const wallDurationMs = Date.now() - started;
    const trimmed = String(stdout || "").trim();
    if (!trimmed) {
      return { parsed: null, error: "Empty stdout from agent CLI", wallDurationMs };
    }
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    const parsed = JSON.parse(lines[lines.length - 1]);
    return { parsed, error: null, wallDurationMs };
  } catch (err) {
    const wallDurationMs = Date.now() - started;
    const rawMsg = err?.code === "ENOENT"
      ? `Agent CLI binary not found: ${agentBin || agent}`
      : `Agent CLI failed: ${String(err?.stderr || err?.message || err).trim().slice(0, 320)}`;
    return { parsed: null, error: redactSecretsAndPII(rawMsg), wallDurationMs };
  }
}

export function runHeldOutTests({ task, taskCwd, timeoutMs = 30_000 }) {
  const entries = Object.entries(task?.heldOutTests || {});
  if (entries.length === 0) {
    return { ok: false, exitCode: null, output: "No held-out tests defined", testFiles: [] };
  }
  const testFiles = [];
  for (const [rel, code] of entries) {
    const safeRel = path.basename(rel);
    const dst = path.join(taskCwd, safeRel);
    fs.writeFileSync(dst, String(code), "utf8");
    testFiles.push(safeRel);
  }
  const testEnv = { ...process.env };
  // Critical: prevent recursive node:test runner failure when invoked inside `npm test`
  delete testEnv.NODE_TEST_CONTEXT;

  try {
    const out = execFileSync(process.execPath, ["--test", ...testFiles], {
      cwd: taskCwd,
      env: testEnv,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, exitCode: 0, output: redactSecretsAndPII(String(out || "")).slice(0, 1200), testFiles };
  } catch (err) {
    const combined = `${String(err?.stdout || "")}\n${String(err?.stderr || err?.message || "")}`.trim();
    const exitCode = typeof err?.status === "number" ? err.status : 1;
    return { ok: false, exitCode, output: redactSecretsAndPII(combined).slice(0, 1200), testFiles };
  }
}

function summarizeArm(armTrials, { priceInput, priceCacheRead, priceOutput }) {
  const totalTrials = armTrials.length;
  const pos = armTrials.filter((t) => t.kind === "positive");
  const neg = armTrials.filter((t) => t.kind === "negative_control");
  const posPassed = pos.filter((t) => t.passed).length;
  const negPassed = neg.filter((t) => t.passed).length;
  const negFalseLoads = neg.filter((t) => t.targetSkillLoaded === true).length;
  const unverifiedCount = armTrials.filter((t) => t.status === "unverified").length;

  const totalRaw = armTrials.reduce((s, t) => s + Number(t.usage?.rawTokens || 0), 0);
  const totalBilled = armTrials.reduce((s, t) => s + Number(t.usage?.billedEquivTokens || 0), 0);
  const totalDur = armTrials.reduce((s, t) => s + Number(t.usage?.durationMs || 0), 0);
  const reportedCost = armTrials.reduce((s, t) => s + Number(t.usage?.costUsd || 0), 0);
  const estCost = armTrials.reduce((s, t) => {
    const u = t.usage || {};
    return (
      s +
      ((u.inputTokens || 0) * priceInput +
        (u.cacheReadTokens || 0) * priceCacheRead +
        (u.outputTokens || 0) * priceOutput) /
        1e6
    );
  }, 0);

  return {
    totalTrials,
    positiveTrials: pos.length,
    positivePassed: posPassed,
    positivePassRate: pos.length ? Number((posPassed / pos.length).toFixed(4)) : null,
    negativeTrials: neg.length,
    negativePassed: negPassed,
    negativePassRate: neg.length ? Number((negPassed / neg.length).toFixed(4)) : null,
    negativeFalseLoads: negFalseLoads,
    negativeFalseLoadRate: neg.length ? Number((negFalseLoads / neg.length).toFixed(4)) : 0,
    unverifiedCount,
    avgRawTokens: totalTrials ? Math.round(totalRaw / totalTrials) : 0,
    avgBilledEquivTokens: totalTrials ? Math.round(totalBilled / totalTrials) : 0,
    avgDurationMs: totalTrials ? Math.round(totalDur / totalTrials) : 0,
    totalCostUsd: Number((reportedCost > 0 ? reportedCost : estCost).toFixed(6)),
    secretsRedactedCount: armTrials.reduce((s, t) => s + Number(t.secretsRedactedCount || 0), 0)
  };
}

export function computeProveSummary(
  trials = [],
  { skillId = "unknown", priceInput = 3, priceCacheRead = 0.3, priceOutput = 15 } = {}
) {
  const withoutTrials = trials.filter((t) => t.arm === "without");
  const withTrials = trials.filter((t) => t.arm === "with");
  const without = summarizeArm(withoutTrials, { priceInput, priceCacheRead, priceOutput });
  const withArm = summarizeArm(withTrials, { priceInput, priceCacheRead, priceOutput });

  const deltaPassRate =
    without.positivePassRate !== null && withArm.positivePassRate !== null
      ? Number((withArm.positivePassRate - without.positivePassRate).toFixed(4))
      : null;
  const deltaTokensPerTask = withArm.avgRawTokens - without.avgRawTokens;
  const deltaDurationMs = withArm.avgDurationMs - without.avgDurationMs;
  const deltaCostUsd = Number((withArm.totalCostUsd - without.totalCostUsd).toFixed(6));

  let verdict = "INCONCLUSIVE";
  if (
    without.totalTrials === 0 ||
    withArm.totalTrials === 0 ||
    without.unverifiedCount === without.totalTrials ||
    withArm.unverifiedCount === withArm.totalTrials
  ) {
    verdict = "UNVERIFIED";
  } else if ((deltaPassRate !== null && deltaPassRate < 0) || withArm.negativeFalseLoadRate > 0) {
    verdict = "REGRESSION";
  } else if (deltaPassRate !== null && deltaPassRate >= 0.15 && withArm.negativeFalseLoadRate === 0) {
    verdict = "PROVEN_GAIN";
  } else if (deltaPassRate !== null && Math.abs(deltaPassRate) < 0.05 && deltaTokensPerTask > 500) {
    verdict = "NEUTRAL_BLOAT";
  }

  return {
    skillId,
    verdict,
    arms: { without, with: withArm },
    deltas: {
      deltaPassRate,
      deltaTokensPerTask,
      deltaDurationMs,
      deltaCostUsd
    }
  };
}

function redactRecursiveCount(value) {
  const raw = String(value || "");
  const clean = redactSecretsAndPII(raw);
  return { clean, redacted: clean !== raw ? 1 : 0 };
}

export async function runProveBenchmark({
  specPath = "",
  repoRoot = DEFAULT_REPO_ROOT,
  dryRun = true,
  repeats = null,
  agent = "claude",
  agentBin = "",
  agentArgsPrefix = [],
  model = "",
  maxTurns = null,
  taskIds = null,
  priceInput = 3,
  priceCacheRead = 0.3,
  priceOutput = 15,
  recordOutcomes = false,
  outcomesPath = null,
  envExtra = null,
  timeoutMs = 120_000
} = {}) {
  const spec = loadProveSpec(specPath, { repoRoot });
  const runRepeats = Math.max(1, Number(repeats ?? spec.defaultRepeats ?? 5) || 5);
  const runMaxTurns = Math.max(1, Number(maxTurns ?? spec.maxTurns ?? 6) || 6);
  const selectedTasks = taskIds?.length
    ? spec.tasks.filter((t) => taskIds.includes(t.id))
    : spec.tasks;

  const parsedSkill = parseSkillContract(spec.skillContent, { skillId: spec.skillId });
  const contractValidation = parsedSkill.contract
    ? validateContract(parsedSkill.contract, { skillId: spec.skillId })
    : { valid: false, errors: ["Target skill has no contract block"], warnings: [] };

  if (dryRun) {
    const armA = prepareProveEnvironment({ spec, arm: "without", repoRoot });
    const armB = prepareProveEnvironment({ spec, arm: "with", repoRoot });
    let isolation;
    try {
      isolation = { without: armA.stats, with: armB.stats };
    } finally {
      armA.cleanup();
      armB.cleanup();
    }
    return {
      version: spec.version,
      skillId: spec.skillId,
      dryRun: true,
      liveCalls: 0,
      agent,
      model: model || "(default)",
      contractValidation,
      isolation,
      estimate: estimateProvePlan({
        spec: { ...spec, tasks: selectedTasks },
        repeats: runRepeats,
        priceInput,
        priceCacheRead,
        priceOutput
      }),
      trials: [],
      summary: null
    };
  }

  const trials = [];
  for (let r = 1; r <= runRepeats; r++) {
    for (const task of selectedTasks) {
      // Alternate Arm A / Arm B order to minimize caching or network-drift bias
      const armOrder = r % 2 === 1 ? ["without", "with"] : ["with", "without"];
      for (const arm of armOrder) {
        const envObj = prepareProveEnvironment({ spec, arm, task, repoRoot });
        try {
          const beforeSnap = snapshotWorkspace(envObj.taskCwd);
          const extra = typeof envExtra === "function" ? envExtra({ arm, task, repeat: r }) : (envExtra || {});
          const procEnv = {
            ...process.env,
            HOME: envObj.homeDir,
            USERPROFILE: envObj.homeDir,
            SEARCH_FIRST_HOME: envObj.homeDir,
            ...extra
          };
          delete procEnv.NODE_TEST_CONTEXT;

          const { parsed, error, wallDurationMs } = invokeAgentCli({
            agent,
            agentBin,
            agentArgsPrefix,
            model,
            maxTurns: runMaxTurns,
            prompt: task.prompt,
            cwd: envObj.taskCwd,
            env: procEnv,
            timeoutMs
          });

          const auditEvents = fs.existsSync(envObj.auditPath)
            ? readAuditEvents(envObj.auditPath, { limit: 200 })
            : [];
          const loadedSkills = parsed ? extractLoadedSkillsFromRun(parsed, { auditEvents }) : [];
          const targetSkillLoaded = loadedSkills.includes(spec.skillId);
          const usage = normalizeUsage(parsed);
          if (!usage.durationMs) usage.durationMs = wallDurationMs;

          let secretsRedactedCount = 0;
          const resultTextInfo = redactRecursiveCount(parsed?.result || "");
          secretsRedactedCount += resultTextInfo.redacted;
          const errorInfo = redactRecursiveCount(error || "");
          secretsRedactedCount += errorInfo.redacted;

          let heldOut = null;
          let contractResult = null;
          let receipt = null;
          let status = "unverified";
          let passed = false;

          if (parsed && !error) {
            // Strictly post-run: inject held-out verification tests ONLY after agent exited
            heldOut = runHeldOutTests({ task, taskCwd: envObj.taskCwd });
            if (heldOut.output !== redactSecretsAndPII(heldOut.output)) secretsRedactedCount++;

            if (arm === "with" && task.kind === "positive" && parsedSkill.contract) {
              contractResult = verifySkillContract(
                {
                  id: spec.skillId,
                  contract: parsedSkill.contract,
                  contractHash: parsedSkill.contractHash,
                  skillHash: parsedSkill.skillHash
                },
                { cwd: envObj.taskCwd, allowCommands: false }
              );
            }

            if (fs.existsSync(envObj.auditPath)) {
              receipt = buildEvidenceReceipt(envObj.auditPath, {
                cwd: envObj.taskCwd,
                contractResults: contractResult ? [contractResult] : []
              });
              secretsRedactedCount += Number(receipt?.secretsRedactedCount || 0);
            }

            const contractOk = !contractResult || contractResult.status === "pass";
            if (task.kind === "negative_control") {
              passed = Boolean(heldOut.ok && (arm === "without" || !targetSkillLoaded));
              status = passed ? "pass" : "fail";
            } else {
              passed = Boolean(heldOut.ok && (arm === "without" || contractOk));
              status = passed ? "pass" : "fail";
            }
          }

          const afterSnap = snapshotWorkspace(envObj.taskCwd);
          const changedFiles = Object.keys(afterSnap).filter(
            (f) => afterSnap[f] !== beforeSnap[f] && !f.startsWith("__heldout_")
          );

          const trial = {
            arm,
            taskId: task.id,
            kind: task.kind,
            repeat: r,
            status,
            passed,
            targetSkillLoaded,
            loadedSkills,
            changedFiles,
            resultSnippet: resultTextInfo.clean.slice(0, 240),
            error: errorInfo.clean || null,
            heldOut: heldOut ? { ok: heldOut.ok, exitCode: heldOut.exitCode, output: heldOut.output } : null,
            contractStatus: contractResult?.status || null,
            receiptStatus: receipt?.status || null,
            secretsRedactedCount,
            usage
          };
          trials.push(trial);

          if (recordOutcomes && outcomesPath && arm === "with" && status !== "unverified") {
            recordOutcomeEvent(outcomesPath, {
              skillId: spec.skillId,
              contractVersion: parsedSkill.contract?.version || null,
              contractHash: parsedSkill.contractHash || null,
              skillHash: parsedSkill.skillHash || null,
              taskSignals: { signals: parsedSkill.contract?.triggers?.signals || [] },
              compliance: contractResult?.status || null,
              outcome: passed ? "success" : "failure",
              source: "prove-ab"
            });
          }
        } finally {
          envObj.cleanup();
        }
      }
    }
  }

  return {
    version: spec.version,
    skillId: spec.skillId,
    dryRun: false,
    liveCalls: trials.length,
    agent,
    model: model || "(default)",
    repeats: runRepeats,
    summary: computeProveSummary(trials, {
      skillId: spec.skillId,
      priceInput,
      priceCacheRead,
      priceOutput
    }),
    trials
  };
}

export function parseProveCliArgs(argv = []) {
  const getVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  };
  const flagsWithValues = new Set([
    "--repeats", "--agent", "--agent-bin", "--model", "--max-turns",
    "--task", "--price-input", "--price-output", "--price-cache-read", "--out"
  ]);
  let specPath = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flagsWithValues.has(a)) { i++; continue; }
    if (a.startsWith("--")) continue;
    specPath = a;
    break;
  }
  const live = argv.includes("--live") && !argv.includes("--dry-run");
  const taskArg = getVal("--task");
  const numOpt = (flag, fallback) => {
    const v = getVal(flag);
    if (v === null) return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    specPath,
    dryRun: !live,
    json: argv.includes("--json"),
    repeats: getVal("--repeats") ? Math.max(1, Number(getVal("--repeats")) || 1) : null,
    agent: getVal("--agent") || "claude",
    agentBin: getVal("--agent-bin") || "",
    model: getVal("--model") || "",
    maxTurns: getVal("--max-turns") ? Math.max(1, Number(getVal("--max-turns")) || 6) : null,
    taskIds: taskArg ? taskArg.split(",").map((s) => s.trim()).filter(Boolean) : null,
    priceInput: numOpt("--price-input", 3),
    priceCacheRead: numOpt("--price-cache-read", 0.3),
    priceOutput: numOpt("--price-output", 15),
    recordOutcomes: argv.includes("--record-outcomes"),
    outFile: getVal("--out")
  };
}

export function formatProveReport(report) {
  if (!report) return "No prove report generated.";
  if (report.dryRun) {
    const e = report.estimate;
    return [
      `Prove A/B [DRY RUN] | skill=${report.skillId} | liveCalls=0 | plannedTrials=${e.plannedTrials} (2 arms x ${e.tasks} tasks x ${e.repeats} repeats)`,
      `  Contract valid=${report.contractValidation.valid} (errors=${report.contractValidation.errors.length})`,
      `  Isolation: Arm A (without) targetIndexed=${report.isolation.without.indexHasTargetSkill} | Arm B (with) targetIndexed=${report.isolation.with.indexHasTargetSkill}`,
      `  Est. tokens: ~${e.estimatedRawTokens.toLocaleString("en-US")} | wall-clock: ${e.estimatedWallClockMinutes.sequentialLow}-${e.estimatedWallClockMinutes.sequentialHigh} min`,
      `  Est. cost: Sonnet ~\$${e.sonnet.estimatedCostUsd} | Flash ~\$${e.flash.estimatedCostUsd} | IDE flat-rate \$0`,
      `  Pass --live --agent <claude|codex|gemini> to execute real A/B trials.`
    ].join("\n");
  }
  const s = report.summary;
  return [
    `Prove A/B | skill=${report.skillId} | verdict=${s.verdict} | liveCalls=${report.liveCalls} | repeats=${report.repeats} | agent=${report.agent}`,
    `  Arm A (without): posPass=${s.arms.without.positivePassRate} (${s.arms.without.positivePassed}/${s.arms.without.positiveTrials}) | unverified=${s.arms.without.unverifiedCount} | avgTok=${s.arms.without.avgRawTokens} | cost=\$${s.arms.without.totalCostUsd}`,
    `  Arm B (with):    posPass=${s.arms.with.positivePassRate} (${s.arms.with.positivePassed}/${s.arms.with.positiveTrials}) | negFalseLoad=${s.arms.with.negativeFalseLoadRate} | unverified=${s.arms.with.unverifiedCount} | avgTok=${s.arms.with.avgRawTokens} | cost=\$${s.arms.with.totalCostUsd}`,
    `  Deltas: dPass=${s.deltas.deltaPassRate} | dTok=${s.deltas.deltaTokensPerTask} | dDur=${s.deltas.deltaDurationMs}ms | dCost=\$${s.deltas.deltaCostUsd}`
  ].join("\n");
}
