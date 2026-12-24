/**
 * Skill Library Linter & Auto-Healer (`search-first audit [--fix]`, v7.0.0).
 *
 * Diagnoses and safely repairs the #1 real-world causes of `SKILL.md` load failures
 * across Antigravity ("customizations failed to load: invalid frontmatter format"),
 * Claude Code, Cursor, Codex, Windsurf, Cline, Roo Code, and Gemini CLI:
 *   1. `missing-frontmatter`: File starts with `# Heading` instead of `--- ... ---`
 *   2. `utf8-bom`: Leading `\uFEFF` byte breaks strict YAML frontmatter parsers
 *   3. `unquoted-colon`: Unquoted `: ` inside scalar `description:` breaks YAML parsing
 *   4. `missing-fields`: Frontmatter exists but lacks `name:` or `description:`
 *   5. `lowercase-filename`: `skill.md` instead of `SKILL.md`
 *
 * Zero external dependencies. Preserves 100% of markdown body content.
 */

import fs from "fs";
import path from "path";
import os from "os";
import { defaultScanRoots } from "./indexer.mjs";
import { estimateTokens, SEARCH_FIRST_VERSION } from "./capsule.mjs";
import { resolveSafeSkillPath, writeAtomicSecure, scanSkillContentSecurity } from "./security.mjs";

const RULE_MARKER = "<!-- search-first:standing-rule -->";

