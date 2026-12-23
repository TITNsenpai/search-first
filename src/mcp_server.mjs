/**
 * Universal Zero-Dependency MCP Server (`search-first mcp`, v7.0.0).
 *
 * Bridges hook-less AI coding agents (Windsurf, Cline, Roo Code, Codex, Cursor,
 * GitHub Copilot, OpenCode, Gemini CLI, Claude IDE Extensions) to the full
 * `search-first` Cognitive Auto-Recall Engine over standard `stdio` JSON-RPC 2.0.
 *
 * Supports BOTH MCP stdio wire framings automatically:
 *   1. Newline-delimited JSON-RPC 2.0 (MCP 2024-11-05 / 2025-03-26 standard)
 *   2. LSP-style `Content-Length: <bytes>\r\n\r\n` framing
 *
 * Exposes 4 high-leverage JIT tools (solving MCP context bloat & 200-skill truncation):
 *   - `route_task`: Cognitive capability routing + auto-recalled top SKILL.md digest (<10ms)
 *   - `get_skill_instructions`: On-demand full `SKILL.md` loader
 *   - `record_skill_feedback`: Self-learning habit reinforcement & negative penalties
 *   - `audit_skills`: Diagnose & auto-repair broken `SKILL.md` YAML frontmatter
 */

import fs from "fs";
import path from "path";
import os from "os";
import { scanCapabilities, scanWorkspaceOverlay, buildFastPathMap } from "./indexer.mjs";
import { matchCapabilities } from "./matcher.mjs";
import { tokenizeStructured, stemEnglishToken } from "./normalize.mjs";
import {
  extractFrameSignals,
  scoreSemanticFramesFromSignals,
  conceptSimilarity,
  computeCharNgramVector,
  charNgramCosine
} from "./semantic.mjs";
import { detectWorkspaceContext } from "./context.mjs";
import { loadLearnedRules, loadUsageMemory, learnFromMiss, recordSkillPenalty, recordSkillUsage } from "./memory.mjs";
import { resolveSkillFile, extractSkillCore, decodeCompactPath } from "./recall.mjs";
import { auditAllSkills } from "./auditor.mjs";
import { recordModelSearch, recordVerifiedSkillOpen } from "./telemetry.mjs";
import { analyzeCustomizationBudget } from "./vault.mjs";
import { detectSimilarSkillClusters } from "./consolidator.mjs";
import { MAX_MCP_MESSAGE_BYTES, writeAtomicSecure, isWorkspaceTrusted } from "./security.mjs";

const PROTOCOL_DEFAULT = "2024-11-05";

const TOOLS = [
  {
    name: "route_task",
    description:
      "Call FIRST before acting on any non-trivial user task. Searches all installed SKILL.md files (including skills truncated from system prompt), Plugins, and MCP servers in <10ms, returning the top <=3 capabilities, playbooks, safety guardrails, marketplace hints, and auto-recalled core rules of the #1 skill.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The user's task description or prompt (in any language: English, Arabic, etc.)"
        },
        cwd: {
          type: "string",
          description: "Optional active workspace directory path for stack fingerprinting"
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "get_skill_instructions",
    description:
      "Load the full SKILL.md instructions for a specific skill ID on demand (Progressive JIT Disclosure without bloating baseline context).",
    inputSchema: {
      type: "object",
      properties: {
        skill_id: {
          type: "string",
          description: "The skill identifier (e.g. 'logo-design', 'systematic-debugging', 'pdf-pro')"
        },
        max_chars: {
          type: "integer",
          description: "Optional character budget limit (default 8000)"
        }
      },
      required: ["skill_id"]
    }
  },
  {
    name: "record_skill_feedback",
    description:
      "Teach search-first's persistent memory when a skill succeeded, missed a trigger phrase, or was rejected by the user.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The user prompt associated with this feedback"
        },
        expected_skill: {
          type: "string",
          description: "Skill ID that SHOULD trigger for prompts like this"
        },
        rejected_skill: {
          type: "string",
          description: "Noisy/wrong Skill ID to penalize in habit memory"
        }
      }
    }
  },
  {
    name: "audit_skills",
    description:
      "Scan all installed SKILL.md files for broken YAML frontmatter, UTF-8 BOMs, unquoted colons, or lowercase filenames, optionally auto-fixing them.",
    inputSchema: {
      type: "object",
      properties: {
        fix: {
          type: "boolean",
          description: "Set true to automatically repair missing/malformed YAML frontmatter in place"
        }
      }
    }
  },
  {
    name: "search_capabilities",
    description:
      "SCOUT installed skills, plugins, and MCP servers for a task (do NOT load full SKILL.md yet if the request is broad/ambiguous). Send 5-12 English keywords and synonyms (translate from the user's language). For broad/team-sized builds, also check search_marketplace for missing tools, ask 2-4 high-impact scoping questions, prune unused picks (re-search if answers add needs), THEN call get_skill_instructions on only the final 1-3 skills.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "English keywords and synonyms for the task and domain" },
        kind: {
          type: "string",
          enum: ["all", "skill", "plugin", "mcp"],
          description: "Optional capability kind filter (default 'all')"
        },
        limit: { type: "integer", description: "Max results to return (default 10)" }
      },
      required: ["query"]
    }
  },
  {
    name: "customization_budget",
    description:
      "Analyze the 20,000-token agent customization budget, excluded skills count, top bloated SKILL.md frontmatters, and L1/L2 Skill Vault savings.",
    inputSchema: {
      type: "object",
      properties: {
        keep_hot: { type: "integer", description: "Number of L1 pinned hot skills to project (default 15)" }
      }
    }
  },
  {
    name: "find_similar_skills",
    description:
      "Detect overlapping/similar skill clusters that can be losslessly consolidated into unified Super-Skills to eliminate catalog token bloat.",
    inputSchema: {
      type: "object",
      properties: {
        min_cluster_size: { type: "integer", description: "Minimum similar skills per cluster (default 3)" }
      }
    }
  }
];

