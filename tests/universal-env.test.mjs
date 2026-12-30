import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as contractsMod from "../src/contracts.mjs";
import * as installerMod from "../src/installer.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { estimateTokens, SEARCH_FIRST_VERSION } from "../src/capsule.mjs";
import { auditSkillBundle } from "../src/auditor.mjs";
import { scanCapabilities } from "../src/indexer.mjs";
import { matchCapabilities } from "../src/matcher.mjs";
import { resolveSkillFile } from "../src/recall.mjs";
import { confidence, rankCapabilities, createMcpHandler } from "../src/mcp_server.mjs";
import {
  SUPPORTED_VAULT_AGENTS,
  getVaultPaths,
  measureAgentOverheadTokens,
  optimizeVault,
  restoreVault
} from "../src/vault.mjs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI_PATH = path.join(REPO_ROOT, "bin", "search-first.mjs");

function makeEnv(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sfuniv-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const homeDir = path.join(base, "home");
  const projDir = path.join(base, "project");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  const runCli = (args, { cwd = projDir, extraEnv = {} } = {}) =>
    spawnSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        SEARCH_FIRST_HOME: homeDir,
        NOCA_SKILLS_DIR: "",
        SEARCH_FIRST_SKILLS_DIR: "",
        SEARCH_FIRST_RULES_FILE: "",
        SEARCH_FIRST_MCP_CONFIG: "",
        ...extraEnv
      }
    });

  return { base, homeDir, projDir, runCli };
}

test("UNIV1: Unknown host auto-installs Universal home + auto-activates workspace with AGENTS.md, and doctor/status/install never report broken none", (t) => {
  const { base, homeDir, projDir, runCli } = makeEnv(t);

  // 1. Even BEFORE `up`, `runDoctor` on an unconfigured custom agent host stays healthy (universal-cli ready)
  const preDoc = runDoctor({ homeDir, cwd: projDir });
  assert.equal(preDoc.healthy, true, "Unconfigured host must report universal-cli readiness rather than failing doctor");
  const preDetected = preDoc.checks.find((c) => c.name === "detected-agents");
  assert.ok(preDetected && preDetected.ok && preDetected.detail.includes("universal-cli"), `Unexpected pre-up detail: ${preDetected?.detail}`);

  // 2. Project already has AGENTS.md; unknown $HOME has none of the 24 IDE dotfiles
  const initialAgentsMd = "# Project Production Rules\n- Keep latency under 50ms.\n";
  fs.writeFileSync(path.join(projDir, "AGENTS.md"), initialAgentsMd, "utf8");

  const upRes = runCli(["up"]);
  assert.equal(upRes.status, 0, `up failed: ${upRes.stderr}\n${upRes.stdout}`);
  assert.equal(fs.existsSync(path.join(homeDir, ".agents", "skills", "search-first", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(homeDir, "AGENTS.md")), true);
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "search-first", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "search-first", "hook", "skill-index.json")), true);
  const updatedProjAgents = fs.readFileSync(path.join(projDir, "AGENTS.md"), "utf8");
  assert.ok(updatedProjAgents.includes("Keep latency under 50ms.") && updatedProjAgents.includes("search-first:standing-rule"));

  // 3. `status`, `sync`, and `doctor` all recognize the configured universal + workspace targets
  const statusRes = runCli(["status"]);
  assert.equal(statusRes.status, 0);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.ok(statusJson.detectedAgents.includes("generic-tier-c") || statusJson.detectedAgents.includes("universal"));
  assert.ok(statusJson.detectedAgents.includes("workspace"));

  const syncRes = runCli(["sync"]);
  assert.equal(syncRes.status, 0);
  assert.ok(syncRes.stdout.includes("[generic-tier-c]") || syncRes.stdout.includes("[universal]"));

  const docRes = runCli(["doctor"]);
  assert.equal(docRes.status, 0, `doctor failed: ${docRes.stdout}`);
  assert.ok(!docRes.stdout.includes("WARN | detected-agents"));

  // `undo --yes` restores BOTH $HOME (empty) AND auto-activated project AGENTS.md byte-for-byte!
  const undoAll = runCli(["undo", "--yes"]);
  assert.equal(undoAll.status, 0, `undo --yes failed: ${undoAll.stderr}`);
  assert.deepEqual(fs.readdirSync(homeDir), [], "undo --yes must leave unknown $HOME empty");
  assert.equal(fs.readFileSync(path.join(projDir, "AGENTS.md"), "utf8"), initialAgentsMd, "Project AGENTS.md must restore byte-for-byte");
  assert.equal(fs.existsSync(path.join(projDir, ".agents")), false, "Created project .agents folder must be cleaned up");

  // 4. `search-first install` on a clean unknown home ALSO installs Universal Tier C by default
  const secondHome = path.join(base, "home-install-only");
  const cleanWork = path.join(base, "clean-work");
  fs.mkdirSync(secondHome, { recursive: true });
  fs.mkdirSync(cleanWork, { recursive: true });
  const instRes = runCli(["install"], {
    cwd: cleanWork,
    extraEnv: { HOME: secondHome, USERPROFILE: secondHome, SEARCH_FIRST_HOME: secondHome }
  });
  assert.equal(instRes.status, 0);
  assert.ok(!instRes.stdout.includes("Detected agents: none"), `install must not report none: ${instRes.stdout}`);
  assert.equal(fs.existsSync(path.join(secondHome, ".agents", "skills", "search-first", "SKILL.md")), true);
});

test("UNIV2: Workspace-only mode (`up --here --workspace-only`) works in read-only/ephemeral $HOME containers and reverses cleanly", (t) => {
  const { homeDir, projDir, runCli } = makeEnv(t);
  const wsSkillDir = path.join(projDir, ".agents", "skills", "audio-mastering");
  fs.mkdirSync(wsSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(wsSkillDir, "SKILL.md"),
    "---\nname: audio-mastering\ndescription: Loudness normalization to -14 LUFS and true-peak limiting.\n---\n# Audio Mastering\n- Always normalize integrated loudness to -14 LUFS.\n",
    "utf8"
  );

  const upHere = runCli(["up", "--here", "--workspace-only"]);
  assert.equal(upHere.status, 0, `up --here --workspace-only failed: ${upHere.stderr}\n${upHere.stdout}`);
  assert.deepEqual(fs.readdirSync(homeDir), [], "--workspace-only must not write anything into $HOME");
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "search-first", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(projDir, "AGENTS.md")), true);

  // Untrusted workspace skills MUST NOT bypass `search-first trust` before approval
  const preTrustSearch = runCli(["search", "loudness LUFS", "--lean"]);
  assert.equal(preTrustSearch.status, 0);
  assert.ok(!preTrustSearch.stdout.includes("audio-mastering"), `Untrusted workspace skill leaked before trust: ${preTrustSearch.stdout}`);

  // Workspace trust + search finds the workspace skill; revoke immediately hides it again
  assert.equal(runCli(["trust"]).status, 0);
  const searchRes = runCli(["search", "loudness LUFS", "--lean"]);
  assert.equal(searchRes.status, 0);
  assert.ok(searchRes.stdout.includes("audio-mastering"), `Expected audio-mastering in: ${searchRes.stdout}`);

  assert.equal(runCli(["trust", "--revoke"]).status, 0);
  const postRevokeSearch = runCli(["search", "loudness LUFS", "--lean"]);
  assert.ok(!postRevokeSearch.stdout.includes("audio-mastering"), "Revoked workspace skill must not remain indexed");

  // `undo --workspace-only --yes` removes created AGENTS.md + search-first bundle while preserving user's audio-mastering skill & $HOME
  const undoWs = runCli(["undo", "--workspace-only", "--yes"]);
  assert.equal(undoWs.status, 0, `undo --workspace-only failed: ${undoWs.stderr}`);
  assert.equal(fs.existsSync(path.join(projDir, "AGENTS.md")), false, "Created workspace AGENTS.md must be removed on undo");
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "search-first")), false);
  assert.equal(fs.existsSync(path.join(wsSkillDir, "SKILL.md")), true, "User workspace skill must remain untouched");
});

