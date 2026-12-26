import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { scanCapabilities } from "./indexer.mjs";
import { createMcpHandler } from "./mcp_server.mjs";
import { estimateTokens } from "./capsule.mjs";

const sql = "sql-migration-pro", vector = "svg-brand-mark", bug = "tdd-bugfix-contract", db = "firestore-rules-guard";
const cases = [
  ["sql migration with rollback", sql], ["عايز ترحيل SQL آمن", sql], ["ابغى ترحيل للـPostgres", sql],
  ["بدي قواعد فايرستور", db], ["بغيت قواعد فايرستور", db], ["firestore.rules permissions", db],
  ["صمملي لوجو SVG", vector], ["sammem sh3ar", vector], ["٣ayez logo", vector], ["design a monogram", vector],
  ["صلحلي باج", bug], ["salla7 bug", bug], ["fix crash with regression test", bug],
  ["good morning", null], ["كيف حالك", null], ["bake sourdough bread", null], ["convert WAV to MP3", null]
];

// Fixed corpus, empty home, no machine-specific paths in measured output.
export function offlineBenchmark(repo) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-offline-"));
  try {
    const dir = path.join(repo, "evals", "fixtures", "contracts");
    const index = scanCapabilities({ homeDir, cwd: homeDir, extraDirs: [dir], isolated: true });
    const rpc = createMcpHandler({ index, homeDir, defaultCwd: homeDir, dataDir: path.join(homeDir, "state") });
    const run = (query, lean) => {
      const r = rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "search_capabilities", arguments: { query, lean, mode: "scout", limit: lean ? 3 : 8 }
      } }).result;
      if (r.isError) throw Error(r.content[0].text);
      const body = JSON.parse(r.content[0].text);
      for (const item of body.matches || []) if (item.path) item.path = item.id + "/SKILL.md";
      return { id: body.matches?.[0]?.id || null, tokens: estimateTokens(JSON.stringify(body)) };
    };
    const rows = cases.map(([query, expected]) => {
      const lean = run(query, true), detailed = run(query, false);
      return { query, expected, picked: lean.id, pass: expected === lean.id, samePick: lean.id === detailed.id,
        lean: lean.tokens, detailed: detailed.tokens };
    });
    const sum = key => rows.reduce((n, r) => n + r[key], 0);
    return { fixtures: index.docs.length, total: rows.length, correct: rows.filter(r => r.pass).length,
      falsePositives: rows.filter(r => !r.expected && r.picked).length, changedPicks: rows.filter(r => !r.samePick).length,
      estimatedSearchTokens: { detailed: sum("detailed"), lean: sum("lean") }, rows };
  } finally { fs.rmSync(homeDir, { recursive: true, force: true }); }
}