function deriveDescriptionFromBody(body, fallbackSlug) {
  const clean = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .trim();

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let title = "";
  const sentences = [];

  for (const line of lines) {
    if (line.startsWith("#")) {
      if (!title) title = line.replace(/^#+\s*/, "").trim();
      continue;
    }
    const stripped = line
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (stripped.length >= 20) {
      sentences.push(stripped);
      if (sentences.join(" ").length >= 150) break;
    }
  }

  let summary = sentences.join(" ");
  if (!summary && title) {
    summary = `${title} workflow and guidelines.`;
  } else if (title && !summary.toLowerCase().startsWith(title.toLowerCase())) {
    summary = `${title} — ${summary}`;
  }
  if (!summary) {
    const human = fallbackSlug.replace(/[-_]+/g, " ");
    summary = `Specialized agent workflow for ${human}.`;
  }

  // Truncate cleanly at ~200 chars without mid-word cut
  if (summary.length > 200) {
    summary = summary.slice(0, 197).replace(/\s+\S*$/, "") + "...";
  }
  return summary;
}

function escapeYamlDoubleQuoted(str) {
  return JSON.stringify(String(str ?? "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim());
}

/**
 * Audits (and optionally repairs) a single SKILL.md file.
 */
export function auditSkillFile(filePath, { slug, fix = false } = {}) {
  const dirPath = path.dirname(filePath);
  const inferredSlug = (slug || path.basename(dirPath))
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .toLowerCase();

  let targetPath = filePath;
  const defects = [];

  // Check exact case of filename on disk
  try {
    const actualEntries = fs.readdirSync(dirPath);
    const exactMatch = actualEntries.find((n) => n.toLowerCase() === "skill.md");
    if (exactMatch && exactMatch !== "SKILL.md") {
      defects.push("lowercase-filename");
      if (fix) {
        const tmpRename = path.join(dirPath, "SKILL.md.tmp_case");
        const finalPath = path.join(dirPath, "SKILL.md");
        fs.renameSync(path.join(dirPath, exactMatch), tmpRename);
        fs.renameSync(tmpRename, finalPath);
        targetPath = finalPath;
      }
    }
  } catch {
    // ignore
  }

  let raw = "";
  try {
    raw = fs.readFileSync(targetPath, "utf8");
  } catch (err) {
    return { file: targetPath, ok: false, fixed: false, defects: [`unreadable:${err.message}`] };
  }

  const lineEnding = raw.includes("\r\n") ? "\r\n" : "\n";
  let working = raw;

  // 1. UTF-8 BOM
  if (working.charCodeAt(0) === 0xfeff) {
    defects.push("utf8-bom");
    working = working.slice(1);
  }

  // 2. Missing frontmatter (`---`)
  if (!working.startsWith("---\n") && !working.startsWith("---\r\n")) {
    defects.push("missing-frontmatter");
    if (fix) {
      const desc = deriveDescriptionFromBody(working, inferredSlug);
      const fm = [
        "---",
        `name: ${inferredSlug}`,
        `description: ${escapeYamlDoubleQuoted(desc)}`,
        "---",
        ""
      ].join(lineEnding);
      const nextContent = fm + lineEnding + working.replace(/^\s+/, "");
      writeFileAtomicText(targetPath, nextContent);
      return { file: targetPath, ok: false, fixed: true, defects };
    }
    return { file: targetPath, ok: false, fixed: false, defects };
  }

  // 3. Unclosed frontmatter
  const fmMatch = working.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/);
  if (!fmMatch) {
    defects.push("unclosed-frontmatter");
    return { file: targetPath, ok: false, fixed: false, defects };
  }

  let yamlBlock = fmMatch[1];
  const bodyAfter = working.slice(fmMatch[0].length);
  let yamlChanged = false;

  // 4. Inspect YAML scalar lines for unquoted `: ` or leading YAML metacharacters
  const yamlLines = yamlBlock.split(/\r?\n/);
  const repairedLines = yamlLines.map((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || /^\s+/.test(line) || /^\s*-/.test(line)) {
      return line;
    }
    // Skip multi-line plain scalars that have indented continuation lines underneath
    const nextLine = yamlLines[idx + 1] || "";
    if (/^\s+\S/.test(nextLine)) {
      return line;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) return line;
    const [, key, rawVal] = kv;
    const val = rawVal.trim();
    if (!val) return line;

    // Leave valid quoted scalars, block scalars, booleans, numbers, and flow arrays/objects intact
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'")) ||
      ["|", "|-", ">", ">-", "true", "false", "null"].includes(val) ||
      /^-?\d+(\.\d+)?$/.test(val) ||
      (val.startsWith("[") && val.endsWith("]")) ||
      (val.startsWith("{") && val.endsWith("}"))
    ) {
      return line;
    }

    // Unquoted colon-space or leading YAML indicator char breaks strict YAML parsers!
    if (/:\s/.test(val) || /^[@&*!%`>|]/.test(val)) {
      defects.push(`unquoted-yaml-scalar:${key}`);
      yamlChanged = true;
      return `${key}: ${escapeYamlDoubleQuoted(val)}`;
    }
    return line;
  });

  if (yamlChanged) {
    yamlBlock = repairedLines.join(lineEnding);
  }

  // 5. Missing required `name` or `description`
  const hasName = /^name:\s*\S+/m.test(yamlBlock);
  const hasDesc = /^description:\s*(.+|\r?\n\s+\S+)/m.test(yamlBlock);
  if (!hasName) {
    defects.push("missing-name");
    yamlBlock = `name: ${inferredSlug}${lineEnding}${yamlBlock}`;
    yamlChanged = true;
  }
  if (!hasDesc) {
    defects.push("missing-description");
    const desc = deriveDescriptionFromBody(bodyAfter, inferredSlug);
    yamlBlock = `${yamlBlock}${lineEnding}description: ${escapeYamlDoubleQuoted(desc)}`;
    yamlChanged = true;
  }

  if (defects.length === 0) {
    return { file: targetPath, ok: true, fixed: false, defects: [] };
  }

  if (fix && (yamlChanged || defects.includes("utf8-bom") || defects.includes("lowercase-filename"))) {
    const rebuilt = `---${lineEnding}${yamlBlock}${lineEnding}---${lineEnding}${bodyAfter}`;
    writeFileAtomicText(targetPath, rebuilt);
    return { file: targetPath, ok: false, fixed: true, defects };
  }

  return { file: targetPath, ok: false, fixed: false, defects };
}

function writeFileAtomicText(filePath, content) {
  writeAtomicSecure(filePath, content);
}

const STRICT_NOCA_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function auditSkillBundle(skillDir, { maxDepth = 4, strict = false } = {}) {
  const defects = [];
  const strictWarnings = [];
  let securityFindings = [];
  if (!skillDir || !fs.existsSync(skillDir)) {
    return { ok: false, defects: ["missing-skill-dir"], strictWarnings, securityFindings };
  }

  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(skillDir, full).replace(/\\/g, "/");
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        defects.push(`symlink-in-bundle:${rel}`);
        continue;
      }
      if (st.isDirectory()) {
        walk(full, depth + 1);
      } else if (!st.isFile()) {
        defects.push(`special-file-in-bundle:${rel}`);
      }
    }
  };
  walk(skillDir, 0);

  const skillMd = path.join(skillDir, "SKILL.md");
  if (fs.existsSync(skillMd)) {
    try {
      const raw = fs.readFileSync(skillMd, "utf8");
      const fmMatch = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
      if (fmMatch) {
        const block = fmMatch[1];
        const nameMatch = block.match(/^name:\s*["']?([^"'\r\n]+)["']?/m);
        const nameVal = nameMatch ? nameMatch[1].trim() : "";
        const slug = path.basename(skillDir);
        const kindMatch = block.match(/^kind:\s*["']?([^"'\r\n]+)["']?/im);
        const descLine = block.match(/^description:\s*(.*)$/m);
        let descVal = descLine ? descLine[1].trim().replace(/^["']|["']$/g, "") : "";
        if (descVal === ">" || descVal === ">-" || descVal === "|" || descVal === "|-") {
          const rest = block.slice(descLine.index + descLine[0].length).split(/\r?\n/);
          const parts = [];
          for (const l of rest) {
            if (!l.trim()) continue;
            if (/^\s+/.test(l)) parts.push(l.trim());
            else break;
          }
          descVal = parts.join(" ");
        }

        const checks = [];
        if (nameVal && nameVal !== slug) checks.push("strict-name-mismatch");
        if (nameVal && (nameVal.length > 64 || !STRICT_NOCA_NAME_RE.test(nameVal))) {
          checks.push("strict-name-format");
        }
        if (descVal.length > 1024) checks.push("strict-description-too-long");
        if (kindMatch) {
          const kv = kindMatch[1].trim().toLowerCase();
          if (kv !== "planning" && kv !== "execution") checks.push("strict-invalid-kind");
        }
        if (strict) defects.push(...checks);
        else strictWarnings.push(...checks);
      }
      securityFindings = scanSkillContentSecurity(raw, { filePath: skillMd });
      const secTags = securityFindings.map((f) => `content-security:${f.category}:L${f.line}:${f.severity}`);
      if (strict) defects.push(...secTags);
      else strictWarnings.push(...secTags);
    } catch {
      // handled by auditSkillFile
    }
  }

  return { ok: defects.length === 0, defects, strictWarnings, securityFindings };
}

/**
 * Scans all skill directories (workspace, global agents, and installed plugins)
 * and audits/repairs broken SKILL.md files.
 */
export function auditAllSkills({ homeDir = os.homedir(), cwd = process.cwd(), extraDirs = [], fix = false, strict = false } = {}) {
  const roots = [
    ...extraDirs,
    ...defaultScanRoots(homeDir, cwd).map((r) => r.dir)
  ];

  // Also include active plugin skill directories
  const pluginsRoot = path.join(homeDir, ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsRoot)) {
    try {
      for (const pe of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (pe.isDirectory()) roots.push(path.join(pluginsRoot, pe.name, "skills"));
      }
    } catch {
      // ignore
    }
  }

  const visitedDirs = new Set();
  const results = [];
  const securityFindings = [];

  for (const rootDir of roots) {
    if (!rootDir || !fs.existsSync(rootDir)) continue;
    let realRoot = rootDir;
    try {
      realRoot = fs.realpathSync(rootDir);
    } catch {
      // use as-is
    }
    if (visitedDirs.has(realRoot)) continue;
    visitedDirs.add(realRoot);

    let entries = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      // Never auto-mutate symlinked directories during --fix (protects external files from frontmatter injection!)
      if (fix && entry.isSymbolicLink()) continue;
      const sDir = path.join(rootDir, entry.name);
      const upper = path.join(sDir, "SKILL.md");
      const lower = path.join(sDir, "skill.md");
      const target = fs.existsSync(upper) ? upper : fs.existsSync(lower) ? lower : null;
      if (!target) continue;
      const safeTarget = resolveSafeSkillPath(target, [rootDir], {
        allowLowercase: true,
        rejectSymlinkLeaf: fix
      });
      if (!safeTarget) continue;

      const fileRes = auditSkillFile(target, { slug: entry.name, fix });
      const bundleRes = auditSkillBundle(sDir, { strict });
      if (Array.isArray(bundleRes.securityFindings) && bundleRes.securityFindings.length > 0) {
        securityFindings.push(...bundleRes.securityFindings);
      }
      if (!bundleRes.ok) {
        const mergedDefects = [...fileRes.defects, ...bundleRes.defects];
        results.push({ ...fileRes, ok: false, defects: mergedDefects, securityFindings: bundleRes.securityFindings || [] });
      } else {
        results.push(fileRes);
      }
    }
  }

  const broken = results.filter((r) => !r.ok);
  const fixed = results.filter((r) => r.fixed);
  const summaryByDefect = {};
  for (const r of broken) {
    for (const d of r.defects) {
      const key = d.split(":")[0];
      summaryByDefect[key] = (summaryByDefect[key] || 0) + 1;
    }
  }

  return {
    totalScanned: results.length,
    healthyCount: results.length - broken.length + fixed.length,
    brokenCount: broken.length,
    fixedCount: fixed.length,
    remainingBrokenCount: broken.length - fixed.length,
    summaryByDefect,
    securityFindingCount: securityFindings.length,
    securityFindings,
    issues: broken
  };
}

function normalizeRuleBodyForCompare(raw) {
  return String(raw || "")
    .replace(new RegExp(`${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}`, "g"), "")
    .replace(/v\d+\.\d+(?:\.\d+)?/gi, "vX")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Audits and non-destructively heals duplicate global standing rules that cause AI agents
 * (especially Antigravity loading both `~/.gemini/config/GEMINI.md` and `AGENTS.md` into `<user_rules>`)
 * to burn ~350–550 redundant system-prompt tokens on EVERY turn.
 *
 * Always writes a `.bak` backup before removing a duplicate sibling file.
 */
export function auditGlobalRules({ homeDir = os.homedir(), fix = false, version = SEARCH_FIRST_VERSION } = {}) {
  const issues = [];
  let savedTokensPerTurn = 0;

  const agDir = path.join(homeDir, ".gemini", "config");
  const geminiMd = path.join(agDir, "GEMINI.md");
  const agentsMd = path.join(agDir, "AGENTS.md");
  const rootAgentsMd = path.join(homeDir, "AGENTS.md");
  const backupDir = path.join(agDir, "skills", "search-first", "hook", "backups");

  // 1. Check sibling `<user_rules>` double-loading in `~/.gemini/config/` (`GEMINI.md` + `AGENTS.md`)
  if (fs.existsSync(geminiMd) && fs.existsSync(agentsMd)) {
    const gRaw = fs.readFileSync(geminiMd, "utf8");
    const aRaw = fs.readFileSync(agentsMd, "utf8");
    const gNorm = normalizeRuleBodyForCompare(gRaw);
    const aNorm = normalizeRuleBodyForCompare(aRaw);

    const lenRatio =
      gNorm.length && aNorm.length
        ? Math.min(gNorm.length, aNorm.length) / Math.max(gNorm.length, aNorm.length)
        : 0;

    if (gNorm && aNorm && lenRatio >= 0.8 && (gNorm === aNorm || gNorm.includes(aNorm) || aNorm.includes(gNorm))) {
      const wasted = estimateTokens(aRaw);
      let fixed = false;
      if (fix) {
        const bakPath = path.join(backupDir, "AGENTS.md.bak");
        writeAtomicSecure(bakPath, aRaw);

        // Keep richer body in canonical GEMINI.md if AGENTS.md was longer (excluding marker)
        let canonical = aNorm.length > gNorm.length ? aRaw : gRaw;
        if (!/^#{1,3}\s*(?:\d+\.\s*)?Search-First\b/im.test(canonical) && aRaw.includes(RULE_MARKER) && !canonical.includes(RULE_MARKER)) {
          const markerMatch = aRaw.match(new RegExp(`${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}`));
          if (markerMatch) canonical = canonical.trimEnd() + "\n\n" + markerMatch[0] + "\n";
        }
        writeFileAtomicText(geminiMd, canonical.trimEnd() + "\n");
        fs.rmSync(agentsMd, { force: true });
        fixed = true;
      }
      savedTokensPerTurn += wasted;
      issues.push({
        type: "duplicate-sibling-global-rules",
        canonical: geminiMd,
        duplicate: agentsMd,
        wastedTokensPerTurn: wasted,
        fixed
      });
    }
  }

  // 2. Check in-file redundant marker & duplicate managed blocks
  for (const ruleFile of [geminiMd, agentsMd, rootAgentsMd]) {
    if (!fs.existsSync(ruleFile)) continue;
    const raw = fs.readFileSync(ruleFile, "utf8");
    const markerPairRe = new RegExp(`${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}`, "g");
    const markerMatches = raw.match(markerPairRe) || [];
    const markerOpenCount = (raw.match(new RegExp(RULE_MARKER, "g")) || []).length;
    const outsideMarker = raw.replace(markerPairRe, "");
    const hasHeading = /^#{1,3}\s*(?:\d+\.\s*)?Search-First\b/im.test(outsideMarker);
    const hasMarker = markerMatches.length > 0;
    const outsideHasMcpRule = outsideMarker.includes("search_capabilities");
    const hasOldVersion = /\(`search-first`\s+v[0-9.]+\)|\(full protocol in `search-first`\s+v[0-9.]+\)/i.test(outsideMarker);

    let current = raw;
    let fileChanged = false;

    if (hasHeading && hasMarker && outsideHasMcpRule) {
      const wasted = markerMatches.reduce((s, m) => s + estimateTokens(m), 0) || 35;
      let fixed = false;
      if (fix) {
        current = current
          .replace(new RegExp(`\\r?\\n?${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}\\r?\\n?`, "g"), "\n")
          .replace(/(`search-first`\s+v)[0-9.]+/gi, `$1${version}`);
        fileChanged = true;
        fixed = true;
      }
      savedTokensPerTurn += wasted;
      issues.push({
        type: "redundant-in-file-marker",
        file: ruleFile,
        wastedTokensPerTurn: wasted,
        fixed
      });
    } else if (markerOpenCount > 2 && markerMatches.length > 1) {
      const wasted = markerMatches.slice(1).reduce((s, m) => s + estimateTokens(m), 0) || 35;
      let fixed = false;
      if (fix) {
        let seen = 0;
        current = current
          .replace(
            new RegExp(`(\\r?\\n?)${RULE_MARKER}[\\s\\S]*?${RULE_MARKER}(\\r?\\n?)`, "g"),
            (m, pre, post) => {
              seen++;
              if (seen === 1) return m;
              return pre && post ? "\n" : "";
            }
          )
          .replace(/\n{3,}/g, "\n\n");
        fileChanged = true;
        fixed = true;
      }
      savedTokensPerTurn += wasted;
      issues.push({
        type: "duplicate-managed-rule-block",
        file: ruleFile,
        wastedTokensPerTurn: wasted,
        fixed
      });
    }

    if (fix && hasHeading && hasOldVersion) {
      const updated = current.replace(/(`search-first`\s+v)[0-9.]+/gi, `$1${version}`);
      if (updated !== current) {
        current = updated;
        fileChanged = true;
      }
    }

    if (fileChanged) {
      writeFileAtomicText(ruleFile, current.trimEnd() + "\n");
    }
  }

  return {
    healthy: issues.every((i) => i.fixed),
    issueCount: issues.length,
    fixedCount: issues.filter((i) => i.fixed).length,
    savedTokensPerTurn,
    issues
  };
}