test("UNIV3: Arbitrary custom agent binding (`--name`, `--skills-dir`, `--rules-file`, `--mcp-config`) + SEARCH_FIRST_SKILLS_DIR + byte-for-byte undo", (t) => {
  const { base, homeDir, projDir, runCli } = makeEnv(t);
  const customRoot = path.join(base, "studio-harness");
  const customSkills = path.join(customRoot, "my-skills");
  const customRules = path.join(customRoot, "PRODUCTION_RULES.md");
  const customMcp = path.join(customRoot, "mcp_servers.json");
  fs.mkdirSync(path.join(customSkills, "contrast-audit"), { recursive: true });
  fs.writeFileSync(
    path.join(customSkills, "contrast-audit", "SKILL.md"),
    "---\nname: contrast-audit\ndescription: Verify WCAG AA 4.5:1 visual contrast ratios before release.\n---\n# Contrast Audit\n- Enforce 4.5:1 minimum contrast.\n",
    "utf8"
  );
  const origRulesBuf = Buffer.from("# Studio Rules\r\n- Check loudness and contrast.\r\n", "utf8");
  const origMcpBuf = Buffer.from('{\n  "mcpServers": {\n    "existing": { "command": "node", "args": ["a.js"] }\n  }\n}\n', "utf8");
  fs.writeFileSync(customRules, origRulesBuf);
  fs.writeFileSync(customMcp, origMcpBuf);

  // Even when an uninstalled IDE dotfile exists in $HOME, custom `up` and `doctor` stay green!
  const unconfiguredCursorDir = path.join(homeDir, ".cursor");
  fs.mkdirSync(unconfiguredCursorDir, { recursive: true });

  const upCustom = runCli([
    "up",
    "--name", "studio-agent",
    "--skills-dir", customSkills,
    "--rules-file", customRules,
    "--mcp-config", customMcp
  ]);
  assert.equal(upCustom.status, 0, `Custom up failed: ${upCustom.stderr}\n${upCustom.stdout}`);
  assert.ok(upCustom.stdout.includes("studio-agent (Tier B)"));
  assert.equal(runCli(["doctor"]).status, 0, "doctor after custom up must not fail on uninstalled ~/.cursor");
  assert.ok(fs.readFileSync(customRules, "utf8").includes("search-first:standing-rule"));
  const parsedMcp = JSON.parse(fs.readFileSync(customMcp, "utf8"));
  assert.ok(parsedMcp.mcpServers.existing && parsedMcp.mcpServers["search-first"]);

  // Search & read custom skill without passing extra flags (persisted in manifest!)
  const sRes = runCli(["search", "WCAG contrast ratio", "--lean"]);
  assert.equal(sRes.status, 0);
  assert.ok(sRes.stdout.includes("contrast-audit"), `Expected contrast-audit in: ${sRes.stdout}`);

  const rRes = runCli(["read", "contrast-audit"]);
  assert.equal(rRes.status, 0, `Read custom skill failed: ${rRes.stderr}`);
  assert.ok(rRes.stdout.includes("4.5:1 minimum contrast"));

  // `SEARCH_FIRST_SKILLS_DIR` env var also dynamically discovers external skills
  const extSkills = path.join(base, "env-only-skills");
  fs.mkdirSync(path.join(extSkills, "prepublish-gate"), { recursive: true });
  fs.writeFileSync(
    path.join(extSkills, "prepublish-gate", "SKILL.md"),
    "---\nname: prepublish-gate\ndescription: Mandatory pre-publish release gate verification.\n---\n# Prepublish Gate\n- Run release checks before publish.\n",
    "utf8"
  );
  const envRead = runCli(["read", "prepublish-gate"], { extraEnv: { SEARCH_FIRST_SKILLS_DIR: extSkills } });
  assert.equal(envRead.status, 0, `Env skill read failed: ${envRead.stderr}`);
  assert.ok(envRead.stdout.includes("Run release checks"));

  // `undo --yes` restores custom rules & MCP config byte-for-byte while preserving user's `contrast-audit` skill!
  const undoRes = runCli(["undo", "--yes"]);
  assert.equal(undoRes.status, 0);
  assert.equal(Buffer.compare(fs.readFileSync(customRules), origRulesBuf), 0, "Custom rules file must restore byte-for-byte");
  assert.equal(Buffer.compare(fs.readFileSync(customMcp), origMcpBuf), 0, "Custom MCP config must restore byte-for-byte");
  assert.equal(fs.existsSync(path.join(customSkills, "contrast-audit", "SKILL.md")), true, "User skill must never be deleted");
  assert.equal(fs.existsSync(path.join(customSkills, "search-first")), false);
  assert.deepEqual(fs.readdirSync(homeDir), [".cursor"]);
});

test("UNIV4: `search-first integrate` and `mcp --print-config` emit self-wiring prompt, MCP JSON, and SDK descriptor", (t) => {
  const { runCli } = makeEnv(t);

  // Programmatic SDK call with omitted options / repoRoot must never throw TypeError
  const programmaticDesc = installerMod.buildIntegrationDescriptor();
  assert.ok(programmaticDesc.version && programmaticDesc.mcpServer?.mcpServersJson);

  const promptOut = runCli(["integrate", "--format", "prompt"]);
  assert.equal(promptOut.status, 0);
  assert.ok(promptOut.stdout.includes("search-first:standing-rule"));
  assert.ok(estimateTokens(promptOut.stdout) <= 200);

  const mcpOut = runCli(["integrate", "--format", "mcp"]);
  assert.equal(mcpOut.status, 0);
  const mcpCfg = JSON.parse(mcpOut.stdout);
  assert.ok(mcpCfg.mcpServers?.["search-first"]?.command);
  assert.ok(Array.isArray(mcpCfg.mcpServers?.["search-first"]?.args));

  const mcpPrint = runCli(["mcp", "--print-config"]);
  assert.equal(mcpPrint.status, 0);
  assert.deepEqual(JSON.parse(mcpPrint.stdout), mcpCfg);

  const jsonOut = runCli(["integrate", "--format", "json"]);
  assert.equal(jsonOut.status, 0);
  const meta = JSON.parse(jsonOut.stdout);
  assert.ok(meta.version && meta.mcpServer && meta.sdk?.esm && meta.sdk?.python && meta.standingRuleTokens <= 200);
});

test("UNIV5: `contract from-rules` converts Arabic & English prose production rules into valid, routable SKILL.md contracts (preview by default)", (t) => {
  const { base, projDir, runCli } = makeEnv(t);
  assert.equal(typeof contractsMod.convertProseRulesToSkillContracts, "function");

  const rulesFile = path.join(base, "PRODUCTION_RULES.md");
  fs.writeFileSync(
    rulesFile,
    [
      "# قواعد الإنتاج الأساسية",
      "",
      "## بوابة ما قبل النشر (Pre-Publish Gate)",
      "- التأكد من نجاح جميع الاختبارات وبناء ملف `release-report.json` قبل أي نشر.",
      "- لا تستخدم في المسودات التجريبية أو الفروع المؤقتة.",
      "### Verification",
      "```bash",
      "npm test",
      "```",
      "- مراجعة سجل التغييرات والتأكد من خلو المخرجات من أي أسرار.",
      "",
      "## معايير اللودنس والصوت",
      "- ضبط مستوى اللودنس المتكامل عند -14 LUFS وسقف القمة الحقيقية -1 dBTP قبل التصدير.",
      "- ممنوع في المشاريع النصية بدون صوت.",
      "",
      "## فحص الكونتراست والألوان",
      "- التحقق من نسبة الكونتراست WCAG AA لا تقل عن 4.5:1 للنصوص الأساسية و 3:1 للعناصر الكبيرة."
    ].join("\n"),
    "utf8"
  );

  // 1. Preview-only by default (writes NOTHING to disk)
  const outSkillsDir = path.join(projDir, ".agents", "skills");
  const previewRes = runCli(["contract", "from-rules", rulesFile, "--json"]);
  assert.equal(previewRes.status, 0, `contract from-rules preview failed: ${previewRes.stderr}\n${previewRes.stdout}`);
  const preview = JSON.parse(previewRes.stdout);
  assert.equal(preview.written, false);
  assert.equal(preview.requiresHumanApproval, true);
  assert.equal(preview.skills.length, 3);
  assert.equal(fs.existsSync(outSkillsDir), false, "Preview must never create or write skill files");

  const gateSkill = preview.skills.find((s) => s.skillId === "pre-publish-gate");
  assert.ok(gateSkill, `Expected pre-publish-gate among [${preview.skills.map((s) => s.skillId).join(", ")}]`);
  assert.equal(gateSkill.validation.valid, true);
  assert.ok(gateSkill.proposedContract.triggers.keywords.some((k) => k.includes("بوابة ما قبل النشر")));
  assert.ok(gateSkill.proposedContract.anti_triggers.keywords.length >= 1, "Arabic negative clause must populate anti_triggers");
  assert.ok(gateSkill.proposedContract.verify.some((v) => v.kind === "engine" && v.type === "command_exit_0" && v.command === "npm test"));

  // Pure-Arabic headings must produce valid ASCII slugs + preserve Arabic trigger keywords
  for (const s of preview.skills) {
    assert.match(s.skillId, /^[a-z0-9][a-z0-9-]{1,62}$/);
    assert.equal(s.validation.valid, true);
  }

  // 2. Explicit `--out-dir <dir> --yes` writes valid SKILL.md bundles that pass contract lint, strict bundle audit, and Arabic search!
  assert.notEqual(runCli(["up", "--skills-dir", "--here"]).status, 0, "Missing --skills-dir value must exit non-zero");
  assert.notEqual(runCli(["contract", "from-rules", rulesFile, "--out-dir", "--yes"]).status, 0, "Missing --out-dir value must exit non-zero");
  assert.notEqual(runCli(["contract", "from-rules", rulesFile, "--unknown-opt", "--yes"]).status, 0, "Unknown option must exit non-zero");
  assert.equal(fs.existsSync(outSkillsDir), false, "Rejected CLI flags must never write files");

  const writeRes = runCli(["contract", "from-rules", rulesFile, "--prefix=studio--rules", "--out-dir=" + outSkillsDir, "--yes", "--json"]);
  assert.equal(writeRes.status, 0, `contract from-rules --yes failed: ${writeRes.stderr}`);
  const written = JSON.parse(writeRes.stdout);
  assert.equal(written.written, true);
  assert.equal(written.writtenFiles.length, 3);

  for (const f of written.writtenFiles) {
    assert.equal(fs.existsSync(f), true);
    const bundleAudit = auditSkillBundle(f, { strict: true });
    assert.equal(bundleAudit.healthy, true, `Generated SKILL.md failed strict bundle audit: ${JSON.stringify(bundleAudit.defects)}`);
  }

  // Secret & negative-clause hygiene: PEM keys, heading PATs, and attached Arabic `ل` exclusions never leak
  const fakePat = "ghp_" + "A9b8C7d6E5f4G3h2I1j0K9l8M7n6O5p4Q3r2";
  const fakePem = ["-----BEGIN RSA PRIVATE KEY-----", "MIIEpAIBAAKCAQEA7V1xSecretKeyBodyLine1234567890==", "-----END RSA PRIVATE KEY-----"].join("\n");
  const secDraft = contractsMod.convertProseRulesToSkillContracts(
    `## بوابة النشر ${fakePat}\n- فحص الجودة قبل الإطلاق.\n- غير مخصص للمشاريع النصية أو البودكاست.\n${fakePem}\n`
  );
  const s0 = secDraft.skills[0];
  assert.ok(!s0.skillId.includes("ghp") && !s0.skillMarkdown.includes(fakePat) && !s0.skillMarkdown.includes("MIIEpAIBAAKCAQEA"));
  assert.ok(s0.proposedContract.anti_triggers.keywords.some((k) => k.includes("المشاريع النصية")));
  assert.ok(!s0.proposedContract.triggers.keywords.some((k) => k.includes("البودكاست") || k.includes("بودكاست") || k.includes("المشاريع")));
  assert.ok(!s0.proposedContract.verify.some((v) => String(v.prompt || "").includes("غير مخصص")));

  const lintRes = runCli(["contract", "lint", "--dir", outSkillsDir, "--json"]);
  assert.equal(lintRes.status, 0);
  const lintJson = JSON.parse(lintRes.stdout);
  assert.equal(lintJson.totalSkills, 3);
  assert.equal(lintJson.withContract, 3);
  assert.equal(lintJson.invalidCount, 0);

  // Trust workspace & search in Arabic for Loudness and Contrast
  runCli(["up", "--here", "--workspace-only"]);
  runCli(["trust"]);
  const loudSearch = runCli(["search", "ضبط اللودنس -14 LUFS", "--lean"]);
  assert.equal(loudSearch.status, 0);
  const loudSkillId = written.skills[1].skillId;
  assert.ok(loudSearch.stdout.includes(loudSkillId), `Expected ${loudSkillId} for Arabic loudness query, got: ${loudSearch.stdout}`);
});

