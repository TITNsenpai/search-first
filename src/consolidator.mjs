/**
 * Auto-Skill Consolidator / Super-Skill Merger & Overlap Detector (`search-first dedup` / `search-first merge`, v13.0.0).
 *
 * Solves skill bloat & competing overlap across large libraries (1,000+ skills):
 *   1. Detects clusters of >= 3 overlapping/similar skills via BOTH:
 *      - Prefix/Suffix technical family grouping (e.g. `threejs-*`, `*-skill-vfx`, `seo-*`, `remotion-*`, `pdf-*`)
 *      - Semantic/Jaccard similarity clustering (`>= 0.42` token overlap + shared domain concept)
 *   2. Losslessly merges each cluster into ONE unified Super-Skill (`<cluster>-suite/SKILL.md`):
 *      - Crisp <= 105-char frontmatter (~45 tokens instead of N x 400 tokens = up to 96% fewer catalog tokens!)
 *      - Inline Trigger Router table + deduplicated core rules from the highest-quality members
 *      - Preserves 100% of every original skill's full SKILL.md, scripts, demos & assets under `references/<slug>/`
 *   3. Archives originals safely under `~/.gemini/config/skill-archive/<mergeId>/` with a privacy-safe
 *      `merge-manifest.json` so `search-first merge restore` reverts every byte in 1 second!
 *
 * Zero external dependencies.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { parseFrontmatter, computeSkillQualityScore, encodeHomePath } from "./indexer.mjs";
import { tokenize } from "./normalize.mjs";
import { computeConceptProfile, conceptSimilarity } from "./semantic.mjs";
import { extractSkillCore, expandHomePath } from "./recall.mjs";
import { estimateCatalogEntryTokens } from "./vault.mjs";
import { writeAtomicSecure, sanitizeSkillId, sanitizeUntrustedSkillText } from "./security.mjs";

const PROTECTED_SLUGS = new Set([
  "search-first",
  "writing-skills",
  "systematic-debugging",
  "verification-before-completion",
  "test-driven-development"
]);

const GENERIC_PREFIXES = new Set([
  "ai", "agent", "app", "auto", "best", "build", "check", "clean", "code", "create",
  "custom", "data", "dev", "design", "edit", "fast", "find", "fix", "full", "game",
  "generate", "get", "guide", "help", "how", "make", "manage", "modern", "my", "new",
  "open", "optimize", "plan", "pro", "quick", "review", "run", "setup", "simple",
  "skill", "skills", "smart", "start", "super", "test", "tool", "use", "using",
  "verify", "web", "work", "workflow", "write"
]);

function extractFamilyKey(slug) {
  const clean = String(slug || "").toLowerCase();
  // Recognize explicit shared suffixes like `water-crystal-skill-vfx`, `fire-smoke-skill-vfx`
  if (clean.endsWith("-skill-vfx")) return "skill-vfx";
  if (clean.endsWith("-vfx") && clean.length > 6) return "vfx";
  if (clean.endsWith("-shader") && clean.length > 9) return "shader";

  const parts = clean.split("-").filter(Boolean);
  if (parts.length >= 2 && parts[0].length >= 3 && !GENERIC_PREFIXES.has(parts[0])) {
    return parts[0];
  }
  return null;
}

function jaccardSet(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

// Scoped strictly to Antigravity (~/.gemini/config/) so .claude/.agents skills are never relocated across agents.
function scanMergeCandidates({ homeDir = os.homedir(), includeVault = true } = {}) {
  const agConfig = path.join(homeDir, ".gemini", "config");
  const roots = [{ tier: "skills", dir: path.join(agConfig, "skills") }];
  if (includeVault) {
    roots.push({ tier: "vault", dir: path.join(agConfig, "skill-vault") });
  }

  const items = [];
  const seenSlugs = new Set();

  for (const r of roots) {
    if (!fs.existsSync(r.dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(r.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      if (PROTECTED_SLUGS.has(e.name) || e.name.endsWith("-suite") || seenSlugs.has(e.name)) continue;
      const skillDir = path.join(r.dir, e.name);
      try {
        if (fs.lstatSync(skillDir).isSymbolicLink()) continue;
      } catch {
        continue;
      }
      const skillMd = path.join(skillDir, "SKILL.md");
      if (!fs.existsSync(skillMd)) continue;
      try {
        const raw = fs.readFileSync(skillMd, "utf8");
        const fm = parseFrontmatter(raw.slice(0, 6144));
        const name = sanitizeSkillId(fm.name || e.name, e.name);
        const description = sanitizeUntrustedSkillText(fm.description || "", { maxChars: 600 });
        const text = `${name} ${e.name.replace(/-/g, " ")} ${description}`;
        const tokenSet = new Set(tokenize(text, { forIndex: true }));
        const concepts = computeConceptProfile(text);
        const quality = computeSkillQualityScore(raw, fm, skillDir);
        const catalogTokens = estimateCatalogEntryTokens(name, skillMd, fm.description || "");
        seenSlugs.add(e.name);

        items.push({
          slug: e.name,
          name,
          tier: r.tier,
          dir: skillDir,
          skillMd,
          description,
          tokenSet,
          concepts,
          quality,
          catalogTokens,
          familyKey: extractFamilyKey(e.name)
        });
      } catch {
        // skip unreadable
      }
    }
  }
  return items;
}

/**
 * Detects overlapping/similar skill clusters (`>= minClusterSize`) ready for lossless consolidation.
 */
