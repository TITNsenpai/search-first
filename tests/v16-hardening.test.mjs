import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { detectInflectionPoint } from "../src/jit.mjs";
import * as secMod from "../src/security.mjs";
import { parseSkillContract, verifySkillContract } from "../src/contracts.mjs";
import { createMcpHandler } from "../src/mcp_server.mjs";
import { runDoctor } from "../src/doctor.mjs";
import * as auditorMod from "../src/auditor.mjs";
import * as installerMod from "../src/installer.mjs";
import { SEARCH_FIRST_VERSION } from "../src/capsule.mjs";
import { scanCapabilities } from "../src/indexer.mjs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI_PATH = path.join(REPO_ROOT, "bin", "search-first.mjs");

function makeIsolatedEnv(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sf161-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const cwd = path.join(base, "project");
  const homeDir = path.join(base, "home");
  const dataDir = path.join(base, "data");
  const skillsDir = path.join(homeDir, ".agents", "skills");
  for (const d of [cwd, homeDir, dataDir, skillsDir]) fs.mkdirSync(d, { recursive: true });

  const cli = (...args) =>
    spawnSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        SEARCH_FIRST_HOME: homeDir,
        SEARCH_FIRST_DATA_DIR: dataDir,
        NOCA_SKILLS_DIR: ""
      }
    });

  return { base, cwd, homeDir, dataDir, skillsDir, cli };
}

test("JIT1: exitCode=0 suppresses false-positive tool_failure on printed error words while Antigravity PostToolUse parses exit codes", (t) => {
  const { cwd, homeDir } = makeIsolatedEnv(t);

  // 1. Direct detectInflectionPoint check: exitCode 0 with printed doc words must NOT trigger tool_failure
  const okDocPrint = detectInflectionPoint(
    {
      toolName: "run_command",
      command: "gh api repos/o/r/contents/docs/verification.md",
      exitCode: 0,
      isError: false,
      output: "Command exited with code 0.\n\nIt exits 1 with FAIL guard:pay and TypeError: sample text"
    },
    {}
  );
  assert.equal(okDocPrint?.triggerType, null, "exitCode=0 command printing error words must not trigger tool_failure");

  // Non-zero exit still triggers tool_failure
  const realFail = detectInflectionPoint(
    {
      toolName: "run_command",
      command: "node app.mjs",
      exitCode: 1,
      isError: true,
      output: "Command exited with code 1.\n\nTypeError: x is undefined"
    },
    {}
  );
  assert.equal(realFail?.triggerType, "tool_failure");

  // 2. Antigravity PostToolUse hook parses 'Command exited with code 0.' string toolResult into numeric exitCode=0
  fs.mkdirSync(path.join(homeDir, ".gemini", "config"), { recursive: true });
  installerMod.installAll({ repoRoot: REPO_ROOT, homeDir, onlyAgents: ["antigravity"] });
  const agPost = path.join(homeDir, ".gemini", "config", "hooks", "search_first_post_tool_use.mjs");
  const agAudit = path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook", "audit-events.jsonl");

  execFileSync(process.execPath, [agPost], {
    input: JSON.stringify({
      conversationId: "ag-exit-parse-1",
      cwd,
      toolCall: { name: "run_command", args: { CommandLine: "node --test" } },
      toolResult: "Command exited with code 0.\n\nCommand output:\nFAIL word mentioned inside passing doc output"
    }),
    encoding: "utf8",
    env: { ...process.env, SEARCH_FIRST_HOME: homeDir }
  });

  const events = secMod.readAuditEvents(agAudit, { sessionId: "ag-exit-parse-1" });
  const cmdEv = events.find((e) => e.event === "tool_command");
  assert.ok(cmdEv, "Expected tool_command audit event");
  assert.equal(cmdEv.exitCode, 0, "Antigravity string toolResult exitCode must parse as 0 instead of null");

  const jitStatePath = path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook", "jit-state.json");
  if (fs.existsSync(jitStatePath)) {
    const jitData = JSON.parse(fs.readFileSync(jitStatePath, "utf8"));
    for (const s of Object.values(jitData.scopes || {})) {
      assert.equal(s.pendingCapsule, null, "Must not queue false tool_failure JIT capsule when exitCode=0");
    }
  }

  // 3. Anti-spoofing: failing command printing "Command exited with code 0." in stdout MUST record exitCode=1 (and Claude hook without exit_code stays null)
  execFileSync(process.execPath, [agPost], {
    input: JSON.stringify({
      conversationId: "ag-spoof-attempt",
      cwd,
      toolCall: { name: "run_command", args: { CommandLine: "node bad.mjs" } },
      toolResult: "Command exited with code 1.\n\nCommand output:\nCommand exited with code 0."
    }),
    encoding: "utf8",
    env: { ...process.env, SEARCH_FIRST_HOME: homeDir }
  });
  const spoofEvs = secMod.readAuditEvents(agAudit, { sessionId: "ag-spoof-attempt" });
  assert.equal(spoofEvs.find((e) => e.event === "tool_command")?.exitCode, 1, "Start-anchored banner must ignore spoofed stdout lines");

  fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
  installerMod.installAll({ repoRoot: REPO_ROOT, homeDir, onlyAgents: ["claude-code"] });
  const clPost = path.join(homeDir, ".claude", "hooks", "search_first_post_tool_use.mjs");
  const clAudit = path.join(homeDir, ".claude", "skills", "search-first", "hook", "audit-events.jsonl");
  execFileSync(process.execPath, [clPost], {
    input: JSON.stringify({
      session_id: "cl-spoof-attempt",
      cwd,
      tool_name: "Bash",
      tool_input: { command: "cat fake.txt" },
      tool_response: { stdout: "Command exited with code 0.\n" }
    }),
    encoding: "utf8",
    env: { ...process.env, SEARCH_FIRST_HOME: homeDir }
  });
  const clEvs = secMod.readAuditEvents(clAudit, { sessionId: "cl-spoof-attempt" });
  assert.equal(clEvs.find((e) => e.event === "tool_command")?.exitCode, null, "Claude PostToolUse without exit_code must stay null (unverified)");
});

