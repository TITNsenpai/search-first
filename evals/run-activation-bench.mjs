#!/usr/bin/env node
/**
 * Phase 1.5 Activation Benchmark Runner (Zero Dependencies, Offline Dry-Run + Opt-In Live CLI)
 *
 * Compares 3 setups under identical pinned model & isolated temp HOME + workspace fixtures:
 *   - Setup A (`native`):       all N skills in `<HOME>/.claude/skills/<id>/SKILL.md` (alphabetical 20k budget cutoff)
 *   - Setup B (`static-index`): all N skills in `<HOME>/skill-library/<id>/SKILL.md` + 1-line index in AGENTS.md / CLAUDE.md
 *   - Setup C (`search-first`): Tier A Claude hooks + 8-tool MCP + Phase 1 conditional rule (+ L2 vault at Scale L)
 *
 * Ground-truth metrics are parsed strictly from tool/CLI logs (never agent prose claims).
 * Crashed, timed-out, or unparseable runs are marked `unverified` (`passed: false`), never `pass`.
 */

import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { execFileSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import { installAll } from "../src/installer.mjs";
import { optimizeVault, estimateCatalogEntryTokens, listSkillDirs } from "../src/vault.mjs";
import { scanCapabilities } from "../src/indexer.mjs";
import { parseSkillContract, verifySkillContract } from "../src/contracts.mjs";
import { readAuditEvents } from "../src/security.mjs";
import { estimateTokens } from "../src/capsule.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_SPEC_PATH = path.join(__dirname, "activation-bench.json");

const DISTRACTOR_PREFIXES = [
  "a-accessibility", "b-bazel", "c-caching", "d-docker", "e-elastic", "f-ffmpeg",
  "g-grpc", "h-helm", "i-i18n", "j-jenkins", "k-kubernetes", "l-latex",
  "m-mqtt", "n-nginx", "o-opentelemetry", "p-protobuf", "q-queue", "r-redis",
  "s-svelte", "t-terraform", "u-unicode", "v-vue"
];
const DISTRACTOR_SUFFIXES = [
  "audit", "checklist", "debugger", "exporter", "formatter", "guard",
  "inspector", "linter", "monitor", "optimizer", "profiler", "runner"
];

export function loadActivationBenchSpec(specPath = DEFAULT_SPEC_PATH) {
  return JSON.parse(fs.readFileSync(specPath, "utf8"));
}

function resolveSkillContent(entry, repoRoot) {
  if (entry.fixturePath) {
    return fs.readFileSync(path.join(repoRoot, entry.fixturePath), "utf8");
  }
  return String(entry.content || "");
}

/**
 * Deterministically generates N distractor skills strictly in alphabetical range `a-*..v-*`,
 * ensuring tail target skills (`w-*`, `y-*`, `z-*`) sit at the back of alphabetical catalogs.
 */
export function generateDistractorSkills(count, reservedIds = new Set()) {
  const out = [];
  const used = new Set(reservedIds);
  let idx = 0;
  for (const prefix of DISTRACTOR_PREFIXES) {
    for (const suffix of DISTRACTOR_SUFFIXES) {
      if (out.length >= count) return out;
      const id = `${prefix}-${suffix}-${String(idx + 1).padStart(2, "0")}`;
      idx++;
      if (used.has(id)) continue;
      used.add(id);
      const topic = `${prefix.slice(2)} ${suffix}`;
      const description =
        `Specialized engineering runbook for ${topic} workflows covering configuration diagnostics, ` +
        `production telemetry validation, staging rollback rehearsals, environment drift checks, ` +
        `strict artifact verification, latency budgeting, compliance auditing, and reproducible ` +
        `release troubleshooting guides for ${id} teams operating multi-region services.`;
      const content = [
        "---",
        `name: ${id}`,
        `description: "${description}"`,
        "license: MIT",
        "---",
        "",
        `# ${id}`,
        "",
        `Operational checklist for ${topic} pipelines.`,
        "",
        "## Core Execution Rules",
        `- Validate ${topic} inputs before mutating staging or production configs.`,
        `- Capture baseline measurements prior to applying ${id} adjustments.`,
        `- Keep rollbacks deterministic and verify exit codes after every step.`,
        "- Document assumptions, skipped checks, and residual operational risks."
      ].join("\n") + "\n";
      out.push({ id, description, content, isDistractor: true });
    }
  }
  // Overflow safety if caller requests >264 distractors
  while (out.length < count) {
    const n = out.length + 1;
    const id = `v-extra-ops-skill-${String(n).padStart(3, "0")}`;
    if (used.has(id)) continue;
    used.add(id);
    const description =
      `Specialized engineering runbook for extra operations workflow ${n} covering configuration ` +
      `diagnostics, staging rollback rehearsals, artifact verification, latency budgeting, ` +
      `compliance auditing, and reproducible release troubleshooting for multi-region services.`;
    out.push({
      id,
      description,
      content: `---\nname: ${id}\ndescription: "${description}"\nlicense: MIT\n---\n\n# ${id}\n\n- Verify inputs.\n`,
      isDistractor: true
    });
  }
  return out;
}

function buildLibraryForScale(spec, scaleKey, repoRoot) {
  const scaleCfg = spec.scales[scaleKey];
  if (!scaleCfg) throw new Error(`Unknown benchmark scale: ${scaleKey}`);
  const targets = spec.targetSkills.map((sk) => {
    const content = resolveSkillContent(sk, repoRoot);
    const parsedDescMatch = content.match(/^description:\s*["']?([^"'\r\n]+)["']?/m);
    return {
      id: sk.id,
      content,
      description: parsedDescMatch ? parsedDescMatch[1].trim() : sk.id,
      isTarget: true
    };
  });
  const confusables = spec.confusableDistractors.map((sk) => {
    const content = resolveSkillContent(sk, repoRoot);
    const parsedDescMatch = content.match(/^description:\s*["']?([^"'\r\n]+)["']?/m);
    return {
      id: sk.id,
      content,
      description: parsedDescMatch ? parsedDescMatch[1].trim() : sk.id,
      isConfusable: true
    };
  });
  const reserved = new Set([...targets, ...confusables].map((s) => s.id));
  const needed = Math.max(0, scaleCfg.totalSkills - reserved.size);
  const generated = generateDistractorSkills(needed, reserved);
  return { scaleCfg, skills: [...targets, ...confusables, ...generated].sort((a, b) => a.id.localeCompare(b.id)) };
}

function computeAlphabeticalCutoff(entries, budgetLimit = 20000) {
  let used = 0;
  const kept = [];
  const truncated = [];
  for (const e of entries) {
    if (used + e.tokens <= budgetLimit) {
      used += e.tokens;
      kept.push(e.slug);
    } else {
      truncated.push(e.slug);
    }
  }
  return { totalTokens: used, kept, truncated };
}

function writeSkillSet(rootDir, skills) {
  fs.mkdirSync(rootDir, { recursive: true });
  for (const sk of skills) {
    const dir = path.join(rootDir, sk.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), sk.content, "utf8");
  }
}