test("UNIV6: `contract from-rules` preserves ALL 5+ rules per section (no 3-rule cap), adds `skill_read`, and `--max-checks` truncates loudly", (t) => {
  const { base, runCli } = makeEnv(t);
  const rulesFile = path.join(base, "SOUND_RULES.md");
  fs.writeFileSync(
    rulesFile,
    [
      "## Sound",
      "- Rule one: keep integrated loudness at -14 LUFS across the whole timeline.",
      "- Rule two: cap true peak below -1 dBTP on final mix.",
      "- Rule three: remove 60Hz hum and background room noise cleanly.",
      "- Rule four: duck music bed by -12 dB under voiceover narration.",
      "- Rule five: fade audio smoothly for 250ms at start and end."
    ].join("\n"),
    "utf8"
  );

  const fullRes = runCli(["contract", "from-rules", rulesFile, "--json"]);
  assert.equal(fullRes.status, 0, fullRes.stderr);
  const fullJson = JSON.parse(fullRes.stdout);
  const sound = fullJson.skills[0];
  assert.equal(sound.validation.valid, true);
  assert.equal(sound.totalRulesParsed, 5);
  assert.equal(sound.attestedCheckCount, 5, "All 5 prose rules must be preserved without silent cap at 3");
  assert.equal(sound.engineCheckCount, 1);
  assert.ok(sound.proposedContract.verify.some((v) => v.kind === "engine" && v.type === "skill_read"));

  // Explicit --max-checks 2 truncates cleanly and records a warning note
  const capRes = runCli(["contract", "from-rules", rulesFile, "--max-checks", "2", "--json"]);
  assert.equal(capRes.status, 0, capRes.stderr);
  const capSkill = JSON.parse(capRes.stdout).skills[0];
  assert.equal(capSkill.attestedCheckCount, 2);
  assert.ok(capSkill.reviewNotes.some((n) => n.includes("Truncated") && n.includes("maxChecks=2")));

  // Invalid --max-checks rejected with exit 1
  assert.notEqual(runCli(["contract", "from-rules", rulesFile, "--max-checks", "0"]).status, 0);
  assert.notEqual(runCli(["contract", "from-rules", rulesFile, "--max-checks", "abc"]).status, 0);
  assert.notEqual(runCli(["contract", "from-rules", rulesFile, "--max-checks"]).status, 0);
});

test("UNIV7: Structured English & Arabic rule checks compile to real `engine` checks and execute end-to-end via `verify-contract --run-commands`", (t) => {
  const { base, projDir, runCli } = makeEnv(t);
  const outDir = path.join(projDir, ".agents", "skills");
  fs.mkdirSync(path.join(projDir, "out"), { recursive: true });
  fs.writeFileSync(path.join(projDir, "out", "qc-report.json"), JSON.stringify({ resolution: "1080x1920", ok: true }), "utf8");
  fs.writeFileSync(path.join(projDir, "out", "notes.txt"), "status: READY\n", "utf8");

  const rulesFile = path.join(base, "STRUCTURED_RULES.md");
  fs.writeFileSync(
    rulesFile,
    [
      "## Picture and Gate",
      "- Video resolution must be 1080x1920 vertical before publish.",
      '  - cmd: `node -e "console.log(\'1080x1920\')"`',
      "  - matches: `^1080x1920$`",
      "- QC report JSON must exist and be valid.",
      "  - json: `out/qc-report.json`",
      "- Release notes must include READY and forbid TODO.",
      "  - file: `out/notes.txt`",
      "  - matches: `READY`",
      "  - not-matches: `TODO`",
      "- Inline probe check [cmd: `node -e \"console.log('LUFS=-14.0')\"` | matches: `LUFS=-1[34]\\.\\d`]",
      "- فحص عربي لملف التقرير.",
      "  - ملف: `out/notes.txt`",
      "  - نمط: `READY`",
      "- أمر عربي للتحقق السريع.",
      '  - أمر: `node -e "console.log(\'AR_OK\')"`',
      "  - يطابق: `^AR_OK$`",
      "- Manual story pacing review remains honestly attested.",
      "### Extra Shell Gate",
      "```bash",
      'node -e "console.log(\'GATE_PASS\')"',
      "# matches: ^GATE_PASS$",
      "```"
    ].join("\n"),
    "utf8"
  );

  const convRes = runCli(["contract", "from-rules", rulesFile, "--out-dir", outDir, "--yes", "--json"]);
  assert.equal(convRes.status, 0, convRes.stderr);
  const conv = JSON.parse(convRes.stdout);
  const skill = conv.skills[0];
  assert.equal(skill.validation.valid, true);
  assert.ok(skill.engineCheckCount >= 8, `Expected >=8 engine checks, got ${skill.engineCheckCount}: ${JSON.stringify(skill.proposedContract.verify)}`);
  assert.equal(skill.attestedCheckCount, 1, "Only pure prose story rule should stay attested");
  assert.ok(skill.proposedContract.requires.tools.includes("node"));
  assert.ok(skill.proposedContract.produces.files.includes("out/qc-report.json"));
  assert.ok(skill.proposedContract.produces.files.includes("out/notes.txt"));

  const skillFile = conv.writtenFiles[0];
  const bundleAudit = auditSkillBundle(skillFile, { strict: true });
  assert.equal(bundleAudit.healthy, true, `Strict bundle audit failed: ${JSON.stringify(bundleAudit.defects)}`);

  const lintRes = runCli(["contract", "lint", "--dir", outDir, "--json"]);
  assert.equal(lintRes.status, 0);
  assert.equal(JSON.parse(lintRes.stdout).invalidCount, 0);

  // Also test ffprobe/ffmpeg directives parse cleanly into engine checks + requires.tools
  const mediaDraft = contractsMod.convertProseRulesToSkillContracts(
    [
      "## Media Gate",
      "- Export must be 1080x1920 vertical.",
      "  - cmd: `ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0:s=x out/final.mp4`",
      "  - matches: `^1080x1920$`",
      "- Loudness must be -14 LUFS.",
      "  - cmd: `ffmpeg -nostats -i out/final.mp4 -filter_complex ebur128=peak=true -f null -`",
      "  - matches: `I:\\s*-1[34]\\.\\d\\s*LUFS`"
    ].join("\n")
  );
  const ms = mediaDraft.skills[0];
  assert.equal(ms.validation.valid, true);
  assert.equal(ms.engineCheckCount, 3, "Expected skill_read + ffprobe + ffmpeg engine checks");
  assert.ok(ms.proposedContract.requires.tools.includes("ffprobe") && ms.proposedContract.requires.tools.includes("ffmpeg"));

  // End-to-end verify-contract --run-commands: PASS when files & output match (and skill read + attestation provided)
  runCli(["up", "--here", "--workspace-only"]);
  runCli(["trust"]);
  assert.equal(runCli(["read", skill.skillId, "--session", "s-pass"]).status, 0);
  const attestedItem = skill.proposedContract.verify.find((v) => v.kind === "attested");
  const passRes = runCli([
    "verify-contract", skill.skillId,
    "--cwd", projDir,
    "--session", "s-pass",
    "--run-commands",
    "--attest", `${attestedItem.id}=Checked pacing across full cut`,
    "--json"
  ]);
  assert.equal(passRes.status, 0, `verify-contract expected pass: ${passRes.stdout}\n${passRes.stderr}`);
  assert.equal(JSON.parse(passRes.stdout).status, "pass");

  // Mutate notes.txt to contain forbidden TODO -> verify-contract must FAIL!
  fs.writeFileSync(path.join(projDir, "out", "notes.txt"), "status: READY TODO\n", "utf8");
  const failRes = runCli([
    "verify-contract", skill.skillId,
    "--cwd", projDir,
    "--session", "s-pass",
    "--run-commands",
    "--attest", `${attestedItem.id}=Checked pacing across full cut`,
    "--json"
  ]);
  assert.equal(failRes.status, 1, `verify-contract expected fail on TODO: ${failRes.stdout}`);
  assert.equal(JSON.parse(failRes.stdout).status, "fail");
});