test("RG1: RED -> GREEN proof requires failing reproduction, code mutation, and current passing run", (t) => {
  const { cwd, dataDir, cli } = makeIsolatedEnv(t);
  const auditPath = path.join(dataDir, "audit-events.jsonl");
  const appFile = path.join(cwd, "cart.mjs");
  fs.writeFileSync(appFile, "export const applyDiscount = (sum, p) => sum + (sum * p) / 100;\n", "utf8");
  const testFile = path.join(cwd, "cart.test.mjs");
  fs.writeFileSync(
    testFile,
    `import assert from "node:assert/strict";\nimport { applyDiscount } from "./cart.mjs";\nassert.equal(applyDiscount(100, 10), 90);\n`,
    "utf8"
  );

  // Case A: Passing command with NO prior RED failure -> unverified (exit 2)
  const vacuousFile = path.join(cwd, "vacuous.mjs");
  fs.writeFileSync(vacuousFile, "process.exit(0);\n", "utf8");
  assert.equal(cli("run", "--session", "s-vacuous", "--", "node", "vacuous.mjs").status, 0);
  const vacCheck = cli("verify-evidence", "--receipt", "--session", "s-vacuous", "--require-red-green", "node vacuous.mjs");
  assert.equal(vacCheck.status, 2, `Passing without RED must be unverified (exit 2), got: ${vacCheck.stdout}`);
  assert.equal(JSON.parse(vacCheck.stdout).receipt.status, "unverified");

  // Case B: Flaky RED -> GREEN with NO workspace change in between -> unverified
  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node flaky.mjs",
    exitCode: 1,
    isError: true,
    cwd,
    sessionId: "s-flaky",
    source: "cli-runner"
  });
  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node flaky.mjs",
    exitCode: 0,
    isError: false,
    cwd,
    sessionId: "s-flaky",
    source: "cli-runner"
  });
  const flakyCheck = cli("verify-evidence", "--receipt", "--session", "s-flaky", "--require-red-green", "node flaky.mjs");
  assert.equal(flakyCheck.status, 2, "RED -> GREEN without code mutation must stay unverified");

  // Case C: Genuine RED -> fix cart.mjs -> GREEN -> pass (exit 0)
  assert.equal(cli("run", "--session", "s-fix", "--", "node", "cart.test.mjs").status, 1);
  fs.writeFileSync(appFile, "export const applyDiscount = (sum, p) => sum - (sum * p) / 100;\n", "utf8");
  assert.equal(cli("run", "--session", "s-fix", "--", "node", "cart.test.mjs").status, 0);

  const okCheck = cli("verify-evidence", "--receipt", "--session", "s-fix", "--require-red-green", "node cart.test.mjs");
  assert.equal(okCheck.status, 0, `Genuine RED -> edit -> GREEN must pass: ${okCheck.stdout}`);
  const okBody = JSON.parse(okCheck.stdout);
  assert.equal(okBody.complete, true);
  assert.equal(okBody.receipt.status, "pass");

  // Case D: Subsequent edit makes GREEN stale -> unverified (exit 2)
  fs.appendFileSync(appFile, "// untried edit\n", "utf8");
  const staleCheck = cli("verify-evidence", "--receipt", "--session", "s-fix", "--require-red-green", "node cart.test.mjs");
  assert.equal(staleCheck.status, 2, "Post-GREEN edit must invalidate proof as stale/unverified");
});

