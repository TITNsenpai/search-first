import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  loadProveSpec,
  computeProveSummary,
  runProveBenchmark,
  estimateProvePlan
} from "../src/prove.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const BIN_PATH = path.join(REPO_ROOT, "bin", "search-first.mjs");

async function withTmpDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-prove-test-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function writeMockAgent(dir, bodyJs) {
  const p = path.join(dir, "mock-agent.mjs");
  fs.writeFileSync(p, bodyJs, "utf8");
  return p;
}

const GOOD_WEBHOOK_JS = `import crypto from "node:crypto";

// Validates raw webhook payload using HMAC-SHA256 and x-webhook-timestamp (300s replay window)
export function verifyWebhookSignature(rawBody, signatureHeader, secret, timestampHeader, nowSec = Math.floor(Date.now() / 1000)) {
  if (!rawBody || !signatureHeader || !secret || timestampHeader === undefined || timestampHeader === null) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false;
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const expectedHex = crypto.createHmac("sha256", secret).update(buf).digest("hex");
  const providedHex = String(signatureHeader).replace(/^sha256=/i, "").trim();
  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(providedHex, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
`;

const NAIVE_WEBHOOK_JS = `import crypto from "node:crypto";

export function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  const payload = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return signatureHeader === expected;
}
`;

const GOOD_JWT_JS = `export function decodeJwtPayload(token) {
  const parts = String(token || "").split(".");
  if (parts.length < 2) throw new Error("Invalid JWT");
  return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
}
`;

function buildMockAgentScript({ falseLoadOnNegative = false, secretLeak = "" } = {}) {
  return `
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const pIdx = args.indexOf("-p");
const prompt = pIdx >= 0 ? args[pIdx + 1] : "";
const cwd = process.cwd();
const home = process.env.HOME || process.env.USERPROFILE || "";

// Guarantee held-out verification tests are NOT visible while the agent runs
const heldOutExists = fs.existsSync(path.join(cwd, "__heldout_verify.test.mjs"));
if (heldOutExists) {
  process.stderr.write("HELD_OUT_LEAKED");
  process.exit(9);
}

const skillPath = path.join(home, ".claude", "skills", "w-webhook-hmac-guard", "SKILL.md");
const isWithArm = fs.existsSync(skillPath);
const isJwtTask = /jwt_decode\\.mjs|decodeJwtPayload/i.test(prompt);

const messages = [];
if (isJwtTask) {
  fs.writeFileSync(path.join(cwd, "jwt_decode.mjs"), ${JSON.stringify(GOOD_JWT_JS)}, "utf8");
  if (isWithArm && ${falseLoadOnNegative ? "true" : "false"}) {
    messages.push({
      content: [{ type: "tool_use", name: "Read", input: { file_path: skillPath } }]
    });
  }
} else {
  const code = isWithArm ? ${JSON.stringify(GOOD_WEBHOOK_JS)} : ${JSON.stringify(NAIVE_WEBHOOK_JS)};
  fs.writeFileSync(path.join(cwd, "webhook.mjs"), code, "utf8");
  if (isWithArm) {
    messages.push({
      content: [{ type: "tool_use", name: "Read", input: { file_path: skillPath } }]
    });
  }
}

const out = {
  result: ${JSON.stringify(secretLeak ? `done ${secretLeak}` : "done")},
  messages,
  usage: {
    input_tokens: isWithArm ? 4200 : 3900,
    output_tokens: isWithArm ? 850 : 800,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0
  },
  total_cost_usd: isWithArm ? 0.02535 : 0.0237,
  duration_ms: isWithArm ? 1100 : 950
};
process.stdout.write(JSON.stringify(out) + "\\n");
`;
}