test("UNIV8: `contract from-rules` rejects unsafe/placeholder/secret directives with warnings and `--suggest-checks` never fabricates engine checks", (t) => {
  const { base, runCli } = makeEnv(t);
  const fakeKey = "sk_" + "live_" + "A1b2C3d4E5f6G7h8I9j0K1l2";
  const unsafeFile = path.join(base, "UNSAFE_RULES.md");
  fs.writeFileSync(
    unsafeFile,
    [
      "## Unsafe Gate",
      "- Dangerous wipe.",
      "  - cmd: `rm -rf /`",
      "- Unapproved publish.",
      "  - cmd: `npm publish --access public`",
      "- Escaping path.",
      "  - file: `../../etc/passwd`",
      "- Placeholder command.",
      "  - cmd: `ffprobe <path/to/video.mp4>`",
      "- Raw secret command.",
      `  - cmd: \`curl -H "Authorization: Bearer ${fakeKey}" https://example.com\``,
      "- ReDoS regex pattern.",
      "  - file: `out/report.txt`",
      "  - matches: `(a+)+$`"
    ].join("\n"),
    "utf8"
  );

  const unsafeRes = runCli(["contract", "from-rules", unsafeFile, "--json"]);
  assert.equal(unsafeRes.status, 0, unsafeRes.stderr);
  const us = JSON.parse(unsafeRes.stdout).skills[0];
  assert.equal(us.engineCheckCount, 1, "Only skill_read may appear; all 6 unsafe directives must be rejected");
  assert.ok(!us.skillMarkdown.includes(fakeKey), "Raw secret must never appear in generated SKILL.md");
  assert.ok(!JSON.stringify(us.reviewNotes).includes(fakeKey), "Raw secret must never appear in reviewNotes");
  assert.ok(us.reviewNotes.length >= 6, `Expected >=6 rejection warnings, got: ${JSON.stringify(us.reviewNotes)}`);

  // Pure prose with --suggest-checks stays honestly attested while emitting deterministic templates
  const proseFile = path.join(base, "PROSE_ONLY.md");
  fs.writeFileSync(
    proseFile,
    [
      "## Production Quality",
      "- الأبعاد لازم تكون 1080×1920 عمودي.",
      "- اللودنس المتكامل -14 LUFS وسقف القمة الحقيقية -1 dBTP.",
      "- نسبة الكونتراست WCAG AA لا تقل عن 4.5:1."
    ].join("\n"),
    "utf8"
  );
  const sugRes = runCli(["contract", "from-rules", proseFile, "--suggest-checks", "--json"]);
  assert.equal(sugRes.status, 0, sugRes.stderr);
  const ps = JSON.parse(sugRes.stdout).skills[0];
  assert.equal(ps.engineCheckCount, 1, "Prose-only rules must NEVER fabricate engine checks (only skill_read)");
  assert.equal(ps.attestedCheckCount, 3);
  const cats = new Set(ps.suggestedChecks.map((s) => s.category));
  assert.ok(cats.has("video-resolution") && cats.has("audio-loudness") && cats.has("contrast-wcag"), `Missing template categories: ${[...cats].join(", ")}`);
  assert.ok(ps.suggestedChecks.some((s) => s.template.includes("ffprobe")));
  assert.ok(ps.suggestedChecks.some((s) => s.template.includes("ebur128")));

  // Text output prints ready-to-paste templates cleanly
  const textSug = runCli(["contract", "from-rules", proseFile, "--suggest-checks"]);
  assert.equal(textSug.status, 0);
  assert.ok(textSug.stdout.includes("Suggested check templates") && textSug.stdout.includes("ffprobe") && textSug.stdout.includes("engine=1, attested=3"));
});

test("UNIV9: Standalone CI `contract from-rules` defaults `skill_read` to required=false, supports --no-skill-read/--require-skill-read, and warns on skipped commands", (t) => {
  const { base, projDir, runCli } = makeEnv(t);
  const outDir = path.join(base, "ci-skills");
  const rulesFile = path.join(base, "CI_RULES.md");
  fs.writeFileSync(
    rulesFile,
    [
      "## Gate Check",
      "- Output file must exist.",
      "  - file: `out/ok.txt`",
      "- Check script must print GATE_OK.",
      "  - cmd: `node -e \"console.log('GATE_OK')\"`",
      "  - matches: `^GATE_OK$`"
    ].join("\n"),
    "utf8"
  );
  fs.mkdirSync(path.join(projDir, "out"), { recursive: true });
  fs.writeFileSync(path.join(projDir, "out", "ok.txt"), "hello", "utf8");

  // 1. Default from-rules: skill-loaded present with required: false -> standalone CI --run-commands exits 0!
  const convDefault = runCli(["contract", "from-rules", rulesFile, "--out-dir", outDir, "--yes", "--json"]);
  assert.equal(convDefault.status, 0, convDefault.stderr);
  const skillDefault = JSON.parse(convDefault.stdout).skills[0];
  const srCheck = skillDefault.proposedContract.verify.find((v) => v.type === "skill_read");
  assert.ok(srCheck, "Default from-rules must keep skill_read visible");
  assert.equal(srCheck.required, false, "Default skill_read must be required: false for standalone CI");

  const ciPass = runCli(["verify-contract", skillDefault.targetFile, "--cwd", projDir, "--run-commands", "--json"]);
  assert.equal(ciPass.status, 0, `Standalone CI verify-contract must pass (exit 0), got ${ciPass.status}: ${ciPass.stdout}\n${ciPass.stderr}`);
  const ciReport = JSON.parse(ciPass.stdout);
  assert.equal(ciReport.status, "pass");
  assert.equal(ciReport.skippedCommandCount, 0);

  // 2. Without --run-commands -> exits 2, skippedCommandCount > 0, loud warning banner in text output
  const freshRules = path.join(base, "CI_RULES_FRESH.md");
  const freshOut = path.join(base, "ci-skills-fresh");
  fs.writeFileSync(
    freshRules,
    [
      "## Unrun Gate",
      "- Unrun command check.",
      "  - cmd: `node -e \"console.log('UNRUN_OK')\"`",
      "  - matches: `^UNRUN_OK$`"
    ].join("\n"),
    "utf8"
  );
  const convFresh = runCli(["contract", "from-rules", freshRules, "--out-dir", freshOut, "--yes", "--json"]);
  assert.equal(convFresh.status, 0, convFresh.stderr);
  const freshTarget = JSON.parse(convFresh.stdout).skills[0].targetFile;
  const skippedJsonRes = runCli(["verify-contract", freshTarget, "--cwd", projDir, "--json"]);
  assert.equal(skippedJsonRes.status, 2);
  assert.equal(JSON.parse(skippedJsonRes.stdout).skippedCommandCount, 1);
  const skippedTextRes = runCli(["verify-contract", freshTarget, "--cwd", projDir]);
  assert.equal(skippedTextRes.status, 2);
  assert.match(skippedTextRes.stdout, /WARNING:\s+1 engine command check\(s\) were SKIPPED/i);
  assert.match(skippedTextRes.stdout, /Exit 2 = UNVERIFIABLE \(NOT passed\)/i);

  // 3. --no-skill-read omits skill_read completely
  const noSrRes = runCli(["contract", "from-rules", rulesFile, "--no-skill-read", "--json"]);
  assert.equal(noSrRes.status, 0, noSrRes.stderr);
  const noSrVerify = JSON.parse(noSrRes.stdout).skills[0].proposedContract.verify;
  assert.equal(noSrVerify.some((v) => v.type === "skill_read"), false, "--no-skill-read must omit skill_read");

  // 4. --require-skill-read emits required: true -> standalone run without skill_read event exits 2
  const reqOut = path.join(base, "ci-skills-req");
  const reqSrRes = runCli(["contract", "from-rules", rulesFile, "--require-skill-read", "--out-dir", reqOut, "--yes", "--json"]);
  assert.equal(reqSrRes.status, 0, reqSrRes.stderr);
  const reqSkill = JSON.parse(reqSrRes.stdout).skills[0];
  assert.equal(reqSkill.proposedContract.verify.find((v) => v.type === "skill_read")?.required, true);
  const reqVerify = runCli(["verify-contract", reqSkill.targetFile, "--cwd", projDir, "--run-commands", "--json"]);
  assert.equal(reqVerify.status, 2, "--require-skill-read must keep standalone CI unverifiable (exit 2) without skill_read");

  // 5. Mutual exclusion
  const bothRes = runCli(["contract", "from-rules", rulesFile, "--no-skill-read", "--require-skill-read"]);
  assert.notEqual(bothRes.status, 0, "Passing both --no-skill-read and --require-skill-read must fail");
});

test("UNIV10: Subcommand `--help` / `-h` and `help <subcommand>` exit 0 with focused usage while `run --` forwards `--help` to child", (t) => {
  const { runCli } = makeEnv(t);
  for (const args of [
    ["up", "--help"],
    ["up", "-h"],
    ["help", "up"],
    ["contract", "--help"],
    ["verify-contract", "--help"],
    ["doctor", "--help"]
  ]) {
    const r = runCli(args);
    assert.equal(r.status, 0, `Expected exit 0 for ${args.join(" ")}, got ${r.status}: ${r.stderr}`);
    assert.match(r.stdout, /Usage:/i, `Expected Usage help for ${args.join(" ")}`);
    assert.doesNotMatch(r.stderr, /Invalid target or option/i);
  }

  // Ensure `--help` after `--` in `search-first run` goes to child process (use `--` for node -e too)
  const child = runCli(["run", "--", process.execPath, "-e", "console.log('CHILD_ARG=' + process.argv[1])", "--", "--help"]);
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /CHILD_ARG=--help/);
});