export function detectSimilarSkillClusters({
  homeDir = os.homedir(),
  minClusterSize = 3,
  minSimilarity = 0.42,
  includeVault = true,
  maxClusters = 40
} = {}) {
  const items = scanMergeCandidates({ homeDir, includeVault });
  const assigned = new Set();
  const clusters = [];

  // Pass 1: Prefix/Suffix technical family clusters (e.g. `threejs-*`, `remotion-*`, `*-skill-vfx`, `seo-*`)
  const byFamily = new Map();
  for (const item of items) {
    if (!item.familyKey) continue;
    const arr = byFamily.get(item.familyKey) || [];
    arr.push(item);
    byFamily.set(item.familyKey, arr);
  }

  for (const [famKey, members] of byFamily.entries()) {
    if (members.length < minClusterSize) continue;
    // Also pull in an exact root skill if present (e.g. `threejs` joins `threejs-*`)
    const rootSkill = items.find((x) => x.slug === famKey && !assigned.has(x.slug));
    const group = rootSkill && !members.some((m) => m.slug === rootSkill.slug) ? [rootSkill, ...members] : [...members];
    if (group.length < minClusterSize) continue;

    group.sort((a, b) => b.quality - a.quality || b.catalogTokens - a.catalogTokens || a.slug.localeCompare(b.slug));
    for (const m of group) assigned.add(m.slug);

    const tokensBefore = group.reduce((s, m) => s + m.catalogTokens, 0);
    const tokensAfter = 48; // 1 unified Super-Skill catalog entry
    clusters.push({
      clusterId: famKey,
      suiteSlug: `${famKey}-suite`,
      reason: "shared-family",
      count: group.length,
      tokensBefore,
      tokensAfter,
      tokensSaved: Math.max(0, tokensBefore - tokensAfter),
      members: group
    });
  }

  // Pass 2: Semantic/Jaccard similarity clusters for remaining ungrouped skills sharing >= 1 domain concept
  const ungrouped = items.filter((x) => !assigned.has(x.slug) && x.concepts.length > 0);
  const byPrimaryConcept = new Map();
  for (const item of ungrouped) {
    const primaryCid = item.concepts[0][0];
    const arr = byPrimaryConcept.get(primaryCid) || [];
    arr.push(item);
    byPrimaryConcept.set(primaryCid, arr);
  }

  for (const bucket of byPrimaryConcept.values()) {
    if (bucket.length < minClusterSize) continue;
    const localVisited = new Set();
    for (let i = 0; i < bucket.length; i++) {
      const seed = bucket[i];
      if (localVisited.has(seed.slug) || assigned.has(seed.slug)) continue;

      const comp = [seed];
      localVisited.add(seed.slug);
      for (let j = i + 1; j < bucket.length; j++) {
        const cand = bucket[j];
        if (localVisited.has(cand.slug) || assigned.has(cand.slug)) continue;
        const jac = jaccardSet(seed.tokenSet, cand.tokenSet);
        const cSim = conceptSimilarity(seed.concepts, cand.concepts).similarity;
        if (jac >= minSimilarity && cSim >= 0.7) {
          comp.push(cand);
          localVisited.add(cand.slug);
        }
      }

      if (comp.length >= minClusterSize) {
        comp.sort((a, b) => b.quality - a.quality || b.catalogTokens - a.catalogTokens || a.slug.localeCompare(b.slug));
        const leaderSlug = comp[0].slug.split("-")[0] || comp[0].slug;
        const cid = sanitizeSkillId(`${leaderSlug}-merged`, "merged");
        for (const m of comp) assigned.add(m.slug);

        const tokensBefore = comp.reduce((s, m) => s + m.catalogTokens, 0);
        const tokensAfter = 48;
        clusters.push({
          clusterId: cid,
          suiteSlug: `${cid}-suite`,
          reason: "high-semantic-overlap",
          count: comp.length,
          tokensBefore,
          tokensAfter,
          tokensSaved: Math.max(0, tokensBefore - tokensAfter),
          members: comp
        });
      }
    }
  }

  clusters.sort((a, b) => b.tokensSaved - a.tokensSaved || b.count - a.count);
  const limited = clusters.slice(0, maxClusters);
  const totalSkillsInClusters = limited.reduce((s, c) => s + c.count, 0);
  const totalTokensSaved = limited.reduce((s, c) => s + c.tokensSaved, 0);

  return {
    scannedSkills: items.length,
    clusterCount: limited.length,
    totalSkillsInClusters,
    totalTokensSaved,
    clusters: limited
  };
}