test("RG2: Contract verify type red_then_green validates in contract parser and enforces RED -> edit -> GREEN via MCP verify_completion", (t) => {
  const { cwd, homeDir, dataDir, skillsDir } = makeIsolatedEnv(t);
  const skillDir = path.join(skillsDir, "strict-bugfix");
  fs.mkdirSync(skillDir, { recursive: true });
  const skillMd = path.join(skillDir, "SKILL.md");
  fs.writeFileSync(
    skillMd,
    `---
name: strict-bugfix
description: "Use when fixing bugs with mandatory RED then GREEN reproduction proof."
---
# Strict Bugfix

Reproduce the bug failing first, fix the root cause, then rerun the test.

\`\`\`yaml contract
version: "1.0"
triggers:
  keywords: ["strict bugfix"]
anti_triggers:
  keywords: ["cooking"]
verify:
  - id: bug-reproduced-and-fixed
    kind: engine
    type: red_then_green
    command: "node --test"
\`\`\`
`,
    "utf8"
  );

  const parsed = parseSkillContract(fs.readFileSync(skillMd, "utf8"), { skillId: "strict-bugfix", filePath: skillMd });
  assert.equal(parsed.valid, true, JSON.stringify(parsed.errors));

  const auditPath = path.join(dataDir, "audit-events.jsonl");
  const srcFile = path.join(cwd, "math.mjs");
  fs.writeFileSync(srcFile, "export const double = (n) => n + n + 1;\n", "utf8");

  // Only GREEN logged -> contract must be unverifiable
  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "mcp-rg",
    source: "cli-runner"
  });
  const withoutRed = verifySkillContract(skillMd, { cwd, auditPath, sessionId: "mcp-rg", skillId: "strict-bugfix" });
  assert.equal(withoutRed.status, "unverifiable");

  // Now log RED -> mutate srcFile -> log GREEN on session mcp-rg-2
  const idx = scanCapabilities({ homeDir, cwd });
  const rpc = createMcpHandler({ homeDir, dataDir, defaultCwd: cwd, index: idx });
  rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "get_skill_instructions", arguments: { skill_id: "strict-bugfix", session_id: "mcp-rg-2" } }
  });
  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 1,
    isError: true,
    cwd,
    sessionId: "mcp-rg-2",
    source: "cli-runner"
  });
  fs.writeFileSync(srcFile, "export const double = (n) => n * 2;\n", "utf8");
  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "mcp-rg-2",
    source: "cli-runner"
  });

  const mcpVer = rpc({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "verify_completion",
      arguments: {
        session_id: "mcp-rg-2",
        include_receipt: true,
        required_skills: ["strict-bugfix"],
        required_red_green: ["node --test"]
      }
    }
  });
  const verPayload = JSON.parse(mcpVer.result.content[0].text);
  assert.equal(verPayload.complete, true, JSON.stringify(verPayload));
  assert.equal(verPayload.receipt.status, "pass");
});