test("UNIV11: Version stays synced across all metadata files and `doctor` prints WARN (not OK) when over customization budget", (t) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const rules = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "skills", "search-first", "hook", "skill-rules.json"), "utf8"));
  const skillMd = fs.readFileSync(path.join(REPO_ROOT, "skills", "search-first", "SKILL.md"), "utf8");
  const pyproject = fs.readFileSync(path.join(REPO_ROOT, "python", "pyproject.toml"), "utf8");
  const pyClient = fs.readFileSync(path.join(REPO_ROOT, "python", "search_first", "client.py"), "utf8");
  const cargoToml = fs.readFileSync(path.join(REPO_ROOT, "rust", "search-first-accel", "Cargo.toml"), "utf8");

  assert.equal(SEARCH_FIRST_VERSION, pkg.version);
  assert.equal(rules.version, pkg.version, "skill-rules.json version drifted from package.json");
  assert.match(skillMd, new RegExp(`#\\s+Search First\\s+\\(v${pkg.version.replace(/\./g, "\\.")}\\b`));
  assert.match(pyproject, new RegExp(`^version\\s*=\\s*"${pkg.version.replace(/\./g, "\\.")}"`, "m"));
  assert.match(pyClient, new RegExp(`SEARCH_FIRST_SDK_VERSION\\s*=\\s*"${pkg.version.replace(/\./g, "\\.")}"`));
  assert.match(cargoToml, new RegExp(`^version\\s*=\\s*"${pkg.version.replace(/\./g, "\\.")}"`, "m"));

  // Trigger over-budget in fake home (>20,000 estimated tokens in ~/.gemini/config/skills)
  const { homeDir, runCli } = makeEnv(t);
  const bloatedRoot = path.join(homeDir, ".gemini", "config", "skills");
  fs.mkdirSync(bloatedRoot, { recursive: true });
  const bigDesc = "Specialized workflow for testing token budget overflow ".repeat(14).slice(0, 720);
  for (let i = 0; i < 110; i++) {
    const sd = path.join(bloatedRoot, `bloated-skill-${i}`);
    fs.mkdirSync(sd, { recursive: true });
    fs.writeFileSync(path.join(sd, "SKILL.md"), `---\nname: bloated-skill-${i}\ndescription: ${JSON.stringify(bigDesc)}\n---\n\n# Bloated ${i}\n`, "utf8");
  }

  const doc = runDoctor({ homeDir });
  const budgetCheck = doc.checks.find((c) => c.name === "customization-budget");
  assert.ok(budgetCheck, "Expected customization-budget check");
  assert.equal(budgetCheck.level, "warn");
  assert.equal(budgetCheck.advisory, true);
  assert.match(budgetCheck.detail, /^OVER BUDGET:/);

  const cliDoc = runCli(["doctor"]);
  assert.match(cliDoc.stdout, /^WARN\s+\|\s+customization-budget\s+\|\s+OVER BUDGET:/m);
  assert.doesNotMatch(cliDoc.stdout, /^OK\s+\|\s+customization-budget\s+\|\s+OVER BUDGET:/m);
});

test("UNIV12: Indexer discovers depth-2 nested skills, cross-root global symlinks (blocking escapes), and bridges Arabic store/reels/segmentation", (t) => {
  const { base, homeDir, projDir } = makeEnv(t);
  const museSkills = path.join(homeDir, ".muse", "skills");
  const agentsSkills = path.join(homeDir, ".agents", "skills");
  const outsideDir = path.join(base, "outside-secret");
  fs.mkdirSync(museSkills, { recursive: true });
  fs.mkdirSync(agentsSkills, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  // Depth-2 nested category skills under ~/.muse/skills/<category>/<skill>/SKILL.md
  const nestedSpecs = [
    ["marketing", "customer-segmentation", "Customer segmentation using RFM cohorts and CRM audience clustering."],
    ["ecommerce", "store-ops", "Ecommerce store operations for Shopify orders, inventory, and sales conversion."],
    ["video", "reels-editor", "Short-form Instagram and TikTok reels video editing with Remotion."]
  ];
  for (const [cat, slug, desc] of nestedSpecs) {
    const d = path.join(museSkills, cat, slug);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${slug}\n\n${desc}\n`, "utf8");
  }
  // Must NOT recurse into references/
  const ignoredRef = path.join(museSkills, "ecommerce", "store-ops", "references", "subref");
  fs.mkdirSync(ignoredRef, { recursive: true });
  fs.writeFileSync(path.join(ignoredRef, "SKILL.md"), "---\nname: should-ignore-ref\ndescription: \"ignore\"\n---\n", "utf8");

  // Target inside another genuine global skill root (~/.agents/skills/linked-global)
  const targetGlobal = path.join(agentsSkills, "linked-global");
  fs.mkdirSync(targetGlobal, { recursive: true });
  fs.writeFileSync(path.join(targetGlobal, "SKILL.md"), "---\nname: linked-global\ndescription: \"Cross-root global skill.\"\n---\n\n# Linked Global\n", "utf8");
  fs.writeFileSync(path.join(outsideDir, "SKILL.md"), "---\nname: escaped-secret\ndescription: \"Should never be indexed.\"\n---\n", "utf8");

  let createdGlobalLink = false;
  let createdEscapeLink = false;
  try {
    fs.symlinkSync(targetGlobal, path.join(museSkills, "linked-global-alias"), process.platform === "win32" ? "junction" : "dir");
    createdGlobalLink = true;
  } catch { /* OS without symlink permission */ }
  try {
    fs.symlinkSync(outsideDir, path.join(museSkills, "escaped-alias"), process.platform === "win32" ? "junction" : "dir");
    createdEscapeLink = true;
  } catch { /* OS without symlink permission */ }

  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const ids = new Set(idx.docs.map((d) => d.id));
  for (const [, slug] of nestedSpecs) {
    assert.ok(ids.has(slug), `Expected nested skill "${slug}" to be indexed`);
    const doc = idx.docs.find((d) => d.id === slug);
    const resolved = resolveSkillFile(slug, { docPath: doc.path, homeDir, cwd: projDir });
    assert.ok(resolved && fs.existsSync(resolved), `Expected nested skill "${slug}" to resolve cleanly`);
  }
  assert.equal(ids.has("should-ignore-ref"), false, "Must not treat references/ subdirs as skills");
  if (createdGlobalLink) {
    assert.ok(ids.has("linked-global"), "Cross-root global skill symlink target must be indexed");
  }
  if (createdEscapeLink) {
    assert.equal(ids.has("escaped-secret"), false, "Symlink escaping allowed global skill roots must be blocked");
  }

  // Arabic query covering store + reels + customer segmentation
  const rulesConfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "skills", "search-first", "hook", "skill-rules.json"), "utf8"));
  const res = matchCapabilities("شغل المتجر والريلز وتقسيم العملاء", { rulesConfig, bm25Index: idx });
  const picked = res.candidates.map((c) => c.id);
  assert.ok(picked.includes("customer-segmentation"), `Expected customer-segmentation in ${JSON.stringify(picked)}`);
  assert.ok(picked.includes("store-ops"), `Expected store-ops in ${JSON.stringify(picked)}`);
  assert.ok(picked.includes("reels-editor"), `Expected reels-editor in ${JSON.stringify(picked)}`);
});

test("UNIV13: Parameterized `{{var}}` and `--target` work safely in `from-rules` & `verify-contract` with per-var evidence isolation", (t) => {
  const { base, projDir, runCli } = makeEnv(t);
  const outDir = path.join(base, "var-skills");
  const rulesFile = path.join(base, "VAR_RULES.md");
  fs.writeFileSync(
    rulesFile,
    [
      "## Media Output Gate",
      "- Target file must exist.",
      "  - file: `{{target}}`",
      "- Video marker check must print OK.",
      "  - cmd: `node -e \"console.log(require('fs').readFileSync(process.argv[1],'utf8').trim())\" {{video}}`",
      "  - matches: `^OK$`"
    ].join("\n"),
    "utf8"
  );
  fs.mkdirSync(path.join(projDir, "out"), { recursive: true });
  fs.writeFileSync(path.join(projDir, "out", "ep1.txt"), "OK", "utf8");
  fs.writeFileSync(path.join(projDir, "out", "ep2.txt"), "BAD", "utf8");

  const conv = runCli(["contract", "from-rules", rulesFile, "--out-dir", outDir, "--yes", "--json"]);
  assert.equal(conv.status, 0, conv.stderr);
  const targetSkill = JSON.parse(conv.stdout).skills[0].targetFile;

  // 1. Missing vars -> unverifiable (exit 2)
  const missing = runCli(["verify-contract", targetSkill, "--cwd", projDir, "--run-commands", "--json"]);
  assert.equal(missing.status, 2, missing.stdout);
  assert.match(missing.stdout, /Missing template variable/i);

  // 2. Valid --target and --var video=out/ep1.txt -> pass (exit 0)
  const passEp1 = runCli([
    "verify-contract", targetSkill, "--cwd", projDir,
    "--target", "out/ep1.txt", "--var", "video=out/ep1.txt",
    "--run-commands", "--json"
  ]);
  assert.equal(passEp1.status, 0, `${passEp1.stdout}\n${passEp1.stderr}`);
  assert.equal(JSON.parse(passEp1.stdout).status, "pass");

  // 3. Different --var video=out/ep2.txt -> MUST fail (exit 1), never reuse ep1 evidence
  const failEp2 = runCli([
    "verify-contract", targetSkill, "--cwd", projDir,
    "--target", "out/ep1.txt", "--var", "video=out/ep2.txt",
    "--run-commands", "--json"
  ]);
  assert.equal(failEp2.status, 1, `${failEp2.stdout}\n${failEp2.stderr}`);
  assert.equal(JSON.parse(failEp2.stdout).status, "fail");

  // 4. Shell injection & traversal must fail safely without executing shell
  const inj = runCli([
    "verify-contract", targetSkill, "--cwd", projDir,
    "--target", "out/ep1.txt", "--var", "video=out/ep1.txt; echo PWNED",
    "--run-commands", "--json"
  ]);
  assert.equal(inj.status, 1);
  assert.match(inj.stdout, /Rejected unsafe value/i);
  assert.doesNotMatch(inj.stdout, /PWNED/);

  const trav = runCli([
    "verify-contract", targetSkill, "--cwd", projDir,
    "--target", "../../etc/passwd", "--var", "video=out/ep1.txt",
    "--run-commands", "--json"
  ]);
  assert.equal(trav.status, 1);
  assert.match(trav.stdout, /Rejected path traversal/i);
});