function buildUnifiedSuperSkillMarkdown(cluster) {
  const memberNames = cluster.members.map((m) => m.name);
  const shortMembers = memberNames.slice(0, 5).join(", ") + (memberNames.length > 5 ? ` +${memberNames.length - 5} more` : "");
  const rawDesc = `Unified ${cluster.clusterId} suite merging ${cluster.count} skills (${shortMembers}).`;
  const slimDesc = rawDesc.length <= 108 ? rawDesc : rawDesc.slice(0, 105).replace(/\s+\S*$/, "") + "…";

  const lines = [
    "---",
    `name: ${cluster.suiteSlug}`,
    `description: ${JSON.stringify(slimDesc)}`,
    "---",
    "",
    `# ${cluster.suiteSlug} (Unified Super-Skill — ${cluster.count} Merged Skills)`,
    "",
    `Consolidated automatically by \`search-first merge\` to eliminate duplicate catalog token burn (\`${cluster.tokensBefore}\` -> \`~${cluster.tokensAfter}\` tokens) while keeping 100% of every sub-skill intact under \`references/\`.`,
    "",
    "## Sub-Skill Router (Read Full Reference On Demand)",
    "",
    "| Sub-Skill | Quality | When to Load Reference | Full Reference |",
    "|---|---:|---|---|"
  ];

  for (const m of cluster.members) {
    const cleanDesc = sanitizeUntrustedSkillText(m.description || m.name, { maxChars: 110 }).replace(/\|/g, "/");
    lines.push(`| \`${m.name}\` | ${m.quality}/10 | ${cleanDesc} | [SKILL.md](references/${m.slug}/SKILL.md) |`);
  }

  // Distill & deduplicate top actionable rules from the top 4 highest-quality members
  const seenRules = new Set();
  const distilled = [];
  for (const m of cluster.members.slice(0, 4)) {
    const core = extractSkillCore(m.skillMd, { maxChars: 240, compact: true });
    if (!core) continue;
    for (const ruleLine of core.split(/\r?\n/)) {
      const key = ruleLine.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, "").slice(0, 50);
      if (key.length < 10 || seenRules.has(key)) continue;
      seenRules.add(key);
      distilled.push(ruleLine);
      if (distilled.length >= 10) break;
    }
    if (distilled.length >= 10) break;
  }

  if (distilled.length > 0) {
    lines.push("", "## Core Execution Rules (Distilled Across Suite)", "");
    for (const r of distilled) lines.push(r.startsWith("-") || /^\d+\./.test(r) ? r : `- ${r}`);
  }

  lines.push(
    "",
    "## Workflow",
    "1. Identify the exact sub-skill matching the user's request from the table above.",
    "2. Read its full reference file under `references/<sub-skill>/SKILL.md` before executing complex steps.",
    ""
  );

  return lines.join("\n");
}