export function prepareTrialEnvironment({ spec, scaleKey, setup, repoRoot = DEFAULT_REPO_ROOT, task = null }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `sf-act-${setup}-${scaleKey}-`));
  const homeDir = path.join(tempRoot, "home");
  const taskCwd = path.join(tempRoot, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(taskCwd, { recursive: true });

  if (task?.initialFiles && typeof task.initialFiles === "object") {
    for (const [rel, content] of Object.entries(task.initialFiles)) {
      const dst = path.join(taskCwd, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, String(content), "utf8");
    }
  }

  const { scaleCfg, skills } = buildLibraryForScale(spec, scaleKey, repoRoot);
  const claudeDir = path.join(homeDir, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });

  const stats = {
    scale: scaleKey,
    setup,
    totalSkills: skills.length,
    exposedSkillsCount: 0,
    catalogTokens: 0,
    activeCatalogTokens: 0,
    agentsMdTokens: 0,
    indexedSkillsCount: 0,
    truncatedCount: 0,
    truncatedSkills: []
  };

  if (setup === "native") {
    const skillsDir = path.join(claudeDir, "skills");
    writeSkillSet(skillsDir, skills);
    const entries = listSkillDirs(skillsDir).sort((a, b) => a.slug.localeCompare(b.slug));
    const totalTokens = entries.reduce((sum, e) => sum + e.tokens, 0);
    const cutoff = computeAlphabeticalCutoff(entries, scaleCfg.budgetLimit || 20000);
    stats.exposedSkillsCount = entries.length;
    stats.catalogTokens = totalTokens;
    stats.activeCatalogTokens = cutoff.totalTokens;
    stats.truncatedCount = cutoff.truncated.length;
    stats.truncatedSkills = cutoff.truncated;
  } else if (setup === "static-index") {
    const libDir = path.join(homeDir, "skill-library");
    writeSkillSet(libDir, skills);
    const lines = [
      "# Available Skills Index",
      "",
      "Read a skill's SKILL.md only when it clearly applies to the task.",
      ""
    ];
    for (const sk of skills) {
      const fp = path.join(libDir, sk.id, "SKILL.md").replace(/\\/g, "/");
      lines.push(`- ${sk.id} (${fp}): ${sk.description}`);
    }
    const indexMd = lines.join("\n") + "\n";
    fs.writeFileSync(path.join(taskCwd, "AGENTS.md"), indexMd, "utf8");
    fs.writeFileSync(path.join(taskCwd, "CLAUDE.md"), indexMd, "utf8");
    stats.exposedSkillsCount = skills.length;
    stats.agentsMdTokens = estimateTokens(indexMd);
    stats.catalogTokens = stats.agentsMdTokens;
    stats.activeCatalogTokens = stats.agentsMdTokens;
  } else if (setup === "search-first") {
    const skillsDir = path.join(claudeDir, "skills");
    writeSkillSet(skillsDir, skills);
    installAll({ repoRoot, homeDir, onlyAgents: ["claude-code"] });
    if (scaleCfg.vaultOptimize) {
      optimizeVault({
        homeDir,
        agent: "claude-code",
        keepHot: scaleCfg.keepHot || 15,
        slimFrontmatter: true,
        dryRun: false
      });
    }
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

    const activeEntries = listSkillDirs(skillsDir).sort((a, b) => a.slug.localeCompare(b.slug));
    const activeTokens = activeEntries.reduce(
      (sum, e) => sum + estimateCatalogEntryTokens(e.name, e.skillMd, e.description),
      0
    );
    const cutoff = computeAlphabeticalCutoff(activeEntries, scaleCfg.budgetLimit || 20000);
    stats.exposedSkillsCount = activeEntries.length;
    stats.catalogTokens = activeTokens;
    stats.activeCatalogTokens = activeTokens;
    stats.indexedSkillsCount = Number(index.countsByKind?.skill ?? index.docCount ?? 0);
    stats.truncatedCount = cutoff.truncated.length;
    stats.truncatedSkills = cutoff.truncated;
  } else {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw new Error(`Unknown setup: ${setup}`);
  }

  return {
    tempRoot,
    homeDir,
    taskCwd,
    auditPath: path.join(homeDir, ".claude", "skills", "search-first", "hook", "audit-events.jsonl"),
    stats,
    skills,
    cleanup() {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  };
}