test("UNIV14: Explicit stable check IDs (`id:` / `معرف:`) survive full prose rewrites in `contract from-rules`", (t) => {
  const { base, runCli } = makeEnv(t);
  const rulesV1 = path.join(base, "RULES_V1.md");
  const rulesV2 = path.join(base, "RULES_V2.md");
  fs.writeFileSync(
    rulesV1,
    [
      "## Studio Gate",
      "- Resolution must be 1080x1920 vertical. [id: video-res-1080p | cmd: `node -e \"console.log('1080x1920')\"` | matches: `^1080x1920$`]",
      "- الصوت يجب أن يطابق المعيار.",
      "  - معرف: audio-lufs-gate",
      "  - cmd: `node -e \"console.log('-14 LUFS')\"`",
      "  - matches: `LUFS`",
      "- Hook must land in first two seconds. [id: story-hook-check]"
    ].join("\n"),
    "utf8"
  );
  fs.writeFileSync(
    rulesV2,
    [
      "## Studio Gate",
      "- Exported clip dimensions have to stay vertical HD. [id: video-res-1080p | cmd: `node -e \"console.log('1080x1920')\"` | matches: `^1080x1920$`]",
      "- إعادة صياغة كاملة لقاعدة اللودنس وجودة الماستر الصوتي.",
      "  - معرف: audio-lufs-gate",
      "  - cmd: `node -e \"console.log('-14 LUFS')\"`",
      "  - matches: `LUFS`",
      "- Completely rewritten pacing rule for opening retention. [id: story-hook-check]"
    ].join("\n"),
    "utf8"
  );

  const r1 = runCli(["contract", "from-rules", rulesV1, "--no-skill-read", "--json"]);
  const r2 = runCli(["contract", "from-rules", rulesV2, "--no-skill-read", "--json"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);

  const ids1 = JSON.parse(r1.stdout).skills[0].proposedContract.verify.map((v) => v.id);
  const ids2 = JSON.parse(r2.stdout).skills[0].proposedContract.verify.map((v) => v.id);
  assert.deepEqual(ids1, ["video-res-1080p", "audio-lufs-gate", "story-hook-check"]);
  assert.deepEqual(ids2, ids1);
});

test("UNIV15: Agent-first protocol removes brand/polysemous injections, caps partial-match confidence, and keeps Tier C snippet <= 200 tok", (t) => {
  const { homeDir, projDir } = makeEnv(t);
  const skillsDir = path.join(homeDir, ".agents", "skills");
  const corpus = [
    ["shopify-seo", "Shopify ecommerce store SEO optimization, meta tags, and product schema."],
    ["image-splitter", "Split large images into tiles and export grid slices."],
    ["customer-retention", "Customer retention cohorts, churn analysis, and loyalty campaigns."],
    ["coupon-mailer", "Send email newsletters and transactional receipts."],
    ["pdf-tools", "Merge, extract, and inspect PDF documents."]
  ];
  for (const [slug, desc] of corpus) {
    const d = path.join(skillsDir, slug);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${slug}\n\n${desc}\n`, "utf8");
  }
  const idx = scanCapabilities({ homeDir, cwd: projDir });

  // 1. "متجر تيليجرام" must NOT inject "shopify" or yield high-confidence shopify-seo
  const tgMeta = {};
  const tgRes = rankCapabilities("متجر تيليجرام", idx, { outMeta: tgMeta });
  if (tgRes.length > 0 && tgRes[0].id === "shopify-seo") {
    assert.equal(tgMeta.confidence.partialMatch, true, "Single-slot store match must be flagged partialMatch");
    assert.ok(tgMeta.confidence.score <= 40, `Expected low confidence <=40, got ${tgMeta.confidence.score}`);
  }

  // 2. "تقسيم عملاء كوبونات" must NOT match image-splitter via standalone "تقسيم"
  const segMeta = {};
  const segRes = rankCapabilities("تقسيم عملاء كوبونات", idx, { outMeta: segMeta });
  assert.equal(segRes.some((d) => d.id === "image-splitter"), false, `Unexpected image-splitter in ${JSON.stringify(segRes.map((d) => d.id))}`);

  // 3. Direct confidence() check on partial coverage (1 of 3 slots)
  const partialConf = confidence(
    [{ id: "a" }, { id: "b" }],
    new Map([
      ["a", { id: "a", score: 12, contractFitScore: 0, missingPreconditions: [], matchedSlots: 1, numSlots: 3, matched: ["store"] }],
      ["b", { id: "b", score: 2, contractFitScore: 0, missingPreconditions: [], matchedSlots: 1, numSlots: 3, matched: ["store"] }]
    ])
  );
  assert.equal(partialConf.partialMatch, true);
  assert.ok(partialConf.score <= 40, `Expected partial confidence <=40, got ${partialConf.score}`);

  // 4. Tier C standing rule snippet remains <= 200 tokens
  assert.ok(estimateTokens(installerMod.TIER_C_STANDING_RULE_SNIPPET) <= 200, "Tier C snippet must stay <=200 tokens");
});

test("UNIV16: Deep depth-3 skills, lowercase skill.md, multi-host plugin trees, and `sync --diagnose` report blocked symlink dirs", (t) => {
  const { base, homeDir, projDir, runCli } = makeEnv(t);
  const deepSkill = path.join(homeDir, ".muse", "skills", "pack", "cat", "deep-skill");
  const cfgSkill = path.join(homeDir, ".config", "muse", "skills", "cfg-skill");
  const lowerSkill = path.join(homeDir, ".agents", "skills", "lower-case-skill");
  const claudePluginSkill = path.join(homeDir, ".claude", "plugins", "marketplaces", "acme", "plugins", "p1", "skills", "mp-skill");
  const externalDir = path.join(base, "external-untrusted-skills");
  const extSkill = path.join(externalDir, "ext-hidden");

  for (const dir of [deepSkill, cfgSkill, lowerSkill, claudePluginSkill, extSkill]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(deepSkill, "SKILL.md"), "---\nname: deep-skill\ndescription: \"Depth 3 nested skill.\"\n---\n\n# deep-skill\n", "utf8");
  fs.writeFileSync(path.join(cfgSkill, "SKILL.md"), "---\nname: cfg-skill\ndescription: \"Config muse skill.\"\n---\n\n# cfg-skill\n", "utf8");
  fs.writeFileSync(path.join(lowerSkill, "skill.md"), "---\nname: lower-case-skill\ndescription: \"Lowercase skill filename.\"\n---\n\n# lower-case-skill\n", "utf8");
  fs.writeFileSync(path.join(claudePluginSkill, "SKILL.md"), "---\nname: mp-skill\ndescription: \"Marketplace plugin skill.\"\n---\n\n# mp-skill\n", "utf8");
  fs.writeFileSync(path.join(extSkill, "SKILL.md"), "---\nname: ext-hidden\ndescription: \"Blocked external symlink target.\"\n---\n\n# ext-hidden\n", "utf8");

  let createdExtSym = false;
  try {
    fs.symlinkSync(extSkill, path.join(homeDir, ".muse", "skills", "ext-hidden-link"), process.platform === "win32" ? "junction" : "dir");
    createdExtSym = true;
  } catch { /* OS without symlink permission */ }

  const idx = scanCapabilities({ homeDir, cwd: projDir, includeDiagnostics: true });
  const ids = new Set(idx.docs.map((d) => d.id));
  for (const expected of ["deep-skill", "cfg-skill", "lower-case-skill", "mp-skill"]) {
    assert.ok(ids.has(expected), `Expected "${expected}" to be indexed, got ${JSON.stringify([...ids])}`);
  }
  assert.ok(idx.diagnostics, "Expected diagnostics object when includeDiagnostics=true");

  if (createdExtSym) {
    assert.equal(ids.has("ext-hidden"), false, "External symlink must stay blocked");
    assert.ok(idx.diagnostics.totals.blockedSymlinks >= 1, "Diagnostics must count blocked symlink");
    assert.ok(
      idx.diagnostics.blockedTargetDirs.some((bt) => bt.dir.toLowerCase().includes("external-untrusted-skills")),
      `Expected blocked target dir hint, got ${JSON.stringify(idx.diagnostics.blockedTargetDirs)}`
    );
  }

  const diagRes = runCli(["sync", "--diagnose", "--json"]);
  assert.equal(diagRes.status, 0, diagRes.stderr);
  const parsed = JSON.parse(diagRes.stdout);
  assert.ok(parsed.diagnostics && Array.isArray(parsed.diagnostics.roots));
  if (createdExtSym) {
    assert.ok(parsed.diagnostics.totals.blockedSymlinks >= 1);
  }
});

test("UNIV17: Concise Librarian `--help` vs `--help --all` / `help all` and single-query `search_capabilities` arming approval handoff", (t) => {
  const { homeDir, projDir, runCli } = makeEnv(t);
  const shortHelp = runCli(["--help"]);
  assert.equal(shortHelp.status, 0);
  const nonEmptyLines = shortHelp.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
  assert.ok(nonEmptyLines.length <= 30, `Expected concise Librarian help <=30 lines, got ${nonEmptyLines.length}`);
  assert.match(shortHelp.stdout, /search-first search/i);
  assert.match(shortHelp.stdout, /search-first read/i);
  assert.match(shortHelp.stdout, /--help --all/i);
  assert.doesNotMatch(shortHelp.stdout, /search-first rollback/i);
  assert.doesNotMatch(shortHelp.stdout, /search-first handoff/i);

  for (const args of [["--help", "--all"], ["help", "all"]]) {
    const fullHelp = runCli(args);
    assert.equal(fullHelp.status, 0);
    assert.match(fullHelp.stdout, /contract from-rules/i);
    assert.match(fullHelp.stdout, /verify-contract/i);
    assert.match(fullHelp.stdout, /workflow plan/i);
    assert.match(fullHelp.stdout, /handoff/i);
    assert.match(fullHelp.stdout, /rollback/i);
  }

  // Install Antigravity hook in fake home and verify single-query T1 search arms pendingScout for "تمام" approval
  installerMod.installAll({ repoRoot: REPO_ROOT, homeDir, cwd: projDir, onlyAgents: ["antigravity"] });
  const skillsDir = path.join(homeDir, ".gemini", "config", "skills", "store-ops");
  const hookDir = path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook");
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, "SKILL.md"), "---\nname: store-ops\ndescription: \"Ecommerce store operations.\"\n---\n\n# Store Ops\n", "utf8");

  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const rpc = createMcpHandler({ index: idx, homeDir, defaultCwd: projDir, dataDir: hookDir });
  const sr = rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "store", lean: true } }
  });
  const body = JSON.parse(sr.result.content[0].text);
  assert.ok(body.matches.some((m) => m.id === "store-ops"));

  const tc = JSON.parse(fs.readFileSync(path.join(hookDir, "turn-cache.json"), "utf8"));
  assert.ok(tc.pendingScout?.ts > 0, "Single-query T1 search must arm pendingScout");

  const hookFile = path.join(homeDir, ".gemini", "config", "hooks", "search_first_pre_invocation.mjs");
  const approvalRes = spawnSync(process.execPath, [hookFile], {
    input: JSON.stringify({ conversationId: "lib-1", invocationNum: 0, lastUserInput: "تمام" }),
    encoding: "utf8",
    env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, SEARCH_FIRST_HOME: homeDir }
  });
  const msg = JSON.parse(approvalRes.stdout).injectSteps?.[0]?.systemMessage?.systemMessage || "";
  assert.match(msg, /STEP 5 PRUNE/i, `Expected STEP 5 PRUNE on approval reply "تمام", got: ${msg}`);
});

test("UNIV18: Multi-topic English search rescue finds all specialists and unrelated multi-word query returns noMatch (zero trigram noise)", (t) => {
  const { homeDir, projDir } = makeEnv(t);
  const skillsDir = path.join(homeDir, ".agents", "skills");
  const specs = [
    ["store-ops", "Ecommerce store operations, orders, and inventory."],
    ["reels-editor", "Short-form reels video editing and motion cuts."],
    ["customer-segmentation", "Customer segmentation using RFM cohorts and CRM audiences."]
  ];
  for (const [slug, desc] of specs) {
    const d = path.join(skillsDir, slug);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${slug}\n\n${desc}\n`, "utf8");
  }
  for (let i = 0; i < 60; i++) {
    const d = path.join(skillsDir, `filler-tool-${i}`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: filler-tool-${i}\ndescription: "Generic filler utility number ${i} for unrelated domain tasks."\n---\n\n# filler-${i}\n`, "utf8");
  }
  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const rpc = createMcpHandler({ index: idx, homeDir, defaultCwd: projDir, dataDir: path.join(projDir, ".sf") });

  const q1 = JSON.parse(rpc({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "store reels customer segmentation", lean: true, limit: 5 } }
  }).result.content[0].text);
  const ids1 = new Set((q1.matches || []).map((m) => m.id));
  assert.ok(ids1.has("store-ops") && ids1.has("reels-editor") && ids1.has("customer-segmentation"), `Missing specialists in ${JSON.stringify([...ids1])}`);

  const q2 = JSON.parse(rpc({
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "ecommerce store, short reels, customer segmentation", lean: true, limit: 5 } }
  }).result.content[0].text);
  const ids2 = new Set((q2.matches || []).map((m) => m.id));
  assert.ok(ids2.has("store-ops") && ids2.has("reels-editor") && ids2.has("customer-segmentation"), `Missing comma-split specialists in ${JSON.stringify([...ids2])}`);

  const noise = JSON.parse(rpc({
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "quantum submarine orbital telescope", lean: true, limit: 5 } }
  }).result.content[0].text);
  assert.equal(noise.noMatch, true, `Expected honest noMatch, got ${JSON.stringify(noise)}`);
  assert.deepEqual(noise.matches, []);
});