const RANK_NGRAM_CACHE = new WeakMap();

function getRankDocVectors(idx) {
  let cache = RANK_NGRAM_CACHE.get(idx);
  if (cache) return cache;
  const docs = idx?.docs || [];
  cache = docs.map((d) => computeCharNgramVector(`${d.id || ""} ${d.description || ""}`));
  RANK_NGRAM_CACHE.set(idx, cache);
  return cache;
}

/**
 * Recall-oriented capability search for the MODEL to call (it already understands every language,
 * so it should send English keywords/synonyms). Unlike the hook there is no abstention here:
 * the model is the judge, so we return the best-ranked candidates for any non-empty overlap.
 */
export function rankCapabilities(
  query,
  idx,
  { kind = null, limit = 8, allowNgramFallback = true, minScore = 0, minMatchedSlots = 1 } = {}
) {
  const docs = idx?.docs || [];
  const q = String(query || "").trim();
  if (!q) return docs.filter((d) => !kind || (d.kind || "skill") === kind).slice(0, limit);
  if (docs.length === 0) return [];

  // Pure-English BM25 when the model sends English keywords; Arabic fallback only if 0 ASCII words exist.
  const hasAsciiWords = /[a-zA-Z]{2,}/.test(q);
  const structured = tokenizeStructured(q, { expandArabic: !hasAsciiWords, knownPostings: idx?.postings });
  if (structured.length === 0) return [];

  // Group structured tokens by srcIdx, then deduplicate into canonical query slots
  const bySrc = new Map();
  for (const item of structured) {
    if (!item?.term) continue;
    let group = bySrc.get(item.srcIdx);
    if (!group) {
      group = { primary: item.origin || item.term, surface: null, variants: new Map() };
      bySrc.set(item.srcIdx, group);
    }
    const w = item.weight ?? 1.0;
    const prevW = group.variants.get(item.term) || 0;
    if (w > prevW) group.variants.set(item.term, w);
    if (item.kind === "surface" && !group.surface) {
      group.surface = item.term;
    }
  }

  const slotMap = new Map();
  const querySurfaceSet = new Set();
  const queryTermSet = new Set();
  for (const group of bySrc.values()) {
    const base = group.surface || group.primary;
    const canonKey = /^[a-z]+$/.test(base) ? (stemEnglishToken(base) || base) : base;
    let slot = slotMap.get(canonKey);
    if (!slot) {
      slot = new Map();
      slotMap.set(canonKey, slot);
    }
    for (const [term, w] of group.variants.entries()) {
      const prev = slot.get(term) || 0;
      if (w > prev) slot.set(term, w);
      queryTermSet.add(term);
      if (w >= 1.0) querySurfaceSet.add(term);
      if (/^[a-z]+$/.test(term)) {
        const st = stemEnglishToken(term);
        if (st && st !== term) {
          queryTermSet.add(st);
          const prevSt = slot.get(st) || 0;
          const stWeight = Math.min(w, 0.85);
          if (stWeight > prevSt) slot.set(st, stWeight);
        }
      }
    }
  }

  const slots = [...slotMap.values()];
  const numSlots = slots.length;
  if (numSlots === 0) return [];

  const N = idx?.docCount || docs.length || 1;
  const avgdl = idx?.avgDocLen || 30;
  const postings = idx?.postings || {};
  // docIdx -> Map<slotIdx, maxSlotScore>
  const docSlotScores = new Map();

  for (let sIdx = 0; sIdx < numSlots; sIdx++) {
    for (const [term, weight] of slots[sIdx].entries()) {
      const plist = postings[term];
      if (!plist || plist.length === 0) continue;
      const df = plist.length >>> 1;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (let i = 0; i < plist.length; i += 2) {
        const di = plist[i];
        const d = docs[di];
        if (!d) continue;
        if (kind && (d.kind || "skill") !== kind) continue;
        const tf = plist[i + 1];
        const denom = tf + 1.2 * (0.25 + (0.75 * (d.len || 30)) / avgdl);
        const termScore = idf * ((tf * 2.2) / denom) * weight;
        let bySlot = docSlotScores.get(di);
        if (!bySlot) {
          bySlot = new Map();
          docSlotScores.set(di, bySlot);
        }
        const prev = bySlot.get(sIdx) || 0;
        if (termScore > prev) bySlot.set(sIdx, termScore);
      }
    }
  }

  const qSignals = extractFrameSignals(q);
  const scored = [];
  const seenDocIndices = new Set();

  for (const [di, bySlot] of docSlotScores.entries()) {
    const d = docs[di];
    seenDocIndices.add(di);
    const matchedSlots = bySlot.size;
    let bm25Score = 0;
    for (const sc of bySlot.values()) bm25Score += sc;

    const idToks = (
      d.idTokens ||
      String(d.id || "")
        .replace(/^(plugin|mcp):/, "")
        .toLowerCase()
        .split(/[^a-z0-9\u0600-\u06ff]+/)
    ).filter((x) => x.length > 2);

    let idHits = 0;
    let surfaceIdHits = 0;
    for (const x of idToks) {
      const st = /^[a-z]+$/.test(x) ? stemEnglishToken(x) : x;
      if (querySurfaceSet.has(x)) {
        idHits++;
        surfaceIdHits++;
      } else if (queryTermSet.has(x) || (st && queryTermSet.has(st))) {
        idHits++;
      }
    }
    const stemOnlyIdHits = idHits - surfaceIdHits;
    const fullIdHit = idToks.length >= 1 && idHits === idToks.length;

    let coordFactor = 1.0;
    if (matchedSlots >= 2) {
      coordFactor = 1 + Math.min(0.75, (matchedSlots - 1) * 0.2);
    } else if (numSlots >= 4 && matchedSlots === 1 && !fullIdHit) {
      coordFactor = 0.42;
    }

    const idCoordScale =
      numSlots >= 4 && matchedSlots === 1 && !fullIdHit
        ? 0.35
        : matchedSlots >= 2
          ? Math.min(1.3, 0.9 + 0.15 * matchedSlots)
          : 1.0;
    const idBoost =
      (surfaceIdHits * 2.2 + stemOnlyIdHits * (fullIdHit ? 1.2 : 0.35)) * idCoordScale;

    const docKind = d.kind || "skill";
    const qVal = typeof d.q === "number" ? d.q : 6;
    const qualityAdj = docKind === "skill" ? (qVal - 5) * 0.25 : 0;

    let semBonus = 0;
    if (qSignals.domainProfile.length > 0 && Array.isArray(d.concepts) && d.concepts.length > 0) {
      const frameRes = scoreSemanticFramesFromSignals(qSignals, d);
      if (frameRes.corroborated) {
        semBonus = Math.min(3.2, frameRes.score * 0.35);
      } else if (matchedSlots >= 2) {
        const { similarity } = conceptSimilarity(qSignals.domainProfile, d.concepts);
        if (similarity > 0) semBonus = Math.min(1.5, similarity * 1.5);
      }
    }

    const total = bm25Score * coordFactor + idBoost + qualityAdj + semBonus;
    const reqSlots = numSlots >= minMatchedSlots ? minMatchedSlots : 1;
    if (total >= minScore && (matchedSlots >= reqSlots || fullIdHit)) {
      scored.push({ d, sc: total });
    }
  }

  scored.sort((a, b) => b.sc - a.sc || a.d.id.localeCompare(b.d.id));
  const results = scored.slice(0, limit).map(({ d }) => d);

  if (allowNgramFallback && results.length < limit) {
    const qVec = computeCharNgramVector(q);
    if (qVec.size > 0) {
      const docVecs = getRankDocVectors(idx);
      const fallback = [];
      for (let di = 0; di < docs.length; di++) {
        if (seenDocIndices.has(di)) continue;
        const d = docs[di];
        if (!d || (kind && (d.kind || "skill") !== kind)) continue;
        const sim = charNgramCosine(qVec, docVecs[di]);
        if (sim >= 0.42) {
          fallback.push({ d, sim });
        }
      }
      fallback.sort((a, b) => b.sim - a.sim || a.d.id.localeCompare(b.d.id));
      for (const item of fallback) {
        results.push(item.d);
        if (results.length >= limit) break;
      }
    }
  }

  return results;
}

