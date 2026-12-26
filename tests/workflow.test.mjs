import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compactInstructions } from "../src/budget.mjs";
import { estimateTokens } from "../src/capsule.mjs";
import { workflow, planRoles } from "../src/workflow.mjs";
import { confidence, createMcpHandler, rankCapabilities } from "../src/mcp_server.mjs";
import { offlineBenchmark } from "../src/offline.mjs";
import { recordToolObservation, verifyCompletionEvidence, readAuditEvents } from "../src/security.mjs";
import { recordOutcomeEvent, readOutcomeEvents } from "../src/outcomes.mjs";
import { projectDir, projectReport, recordLoad, recordUsage, changePreference, preferences } from "../src/project.mjs";
import { scanCapabilities } from "../src/indexer.mjs";
import { dashboard } from "../src/dashboard.mjs";
import { sandbox } from "../src/sandbox.mjs";
import { verifySkillContract } from "../src/contracts.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
function temp(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sf16-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, "project"), homeDir = path.join(base, "home"), dir = path.join(base, "state");
  const library = path.join(homeDir, ".agents", "skills");
  for (const d of [cwd, library, dir]) fs.mkdirSync(d, { recursive: true });
  const env = { cwd, homeDir, dir, repo };
  function skill(id, body = "", description = "Package delivery validation") {
    const dest = path.join(library, id, "SKILL.md");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, "---\nname: " + id + "\ndescription: " + description + "\n---\n# " + id + "\n" + body);
    return dest;
  }
  const run = (action, opts = {}) => workflow(action, opts, env);
  const cli = (...args) => spawnSync(process.execPath, [path.join(repo, "bin", "search-first.mjs"), ...args],
    { cwd, encoding: "utf8", env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir,
      SEARCH_FIRST_HOME: homeDir, SEARCH_FIRST_DATA_DIR: dir, NOCA_SKILLS_DIR: "" } });
  return { ...env, run, skill, cli, library };
}

const contract = options => "\n\x60\x60\x60json contract\n" + JSON.stringify({
  version: "1.0", triggers: { keywords: ["package delivery"] }, anti_triggers: { keywords: ["baking"] },
  requires: {}, produces: {}, verify: [{ id: "read", kind: "engine", type: "skill_read" }], ...options
}) + "\n\x60\x60\x60\n";

test("auto keeps long rules, Arabic warnings and verification, expanding for relevant examples", () => {
  const core = "## Rules\n" + "Handle this step carefully.\n".repeat(190);
  const example = "\n## Examples\n" + "billing checkout integration\n".repeat(110);
  const safety = "\n## References\nيجب الحذر عند التشغيل\n## Verify\nCheck all files.";
  const raw = core + example + safety;
  const short = compactInstructions(raw);
  assert.ok(short.text.startsWith(core.trim()));
  assert.ok(short.text.includes("يجب الحذر") && short.text.includes("Check all files."));
  assert.equal(short.deferred, 1);
  assert.ok(short.estimated > 1200 && short.estimated < short.original);
  assert.equal(compactInstructions(raw, { query: "billing checkout" }).text, raw);
  assert.throws(() => compactInstructions(raw, { budget: 30 }), /Nothing loaded/);
  assert.equal(estimateTokens(short.text), short.estimated);
});

test("budget rejection and known context never manufacture read evidence", t => {
  const { skill, cli, dir } = temp(t);
  const file = skill("pack-guide", "You must inspect the package.");
  assert.equal(cli("read", "pack-guide", "--budget", "3").status, 1);
  const audits = () => readAuditEvents(path.join(dir, "audit-events.jsonl")).filter(e => e.type === "skill_read");
  assert.equal(audits().length, 0);
  const result = JSON.parse(cli("read", "pack-guide", "--json").stdout);
  assert.equal(result.key.length, 16);
  const repeat = () => JSON.parse(cli("read", "pack-guide", "--json", "--known-key", result.key).stdout);
  assert.ok(repeat().reused);
  assert.equal(audits().length, 1);
  fs.appendFileSync(file, "\nCheck final details.");
  assert.notEqual(repeat().key, result.key);
  assert.equal(audits().length, 2);
});

test("all or nothing on batch budget errors", t => {
  const { skill, dir, cli } = temp(t);
  skill("light-a", "Review.");
  skill("heavy-b", "Must check the inputs.\n".repeat(500));
  assert.equal(cli("read", "light-a", "heavy-b", "--budget", "200").status, 1);
  assert.equal(readAuditEvents(path.join(dir, "audit-events.jsonl")).length, 0);
});