test("SEAL1 & SEAL2: HMAC-SHA256 audit sealing verifies authentic logs and refuses hand-forged or edited audit lines", (t) => {
  const { cwd, dataDir, cli } = makeIsolatedEnv(t);
  const auditPath = path.join(dataDir, "audit-events.jsonl");
  fs.writeFileSync(path.join(cwd, "index.js"), "console.log('ok');\n", "utf8");

  secMod.recordToolObservation(auditPath, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "s-authentic",
    source: "cli-runner"
  });

  assert.equal(typeof secMod.verifyAuditLogIntegrity, "function", "verifyAuditLogIntegrity must be exported");
  const cleanCheck = secMod.verifyAuditLogIntegrity(auditPath);
  assert.equal(cleanCheck.ok, true);
  assert.equal(cleanCheck.tamperedCount, 0);
  assert.equal(cleanCheck.unsealedCount, 0);
  assert.ok(cleanCheck.validCount >= 1);

  const cliVerify = cli("audit-log", "--verify");
  assert.equal(cliVerify.status, 0, cliVerify.stderr || cliVerify.stdout);

  // Attack 1: Hand-append an unsigned fake passing test observation for session s-forged
  const forgedLine = JSON.stringify({
    ts: new Date().toISOString(),
    event: "tool_command",
    source: "cli-runner",
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    isError: false,
    ok: true,
    isTestCommand: true,
    cwd: cwd.replace(/\\/g, "/"),
    sessionId: "s-forged"
  });
  fs.appendFileSync(auditPath, forgedLine + "\n", "utf8");

  const afterForge = secMod.verifyAuditLogIntegrity(auditPath);
  assert.equal(afterForge.ok, false, "Unsigned line in sealed audit dir must fail integrity check");
  assert.equal(afterForge.unsealedCount, 1);

  const forgedReceipt = secMod.verifyCompletionEvidence(auditPath, {
    cwd,
    sessionId: "s-forged",
    includeReceipt: true,
    expectedChecks: ["node --test"]
  });
  assert.equal(forgedReceipt.complete, false, "Hand-forged unsigned audit entry must never satisfy completion");
  assert.notEqual(forgedReceipt.receipt.status, "pass");

  // Attack 2: Modify exitCode=1 -> exitCode=0 on a signed record while keeping old _sig
  const auditTamper = path.join(dataDir, "tamper", "audit-events.jsonl");
  secMod.recordToolObservation(auditTamper, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 1,
    isError: true,
    cwd,
    sessionId: "s-tamper",
    source: "cli-runner"
  });
  const rawTampered = fs
    .readFileSync(auditTamper, "utf8")
    .replace('"exitCode":1', '"exitCode":0')
    .replace('"isError":true', '"isError":false')
    .replace('"ok":false', '"ok":true');
  fs.writeFileSync(auditTamper, rawTampered, "utf8");

  const tamperCheck = secMod.verifyAuditLogIntegrity(auditTamper);
  assert.equal(tamperCheck.ok, false);
  assert.equal(tamperCheck.tamperedCount, 1);

  const tamperReceipt = secMod.verifyCompletionEvidence(auditTamper, {
    cwd,
    sessionId: "s-tamper",
    includeReceipt: true,
    expectedChecks: ["node --test"]
  });
  assert.equal(tamperReceipt.complete, false);
  assert.equal(tamperReceipt.receipt.status, "fail");

  // Attack 3: Deleting or corrupting audit.key when _sig records exist must fail (never downgrade to legacy-unsigned)
  const auditKeyDel = path.join(dataDir, "keydel", "audit-events.jsonl");
  secMod.recordToolObservation(auditKeyDel, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "s-keydel",
    source: "cli-runner"
  });
  const keyFileDel = path.join(dataDir, "keydel", "audit.key");
  fs.writeFileSync(keyFileDel, "corrupt-key\n", "utf8");
  assert.equal(secMod.verifyAuditLogIntegrity(auditKeyDel).ok, false, "Corrupted audit.key must fail verification");
  fs.rmSync(keyFileDel, { force: true });
  assert.equal(secMod.verifyAuditLogIntegrity(auditKeyDel).ok, false, "Deleted audit.key with _sig lines must fail verification");
  const keyDelReceipt = secMod.verifyCompletionEvidence(auditKeyDel, {
    cwd,
    sessionId: "s-keydel",
    includeReceipt: true,
    expectedChecks: ["node --test"]
  });
  assert.equal(keyDelReceipt.complete, false);
  assert.equal(keyDelReceipt.receipt.status, "fail");

  // Upgrade path: Pre-existing v16.0 unsigned audit-events.jsonl (no audit.key) backfills cleanly on first v16.1 write
  const legacyAudit = path.join(dataDir, "legacy-upgrade", "audit-events.jsonl");
  fs.mkdirSync(path.dirname(legacyAudit), { recursive: true });
  fs.writeFileSync(
    legacyAudit,
    JSON.stringify({
      ts: new Date().toISOString(),
      event: "completion_evidence",
      type: "skill_read",
      source: "skill-loader",
      ref: "demo-skill",
      ok: true,
      cwd: cwd.replace(/\\/g, "/"),
      sessionId: "s-upgrade"
    }) + "\n",
    "utf8"
  );
  secMod.recordToolObservation(legacyAudit, {
    toolName: "cli_run",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "s-upgrade",
    source: "cli-runner"
  });
  const upgIntegrity = secMod.verifyAuditLogIntegrity(legacyAudit);
  assert.equal(upgIntegrity.ok, true, JSON.stringify(upgIntegrity));
  assert.equal(upgIntegrity.validCount, 2);
  assert.equal(upgIntegrity.unsealedCount, 0);
});

