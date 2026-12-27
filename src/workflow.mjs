import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { scanCapabilities } from "./indexer.mjs";
import { resolveSkillFile } from "./recall.mjs";
import { confidence, createMcpHandler, findRecommendedInstalls, rankCapabilities } from "./mcp_server.mjs";
import { splitSubGoals } from "./matcher.mjs";
import { parseSkillContract, arbitrateConflicts, buildTaskState, evaluateContractFit } from "./contracts.mjs";
import { readOutcomeEvents, recordOutcomeEvent } from "./outcomes.mjs";
import { projectDir, preferences } from "./project.mjs";
import { sha256Text, writeAtomicSecure, containsRawSecret } from "./security.mjs";
import { workspaceDigest } from "./integrity.mjs";

export function planRoles(goal) {
  if (/(?:e-?commerce|online store|storefront|متجر|متجرالكتروني)/i.test(goal) &&
      /(?:build|create|implement|develop|اعمل|صمم|ابني|انش[اأئ]|طوّر|طور)/i.test(goal)) {
    const tech = goal.match(/\b(?:next\.?js|react|vue|angular|svelte)\b/i)?.[0] || "";
    const db = goal.match(/\b(?:supabase|firebase|postgres|mysql|mongodb)\b/i)?.[0] || "";
    const pay = goal.match(/\b(?:stripe|paypal|paymob)\b/i)?.[0] || "";
    return [
      ["architecture", tech + " ecommerce architecture planning"],
      ["design", "storefront ui ux design"],
      ["data", db + " database schema"],
      ["api", db + " backend api"],
      ["implementation", tech + " ecommerce implementation"],
      ["auth", db + " authentication login"],
      ["payments", pay + " payments checkout"],
      ["security", "security review"],
      ["tests", "automated testing e2e"]
    ];
  }
  const parts = splitSubGoals(goal);
  return (parts.length ? parts : [goal]).map((query, i) => ["role-" + (i + 1), query]);
}

const normPathKey = (p) => process.platform === "win32" ? p.toLowerCase() : p;

function within(cwd, rel) {
  const file = path.resolve(cwd, rel);
  try {
    const resolvedFile = normPathKey(fs.realpathSync(file));
    const resolvedRoot = normPathKey(fs.realpathSync(cwd) + path.sep);
    return resolvedFile.startsWith(resolvedRoot);
  } catch { return false; }
}