export function resolveDataPaths({ homeDir = os.homedir(), dataDir = null } = {}) {
  if (dataDir && fs.existsSync(dataDir)) return dataDir;
  const candidates = [
    path.join(homeDir, ".gemini", "config", "skills", "search-first", "hook"),
    path.join(homeDir, ".claude", "skills", "search-first", "hook"),
    path.join(homeDir, ".cursor", "skills", "search-first", "hook"),
    path.join(homeDir, ".agents", "skills", "search-first", "hook")
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

export function createMcpHandler({ homeDir = os.homedir(), dataDir = null, defaultCwd = process.cwd() } = {}) {
  const hookDir = resolveDataPaths({ homeDir, dataDir });
  const rulesPath = path.join(hookDir, "skill-rules.json");
  const learnedPath = path.join(hookDir, "learned-rules.json");
  const usagePath = path.join(hookDir, "usage-memory.json");
  const indexPath = path.join(hookDir, "skill-index.json");
  const trustPath = path.join(hookDir, "trusted-workspaces.json");

  let cachedIndex = null;
  let cachedIndexMtime = 0;

  function getOrBuildIndex(cwd) {
    try {
      if (fs.existsSync(indexPath)) {
        const mt = fs.statSync(indexPath).mtimeMs;
        if (cachedIndex && mt === cachedIndexMtime) return cachedIndex;
        cachedIndex = JSON.parse(fs.readFileSync(indexPath, "utf8"));
        cachedIndexMtime = mt;
        return cachedIndex;
      }
    } catch {
      // build fresh below
    }
    cachedIndex = scanCapabilities({ homeDir, cwd, includeWorkspace: false });
    try {
      writeAtomicSecure(indexPath, JSON.stringify(cachedIndex));
      writeAtomicSecure(path.join(hookDir, "skill-paths.json"), JSON.stringify(buildFastPathMap(cachedIndex)));
      cachedIndexMtime = fs.statSync(indexPath).mtimeMs;
    } catch {
      // ignore write errors
    }
    return cachedIndex;
  }

  function handleToolCall(name, args = {}) {
    if (name === "route_task") {
      const prompt = String(args.prompt || "");
      const cwd = args.cwd || defaultCwd;
      const rulesConfig = fs.existsSync(rulesPath) ? JSON.parse(fs.readFileSync(rulesPath, "utf8")) : null;
      const learnedRules = loadLearnedRules(learnedPath);
      const usageMemory = loadUsageMemory(usagePath);
      const bm25Index = getOrBuildIndex(cwd);
      const globalIds = new Set((bm25Index?.docs || []).map((d) => d.id));
      const workspaceOverlay = scanWorkspaceOverlay(cwd, { globalIds });
      const workspaceContext = detectWorkspaceContext(cwd);
      const wsTrusted = isWorkspaceTrusted(trustPath, cwd);

      const res = matchCapabilities(prompt, {
        rulesConfig,
        learnedRules,
        bm25Index,
        workspaceOverlay,
        workspaceContext,
        usageMemory
      });

      let recalledCore = "";
      const top = res.candidates[0];
      const minRecallScore = (bm25Index?.docCount || 100) >= 50 ? 9.5 : 1.5;
      if (top && top.kind === "skill" && top.score >= minRecallScore && (!top.workspaceOrigin || wsTrusted)) {
        const skillFile = resolveSkillFile(top.id, { docPath: top.path, homeDir, cwd });
        recalledCore = extractSkillCore(skillFile, { maxChars: 600, compact: true });
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ...res, autoRecalledCore: recalledCore || null }, null, 2)
          }
        ]
      };
    }

    if (name === "get_skill_instructions") {
      const skillId = String(args.skill_id || "").trim();
      const maxChars = Math.min(32000, Math.max(500, Number(args.max_chars) || 8000));
      const idx = getOrBuildIndex(defaultCwd);
      const doc = idx.docs?.find((d) => d.id === skillId);
      const file = resolveSkillFile(skillId, { docPath: doc?.path, homeDir, cwd: defaultCwd });
      if (!file || !fs.existsSync(file)) {
        return {
          isError: true,
          content: [{ type: "text", text: `Skill "${skillId}" not found in installed skill directories.` }]
        };
      }
      const text = fs.readFileSync(file, "utf8").slice(0, maxChars);
      recordSkillUsage(usagePath, skillId);
      recordVerifiedSkillOpen(path.join(hookDir, "telemetry.json"), skillId);
      return {
        content: [{ type: "text", text }]
      };
    }

    if (name === "record_skill_feedback") {
      const actions = [];
      if (args.rejected_skill) {
        recordSkillPenalty(usagePath, String(args.rejected_skill));
        actions.push(`penalized:${args.rejected_skill}`);
      }
      if (args.expected_skill && args.prompt) {
        learnFromMiss(learnedPath, String(args.prompt), String(args.expected_skill));
        recordSkillUsage(usagePath, String(args.expected_skill));
        actions.push(`learned:${args.expected_skill}`);
      } else if (args.expected_skill) {
        recordSkillUsage(usagePath, String(args.expected_skill));
        actions.push(`reinforced:${args.expected_skill}`);
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, actions }) }]
      };
    }

    if (name === "audit_skills") {
      const fix = Boolean(args.fix);
      const report = auditAllSkills({ homeDir, cwd: defaultCwd, fix });
      if (fix && report.fixedCount > 0) {
        cachedIndex = null;
        getOrBuildIndex(defaultCwd);
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                totalScanned: report.totalScanned,
                healthyCount: report.healthyCount,
                brokenCount: report.brokenCount,
                fixedCount: report.fixedCount,
                remainingBrokenCount: report.remainingBrokenCount,
                summaryByDefect: report.summaryByDefect,
                sampleIssues: report.issues.slice(0, 25)
              },
              null,
              2
            )
          }
        ]
      };
    }

    if (name === "search_capabilities") {
      const kindFilter = args.kind && args.kind !== "all" ? args.kind : null;
      const lim = Math.min(25, Math.max(1, Number(args.limit) || 8));
      const idx = getOrBuildIndex(defaultCwd);
      const compact = (d) => ({
        id: d.id,
        kind: d.kind || "skill",
        path: d.path ? decodeCompactPath(d.path) : null,
        description: String(d.description || "").slice(0, 140)
      });
      let merged;
      if (kindFilter) {
        merged = rankCapabilities(args.query, idx, { kind: kindFilter, limit: lim });
      } else {
        const bonusMinScore = (idx?.docCount || idx?.docs?.length || 0) >= 50 ? 5.5 : 2.0;
        const topAll = rankCapabilities(args.query, idx, { kind: null, limit: lim });
        const topPlugins = rankCapabilities(args.query, idx, {
          kind: "plugin",
          limit: 2,
          allowNgramFallback: false,
          minScore: bonusMinScore,
          minMatchedSlots: 2
        });
        const topMcps = rankCapabilities(args.query, idx, {
          kind: "mcp",
          limit: 2,
          allowNgramFallback: false,
          minScore: bonusMinScore,
          minMatchedSlots: 2
        });
        const seen = new Set();
        merged = [];
        for (const d of [...topAll, ...topPlugins, ...topMcps]) {
          if (!d || seen.has(d.id)) continue;
          seen.add(d.id);
          merged.push(d);
        }
      }
      const matches = merged.map(compact);
      const lanes = {
        skills: matches.filter((m) => m.kind === "skill").map((m) => m.id),
        plugins: matches.filter((m) => m.kind === "plugin").map((m) => m.id),
        mcps: matches.filter((m) => m.kind === "mcp").map((m) => m.id)
      };
      const nextStep =
        "Broad task? Do NOT load SKILL.md yet. Call ask_question RIGHT NOW in this turn (2-4 high-impact Qs with Recommended defaults; if no ask_question tool exists, list numbered options inline). After user answers, prune unused picks (+re-search if needed), THEN call get_skill_instructions on final 1-3 only. Specific task? Load 1-2 now.";
      recordModelSearch(path.join(hookDir, "telemetry.json"), { hadResults: matches.length > 0 });
      return { content: [{ type: "text", text: JSON.stringify({ count: matches.length, matches, lanes, nextStep }) }] };
    }

    if (name === "customization_budget") {
      const report = analyzeCustomizationBudget({ homeDir, keepHot: Number(args.keep_hot) || 15 });
      return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
    }

    if (name === "find_similar_skills") {
      const report = detectSimilarSkillClusters({
        homeDir,
        minClusterSize: Math.max(2, Number(args.min_cluster_size) || 3)
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                scannedSkills: report.scannedSkills,
                clusterCount: report.clusterCount,
                totalSkillsInClusters: report.totalSkillsInClusters,
                totalTokensSaved: report.totalTokensSaved,
                clusters: report.clusters.slice(0, 15).map((c) => ({
                  clusterId: c.clusterId,
                  suiteSlug: c.suiteSlug,
                  count: c.count,
                  tokensSaved: c.tokensSaved,
                  members: c.members.map((m) => m.slug)
                }))
              },
              null,
              2
            )
          }
        ]
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }]
    };
  }

  return function handleRpc(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params } = msg;

    // Notifications have no `id` and expect no response
    if (id === undefined || id === null) return null;

    if (method === "initialize") {
      const clientVersion = params?.protocolVersion || PROTOCOL_DEFAULT;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "search-first", version: "14.0.0" }
        }
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }

    if (method === "tools/call") {
      try {
        const res = handleToolCall(params?.name, params?.arguments || {});
        return { jsonrpc: "2.0", id, result: res };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: `Error: ${err.message}` }] }
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  };
}

