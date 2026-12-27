import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { changePreference, projectReport, recordUsage } from "./project.mjs";
import { sandbox } from "./sandbox.mjs";
import { offlineBenchmark } from "./offline.mjs";
import { workflow } from "./workflow.mjs";
import { dashboard } from "./dashboard.mjs";
import { writeAtomicSecure } from "./security.mjs";

function options(args, single = [], multi = [], flags = []) {
  return parseArgs({ args, allowPositionals: true, strict: true, options: Object.fromEntries([
    ...single.map(k => [k, { type: "string" }]),
    ...multi.map(k => [k, { type: "string", multiple: true }]),
    ...flags.map(k => [k, { type: "boolean" }])
  ]) });
}

export function runExtension(cmd, args, env) {
  const { cwd, dir, repo } = env;
  const output = value => console.log(JSON.stringify(value));
  if (cmd === "sandbox") {
    const split = args.indexOf("--");
    if (split < 0) throw Error("sandbox [--input relative-file] -- program args...");
    const { values, positionals } = options(args.slice(0, split), [], ["input"]);
    if (positionals.length) throw Error("Specify --input for each file.");
    const result = sandbox(args.slice(split + 1), { cwd, inputs: values.input });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    return result.status;
  }
  if (cmd === "eval") {
    const data = offlineBenchmark(repo);
    if (!args.includes("--json")) data.rows = data.rows.filter(r => !r.pass || !r.samePick);
    output(data);
    return data.correct === data.total && !data.changedPicks ? 0 : 1;
  }
  if (cmd === "project") {
    const prefs = changePreference(dir, cwd, args[0] || "show", args[1]);
    output({ preferences: prefs, ...(args[0] && args[0] !== "show" ? {} :
      { history: projectReport(dir, cwd).skills.map(({id, loads, successes, failures}) => ({id, loads, successes, failures})) }) });
  } else if (cmd === "usage") {
    const { values: v } = options(args, ["session", "model", "skill", "input", "output", "cost", "input-rate", "output-rate"]);
    if (args[0] !== "record") throw Error("Use usage record.");
    output(recordUsage(dir, cwd, { ...v, inputRate: v["input-rate"], outputRate: v["output-rate"] }));
  } else if (cmd === "workflow") {
    const { values: v, positionals: [action, ...rest] } = options(args,
      ["session", "budget", "query"], ["role", "skill", "tool", "permission", "attest", "require-command", "require-red-green"], ["replace", "reload"]);
    const attestations = Object.fromEntries((v.attest || []).map(pair => {
      const eq = pair.indexOf("=");
      if (eq < 1) throw Error("Use --attest id=evidence");
      return [pair.slice(0, eq), pair.slice(eq + 1)];
    }));
    const budget = v.budget == null ? undefined : Number(v.budget);
    if (budget != null && (!Number.isInteger(budget) || budget < 1 || budget > 100000)) throw Error("Invalid budget.");
    const result = workflow(action, { ...v, budget, goal: rest.join(" "), id: rest[0], roles: v.role,
      skills: action === "check" ? rest.concat(v.skill || []) : v.skill, tools: v.tool, permissions: v.permission,
      commands: v["require-command"], redGreen: v["require-red-green"], attestations }, env);
    output(result);
    if (result.compatible === false || result.blocked || (action === "verify" && !result.verified)) return 2;
  } else {
    const report = projectReport(dir, cwd);
    if (cmd === "dashboard") {
      const { values } = options(args, ["out"], [], ["replace"]);
      const file = path.resolve(values.out || "search-first.html");
      if (!/\.html?$/i.test(file)) throw Error("Use an HTML filename.");
      if (fs.existsSync(file) && !values.replace) throw Error("Report exists. Choose --out or use --replace.");
      writeAtomicSecure(file, dashboard(report, offlineBenchmark(repo)));
      output({ file });
    } else output(cmd === "quality" ? report.skills : report);
  }
  return 0;
}