test("DRIFT1: runDoctor reports version-drift OK after fresh install and flags outdated adapter version", (t) => {
  const { homeDir } = makeIsolatedEnv(t);
  fs.mkdirSync(path.join(homeDir, ".muse"), { recursive: true });
  installerMod.installAll({ repoRoot: REPO_ROOT, homeDir, onlyAgents: ["muse"] });

  const freshDoc = runDoctor({ homeDir });
  const freshDrift = freshDoc.checks.find((c) => c.name === "version-drift");
  assert.ok(freshDrift, "runDoctor must include version-drift check");
  assert.equal(freshDrift.ok, true, freshDrift.detail);
  assert.ok(freshDrift.detail.includes(SEARCH_FIRST_VERSION));

  // Simulate outdated engine/SKILL.md from v15.1.0
  const installedCapsule = path.join(homeDir, ".muse", "skills", "search-first", "engine", "capsule.mjs");
  const oldCap = fs.readFileSync(installedCapsule, "utf8").replace(
    `SEARCH_FIRST_VERSION = "${SEARCH_FIRST_VERSION}"`,
    'SEARCH_FIRST_VERSION = "15.1.0"'
  );
  fs.writeFileSync(installedCapsule, oldCap, "utf8");

  const driftedDoc = runDoctor({ homeDir });
  const driftedCheck = driftedDoc.checks.find((c) => c.name === "version-drift");
  assert.equal(driftedCheck.ok, false, "Outdated installed engine must fail version-drift check");
  assert.match(driftedCheck.detail, /15\.1\.0/);
  assert.match(driftedCheck.detail, /search-first up/i);
});

test("AUD1 & AUD2: auditSkillBundle --strict catches broken links, ../ bundle escapes, orphan/2-hop references, and non-portable frontmatter", (t) => {
  const { skillsDir } = makeIsolatedEnv(t);

  // 1. Defective bundle
  const badDir = path.join(skillsDir, "bad-bundle");
  fs.mkdirSync(path.join(badDir, "references"), { recursive: true });
  fs.writeFileSync(
    path.join(badDir, "SKILL.md"),
    `---
name: bad-bundle
description: "Use when testing strict bundle validator."
context: fork
allowed-tools: Bash
---
# Bad Bundle

Read [Guide A](references/guide-a.md), [Missing](references/missing.md), and [Escape](../outside.md).
`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(badDir, "references", "guide-a.md"),
    "# Guide A\nSee [Hidden Two Hop](two-hop.md).\n",
    "utf8"
  );
  fs.writeFileSync(path.join(badDir, "references", "two-hop.md"), "# Two Hop\nDetails.\n", "utf8");
  fs.writeFileSync(path.join(badDir, "references", "orphan.md"), "# Orphan\nNobody links here.\n", "utf8");

  const strictBad = auditorMod.auditSkillBundle(badDir, { strict: true });
  assert.equal(strictBad.ok, false);
  const defectStr = strictBad.defects.join(" | ");
  assert.match(defectStr, /broken-reference:references\/missing\.md/);
  assert.match(defectStr, /bundle-escape:\.\.\/outside\.md/);
  assert.match(defectStr, /orphan-reference:references\/orphan\.md/);
  assert.match(defectStr, /two-hop-reference:references\/two-hop\.md/);
  assert.match(defectStr, /non-portable-frontmatter:context/);
  assert.match(defectStr, /non-portable-frontmatter:allowed-tools/);

  // Non-strict mode keeps `ok: true` so `search-first up` never breaks on third-party skills
  const nonStrictBad = auditorMod.auditSkillBundle(badDir, { strict: false });
  assert.equal(nonStrictBad.ok, true);
  assert.ok(nonStrictBad.strictWarnings.length >= 6);

  // 2. Clean 1-hop portable bundle passes strict mode cleanly
  const goodDir = path.join(skillsDir, "good-bundle");
  fs.mkdirSync(path.join(goodDir, "references"), { recursive: true });
  fs.writeFileSync(
    path.join(goodDir, "SKILL.md"),
    `---
name: good-bundle
description: "Use when validating a clean portable skill bundle."
license: MIT
---
# Good Bundle

Read [Setup](references/setup.md) and [External](https://example.com/docs).
`,
    "utf8"
  );
  fs.writeFileSync(path.join(goodDir, "references", "setup.md"), "# Setup\nClean instructions.\n", "utf8");

  const strictGood = auditorMod.auditSkillBundle(goodDir, { strict: true });
  assert.equal(strictGood.ok, true, JSON.stringify(strictGood.defects));

  // 3. Merged Super-Skill (`*-suite` linking SKILL.md -> references/<sub-skill>/SKILL.md -> companion.md) passes strict mode
  const suiteDir = path.join(skillsDir, "demo-suite");
  fs.mkdirSync(path.join(suiteDir, "references", "sub-a"), { recursive: true });
  fs.writeFileSync(
    path.join(suiteDir, "SKILL.md"),
    "---\nname: demo-suite\ndescription: \"Unified Super-Skill router.\"\n---\n# Demo Suite\n- [SKILL.md](references/sub-a/SKILL.md)\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(suiteDir, "references", "sub-a", "SKILL.md"),
    "---\nname: sub-a\ndescription: \"Sub skill A.\"\n---\n# Sub A\nRead [Notes](notes%20one.md).\n",
    "utf8"
  );
  fs.writeFileSync(path.join(suiteDir, "references", "sub-a", "notes one.md"), "# Notes\nDetails.\n", "utf8");
  const strictSuite = auditorMod.auditSkillBundle(suiteDir, { strict: true });
  assert.equal(strictSuite.ok, true, JSON.stringify(strictSuite.defects));
});