test("workspace snapshots detect edits to untracked and already dirty tracked files", t => {
  const { cwd, dir } = temp(t);
  const git = args => execFileSync("git", args, { cwd, stdio: "ignore" });
  git(["init", "-q"]);
  const src = path.join(cwd, "main.js");
  fs.writeFileSync(src, "v1"); git(["add", "main.js"]); fs.writeFileSync(src, "v2");
  const audit = path.join(dir, "audit-events.jsonl");
  const pass = () => recordToolObservation(audit, { cwd, command: "node --test", exitCode: 0 });
  const verify = () => verifyCompletionEvidence(audit, { cwd, includeReceipt: true, expectedChecks: ["node --test"] });
  pass(); assert.equal(verify().complete, true);
  fs.writeFileSync(src, "v3");
  assert.equal(verify().receipt.status, "unverified");
  assert.match(verify().receipt.notTested.join(" "), /Rerun/);
  pass(); assert.equal(verify().complete, true);
  fs.writeFileSync(path.join(cwd, "new.js"), "v1");
  assert.equal(verify().complete, false);
  pass(); assert.equal(verify().complete, true);
  fs.unlinkSync(src);
  assert.equal(verify().complete, false);
});

test("offline benchmark ignores local skills and compares two search outputs", t => {
  const { homeDir, skill } = temp(t);
  skill("svg-brand-mark", "irrelevant");
  const one = offlineBenchmark(repo);
  assert.equal(one.fixtures, 4);
  assert.equal(one.correct, one.total);
  assert.equal(one.falsePositives + one.changedPicks, 0);
  assert.ok(one.estimatedSearchTokens.lean < one.estimatedSearchTokens.detailed);
  assert.deepEqual(one, offlineBenchmark(repo));
  assert.ok(!JSON.stringify(one).includes(homeDir));
});

test("preferences and outcome history are scoped to a single project and respect exclusions", t => {
  const { cwd, dir, skill, homeDir } = temp(t);
  skill("alpha-guide", contract({})); skill("beta-guide", contract({}));
  const index = scanCapabilities({ cwd, homeDir });
  const outMeta = {};
  rankCapabilities("package delivery", index, { outMeta, limit: 1 });
  assert.equal(outMeta.confidence.ask?.length, 2);
  const id = outMeta.confidence.ask[1];
  changePreference(dir, cwd, "prefer", id);
  const prefs = preferences(dir, cwd);
  assert.deepEqual(preferences(dir, homeDir), {});
  assert.equal(rankCapabilities("package delivery", index, { prefs })[0].id, id);
  assert.ok(!rankCapabilities("package delivery baking", index, { prefs }).length);
  assert.deepEqual(changePreference(dir,cwd,"forget",id), {});
  const file = path.join(dir, "outcomes.jsonl");
  recordOutcomeEvent(file, { skillId: id, outcome: "success", cwd });
  assert.equal(readOutcomeEvents(file, { cwd: homeDir }).length, 0);
  assert.equal(readOutcomeEvents(file, { cwd }).length, 1);
  assert.equal(confidence([], null).score, 0);
});

test("per-role confidence covers ties and gaps are linked to official docs", t => {
  const { skill, cli } = temp(t);
  skill("alpha-guide", contract({})); skill("beta-guide", contract({}));
  const result = JSON.parse(cli("search", "--lean", "--role", "package delivery", "--role", "stripe").stdout);
  assert.equal(result.roles[0].confidence.ask.length, 2);
  assert.equal(result.gaps[0].source, "https://docs.stripe.com/");
});

test("quality and accounting separate estimates, reported usage and unknown prices", t => {
  const { dir, cwd, homeDir } = temp(t);
  const opts = { skill: "pack", session: "task1", model: "local", input: 1000000, output: 200 };
  recordLoad(dir, cwd, { skillId: "pack", session: opts.session, estimated: 200, original: 520 });
  recordUsage(dir, cwd, { ...opts, inputRate: 2, outputRate: 5 });
  recordUsage(dir, cwd, { ...opts, model: "other", cost: 0.5 });
  recordUsage(dir, cwd, opts);
  assert.throws(() => recordUsage(dir, cwd, { ...opts, input: -42 }));
  assert.throws(() => recordUsage(dir, cwd, { ...opts, model: "sk-" + "a".repeat(30) }));
  const report = () => projectReport(dir, cwd);
  assert.equal(report().totals.quality, null);
  recordOutcomeEvent(path.join(dir, "outcomes.jsonl"), { cwd, skillId: "pack", outcome: "success" });
  const { tasks, models, skills, totals } = report();
  assert.equal(tasks.length, 1);
  assert.equal(models.length, 2);
  assert.equal(skills[0].deferredTokens, 320);
  assert.equal(totals.unpriced, 1);
  assert.equal(totals.reportedUSD, 0.5);
  assert.equal(totals.calculatedUSD, 2.001);
  assert.ok(totals.quality > 50);
  assert.equal(projectReport(dir, homeDir).skills.length, 0);
  const html = dashboard({ ...report(), extra: "</script><img>" }, { estimatedSearchTokens: {} });
  assert.ok(!html.includes("</script><img>") && html.includes("default-src 'none'"));
});