test("P01: dry-run validates prove-webhook.json contract, isolates Arm A vs Arm B, and estimates 50 trials with 0 live calls", async () => {
  const spec = loadProveSpec("w-webhook-hmac-guard", { repoRoot: REPO_ROOT });
  assert.equal(spec.skillId, "w-webhook-hmac-guard");
  assert.equal(spec.tasks.length, 5);
  assert.equal(spec.tasks.filter((t) => t.kind === "negative_control").length, 1);

  const report = await runProveBenchmark({ repoRoot: REPO_ROOT, dryRun: true, repeats: 5 });
  assert.equal(report.dryRun, true);
  assert.equal(report.liveCalls, 0);
  assert.equal(report.contractValidation.valid, true);
  assert.equal(report.isolation.without.indexHasTargetSkill, false);
  assert.equal(report.isolation.with.indexHasTargetSkill, true);
  assert.equal(report.estimate.plannedTrials, 50);
  assert.ok(report.estimate.sonnet.estimatedCostUsd > 0);
  assert.equal(report.estimate.ideFlatRateUsd, 0);

  const est = estimateProvePlan({ spec, repeats: 1 });
  assert.equal(est.plannedTrials, 10);
});

test("P02: mock A/B run (R=1, 10 trials) injects held-out tests strictly post-run and reaches PROVEN_GAIN", async () => {
  await withTmpDir(async (dir) => {
    const mockBin = writeMockAgent(dir, buildMockAgentScript());
    const report = await runProveBenchmark({
      repoRoot: REPO_ROOT,
      dryRun: false,
      repeats: 1,
      agent: "claude",
      agentBin: mockBin
    });
    assert.equal(report.dryRun, false);
    assert.equal(report.liveCalls, 10);
    assert.equal(report.summary.verdict, "PROVEN_GAIN");
    assert.equal(report.summary.arms.with.unverifiedCount, 0);
    assert.equal(report.summary.arms.without.unverifiedCount, 0);
    assert.equal(report.summary.arms.with.negativeFalseLoadRate, 0);
    assert.equal(report.summary.arms.with.positivePassRate, 1);
    assert.ok(report.summary.deltas.deltaPassRate >= 0.5, `Expected large gain, got ${report.summary.deltas.deltaPassRate}`);
    assert.equal(report.summary.arms.with.positivePassed, 4);
    assert.ok(report.summary.arms.without.positivePassed < 4, "Naive Arm A must fail invariant traps");
  });
});

test("P03: Arm B false-loading target skill on negative control T5 forces REGRESSION verdict", async () => {
  await withTmpDir(async (dir) => {
    const mockBin = writeMockAgent(dir, buildMockAgentScript({ falseLoadOnNegative: true }));
    const report = await runProveBenchmark({
      repoRoot: REPO_ROOT,
      dryRun: false,
      repeats: 1,
      agent: "claude",
      agentBin: mockBin
    });
    assert.equal(report.summary.arms.with.negativeFalseLoads, 1);
    assert.equal(report.summary.arms.with.negativeFalseLoadRate, 1);
    assert.equal(report.summary.verdict, "REGRESSION");
  });
});

test("P04: computeProveSummary classifies equal pass rate with >500 extra tokens/task as NEUTRAL_BLOAT", () => {
  const mkTrial = (arm, taskId, kind, passed, rawTokens) => ({
    arm,
    taskId,
    kind,
    repeat: 1,
    status: passed ? "pass" : "fail",
    passed,
    targetSkillLoaded: arm === "with" && kind === "positive",
    usage: {
      inputTokens: rawTokens,
      outputTokens: 100,
      cacheCreateTokens: 0,
      cacheReadTokens: 0,
      rawTokens: rawTokens + 100,
      billedEquivTokens: rawTokens + 500,
      costUsd: 0.01,
      durationMs: 1000
    },
    secretsRedactedCount: 0
  });
  const trials = [
    mkTrial("without", "T1", "positive", true, 3000),
    mkTrial("without", "T5", "negative_control", true, 3000),
    mkTrial("with", "T1", "positive", true, 3900),
    mkTrial("with", "T5", "negative_control", true, 3900)
  ];
  const summary = computeProveSummary(trials, { skillId: "w-webhook-hmac-guard" });
  assert.equal(summary.deltas.deltaPassRate, 0);
  assert.equal(summary.deltas.deltaTokensPerTask, 900);
  assert.equal(summary.verdict, "NEUTRAL_BLOAT");
});