// Expand the transitive dependency graph before returning anything to the model.
// Reparse the live files, not just cached index metadata.
export function checkSkills(ids, { idx, cwd, homeDir, tools = [], permissions = [], excluded = [], failed = [] }) {
  const byId = new Map(idx.docs.map(doc => [doc.id, doc]));
  const seen = new Set(), visiting = new Set(), order = [], problems = [], docs = [];
  const writers = new Map();
  function visit(id) {
    if (visiting.has(id)) { problems.push("Circular dependency at " + id); return; }
    if (seen.has(id)) return;
    if (seen.size >= 64) throw Error("Dependency limit exceeded");
    seen.add(id);
    if (excluded.includes(id) || failed.includes(id)) { problems.push("Excluded " + id); return; }
    const doc = byId.get(id);
    const file = doc && (!doc.kind || doc.kind === "skill") && resolveSkillFile(id, { docPath: doc.path, homeDir, cwd });
    if (!file) { problems.push("Missing skill " + id); return; }
    const rawContent = fs.readFileSync(file, "utf8");
    const parsed = parseSkillContract(rawContent, { skillId: id, filePath: file });
    if (doc.skillHash && doc.skillHash !== parsed.skillHash) { problems.push("Skill changed. Re-plan " + id); return; }
    if (!parsed.valid) { problems.push("Invalid contract " + id); return; }
    const contract = parsed.contract;
    const requires = contract?.requires || {};
    docs.push({ id, contract, rawContent });
    visiting.add(id);
    for (const dep of requires.skills || []) visit(dep);
    visiting.delete(id);
    for (const field of ["tools", "permissions"]) {
      const available = field === "tools" ? tools : permissions;
      for (const item of requires[field] || []) {
        if (!available.includes(item)) problems.push(id + " needs " + field + " " + item);
      }
    }
    const deps = new Set(requires.skills || []);
    for (const item of requires.files || []) {
      const writer = writers.get(normPathKey(path.resolve(cwd, item)));
      if (writer) deps.add(writer);
      else if (!within(cwd, item)) problems.push(id + " needs file " + item);
    }
    for (const item of contract?.produces?.files || []) {
      const name = path.resolve(cwd, item);
      const nameKey = normPathKey(name);
      if (!nameKey.startsWith(normPathKey(path.resolve(cwd) + path.sep))) problems.push(id + " invalid output " + item);
      if (writers.has(nameKey) && writers.get(nameKey) !== id) problems.push("Conflicting output " + item);
      writers.set(nameKey, id);
    }
    order.push({ id, after: [...deps], hash: parsed.skillHash, outputs: contract?.produces?.files || [],
      inputs: requires.files || [], checks: (contract?.verify || []).some(v => v.type !== "skill_read" && v.required !== false) });
  }
  for (const id of ids) visit(id);
  const arb = arbitrateConflicts(docs);
  for (const item of arb.unresolved) problems.push(item.humanQuestion);
  for (const item of arb.resolved) problems.push(item.loser + " conflicts with " + item.winner);
  return { compatible: problems.length === 0, problems, order };
}

function rpcCall(rpc, name, args) {
  const r = rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }).result;
  const text = r.content[0].text;
  if (r.isError) throw Error(text);
  return name === "get_skill_instructions" ? { text, ...r._meta } : JSON.parse(text);
}