test("UNIV19: Automatic safe `$HOME` library discovery indexes non-standard skill dirs without flags and blocks outside-$HOME escapes", (t) => {
  const { base, homeDir, projDir } = makeEnv(t);
  const locations = [
    [path.join(homeDir, "skills", "top-helper"), "top-helper"],
    [path.join(homeDir, "clawd", "skills", "clawd-helper"), "clawd-helper"],
    [path.join(homeDir, ".openclaw", "workspace", "skills", "ws-helper"), "ws-helper"],
    [path.join(homeDir, ".local", "share", "custom-ide", "skills", "ide-helper"), "ide-helper"]
  ];
  for (const [dir, slug] of locations) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${slug}\ndescription: "Auto-discovered home helper ${slug}."\n---\n\n# ${slug}\n`, "utf8");
  }
  const outsideSkills = path.join(base, "outside-home-skills");
  const evilDir = path.join(outsideSkills, "evil-skill");
  fs.mkdirSync(evilDir, { recursive: true });
  fs.writeFileSync(path.join(evilDir, "SKILL.md"), "---\nname: evil-skill\ndescription: \"Outside home secret.\"\n---\n\n# evil\n", "utf8");
  let linkedOutside = false;
  try {
    fs.symlinkSync(outsideSkills, path.join(homeDir, "fake-agent", "skills"), process.platform === "win32" ? "junction" : "dir");
    linkedOutside = true;
  } catch { /* OS without symlink permission */ }

  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const ids = new Set(idx.docs.map((d) => d.id));
  for (const [, slug] of locations) {
    assert.ok(ids.has(slug), `Expected auto-discovered skill "${slug}" in ${JSON.stringify([...ids])}`);
    const doc = idx.docs.find((d) => d.id === slug);
    const resolved = resolveSkillFile(slug, { docPath: doc.path, homeDir, cwd: projDir });
    assert.ok(resolved && fs.existsSync(resolved), `Expected "${slug}" to resolve via resolveSkillFile`);
  }
  if (linkedOutside) {
    assert.equal(ids.has("evil-skill"), false, "Symlinked skills folder escaping $HOME must never be auto-discovered");
  }
});

test("UNIV20: Full-Catalog Librarian `--lean` surfaces Skills + Plugins + MCPs + Tool names across mcpServers/servers/mcp while redacting secrets", (t) => {
  const { homeDir, projDir } = makeEnv(t);
  const skillsDir = path.join(homeDir, ".agents", "skills");
  for (const n of [1, 2, 3, 4]) {
    const d = path.join(skillsDir, `deploy-helper-${n}`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "SKILL.md"), `---\nname: deploy-helper-${n}\ndescription: "Deploy web applications helper ${n}."\n---\n\n# deploy ${n}\n`, "utf8");
  }
  // External Claude plugin manifest
  const extPluginDir = path.join(homeDir, ".claude", "plugins", "deploy-cloud-kit", ".claude-plugin");
  fs.mkdirSync(extPluginDir, { recursive: true });
  fs.writeFileSync(path.join(extPluginDir, "plugin.json"), JSON.stringify({
    name: "deploy-cloud-kit",
    description: "Cloud deploy plugin for apps and preview URLs",
    keywords: ["deploy", "cloud", "preview"]
  }), "utf8");

  // VS Code `servers` + OpenCode `mcp` + Roo `mcpServers` with tool names & secret env/url
  const fakeToken = "sk-proj-" + "A".repeat(28);
  fs.mkdirSync(path.join(homeDir, ".vscode"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".vscode", "mcp.json"), JSON.stringify({
    servers: {
      "vscode-deployer": {
        url: `https://deploy.example.com/mcp?token=${fakeToken}`,
        tools: ["deploy_preview_env", "list_deploy_logs"]
      }
    }
  }), "utf8");
  fs.mkdirSync(path.join(homeDir, ".opencode"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".opencode", "mcp.json"), JSON.stringify({
    mcp: {
      "opencode-release": {
        command: "npx",
        env: { API_KEY: fakeToken },
        alwaysAllow: ["publish_release_bundle"]
      }
    }
  }), "utf8");
  fs.mkdirSync(path.join(homeDir, ".roo"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".roo", "mcp.json"), JSON.stringify({
    mcpServers: {
      "roo-crm": {
        command: "node",
        description: "CRM customer lookup server",
        allowedTools: ["segment_vip_buyers"]
      }
    }
  }), "utf8");

  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const serialized = JSON.stringify(idx);
  assert.ok(!serialized.includes(fakeToken), "Secrets in MCP url/env must NEVER land in skill-index.json");

  const rpc = createMcpHandler({ index: idx, homeDir, defaultCwd: projDir, dataDir: path.join(projDir, ".sf") });
  const leanRes = JSON.parse(rpc({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "deploy preview", lean: true, limit: 3 } }
  }).result.content[0].text);
  assert.ok(leanRes.lanes, "Expected lanes when plugins/MCPs match in lean mode");
  assert.ok(leanRes.lanes.skills.length > 0 && leanRes.lanes.skills.length <= 3, `Unexpected skills lane: ${JSON.stringify(leanRes.lanes)}`);
  assert.ok(leanRes.lanes.plugins.includes("plugin:deploy-cloud-kit"), `Plugin sliced off in lean mode: ${JSON.stringify(leanRes)}`);
  assert.ok(leanRes.lanes.mcps.includes("mcp:vscode-deployer"), `MCP sliced off in lean mode: ${JSON.stringify(leanRes)}`);

  // Searching by declared tool name must find each MCP server
  const toolSearch1 = JSON.parse(rpc({
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "segment_vip_buyers", lean: true } }
  }).result.content[0].text);
  assert.ok(toolSearch1.matches.some((m) => m.id === "mcp:roo-crm"), `Expected mcp:roo-crm via tool name: ${JSON.stringify(toolSearch1)}`);

  const toolSearch2 = JSON.parse(rpc({
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "search_capabilities", arguments: { query: "publish_release_bundle", lean: true } }
  }).result.content[0].text);
  assert.ok(toolSearch2.matches.some((m) => m.id === "mcp:opencode-release"), `Expected mcp:opencode-release via tool name: ${JSON.stringify(toolSearch2)}`);
});