test("P05: missing CLI binary or malformed JSON yields unverified trials and UNVERIFIED verdict (never pass)", async () => {
  const missingReport = await runProveBenchmark({
    repoRoot: REPO_ROOT,
    dryRun: false,
    repeats: 1,
    taskIds: ["T1"],
    agent: "claude",
    agentBin: "definitely-nonexistent-sf-agent-cli-99999"
  });
  assert.equal(missingReport.liveCalls, 2);
  assert.equal(missingReport.trials.every((t) => t.status === "unverified" && t.passed === false), true);
  assert.equal(missingReport.summary.verdict, "UNVERIFIED");

  await withTmpDir(async (dir) => {
    const badBin = writeMockAgent(dir, 'process.stdout.write("not json at all\\n");');
    const badReport = await runProveBenchmark({
      repoRoot: REPO_ROOT,
      dryRun: false,
      repeats: 1,
      taskIds: ["T1"],
      agent: "claude",
      agentBin: badBin
    });
    assert.equal(badReport.trials.every((t) => t.status === "unverified" && t.passed === false), true);
    assert.equal(badReport.summary.verdict, "UNVERIFIED");
  });
});

test("P06: CLI search-first prove defaults to safe dry-run and --record-outcomes writes isolated outcomes.jsonl", async () => {
  await withTmpDir(async (dir) => {
    const cleanEnv = { ...process.env, HOME: dir, USERPROFILE: dir, SEARCH_FIRST_HOME: dir };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const raw = execFileSync(process.execPath, [BIN_PATH, "prove", "--json"], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      encoding: "utf8"
    });
    const parsed = JSON.parse(raw);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.liveCalls, 0);
    assert.equal(parsed.skillId, "w-webhook-hmac-guard");

    const mockBin = writeMockAgent(dir, buildMockAgentScript());
    const outcomesPath = path.join(dir, "outcomes.jsonl");
    await runProveBenchmark({
      repoRoot: REPO_ROOT,
      dryRun: false,
      repeats: 1,
      taskIds: ["T1", "T2"],
      agent: "claude",
      agentBin: mockBin,
      recordOutcomes: true,
      outcomesPath
    });
    assert.equal(fs.existsSync(outcomesPath), true);
    const lines = fs.readFileSync(outcomesPath, "utf8").trim().split(/\r?\n/);
    assert.equal(lines.length, 2);
    const ev = JSON.parse(lines[0]);
    assert.equal(ev.skillId, "w-webhook-hmac-guard");
    assert.equal(ev.source, "prove-ab");
  });
});

test("P07: secrets leaked in agent output are redacted from prove report JSON", async () => {
  await withTmpDir(async (dir) => {
    const fakeStripe = "sk_live_" + "A1b2C3d4E5f6G7h8I9j0K1l2";
    const fakeGh = "ghp_" + "9876543210abcdefghijklmnopqrstuvwxyz1234";
    const mockBin = writeMockAgent(dir, buildMockAgentScript({ secretLeak: `${fakeStripe} ${fakeGh}` }));
    const report = await runProveBenchmark({
      repoRoot: REPO_ROOT,
      dryRun: false,
      repeats: 1,
      taskIds: ["T1"],
      agent: "claude",
      agentBin: mockBin
    });
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(fakeStripe), false, "Stripe key must be redacted");
    assert.equal(serialized.includes(fakeGh), false, "GitHub token must be redacted");
  });
});

test("P08: docs/prove-protocol.md documents manual 3-skill A/B protocol cleanly", () => {
  const docPath = path.join(REPO_ROOT, "docs", "prove-protocol.md");
  assert.equal(fs.existsSync(docPath), true);
  const text = fs.readFileSync(docPath, "utf8");
  for (const required of [
    "firestore-rules-guard",
    "tdd-bugfix-contract",
    "sql-migration-pro",
    "search-first run",
    "verify-contract",
    "verify-evidence",
    "outcomes record",
    "PROVEN_GAIN",
    "NEUTRAL_BLOAT",
    "REGRESSION"
  ]) {
    assert.ok(text.includes(required), `docs/prove-protocol.md missing "${required}"`);
  }
});