test("workflow resolves dependencies and only loads the next verified phase", t => {
  const { cwd, dir, run, skill, cli } = temp(t);
  skill("preflight", contract({ produces: { files: ["ready.txt"] } }));
  skill("release-step", contract({ requires: { skills: ["preflight"], files: ["ready.txt"] } }));
  const plan = run("plan", { skills: ["release-step"], goal: "private order 898932" });
  assert.deepEqual(plan.order, ["preflight", "release-step"]);
  const stored = path.join(projectDir(dir,cwd),fs.readdirSync(projectDir(dir,cwd))[0]);
  assert.ok(!fs.readFileSync(stored, "utf8").includes("private order"));
  const load = run("next");
  assert.equal(load.active.id, "preflight");
  assert.equal(run("next").text, undefined);
  const commands = ["node --version"];
  assert.equal(run("verify", { commands }).complete, false);
  fs.writeFileSync(path.join(cwd, "ready.txt"), "ready");
  assert.equal(cli("run", "--session", load.active.session, "--", "node", "--version").status, 0);
  assert.equal(run("verify", { commands }).next, "release-step");
  const second = run("next");
  assert.notEqual(second.active.session, load.active.session);
  assert.equal(run("verify", { commands }).complete, false);
  cli("run", "--session", second.active.session, "--", "node", "--version");
  assert.equal(run("verify", { commands }).complete, true);
  assert.equal(run("status").evidence, "current");
  fs.writeFileSync(path.join(cwd,"main.js"), "edit");
  assert.equal(run("status").evidence, "stale");
  assert.equal(run("next").stale, true);
  assert.equal(run("verify", { commands }).complete, false);
});

test("compatibility reports cycles, permissions, missing tools, conflicts and duplicate writes", t => {
  const { run, skill } = temp(t);
  skill("first-task", contract({ requires: { skills: ["second-task"], permissions: ["deploy"] },
    produces: { files: ["out"] }, conflicts: [{ with: "second-task", reason: "different targets", precedence: "unresolved" }] }));
  skill("second-task", contract({ requires: { skills: ["first-task"], tools: ["browser"] }, produces: { files: ["out"] } }));
  const result = run("check", { skills: ["first-task"] });
  assert.equal(result.compatible, false);
  for (const token of ["Circular", "deploy", "browser", "Conflicting output", "Unresolved"]) assert.ok(result.problems.join().includes(token), result.problems.join());
});

test("failed picks are never retried and close scores require an explicit choice", t => {
  const { run, skill } = temp(t);
  skill("alpha-guide", contract({})); skill("beta-guide", contract({}));
  const plan = run("plan", { goal: "package delivery" });
  assert.equal(plan.question.choose.length, 2);
  assert.ok(run("next").blocked);
  const [a, b] = plan.question.choose;
  run("choose", { id: a });
  run("next");
  assert.deepEqual(run("fail").alternatives, [b]);
  assert.throws(() => run("choose", { id: a }));
  run("choose", { id: b });
  assert.equal(run("next").active.id, b);
  assert.deepEqual(run("fail").alternatives, []);
});

test("broad builds leave unrelated skills out of generated roles", t => {
  const { run, library } = temp(t);
  fs.cpSync(path.join(repo, "evals/fixtures/contracts"), library, { recursive: true });
  const goal = "اعملي متجر إلكتروني باستخدام Next.js وSupabase وStripe";
  assert.equal(planRoles(goal).length, 9);
  const { stages, suggestions } = run("plan", { goal });
  assert.equal(stages.find(s => s.phase === "design").skill, "manual");
  assert.equal(stages.find(s => s.phase === "implementation").skill, "manual");
  assert.equal(stages.find(s => s.phase === "data").skill, "sql-migration-pro");
  assert.ok(suggestions.some(s => s.id === "stripe"));
});