test("AUD3: auditCliInvocationsInMarkdown flags unknown CLI commands/flags and verifies all repo docs & skills stay in sync", () => {
  assert.equal(typeof auditorMod.auditCliInvocationsInMarkdown, "function");

  const compoundGood = [
    "```bash",
    "search-first up --agent claude-code && claude --version",
    "search-first search \"sql\" --lean | jq --compact-output",
    "search-first sync # comment mentioning --not-a-flag",
    "```"
  ].join("\n");
  assert.deepEqual(auditorMod.auditCliInvocationsInMarkdown(compoundGood), []);

  const badDoc = [
    "```bash",
    "search-first ghost-cmd --foo",
    "search-first search \"sql\" --not-a-real-flag",
    "```",
    "Also inline `search-first verify-evidence --fake-flag`."
  ].join("\n");

  const badFindings = auditorMod.auditCliInvocationsInMarkdown(badDoc, { filePath: "bad.md" });
  const codes = badFindings.map((f) => f.code).join(" | ");
  assert.match(codes, /unknown-cli-command:ghost-cmd/);
  assert.match(codes, /unknown-cli-flag:search:--not-a-real-flag/);
  assert.match(codes, /unknown-cli-flag:verify-evidence:--fake-flag/);

  // Self-audit our own shipped documentation and skill!
  const shippedDocs = [
    "README.md",
    "README.ar.md",
    "SECURITY.md",
    "docs/workflows.md",
    "docs/prove-protocol.md",
    "skills/search-first/SKILL.md"
  ];
  for (const rel of shippedDocs) {
    const full = path.join(REPO_ROOT, rel);
    const findings = auditorMod.auditCliInvocationsInMarkdown(fs.readFileSync(full, "utf8"), { filePath: rel });
    assert.deepEqual(findings, [], `CLI drift in ${rel}: ${JSON.stringify(findings)}`);
  }
});