export function getArchivePaths(homeDir = os.homedir()) {
  const agConfig = path.join(homeDir, ".gemini", "config");
  const archiveDir = path.join(agConfig, "skill-archive");
  return {
    skillsDir: path.join(agConfig, "skills"),
    vaultDir: path.join(agConfig, "skill-vault"),
    archiveDir,
    manifestPath: path.join(archiveDir, "merge-manifest.json")
  };
}

/**
 * Losslessly merges detected similar skill clusters into unified Super-Skills.
 * Archives every original skill directory intact for 1-command restoration (`restoreMergedClusters`).
 */
export function mergeSimilarClusters({
  homeDir = os.homedir(),
  minClusterSize = 3,
  minSimilarity = 0.42,
  clusterFilter = null,
  includeVault = true,
  dryRun = false
} = {}) {
  const scan = detectSimilarSkillClusters({ homeDir, minClusterSize, minSimilarity, includeVault });
  let targets = scan.clusters;
  if (clusterFilter) {
    const cf = String(clusterFilter).toLowerCase();
    targets = targets.filter((c) => c.clusterId.toLowerCase() === cf || c.suiteSlug.toLowerCase() === cf);
  }

  const paths = getArchivePaths(homeDir);
  let manifest = { version: "13.0.0", merges: [] };
  if (fs.existsSync(paths.manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(paths.manifestPath, "utf8"));
      if (Array.isArray(existing.merges)) manifest.merges = existing.merges;
    } catch {
      // start clean
    }
  }

  const mergedSummaries = [];
  let totalMergedSkills = 0;
  let totalTokensSaved = 0;

  for (const cluster of targets) {
    const mergeId = `${cluster.clusterId}-${Date.now().toString(36)}`;
    // Place suite in `skills/` if any member was in L1 `skills/`, else in `skill-vault/`
    const hasL1Member = cluster.members.some((m) => m.tier === "skills");
    const targetParent = hasL1Member ? paths.skillsDir : paths.vaultDir;
    const suiteDir = path.join(targetParent, cluster.suiteSlug);
    const refsDir = path.join(suiteDir, "references");
    const batchArchiveDir = path.join(paths.archiveDir, mergeId);

    totalMergedSkills += cluster.count;
    totalTokensSaved += cluster.tokensSaved;

    if (!dryRun) {
      fs.mkdirSync(refsDir, { recursive: true });
      fs.mkdirSync(batchArchiveDir, { recursive: true });

      const archivedEntries = [];
      for (const m of cluster.members) {
        const refDst = path.join(refsDir, m.slug);
        fs.cpSync(m.dir, refDst, { recursive: true, verbatimSymlinks: true });

        const archDst = path.join(batchArchiveDir, m.slug);
        try {
          fs.renameSync(m.dir, archDst);
        } catch {
          fs.cpSync(m.dir, archDst, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(m.dir, { recursive: true, force: true });
        }
        archivedEntries.push({
          slug: m.slug,
          originalDir: encodeHomePath(m.dir, homeDir),
          archivedDir: encodeHomePath(archDst, homeDir)
        });
      }

      const superMd = buildUnifiedSuperSkillMarkdown(cluster);
      writeAtomicSecure(path.join(suiteDir, "SKILL.md"), superMd);

      manifest.merges.push({
        mergeId,
        clusterId: cluster.clusterId,
        suiteSlug: cluster.suiteSlug,
        suiteDir: encodeHomePath(suiteDir, homeDir),
        mergedAt: new Date().toISOString(),
        tokensSaved: cluster.tokensSaved,
        members: archivedEntries
      });
      writeAtomicSecure(paths.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    }

    mergedSummaries.push({
      clusterId: cluster.clusterId,
      suiteSlug: cluster.suiteSlug,
      targetTier: hasL1Member ? "skills" : "skill-vault",
      mergedCount: cluster.count,
      tokensBefore: cluster.tokensBefore,
      tokensAfter: cluster.tokensAfter,
      tokensSaved: cluster.tokensSaved,
      members: cluster.members.map((m) => m.slug)
    });
  }

  return {
    dryRun,
    mergedClusterCount: mergedSummaries.length,
    totalMergedSkills,
    totalTokensSaved,
    clusters: mergedSummaries
  };
}

/**
 * Restores previously merged clusters back to their exact original standalone directories.
 */
export function restoreMergedClusters({ homeDir = os.homedir(), clusterId = null, dryRun = false } = {}) {
  const paths = getArchivePaths(homeDir);
  if (!fs.existsSync(paths.manifestPath)) {
    return { dryRun, restoredClusters: 0, restoredSkills: 0, skippedCollisions: 0 };
  }
  const manifest = JSON.parse(fs.readFileSync(paths.manifestPath, "utf8"));
  const merges = Array.isArray(manifest.merges) ? manifest.merges : [];

  const remaining = [];
  let restoredClusters = 0;
  let restoredSkills = 0;
  let skippedCollisions = 0;

  for (const rec of merges) {
    if (clusterId && rec.clusterId !== clusterId && rec.suiteSlug !== clusterId) {
      remaining.push(rec);
      continue;
    }
    let recCollisions = 0;
    for (const m of rec.members || []) {
      const origDir = expandHomePath(m.originalDir, homeDir);
      const archDir = expandHomePath(m.archivedDir, homeDir);
      if (!fs.existsSync(archDir)) continue;
      if (fs.existsSync(origDir)) {
        skippedCollisions++;
        recCollisions++;
        continue;
      }
      restoredSkills++;
      if (!dryRun) {
        fs.mkdirSync(path.dirname(origDir), { recursive: true });
        try {
          fs.renameSync(archDir, origDir);
        } catch {
          fs.cpSync(archDir, origDir, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(archDir, { recursive: true, force: true });
        }
      }
    }
    if (recCollisions > 0) {
      // Collision safety: preserve archive batchDir & manifest record so no archived skill is ever lost
      remaining.push(rec);
      continue;
    }
    restoredClusters++;
    if (!dryRun) {
      const suiteDir = expandHomePath(rec.suiteDir, homeDir);
      if (suiteDir && fs.existsSync(suiteDir)) {
        fs.rmSync(suiteDir, { recursive: true, force: true });
      }
      const batchDir = path.join(paths.archiveDir, rec.mergeId);
      if (fs.existsSync(batchDir)) {
        try {
          fs.rmSync(batchDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  }

  if (!dryRun) {
    manifest.merges = remaining;
    writeAtomicSecure(paths.manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }

  return { dryRun, restoredClusters, restoredSkills, skippedCollisions };
}
