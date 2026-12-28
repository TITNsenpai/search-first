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
import { estimateTokens } from "../src/capsule.mjs";
import { auditSkillBundle } from "../src/auditor.mjs";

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