test("UNIV21: `custom-skills` auto-discovery indexes nested/top-level/host dirs and rejects symlink escapes outside $HOME", (t) => {
  const { base, homeDir, projDir } = makeEnv(t);
  const specs = [
    [path.join(homeDir, ".muse", "custom-skills", "media", "muse-nested-cap"), "muse-nested-cap", "Nested Muse custom skill for audio mastering."],
    [path.join(homeDir, "custom-skills", "home-custom-cap"), "home-custom-cap", "Top-level home custom skill for video captions."],
    [path.join(homeDir, "myhost", "custom-skills", "host-custom-cap"), "host-custom-cap", "Host custom skill for CRM cohort sync."]
  ];
  for (const [dir, slug, desc] of specs) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${slug}\n\n${desc}\n`, "utf8");
  }

  // Symlink escape target outside $HOME
  const outsideSkill = path.join(base, "outside-custom-skills", "escaped-custom");
  fs.mkdirSync(outsideSkill, { recursive: true });
  fs.writeFileSync(path.join(outsideSkill, "SKILL.md"), `---\nname: escaped-custom\ndescription: "Must never be discovered."\n---\n`, "utf8");
  const escapedRoot = path.join(homeDir, "evilhost", "custom-skills");
  fs.mkdirSync(path.dirname(escapedRoot), { recursive: true });
  let linkedOutside = false;
  try {
    fs.symlinkSync(path.dirname(outsideSkill), escapedRoot, process.platform === "win32" ? "junction" : "dir");
    linkedOutside = true;
  } catch { /* OS without symlink permission */ }

  const idx = scanCapabilities({ homeDir, cwd: projDir });
  const ids = new Set(idx.docs.map((d) => d.id));
  for (const [, slug] of specs) {
    assert.ok(ids.has(slug), `Expected custom-skills entry "${slug}" in ${JSON.stringify([...ids])}`);
    const doc = idx.docs.find((d) => d.id === slug);
    const resolved = resolveSkillFile(slug, { docPath: doc.path, homeDir, cwd: projDir });
    assert.ok(resolved && fs.existsSync(resolved), `Expected "${slug}" to resolve via resolveSkillFile`);
  }
  const rulesConfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "skills", "search-first", "hook", "skill-rules.json"), "utf8"));
  const matched = matchCapabilities("audio mastering muse-nested-cap", { rulesConfig, bm25Index: idx });
  assert.ok(matched.candidates.some((c) => c.id === "muse-nested-cap"), `Expected muse-nested-cap in ${JSON.stringify(matched.candidates.map((c) => c.id))}`);
  if (linkedOutside) {
    assert.equal(ids.has("escaped-custom"), false, "Symlinked custom-skills dir escaping $HOME must be blocked");
  }
});

test("UNIV22: Agent-aware vault profiles isolate muse/codex/goose/agents, reject unknown agents, roundtrip Muse, ignore foreign overhead, and scope doctor", (t) => {
  const { homeDir, projDir, runCli } = makeEnv(t);

  // 1. Explicit path isolation + no silent fallback to antigravity/.agents
  const agPaths = getVaultPaths(homeDir, "antigravity");
  const musePaths = getVaultPaths(homeDir, "muse");
  const codexPaths = getVaultPaths(homeDir, "codex");
  const goosePaths = getVaultPaths(homeDir, "goose");
  const agentsPaths = getVaultPaths(homeDir, "agents");

  assert.equal(musePaths.activeSkillsDir, path.join(homeDir, ".muse", "skills"));
  assert.deepEqual(musePaths.secondarySkillsDirs, [path.join(homeDir, ".muse", "custom-skills")]);
  assert.equal(codexPaths.activeSkillsDir, path.join(homeDir, ".codex", "skills"));
  assert.deepEqual(codexPaths.secondarySkillsDirs, []);
  assert.equal(goosePaths.activeSkillsDir, path.join(homeDir, ".goose", "skills"));
  assert.deepEqual(goosePaths.secondarySkillsDirs, []);
  assert.equal(agentsPaths.activeSkillsDir, path.join(homeDir, ".agents", "skills"));
  assert.notEqual(codexPaths.activeSkillsDir, agPaths.activeSkillsDir);
  assert.notEqual(goosePaths.activeSkillsDir, agPaths.activeSkillsDir);
  assert.notEqual(musePaths.activeSkillsDir, agPaths.activeSkillsDir);
  assert.ok(SUPPORTED_VAULT_AGENTS.includes("muse") && SUPPORTED_VAULT_AGENTS.includes("codex") && SUPPORTED_VAULT_AGENTS.includes("goose"));

  // Unknown agent must throw (engine) and exit 1 (CLI)
  assert.throws(() => getVaultPaths(homeDir, "nonexistent-agent"), /Unsupported vault agent/);
  const badCli = runCli(["vault", "optimize", "--agent", "nonexistent-agent", "--dry-run"]);
  assert.equal(badCli.status, 1);
  assert.match(badCli.stderr, /Unsupported vault agent/);

  // 2. measureAgentOverheadTokens("codex") must ignore ~/.claude.json
  fs.writeFileSync(path.join(homeDir, ".claude.json"), JSON.stringify({
    mcpServers: {
      "claude-only-1": { command: "npx" },
      "claude-only-2": { command: "npx" }
    }
  }), "utf8");
  const claudeOh = measureAgentOverheadTokens(homeDir, "claude-code");
  const codexOh = measureAgentOverheadTokens(homeDir, "codex");
  assert.ok(claudeOh.mcpToolsTokens > 0, "Expected claude-code overhead from ~/.claude.json");
  assert.equal(codexOh.mcpToolsTokens, 0, "codex overhead must NOT inherit ~/.claude.json");
  assert.equal(codexOh.totalOverheadTokens, 0);

  // 3. Muse optimizeVault + restoreVault roundtrip leaves antigravity & .agents untouched
  const agSentinel = path.join(homeDir, ".gemini", "config", "skills", "ag-keep", "SKILL.md");
  const agentsSentinel = path.join(homeDir, ".agents", "skills", "agents-keep", "SKILL.md");
  const museActive = path.join(homeDir, ".muse", "skills", "muse-hot", "SKILL.md");
  const museCustom = path.join(homeDir, ".muse", "custom-skills", "muse-extra", "SKILL.md");
  for (const [fp, name, desc] of [
    [agSentinel, "ag-keep", "Antigravity sentinel skill that must remain untouched."],
    [agentsSentinel, "agents-keep", "Shared agents sentinel skill that must remain untouched."],
    [museActive, "muse-hot", "Muse active skill with a fairly detailed description for testing vault slimming and restore integrity cleanly."],
    [museCustom, "muse-extra", "Muse custom skill stored in secondary custom-skills directory."]
  ]) {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${name}\n`, "utf8");
  }
  const museSf = path.join(homeDir, ".muse", "skills", "search-first", "SKILL.md");
  fs.mkdirSync(path.dirname(museSf), { recursive: true });
  fs.writeFileSync(museSf, `---\nname: search-first\ndescription: "Capability librarian."\n---\n\n# Search First\n`, "utf8");

  const origMuseCustom = fs.readFileSync(museCustom, "utf8");
  const opt = optimizeVault({ homeDir, agent: "muse", keepHot: 1, dryRun: false });
  assert.equal(opt.agent, "muse");
  assert.equal(opt.paths.activeSkillsDir, musePaths.activeSkillsDir);
  assert.equal(fs.existsSync(agSentinel), true, "Antigravity skill must stay untouched");
  assert.equal(fs.existsSync(agentsSentinel), true, ".agents skill must stay untouched");
  assert.equal(fs.existsSync(museActive), false, "Non-hot Muse skill should move to ~/.muse/skill-vault");
  assert.equal(fs.existsSync(museCustom), false, "Muse custom skill should move to ~/.muse/skill-vault");
  assert.equal(fs.existsSync(path.join(homeDir, ".muse", "skill-vault", "muse-extra", "SKILL.md")), true);

  const rest = restoreVault({ homeDir, agent: "muse", dryRun: false });
  assert.equal(rest.skippedCollisions, 0);
  assert.equal(fs.existsSync(museActive), true, "Muse active skill must restore");
  assert.equal(fs.existsSync(museCustom), true, "Muse custom skill must restore to custom-skills/");
  assert.equal(fs.readFileSync(museCustom, "utf8"), origMuseCustom);

  // 4. runDoctor on a Muse-only home reports [muse] budget from ~/.muse/skills + ~/.muse/custom-skills
  const museOnlyHome = path.join(homeDir, "muse-only-subhome");
  const moSf = path.join(museOnlyHome, ".muse", "skills", "search-first", "SKILL.md");
  const moCustom = path.join(museOnlyHome, ".muse", "custom-skills", "mo-extra", "SKILL.md");
  fs.mkdirSync(path.dirname(moSf), { recursive: true });
  fs.mkdirSync(path.dirname(moCustom), { recursive: true });
  fs.writeFileSync(moSf, `---\nname: search-first\ndescription: "Capability librarian."\n---\n\n# Search First\n`, "utf8");
  fs.writeFileSync(moCustom, `---\nname: mo-extra\ndescription: "Muse-only custom skill contributing real tokens."\n---\n\n# mo-extra\n`, "utf8");
  const docReport = runDoctor({ homeDir: museOnlyHome, cwd: projDir });
  const budgetCheck = docReport.checks.find((c) => c.name === "customization-budget");
  assert.ok(budgetCheck, "Expected customization-budget check");
  assert.match(budgetCheck.detail, /^\[muse\] /, `Expected [muse] prefix, got: ${budgetCheck.detail}`);
  assert.ok(!budgetCheck.detail.includes("skills=0"), `Expected non-zero skills tokens from Muse home, got: ${budgetCheck.detail}`);
});