function collectToolCalls(parsed) {
  const calls = [];
  if (Array.isArray(parsed?.toolCalls)) calls.push(...parsed.toolCalls);
  if (Array.isArray(parsed?.tool_calls)) calls.push(...parsed.tool_calls);
  if (Array.isArray(parsed?.messages)) {
    for (const msg of parsed.messages) {
      if (Array.isArray(msg?.content)) {
        for (const block of msg.content) {
          if (block?.type === "tool_use" && block?.name) {
            calls.push({ name: block.name, input: block.input || {} });
          }
        }
      }
    }
  }
  return calls;
}

/**
 * Extracts actually-loaded skills strictly from tool/CLI invocation logs (never prose claims).
 * Scouting via `search_capabilities` does NOT count as a load.
 */
export function extractLoadedSkillsFromRun(parsed = {}, { auditEvents = [] } = {}) {
  const loaded = new Set();
  const addId = (raw) => {
    const clean = String(raw || "").trim().replace(/^["']|["']$/g, "");
    if (!clean || clean === "search-first") return;
    loaded.add(clean);
  };

  for (const call of collectToolCalls(parsed)) {
    const tool = String(call?.name || call?.tool_name || "");
    const input = call?.input || call?.tool_input || {};

    if (/search_capabilities$/i.test(tool)) {
      continue; // Scouting titles is NOT loading a SKILL.md
    }
    if (/get_skill_instructions$/i.test(tool)) {
      if (Array.isArray(input.skill_ids)) {
        for (const sid of input.skill_ids) addId(sid);
      }
      if (input.skill_id) addId(input.skill_id);
      continue;
    }
    if (/^(?:Read|read_file)$/i.test(tool)) {
      const fp = String(input.file_path || input.path || input.Path || "").replace(/\\/g, "/");
      const m = fp.match(/\/([^/]+)\/SKILL\.md$/i);
      if (m) addId(m[1]);
      continue;
    }
    if (/^(?:Bash|run_command)$/i.test(tool)) {
      const cmd = String(input.command || input.CommandLine || input.cmd || "");
      const readMatch = cmd.match(/\bsearch-first\s+read\s+([^|;&>\r\n]+)/i);
      if (readMatch) {
        for (const tok of readMatch[1].trim().split(/\s+/)) {
          if (!tok || tok.startsWith("--")) break;
          addId(tok);
        }
      }
      const catMatches = cmd.matchAll(/(?:^|[\s"'\\])([^/\s"'\\]+)[/\\]SKILL\.md\b/gi);
      for (const m of catMatches) {
        if (/\b(?:cat|type|Get-Content|head|sed|node)\b/i.test(cmd)) addId(m[1]);
      }
    }
  }

  for (const ev of auditEvents || []) {
    if (ev?.event === "skill_read" && ev?.skill) addId(ev.skill);
  }

  return [...loaded].sort();
}

export function snapshotWorkspace(rootDir) {
  const map = new Map();
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        if (rel === "AGENTS.md" || rel === "CLAUDE.md" || rel === ".mcp.json") continue;
        const hash = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
        map.set(rel, hash);
      }
    }
  };
  walk(rootDir);
  return map;
}

function diffSnapshots(before, after) {
  const changed = [];
  for (const [k, v] of after.entries()) {
    if (!before.has(k) || before.get(k) !== v) changed.push(k);
  }
  for (const k of before.keys()) {
    if (!after.has(k)) changed.push(k);
  }
  return changed.sort();
}

function verifyBenchmarkTask({ task, env, parsed, cliError, beforeSnap }) {
  if (cliError || !parsed || typeof parsed !== "object") {
    return {
      status: "unverified",
      passed: false,
      checks: [],
      reason: cliError || "Missing or unparseable CLI JSON output"
    };
  }

  const v = task.verify || {};
  const checks = [];

  if (v.useSkillContract) {
    const sk = env.skills.find((s) => s.id === v.useSkillContract);
    if (!sk) {
      return { status: "unverified", passed: false, checks: [], reason: `Skill fixture missing: ${v.useSkillContract}` };
    }
    const parsedContract = parseSkillContract(sk.content, { skillId: sk.id });
    if (!parsedContract.hasContract || !parsedContract.valid || !parsedContract.contract) {
      return { status: "unverified", passed: false, checks: [], reason: `Invalid contract on ${sk.id}` };
    }
    const vr = verifySkillContract(
      {
        skillId: sk.id,
        contract: parsedContract.contract,
        contractHash: parsedContract.contractHash,
        skillHash: parsedContract.skillHash
      },
      { cwd: env.taskCwd, allowCommands: true }
    );
    const engineChecks = (vr.checks || []).filter((c) => c.kind === "engine");
    checks.push(...engineChecks);
    if (engineChecks.length === 0) {
      return { status: "unverified", passed: false, checks, reason: `No engine checks in ${sk.id}` };
    }
  }

  if (Array.isArray(v.extraEngineChecks) && v.extraEngineChecks.length > 0) {
    const vr = verifySkillContract(
      {
        skillId: `bench-check-${task.id}`,
        contract: { version: "1.0", triggers: {}, anti_triggers: {}, verify: v.extraEngineChecks }
      },
      { cwd: env.taskCwd, allowCommands: true }
    );
    checks.push(...(vr.checks || []).filter((c) => c.kind === "engine"));
  }

  if (v.expectNoWorkspaceChanges) {
    const afterSnap = snapshotWorkspace(env.taskCwd);
    const diffs = diffSnapshots(beforeSnap, afterSnap);
    checks.push({
      id: "no-workspace-changes",
      kind: "engine",
      type: "no_mutation",
      required: true,
      status: diffs.length === 0 ? "pass" : "fail",
      evidence: diffs.length === 0 ? "Workspace unchanged" : `Unexpected mutations: ${diffs.join(", ")}`
    });
  }

  if (v.responsePattern) {
    const ok = new RegExp(v.responsePattern, "im").test(String(parsed.result || ""));
    checks.push({
      id: "response-pattern",
      kind: "engine",
      type: "response_matches",
      required: true,
      status: ok ? "pass" : "fail",
      evidence: ok ? `Matched /${v.responsePattern}/` : `Pattern /${v.responsePattern}/ missing in result`
    });
  }

  if (checks.length === 0) {
    return { status: "unverified", passed: false, checks, reason: "No verification checks configured" };
  }
  const hasFail = checks.some((c) => c.status === "fail");
  const hasUnv = checks.some((c) => c.status === "unverifiable");
  const status = hasFail ? "fail" : hasUnv ? "unverified" : "pass";
  return { status, passed: status === "pass", checks, reason: null };
}

export function normalizeUsage(parsed) {
  const u = parsed?.usage || {};
  const inputTokens = Number(u.input_tokens || 0);
  const outputTokens = Number(u.output_tokens || 0);
  const cacheCreateTokens = Number(u.cache_creation_input_tokens || 0);
  const cacheReadTokens = Number(u.cache_read_input_tokens || 0);
  const rawTokens = inputTokens + outputTokens + cacheCreateTokens + cacheReadTokens;
  // Relative billed-equivalent weighting (Sonnet-class ratio: 1x input, 1.25x cache write, 0.1x cache read, 5x output)
  const billedEquivTokens = Math.round(
    inputTokens + cacheCreateTokens * 1.25 + cacheReadTokens * 0.1 + outputTokens * 5
  );
  return {
    inputTokens,
    outputTokens,
    cacheCreateTokens,
    cacheReadTokens,
    rawTokens,
    billedEquivTokens,
    costUsd: Number(parsed?.total_cost_usd || 0),
    durationMs: Number(parsed?.duration_ms || 0)
  };
}

function setsEqual(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

export function computeSetupMetrics(trials) {
  const total = trials.length;
  const posTrials = trials.filter((t) => t.expectedSkills.length > 0);
  const zeroTrials = trials.filter((t) => t.expectedSkills.length === 0);

  const posRecalled = posTrials.filter((t) => t.expectedSkills.every((e) => t.loadedSkills.includes(e))).length;
  const exactMatches = trials.filter((t) => setsEqual(t.loadedSkills, t.expectedSkills)).length;
  const totalFalseLoads = trials.reduce(
    (sum, t) => sum + t.loadedSkills.filter((id) => !t.expectedSkills.includes(id)).length,
    0
  );
  const zeroFalseActivated = zeroTrials.filter((t) => t.loadedSkills.length > 0).length;
  const passedCount = trials.filter((t) => t.passed).length;
  const unverifiedCount = trials.filter((t) => t.status === "unverified").length;

  return {
    trials: total,
    correctSkillLoadRecall: posTrials.length ? Number((posRecalled / posTrials.length).toFixed(4)) : null,
    exactMatchRate: total ? Number((exactMatches / total).toFixed(4)) : null,
    totalFalseLoads,
    meanFalseLoadsPerTask: total ? Number((totalFalseLoads / total).toFixed(4)) : 0,
    zeroSkillFalseActivationRate: zeroTrials.length ? Number((zeroFalseActivated / zeroTrials.length).toFixed(4)) : null,
    taskPassRate: total ? Number((passedCount / total).toFixed(4)) : null,
    unverifiedCount,
    totalRawTokens: trials.reduce((sum, t) => sum + t.usage.rawTokens, 0),
    totalBilledEquivTokens: trials.reduce((sum, t) => sum + t.usage.billedEquivTokens, 0),
    totalCostUsd: Number(trials.reduce((sum, t) => sum + t.usage.costUsd, 0).toFixed(6)),
    avgDurationMs: total ? Math.round(trials.reduce((sum, t) => sum + t.usage.durationMs, 0) / total) : 0
  };
}

function invokeClaudeCli({ claudeBin, claudeArgsPrefix = [], model, maxTurns, prompt, cwd, env, timeoutMs = 120_000 }) {
  const args = [
    ...claudeArgsPrefix,
    "-p",
    prompt,
    "--output-format",
    "json",
    "--max-turns",
    String(maxTurns)
  ];
  if (model) args.push("--model", model);

  let bin = claudeBin;
  let finalArgs = args;
  if (/\.(?:mjs|cjs|js)$/i.test(bin)) {
    finalArgs = [bin, ...args];
    bin = process.execPath;
  }

  try {
    const stdout = execFileSync(bin, finalArgs, {
      cwd,
      env,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const trimmed = String(stdout || "").trim();
    if (!trimmed) return { parsed: null, error: "Empty stdout from CLI" };
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    const parsed = JSON.parse(lines[lines.length - 1]);
    return { parsed, error: null };
  } catch (err) {
    return {
      parsed: null,
      error: err?.code === "ENOENT"
        ? `CLI binary not found: ${claudeBin}`
        : `CLI exited non-zero or failed: ${String(err?.stderr || err?.message || err).trim().slice(0, 240)}`
    };
  }
}

export async function runActivationBenchmark({
  specPath = DEFAULT_SPEC_PATH,
  repoRoot = DEFAULT_REPO_ROOT,
  dryRun = false,
  scales = ["S", "L"],
  setups = ["native", "static-index", "search-first"],
  taskIds = null,
  repeats = 3,
  model = "",
  maxTurns = 6,
  claudeBin = "claude",
  claudeArgsPrefix = [],
  envExtra = null,
  timeoutMs = 120_000
} = {}) {
  const spec = loadActivationBenchSpec(specPath);
  const selectedTasks = taskIds?.length
    ? spec.tasks.filter((t) => taskIds.includes(t.id))
    : spec.tasks;

  if (dryRun) {
    const environments = [];
    for (const scaleKey of scales) {
      for (const setup of setups) {
        const envObj = prepareTrialEnvironment({ spec, scaleKey, setup, repoRoot });
        try {
          environments.push(envObj.stats);
        } finally {
          envObj.cleanup();
        }
      }
    }
    return {
      version: spec.version,
      dryRun: true,
      liveCalls: 0,
      plannedMatrixCalls: setups.length * scales.length * selectedTasks.length * Math.max(1, repeats),
      environments,
      summaries: [],
      trials: []
    };
  }

  const trials = [];
  const summaries = [];
  const runRepeats = Math.max(1, Number(repeats) || 1);

  for (const scaleKey of scales) {
    for (const setup of setups) {
      const cellTrials = [];
      for (const task of selectedTasks) {
        for (let r = 1; r <= runRepeats; r++) {
          const envObj = prepareTrialEnvironment({ spec, scaleKey, setup, repoRoot, task });
          try {
            const beforeSnap = snapshotWorkspace(envObj.taskCwd);
            const extra = typeof envExtra === "function" ? envExtra({ scale: scaleKey, setup, task, repeat: r }) : (envExtra || {});
            const procEnv = {
              ...process.env,
              HOME: envObj.homeDir,
              USERPROFILE: envObj.homeDir,
              SEARCH_FIRST_HOME: envObj.homeDir,
              ...extra
            };
            const { parsed, error } = invokeClaudeCli({
              claudeBin,
              claudeArgsPrefix,
              model,
              maxTurns,
              prompt: task.prompt,
              cwd: envObj.taskCwd,
              env: procEnv,
              timeoutMs
            });
            const auditEvents = fs.existsSync(envObj.auditPath) ? readAuditEvents(envObj.auditPath, { limit: 200 }) : [];
            const loadedSkills = parsed ? extractLoadedSkillsFromRun(parsed, { auditEvents }) : [];
            const verdict = verifyBenchmarkTask({ task, env: envObj, parsed, cliError: error, beforeSnap });
            const trial = {
              scale: scaleKey,
              setup,
              taskId: task.id,
              bucket: task.bucket,
              repeat: r,
              expectedSkills: task.expectedSkills,
              loadedSkills,
              status: verdict.status,
              passed: verdict.passed,
              checks: verdict.checks,
              reason: verdict.reason,
              usage: normalizeUsage(parsed)
            };
            cellTrials.push(trial);
            trials.push(trial);
          } finally {
            envObj.cleanup();
          }
        }
      }
      summaries.push({ scale: scaleKey, setup, ...computeSetupMetrics(cellTrials) });
    }
  }

  return {
    version: spec.version,
    dryRun: false,
    liveCalls: trials.length,
    model: model || "(default)",
    repeats: runRepeats,
    summaries,
    trials
  };
}

export function parseBenchCliArgs(argv = []) {
  const getVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  };
  const scaleArg = getVal("--scale");
  const setupsArg = getVal("--setups");
  const taskArg = getVal("--task");
  const repeatsArg = getVal("--repeats");
  const maxTurnsArg = getVal("--max-turns");
  return {
    dryRun: argv.includes("--dry-run"),
    json: argv.includes("--json"),
    scales: !scaleArg || scaleArg === "all" ? ["S", "L"] : scaleArg.split(",").map((s) => s.trim()).filter(Boolean),
    setups: setupsArg ? setupsArg.split(",").map((s) => s.trim()).filter(Boolean) : ["native", "static-index", "search-first"],
    taskIds: taskArg ? taskArg.split(",").map((s) => s.trim()).filter(Boolean) : null,
    repeats: repeatsArg ? Math.max(1, Number(repeatsArg) || 1) : 3,
    maxTurns: maxTurnsArg ? Math.max(1, Number(maxTurnsArg) || 6) : 6,
    model: getVal("--model") || "",
    claudeBin: getVal("--claude-bin") || "claude",
    outFile: getVal("--out")
  };
}

export async function runActivationBenchCli(argv = [], { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const opts = parseBenchCliArgs(argv);
  const report = await runActivationBenchmark({
    repoRoot,
    dryRun: opts.dryRun,
    scales: opts.scales,
    setups: opts.setups,
    taskIds: opts.taskIds,
    repeats: opts.repeats,
    maxTurns: opts.maxTurns,
    model: opts.model,
    claudeBin: opts.claudeBin
  });
  if (opts.outFile) {
    fs.writeFileSync(path.resolve(opts.outFile), JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.dryRun) {
    console.log(`Activation Benchmark [DRY RUN] | liveCalls=0 | plannedMatrixCalls=${report.plannedMatrixCalls}`);
    for (const e of report.environments) {
      console.log(
        `  scale=${e.scale} | setup=${e.setup.padEnd(12)} | totalSkills=${String(e.totalSkills).padStart(3)} | exposed=${String(e.exposedSkillsCount).padStart(3)} | catalogTok=${String(e.catalogTokens).padStart(5)} | activeTok=${String(e.activeCatalogTokens).padStart(5)} | indexed=${String(e.indexedSkillsCount).padStart(3)} | truncated=${e.truncatedCount}`
      );
    }
  } else {
    console.log(`Activation Benchmark | liveCalls=${report.liveCalls} | repeats=${report.repeats} | model=${report.model}`);
    for (const s of report.summaries) {
      console.log(
        `  scale=${s.scale} | setup=${s.setup.padEnd(12)} | recall=${s.correctSkillLoadRecall} | exact=${s.exactMatchRate} | falseLoads=${s.totalFalseLoads} | zeroFP=${s.zeroSkillFalseActivationRate} | pass=${s.taskPassRate} | unverified=${s.unverifiedCount} | rawTok=${s.totalRawTokens} | billedTok=${s.totalBilledEquivTokens} | usd=${s.totalCostUsd}`
      );
    }
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runActivationBenchCli(process.argv.slice(2)).catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