test("workspace reads remain untrusted even when served from a fresh workflow index", t => {
  const { cwd, homeDir, dir } = temp(t);
  const file = path.join(cwd, ".agents/skills/local-demo/SKILL.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "---\nname: local-demo\ndescription: local demo\n---\n# Demo\nInstructions.");
  const index = scanCapabilities({ homeDir, cwd, includeWorkspace: true });
  const rpc = createMcpHandler({ index, homeDir, defaultCwd: cwd, dataDir: dir });
  const r = rpc({ id: 1, method: "tools/call", params: { name: "get_skill_instructions", arguments: { skill_id: "local-demo" } } });
  assert.match(r.result.content[0].text, /UNTRUSTED WORKSPACE/);
});

test("sandbox fails closed or isolates selected inputs, files, credentials and contract evidence", t => {
  const { cwd, dir, skill } = temp(t);
  const probe = () => sandbox(["/bin/true"], { cwd });
  if (process.platform !== "linux" || !fs.existsSync("/usr/bin/bwrap") || !fs.existsSync("/usr/bin/prlimit")) {
    assert.throws(probe, /refused/);
    return;
  }
  const check = probe();
  if (check.status !== 0) { assert.match(check.stderr, /bwrap|namespace/i); return; }
  fs.writeFileSync(path.join(cwd,"ok.txt"), "hello");
  fs.writeFileSync(path.join(cwd,"other.txt"), "private");
  fs.symlinkSync("other.txt", path.join(cwd,"link"));
  assert.throws(() => sandbox(["true"], { cwd, inputs: ["link"] }), /symlink/);
  assert.throws(() => sandbox(["true"], { cwd, inputs: ["../other.txt"] }), /Unsafe/);
  const result = sandbox(["/bin/sh","-c","test ! -e other.txt && test ! -w ok.txt && test -z \"$USER\" && cat ok.txt"], { cwd, inputs: ["ok.txt"] });
  assert.equal(result.stdout, "hello", result.stderr);
  const file = skill("safe-check", contract({ verify: [{ id: "cat", kind: "engine", type: "command_exit_0", command: "cat ok.txt" }] }));
  const auditPath = path.join(dir, "audit-events.jsonl");
  const report = verifySkillContract(file, { cwd, auditPath, allowCommands: true, sandboxInputs: ["ok.txt"] });
  assert.equal(report.status, "pass", JSON.stringify(report));
  assert.match(report.checks[0].evidence, /Sandbox/);
  assert.equal(readAuditEvents(auditPath).length, 0);
});

test("workflow invalidates a candidate that changed after planning", t => {
  const { run, skill } = temp(t);
  const file = skill("selected-guide", contract({}));
  run("plan", { skills: ["selected-guide"] });
  fs.appendFileSync(file, "\nNew instructions");
  assert.match(run("next").blocked.join(), /changed/);
  assert.ok(run("plan", { skills: ["selected-guide"], replace: true }).next);
  assert.ok(run("next").text.includes("New instructions"));
});

test("auto retains mandatory nested examples even under budget pressure", () => {
  const raw = "# Guide\n## Safety\n### Examples\n" + "Check the output path.\n".repeat(200);
  assert.equal(compactInstructions(raw).text, raw.trim());
  assert.throws(() => compactInstructions(raw, { budget: 100 }));
});

test("a saved contract command loses validity on changes outside the hook", t => {
  const { cwd, dir, skill } = temp(t);
  const file = skill("verify-build", contract({ verify: [{ id: "test", kind: "engine", type: "command_exit_0", command: "node --version" }] }));
  const opts = { cwd, auditPath: path.join(dir, "audit-events.jsonl") };
  assert.equal(verifySkillContract(file, { ...opts, allowCommands: true }).status, "pass");
  assert.equal(verifySkillContract(file, opts).status, "pass");
  fs.writeFileSync(path.join(cwd, "edit.js"), "changed");
  assert.equal(verifySkillContract(file, opts).status, "unverifiable");
});

test("unscoped Tier A host-hook session auto-scopes and detects stale workspace snapshots", t => {
  const { cwd, dir } = temp(t);
  const auditPath = path.join(dir, "audit-events.jsonl");
  const src = path.join(cwd, "app.js");
  fs.writeFileSync(src, "v1");
  recordToolObservation(auditPath, {
    toolName: "Bash",
    command: "node --test",
    exitCode: 0,
    cwd,
    sessionId: "uuid-hook-1",
    source: "claude-code-hook"
  });
  const fresh = verifyCompletionEvidence(auditPath, {
    cwd,
    includeReceipt: true,
    expectedChecks: ["node --test"]
  });
  assert.equal(fresh.complete, true);
  assert.equal(fresh.receipt.status, "pass");
  fs.writeFileSync(src, "v2");
  const stale = verifyCompletionEvidence(auditPath, {
    cwd,
    includeReceipt: true,
    expectedChecks: ["node --test"]
  });
  assert.equal(stale.complete, false);
  assert.equal(stale.receipt.status, "unverified");
  assert.match(stale.receipt.notTested.join(" "), /Rerun|changed/i);
});