export function startMcpStdioServer(opts = {}) {
  const handleRpc = createMcpHandler(opts);
  let useContentLength = false;
  let buffer = Buffer.alloc(0);

  function send(resp) {
    if (!resp) return;
    const json = JSON.stringify(resp);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(json + "\n");
    }
  }

  process.stdin.on("data", (chunk) => {
    if (buffer.length + chunk.length > MAX_MCP_MESSAGE_BYTES) {
      buffer = Buffer.alloc(0);
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: `Payload exceeds maximum allowed ${MAX_MCP_MESSAGE_BYTES} bytes` }
      });
      return;
    }
    buffer = Buffer.concat([buffer, chunk]);

    while (buffer.length > 0) {
      // Strip leading CR/LF inter-frame padding
      let startOffset = 0;
      while (startOffset < buffer.length && (buffer[startOffset] === 0x0d || buffer[startOffset] === 0x0a)) {
        startOffset++;
      }
      if (startOffset > 0) buffer = buffer.subarray(startOffset);
      if (buffer.length === 0) break;

      const preview = buffer.subarray(0, Math.min(96, buffer.length)).toString("utf8");
      if (/^(?:Content-Length|Content-Type):/i.test(preview)) {
        useContentLength = true;
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) {
          if (buffer.length > 8192) buffer = Buffer.alloc(0);
          break;
        }
        const headerStr = buffer.subarray(0, headerEnd).toString("utf8");
        const m = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const len = parseInt(m[1], 10);
        if (!Number.isFinite(len) || len < 0 || len > MAX_MCP_MESSAGE_BYTES) {
          buffer = Buffer.alloc(0);
          send({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid or oversized Content-Length" }
          });
          break;
        }
        const totalNeeded = headerEnd + 4 + len;
        if (buffer.length < totalNeeded) break;
        const bodyStr = buffer.subarray(headerEnd + 4, totalNeeded).toString("utf8");
        buffer = buffer.subarray(totalNeeded);
        try {
          send(handleRpc(JSON.parse(bodyStr)));
        } catch {
          // ignore malformed packet
        }
      } else {
        const nlIdx = buffer.indexOf("\n");
        if (nlIdx === -1) break;
        const line = buffer.subarray(0, nlIdx).toString("utf8").trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (!line) continue;
        try {
          send(handleRpc(JSON.parse(line)));
        } catch {
          // ignore non-json line
        }
      }
    }
  });
}