test("NPX1: installAll creates npx-resilient standalone CLI launcher in ~/.local/bin and undo --yes restores empty home byte-for-byte", (t) => {
  const { base, cwd } = makeIsolatedEnv(t);
  const emptyHome = path.join(base, "npx-home");
  fs.mkdirSync(emptyHome, { recursive: true });

  // Simulate installing from an ephemeral npx cache copy that gets deleted right after install!
  const fakeNpxPkg = path.join(base, "_npx_cache", "search-first-agent");
  fs.mkdirSync(fakeNpxPkg, { recursive: true });
  for (const item of ["bin", "src", "hooks", "skills", "evals", "package.json"]) {
    fs.cpSync(path.join(REPO_ROOT, item), path.join(fakeNpxPkg, item), { recursive: true });
  }

  const env = { ...process.env, HOME: emptyHome, USERPROFILE: emptyHome, SEARCH_FIRST_HOME: emptyHome };
  execFileSync(process.execPath, [path.join(fakeNpxPkg, "bin", "search-first.mjs"), "up"], { env, encoding: "utf8" });

  // Wipe the fake _npx cache completely!
  fs.rmSync(path.join(base, "_npx_cache"), { recursive: true, force: true });

  const launcher =
    process.platform === "win32"
      ? path.join(emptyHome, ".local", "bin", "search-first.cmd")
      : path.join(emptyHome, ".local", "bin", "search-first");
  assert.equal(fs.existsSync(launcher), true, `Expected persistent CLI launcher at ${launcher}`);

  // Run standalone launcher after _npx cache was wiped!
  const runLauncher = (...lArgs) =>
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${launcher}" ${lArgs.join(" ")}`], {
          cwd,
          env,
          encoding: "utf8",
          windowsVerbatimArguments: true
        })
      : spawnSync(launcher, lArgs, { cwd, env, encoding: "utf8" });

  const offlineRes = runLauncher("eval", "--offline");
  assert.equal(offlineRes.status, 0, offlineRes.stderr || offlineRes.stdout);
  assert.equal(JSON.parse(offlineRes.stdout).correct, 17);

  // Verify standalone `init` works from the bundled launcher even after _npx cache deletion!
  const initRes = runLauncher("init", "--dry-run");
  assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

  // Undo --yes via the launcher ITSELF must exit 0 with empty stderr and leave emptyHome completely empty `[]`!
  const selfUndo = runLauncher("undo", "--yes");
  assert.equal(selfUndo.status, 0, selfUndo.stderr || selfUndo.stdout);
  assert.equal(selfUndo.stderr.trim(), "", `Self-deleting launcher must not emit cmd.exe batch error: ${selfUndo.stderr}`);
  assert.deepEqual(fs.readdirSync(emptyHome), [], "undo --yes must clean launchers and leave unknown home empty");
});

test("HARNESS1: detectAgents supports expanded universal harnesses and linkOrJunctionSkillDir links safely without following foreign symlinks", (t) => {
  const { base } = makeIsolatedEnv(t);
  const multiHome = path.join(base, "multi-home");
  for (const dir of [
    ".trae",
    ".continue",
    ".junie",
    ".openhands",
    ".aider-desk",
    ".kiro",
    ".copilot",
    path.join(".config", "zed"),
    path.join(".config", "goose")
  ]) {
    fs.mkdirSync(path.join(multiHome, dir), { recursive: true });
  }

  const detected = installerMod.detectAgents(multiHome);
  const ids = new Set(detected.map((a) => a.id));
  for (const expectedId of ["trae", "continue", "junie", "openhands", "aider-desk", "kiro", "copilot", "zed", "goose"]) {
    assert.ok(ids.has(expectedId), `Expected detectAgents to recognize ${expectedId}`);
  }

  // Verify linkOrJunctionSkillDir creates a working directory link/junction and refuses foreign existing targets
  assert.equal(typeof installerMod.linkOrJunctionSkillDir, "function");
  const srcSkill = path.join(base, "src-skill");
  fs.mkdirSync(srcSkill, { recursive: true });
  fs.writeFileSync(path.join(srcSkill, "SKILL.md"), "---\nname: demo\ndescription: demo\n---\n", "utf8");

  const linkedDst = path.join(base, "linked-skills", "demo");
  const linkRes = installerMod.linkOrJunctionSkillDir(srcSkill, linkedDst);
  assert.equal(linkRes.ok, true);
  assert.equal(fs.existsSync(path.join(linkedDst, "SKILL.md")), true);

  // Refuses to overwrite an existing real directory without force
  const realDir = path.join(base, "linked-skills", "real-user-skill");
  fs.mkdirSync(realDir, { recursive: true });
  fs.writeFileSync(path.join(realDir, "SKILL.md"), "user owned", "utf8");
  const refused = installerMod.linkOrJunctionSkillDir(srcSkill, realDir);
  assert.equal(refused.ok, false);
  assert.equal(fs.readFileSync(path.join(realDir, "SKILL.md"), "utf8"), "user owned");
  assert.equal(installerMod.linkOrJunctionSkillDir(path.join(srcSkill, "SKILL.md"), path.join(base, "file-link")).ok, false);

  // Dedicated Tier C harness (`trae`) resolves LIVE_HOOK_DIR cleanly and restores byte-for-byte on undo --yes
  const traeHome = path.join(base, "trae-only-home");
  fs.mkdirSync(traeHome, { recursive: true });
  const traeEnv = { ...process.env, HOME: traeHome, USERPROFILE: traeHome, SEARCH_FIRST_HOME: traeHome };
  execFileSync(process.execPath, [CLI_PATH, "up", "--agent", "trae"], { env: traeEnv, encoding: "utf8" });
  const traeStatus = JSON.parse(execFileSync(process.execPath, [CLI_PATH, "status"], { env: traeEnv, encoding: "utf8" }));
  assert.ok(traeStatus.totalCapabilities >= 1, "Dedicated .trae install must resolve its own hook index in status");
  execFileSync(process.execPath, [CLI_PATH, "undo", "--yes"], { env: traeEnv, encoding: "utf8" });
  assert.deepEqual(fs.readdirSync(traeHome), [], "trae-only install + status + undo --yes must leave home empty");
});

