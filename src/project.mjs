import fs from "node:fs";
import path from "node:path";
import {
  canonicalWorkspacePath,
  containsRawSecret,
  sha256Text,
  writeAtomicSecure,
  appendAuditEvent,
  readAuditEvents
} from "./security.mjs";
import { readOutcomeEvents } from "./outcomes.mjs";

export const projectDir = (dir, cwd) => path.join(dir, "projects", sha256Text(canonicalWorkspacePath(cwd)).slice(0, 24));
const prefsPath = (dir, cwd) => path.join(projectDir(dir, cwd), "preferences.json");
const usagePath = (dir, cwd) => path.join(projectDir(dir, cwd), "counts.jsonl");

function label(value, field) {
  if (!value || !/^[\p{L}\p{N}_.@:/+-]{1,96}$/u.test(value) || containsRawSecret(value)) {
    throw Error("Use a short, non-secret " + field + " ID.");
  }
  return value;
}

export function preferences(dir, cwd) {
  const file = prefsPath(dir, cwd);
  if (!fs.existsSync(file)) return {};
  const prefs = JSON.parse(fs.readFileSync(file, "utf8"));
  return Object.fromEntries(Object.entries(prefs).filter(([,v]) => ["prefer", "avoid"].includes(v)));
}

export function changePreference(dir, cwd, action, id) {
  const prefs = new Map(Object.entries(preferences(dir, cwd)));
  if (action === "forget") prefs.delete(label(id, "skill"));
  else if (["prefer", "avoid"].includes(action)) prefs.set(label(id, "skill"), action);
  else if (action !== "show") throw Error("project show | prefer ID | avoid ID | forget ID");
  const data = Object.fromEntries(prefs);
  if (action !== "show") writeAtomicSecure(prefsPath(dir, cwd), JSON.stringify(data));
  return data;
}

export function recordLoad(dir, cwd, { skillId, session, original, estimated, key }) {
  // Accounting failures must never block a successful read.
  try {
    appendAuditEvent(usagePath(dir, cwd), {
      event: "load", skillId: label(skillId, "skill"), original, estimated, key,
      task: session ? sha256Text(session).slice(0, 12) : "unscoped"
    });
  } catch { /* optional telemetry */ }
}

export function recordUsage(dir, cwd, opts) {
  const number = (value, integer = false) => {
    if (value == null || value === "" || !Number.isFinite(Number(value)) || Number(value) < 0 ||
      (integer && !Number.isSafeInteger(Number(value)))) throw Error("Invalid token count or price.");
    return Number(value);
  };
  if (!opts.session) throw Error("Missing --session");
  if (opts.cost != null && (opts.inputRate != null || opts.outputRate != null)) throw Error("Specify one price source.");
  const input = number(opts.input, true), output = number(opts.output, true);
  let usd = null, price = "unknown";
  if (opts.cost != null) {
    usd = number(opts.cost); price = "reported";
  } else if (opts.inputRate != null || opts.outputRate != null) {
    usd = (number(opts.inputRate) * input + number(opts.outputRate) * output) / 1e6;
    if (!Number.isFinite(usd)) throw Error("Invalid total cost.");
    price = "calculated";
  }
  return appendAuditEvent(usagePath(dir, cwd), {
    event: "usage", task: sha256Text(opts.session).slice(0, 12), model: label(opts.model, "model"),
    skillId: label(opts.skill, "skill"), input, output, usd, price
  });
}

function empty(id) {
  return { id, loads: 0, estimatedTokens: 0, deferredTokens: 0, input: 0, output: 0,
    reportedUSD: null, calculatedUSD: null, unpriced: 0, successes: 0, failures: 0, corrections: 0,
    passed: 0, failed: 0 };
}
function add(row, ev) {
  if (ev.event === "load") {
    row.loads++;
    row.estimatedTokens += ev.estimated;
    row.deferredTokens += Math.max(0, ev.original - ev.estimated);
  } else if (ev.event === "usage") {
    row.input += ev.input; row.output += ev.output;
    if (ev.price === "unknown") row.unpriced++;
    else row[ev.price + "USD"] += ev.usd;
  }
  if (ev.outcome === "success") row.successes++;
  if (ev.outcome === "failure") row.failures++;
  if (ev.outcome === "correction") row.corrections++;
  if (ev.compliance === "pass") row.passed++;
  if (ev.compliance === "fail") row.failed++;
}
function score(row) {
  const attempts = row.successes + row.failures + row.corrections;
  const verified = row.passed + row.failed;
  row.successRate = attempts ? Math.round(100 * row.successes / attempts) : null;
  row.complianceRate = verified ? Math.round(100 * row.passed / verified) : null;
  // Shrink small samples towards neutral. Efficiency matters only with
  // positive results, so short but failed instructions cannot win a bonus.
  const base = (2 * row.successes + row.passed + 1) / (2 * attempts + verified + 2);
  const ratio = row.deferredTokens / Math.max(1, row.deferredTokens + row.estimatedTokens);
  row.quality = attempts + verified ? Math.round(100 * base * (row.loads ? 0.95 + 0.05 * ratio : 1)) : null;
  return row;
}

export function projectReport(dir, cwd) {
  const counts = readAuditEvents(usagePath(dir, cwd), { limit: 2000 });
  const outcomes = readOutcomeEvents(path.join(dir, "outcomes.jsonl"), { cwd, includeLegacy: false });
  const totals = empty("total");
  const bySkill = new Map(), byTask = new Map(), byModel = new Map();
  const group = (map, id, ev) => {
    if (!id) return;
    if (!map.has(id)) map.set(id, empty(id));
    add(map.get(id), ev);
  };
  for (const ev of [...counts, ...outcomes]) {
    add(totals, ev);
    group(bySkill, ev.skillId, ev);
    group(byTask, ev.task, ev);
    group(byModel, ev.model, ev);
  }
  const rows = map => [...map.values()].map(score).sort((a,b) => b.loads - a.loads || a.id.localeCompare(b.id));
  return { totals: score(totals), skills: rows(bySkill), tasks: rows(byTask), models: rows(byModel) };
}