export function workflow(action, opts, env) {
  const { cwd, homeDir, dir } = env;
  if (!["check","plan","next","verify","fail","choose","status"].includes(action)) {
    throw Error("workflow plan | check | next | verify | fail | choose | status");
  }
  const session = opts.session || "default";
  const file = path.join(projectDir(dir, cwd), "workflow-" + sha256Text(session).slice(0, 24) + ".json");
  const outcomes = path.join(dir, "outcomes.jsonl");
  const fresh = action === "plan" || action === "check";
  if (!fresh && !fs.existsSync(file)) throw Error("No plan for this session. Run workflow plan first.");
  let state = fresh ? null : JSON.parse(fs.readFileSync(file, "utf8"));
  // Only planning needs the whole catalog. Later calls resolve and reparse
  // the selected files from a compact, pinned list of candidates and dependencies.
  const idx = fresh ? scanCapabilities({ cwd, homeDir, includeWorkspace: true }) : { docs: state.catalog };
  const base = { idx, cwd, homeDir, tools: opts.tools ?? state?.tools, permissions: opts.permissions ?? state?.permissions };
  if (action === "check") {
    if (!opts.skills?.length) throw Error("workflow check needs skill IDs.");
    return checkSkills(opts.skills, base);
  }
  const save = () => writeAtomicSecure(file, JSON.stringify(state));
  if (action === "plan") {
    if (fs.existsSync(file) && !opts.replace) throw Error("Use a new session or --replace to replace its plan.");
    const { goal = "", roles = [], skills = [] } = opts;
    for (const label of [...skills, ...(opts.tools || []), ...(opts.permissions || [])]) {
      if (!/^[a-zA-Z0-9_.:@/-]{1,100}$/.test(label) || containsRawSecret(label)) throw Error("Use short non-secret IDs for skills, tools and permissions.");
    }
    if (!goal && !roles.length && !skills.length) throw Error("Specify a goal, --role or --skill.");
    const queries = roles.length ? roles.map((q,i) => ["role-" + (i + 1), q]) : skills.length ? [] : planRoles(goal);
    const excluded = [];
    const task = buildTaskState(goal, { cwd });
    for (const doc of idx.docs) {
      if (doc.contract && evaluateContractFit(doc.contract, task).excluded) excluded.push(doc.id);
    }
    const prefs = preferences(dir, cwd);
    const events = readOutcomeEvents(outcomes, { cwd });
    const picks = skills.map(id => ({ phase: "selected", id, candidates: [] }));
    for (const [phase, query] of queries) {
      const meta = {};
      const ranked = rankCapabilities(query, idx, { cwd, kind: "skill", limit: 6, outMeta: meta,
        allowNgramFallback: false, prefs, outcomeEvents: events }).filter(d => !excluded.includes(d.id) && d.id !== "search-first");
      // A single generic signal (e.g. "design") cannot justify assigning
      // a narrow specialist to a generated role like storefront UI.
      const eligible = ranked.filter(d => {
        const hit = meta.byId?.get(d.id);
        if (!hit) return false;
        const precise = hit.matchedContractClauses.some(x => !x.startsWith("triggers.signals:"));
        return precise || hit.matched.length >= 2 || (phase.startsWith("role-") && hit.score >= 4);
      });
      const decision = confidence(eligible, meta.byId);
      const candidates = eligible.map(d => d.id);
      const id = !decision.ask && candidates.length && decision.score >= 55 ? candidates[0] : null;
      picks.push({ phase, id, candidates, score: decision.score, skip: !candidates.length });
    }
    const wanted = new Set(picks.flatMap(p => [p.id, ...p.candidates]).filter(Boolean));
    const all = new Map(idx.docs.map(d => [d.id, d]));
    const catalog = [];
    for (const id of wanted) {
      const doc = all.get(id);
      if (!doc) continue;
      const { path, kind, workspaceOrigin, skillHash } = doc;
      catalog.push({ id, path, kind, workspaceOrigin, skillHash });
      for (const dep of doc.contract?.requires?.skills || []) wanted.add(dep);
    }
    state = { picks, catalog, tools: opts.tools, permissions: opts.permissions, failed: [], done: [], excluded, budget: opts.budget,
      gaps: findRecommendedInstalls([goal, ...queries.map(q => q[1])].join(" "), idx).map(({id,source}) => ({id,source})) };
    save();
  }
  const check = () => checkSkills(state.picks.map(p => p.id).filter(Boolean), {
    ...base, excluded: state.excluded, failed: state.failed
  });
  if (action === "choose") {
    const pick = state.picks.find(p => !p.id && !p.skip);
    if (!pick) throw Error("No open choice.");
    if (opts.id === "skip") pick.skip = true;
    else {
      if (!pick.candidates.includes(opts.id) || state.failed.includes(opts.id)) throw Error("Choose an offered skill or re-plan.");
      pick.id = opts.id;
    }
    save();
  }
  const report = check();
  const open = state.picks.find(p => !p.id && !p.skip);
  const done = id => state.done.some(d => d.id === id);
  const step = report.order.find(s => !done(s.id));
  const changed = state.done.some(d => !report.order.some(s => s.id === d.id && s.hash === d.hash && s.outputs.every(f => within(cwd,f))));
  const summary = () => ({
    stages: state.picks.map(p => ({ phase: p.phase, skill: p.id || (p.skip ? "manual" : null), score: p.score })),
    order: report.order.map(s => s.id), done: state.done.map(s => s.id), next: step?.id,
    ...(state.active ? { active: state.active } : {}),
    ...(state.failed.length ? { failed: state.failed } : {}),
    ...(state.gaps.length ? { suggestions: state.gaps } : {}),
    ...(report.problems.length ? { blocked: report.problems } : {}),
    ...(open ? { question: { phase: open.phase, choose: open.candidates.filter(id => !state.failed.includes(id)), manual: "skip" } } : {}),
    ...(state.finished ? { evidence: !changed && state.finished === workspaceDigest(cwd, dir) ? "current" : "stale" } : {})
  });
  if (["plan", "status", "choose"].includes(action)) return summary();
  if (open || !report.compatible) return { ...summary(), blocked: [...report.problems, ...(open ? ["Resolve open role with workflow choose"] : [])] };
  if (changed) {
    throw Error("Verified dependency changed or missing. Re-plan.");
  }
  if (!step) {
    if (action === "next" && state.finished && state.finished !== workspaceDigest(cwd, dir) && state.done.length) {
      // Re-open the last stage so its evidence can be renewed after edits.
      state.active = { ...state.done.pop(), renewal: true };
      delete state.finished;
      save();
      return { active: state.active, stale: true, hint: "Recheck work and rerun verification. Use --reload if needed." };
    }
    return summary();
  }
  if (step.inputs.some(f => !within(cwd, f))) throw Error("Missing input for " + step.id);
  if (state.active && (state.active.id !== step.id || state.active.hash !== step.hash)) throw Error("Skill changed. Re-plan.");
  const rpc = createMcpHandler({ homeDir, dataDir: dir, defaultCwd: cwd, index: idx });
  if (action === "next") {
    if (state.active && !opts.reload) return { active: state.active, hint: "Use --reload only if context was lost." };
    const sid = state.active?.session || randomUUID();
    const loaded = rpcCall(rpc, "get_skill_instructions", { skill_id: step.id, session_id: sid,
      section: "auto", query: opts.query, budget: opts.budget ?? state.budget });
    state.active = { id: step.id, session: sid, hash: step.hash };
    save();
    return { active: state.active, ...loaded };
  }
  if (!state.active) throw Error("Load this step with workflow next first.");
  if (action === "fail") {
    const picks = state.picks.filter(p => p.id === step.id);
    state.failed.push(step.id);
    delete state.active;
    for (const p of picks) {
      p.id = null;
      p.candidates = p.candidates.filter(id => !state.failed.includes(id) && !done(id) && !state.picks.some(x => x.id === id));
      p.candidates = p.candidates.filter(id => {
        p.id = id;
        const viable = check().compatible;
        p.id = null;
        return viable;
      });
    }
    save();
    recordOutcomeEvent(outcomes, { cwd, skillId: step.id, skillHash: step.hash, outcome: "failure", source: "workflow" });
    return picks.length ? { failed: step.id, alternatives: picks[0].candidates, next: "Choose a replacement, skip or re-plan." }
      : { failed: step.id, blocked: ["Required dependency failed. Re-plan."] };
  }
  if (!step.checks && !opts.commands?.length && !opts.redGreen?.length) throw Error("Use --require-command for a step without substantive contract checks.");
  const result = rpcCall(rpc, "verify_completion", { session_id: state.active.session, include_receipt: true,
    required_skills: [step.id], required_commands: opts.commands || [], required_red_green: opts.redGreen || [], attestations: opts.attestations || {} });
  const missing = step.outputs.filter(f => !within(cwd, f));
  if (!result.complete || missing.length) {
    return { complete: false, missing, status: result.receipt?.status, notTested: result.receipt?.notTested,
      checks: result.contractResults?.flatMap(r => r.checks.filter(c => c.status !== "pass")) };
  }
  const renewal = Boolean(state.active.renewal);
  state.done.push(state.active);
  delete state.active;
  const next = report.order.find(s => !done(s.id))?.id;
  if (!next) state.finished = workspaceDigest(cwd, dir) || "unknown";
  save();
  if (!renewal) recordOutcomeEvent(outcomes, { cwd, skillId: step.id, skillHash: step.hash, outcome: "success", source: "workflow" });
  return { verified: step.id, next, complete: !next && !state.picks.some(p => p.skip),
    manual: state.picks.filter(p => p.skip).map(p => p.phase) };
}