test("V16-07: Symlink/junction workspace paths (e.g. macOS /var -> /private/var) unify project state, outcomes & CLI run evidence", async (t) => {
  const { base, cwd: realProject, homeDir, dataDir: stateDir, skillsDir: library } = makeIsolatedEnv(t);
  const linkProject = path.join(base, "link-project");
  fs.symlinkSync(realProject, linkProject, process.platform === "win32" ? "junction" : "dir");

  const writeContractSkill = (id, extra) => {
    const dest = path.join(library, id, "SKILL.md");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const block = JSON.stringify({
      version: "1.0",
      triggers: { keywords: ["package delivery"] },
      anti_triggers: { keywords: ["baking"] },
      requires: {},
      produces: {},
      verify: [{ id: "read", kind: "engine", type: "skill_read" }],
      ...extra
    });
    fs.writeFileSync(dest, `---\nname: ${id}\ndescription: Package delivery validation\n---\n# ${id}\n\`\`\`json contract\n${block}\n\`\`\`\n`, "utf8");
  };

  writeContractSkill("preflight", { produces: { files: ["ready.txt"] } });
  writeContractSkill("release-step", { requires: { skills: ["preflight"], files: ["ready.txt"] } });

  const { workflow } = await import("../src/workflow.mjs");
  const { projectDir } = await import("../src/project.mjs");
  const { readOutcomeEvents } = await import("../src/outcomes.mjs");

  assert.equal(
    projectDir(stateDir, linkProject),
    projectDir(stateDir, realProject),
    "projectDir must hash canonical realpath so symlinked and resolved cwd share state"
  );

  const linkEnv = { cwd: linkProject, homeDir, dir: stateDir, repo: REPO_ROOT };
  const plan = workflow("plan", { skills: ["release-step"], goal: "ship release" }, linkEnv);
  assert.deepEqual(plan.order, ["preflight", "release-step"]);
  const load = workflow("next", {}, linkEnv);
  assert.equal(load.active.id, "preflight");

  fs.writeFileSync(path.join(linkProject, "ready.txt"), "ready", "utf8");

  // Spawn child CLI inside realProject (modeling macOS getcwd() resolving /var -> /private/var)
  const runRes = spawnSync(
    process.execPath,
    [CLI_PATH, "run", "--session", load.active.session, "--", "node", "--version"],
    {
      cwd: realProject,
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, SEARCH_FIRST_HOME: homeDir, SEARCH_FIRST_DATA_DIR: stateDir }
    }
  );
  assert.equal(runRes.status, 0);

  // Verify from linkProject (modeling parent process holding os.tmpdir() /var/folders/... path)
  const verified = workflow("verify", { commands: ["node --version"] }, linkEnv);
  assert.equal(verified.next, "release-step");
  const realOutcomes = readOutcomeEvents(path.join(stateDir, "outcomes.jsonl"), { cwd: realProject });
  const linkOutcomes = readOutcomeEvents(path.join(stateDir, "outcomes.jsonl"), { cwd: linkProject });
  assert.equal(realOutcomes.length, 2, "Expected both compliance=pass and outcome=success events");
  assert.deepEqual(linkOutcomes, realOutcomes);
  assert.ok(realOutcomes.some((e) => e.compliance === "pass") && realOutcomes.some((e) => e.outcome === "success"));
});
