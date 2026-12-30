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

const NON_PORTABLE_FRONTMATTER_KEYS = new Set([
  "allowed-tools",
  "context",
  "hooks",
  "model",
  "disable-model-invocation",
  "user-invocable",
  "agent"
]);

const GLOBAL_CLI_FLAGS = new Set(["--data-dir", "--help", "-h", "--all"]);

const CLI_COMMAND_FLAGS = {
  "--help": [],
  "-h": [],
  "--version": [],
  "-v": [],
  help: [],
  up: [
    "--agent", "--dry-run", "--preview", "--yes", "--fallback-tier-c", "--no-fallback",
    "--here", "--workspace", "--workspace-only", "--name", "--skills-dir", "--rules-file", "--mcp-config"
  ],
  install: [
    "--agent", "--dry-run", "--preview", "--yes", "--fallback-tier-c", "--no-fallback",
    "--here", "--workspace", "--workspace-only", "--name", "--skills-dir", "--rules-file", "--mcp-config"
  ],
  uninstall: ["--dry-run", "--exact", "--here", "--workspace", "--workspace-only"],
  undo: ["--yes", "--dry-run", "--here", "--workspace", "--workspace-only"],
  doctor: ["--agent"],
  status: [],
  tokens: [],
  sync: ["--diagnose", "--json"],
  init: ["--dry-run"],
  mcp: ["--print-config"],
  integrate: ["--format", "--name", "--json"],
  test: ["--explain", "--json"],
  eval: [
    "--offline", "--json", "--activation", "--dry-run", "--scale", "--setups",
    "--task", "--repeats", "--max-turns", "--model", "--claude-bin", "--out",
    "--explain", "--holdout", "--no-feedback", "--file"
  ],
  search: ["--session", "--kind", "--limit", "--mode", "--skill-kind", "--profile", "--role", "--lean"],
  read: ["--session", "--max-chars", "--section", "--offset", "--query", "--budget", "--known-key", "--json"],
  get: ["--session", "--max-chars", "--section", "--offset", "--query", "--budget", "--known-key", "--json"],
  workflow: [
    "--session", "--budget", "--query", "--role", "--skill", "--tool",
    "--permission", "--attest", "--require-command", "--require-red-green",
    "--replace", "--reload"
  ],
  project: [],
  usage: ["--session", "--model", "--skill", "--input", "--output", "--cost", "--input-rate", "--output-rate"],
  quality: [],
  costs: [],
  dashboard: ["--out", "--replace"],
  sandbox: ["--input"],
  contract: ["--dir", "--strict", "--json", "--out-dir", "--single", "--prefix", "--yes", "--dry-run", "--max-checks", "--suggest-checks", "--no-skill-read", "--require-skill-read"],
  "verify-contract": ["--session", "--cwd", "--attest", "--run-commands", "--sandbox", "--input", "--var", "--target", "--json"],
  run: ["--session", "--cwd"],
  "verify-evidence": [
    "--require", "--require-skill", "--require-command", "--require-red-green",
    "--skills", "--cwd", "--session", "--since-ms", "--attest", "--override-reason",
    "--record", "--run-commands", "--resolved-conflict", "--receipt", "--markdown", "--git-files"
  ],
  audit: ["--fix", "--strict"],
  "audit-log": ["--verify", "--limit", "--event"],
  accel: ["--json"],
  approve: ["--list", "--tool", "--command", "--ttl"],
  trust: ["--revoke", "--status"],
  jit: ["--error", "--file", "--phase", "--command", "--cwd", "--scope", "--json"],
  t2: ["--session", "--scope", "--cwd", "--phase", "--dropped", "--loaded", "--allow-empty", "--reason"],
  outcomes: ["--skill", "--result", "--outcome", "--compliance", "--correct-skill", "--prompt", "--json"],
  pin: ["--list", "--verify", "--unpin", "--json"],
  rollback: ["--yes", "--dry-run", "--json"],
  handoff: ["--prompt", "--skills", "--pruned", "--out", "--cwd", "--json"],
  prove: [
    "--dry-run", "--live", "--json", "--repeats", "--agent", "--agent-bin",
    "--model", "--max-turns", "--task", "--price-input", "--price-output",
    "--price-cache-read", "--record-outcomes", "--out"
  ],
  vault: ["--dry-run", "--yes", "--keep", "--agent"],
  merge: ["--dry-run", "--yes", "--cluster", "--min-size"],
  dedup: ["--min-size"],
  roi: ["--agent", "--price", "--turns", "--json"],
  insights: [],
  miss: ["--expected", "--wrong"],
  use: [],
  reject: [],
  memory: []
};

function validateSingleCliInvocation(rawSnippet, lineNum, filePath, findings) {
  const trimmed = String(rawSnippet || "").trim();
  if (!trimmed) return;
  const prefixMatch = trimmed.match(
    /^(?:[$>]\s+|PS\s+[^>]+>\s+)?(?:npx\s+(?:-y\s+)?search-first-agent|node\s+\S*search-first\.mjs|search-first)\s+(.+)$/
  );
  if (!prefixMatch) return;
  const rest = prefixMatch[1].trim();
  if (!rest) return;

  const firstToken = rest.split(/\s+/)[0].replace(/^[`"'[(]+|[`"'\]),.;:]+$/g, "");
  if (
    !firstToken ||
    firstToken.startsWith("<") ||
    firstToken.startsWith("{") ||
    /^v?\d+(?:\.\d+)*$/i.test(firstToken) ||
    firstToken.includes("|")
  ) {
    return;
  }

  if (!Object.prototype.hasOwnProperty.call(CLI_COMMAND_FLAGS, firstToken)) {
    findings.push({
      code: `unknown-cli-command:${firstToken}`,
      command: firstToken,
      line: lineNum,
      ...(filePath ? { file: filePath } : {})
    });
    return;
  }

  const allowedFlags = new Set([...GLOBAL_CLI_FLAGS, ...CLI_COMMAND_FLAGS[firstToken]]);
  // Strip quoted string literals first so flags inside "--require-command \"node --test\"" are not parsed as outer flags
  const unquoted = rest
    .slice(firstToken.length)
    .replace(/"(?:\\.|[^"\\])*"/g, ' "" ')
    .replace(/'(?:\\.|[^'\\])*'/g, " '' ")
    .replace(/(?:^|\s)#.*$/, "");

  // Stop at compound shell operators (`&&`, `||`, `;`) and unbracketed pipes (` | `), preserving `[--yes|--dry-run]`
  const singleCmdPart = unquoted
    .split(/\s*(?:&&|\|\||;)/)[0]
    .replace(/\[[^\]]*\]/g, (m) => m.replace(/\|/g, " "))
    .split(/\s+\|\s+/)[0];

  // Stop scanning flags at standalone `--` argument separator (e.g. `search-first run -- node --test`)
  const beforeDashDash = singleCmdPart.split(/\s+--(?:\s+|$)/)[0];
  const expandedTokens = beforeDashDash
    .replace(/[\[\]()]/g, " ")
    .split(/[\s|]+/)
    .filter(Boolean);

  for (const rawTok of expandedTokens) {
    const cleanTok = rawTok.replace(/[,.;:]+$/g, "");
    if (!cleanTok.startsWith("--") || cleanTok === "--") continue;
    const flagName = cleanTok.split("=")[0];
    if (flagName.includes("<") || flagName.includes("{") || flagName.endsWith("...")) continue;
    if (!allowedFlags.has(flagName)) {
      findings.push({
        code: `unknown-cli-flag:${firstToken}:${flagName}`,
        command: firstToken,
        flag: flagName,
        line: lineNum,
        ...(filePath ? { file: filePath } : {})
      });
    }
  }
}

/**
 * Deterministically audits `search-first <cmd> [--flags]` invocations inside Markdown
 * shell blocks and inline code spans to catch stale commands or non-existent CLI flags.
 */
export function auditCliInvocationsInMarkdown(markdownText, { filePath = null } = {}) {
  const findings = [];
  const lines = String(markdownText || "").split(/\r?\n/);
  let inFence = false;
  let fenceMarker = "";
  let isShellFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    const fenceOpen = line.match(/^\s*(`{3,}|~{3,})([^\r\n]*)$/);
    if (!inFence && fenceOpen) {
      inFence = true;
      fenceMarker = fenceOpen[1][0].repeat(fenceOpen[1].length);
      const lang = fenceOpen[2].trim().split(/\s+/)[0].toLowerCase();
      isShellFence = ["", "sh", "bash", "shell", "zsh", "console", "powershell", "ps1", "cmd"].includes(lang);
      continue;
    }
    if (inFence) {
      if (new RegExp(`^\\s*${fenceMarker}\\s*$`).test(line)) {
        inFence = false;
        fenceMarker = "";
        isShellFence = false;
        continue;
      }
      if (isShellFence) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        validateSingleCliInvocation(trimmed, lineNum, filePath, findings);
      }
      continue;
    }

    // Outside fenced blocks: inspect inline backtick code spans
    const spanRe = /`([^`\r\n]+)`/g;
    let m;
    while ((m = spanRe.exec(line)) !== null) {
      validateSingleCliInvocation(m[1], lineNum, filePath, findings);
    }
  }
  return findings;
}

function stripCodeAndCommentsFromMarkdown(raw) {
  return String(raw || "")
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "");
}

export function auditSkillBundle(skillDir, { maxDepth = 4, strict = false } = {}) {
  const defects = [];
  const strictWarnings = [];
  let securityFindings = [];
  if (!skillDir || !fs.existsSync(skillDir)) {
    return { ok: false, healthy: false, defects: ["missing-skill-dir"], strictWarnings, securityFindings };
  }

  const rawResolved = path.resolve(skillDir);
  const resolvedSkillDir = fs.statSync(rawResolved).isFile() ? path.dirname(rawResolved) : rawResolved;
  const normDirKey = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  const rootPrefix = normDirKey(resolvedSkillDir) + path.sep;
  const mdFiles = [];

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
      const rel = path.relative(resolvedSkillDir, full).replace(/\\/g, "/");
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
        if (["engine", "hook", "evals", "bin", "node_modules", ".git"].includes(entry.name)) continue;
        walk(full, depth + 1);
      } else if (!st.isFile()) {
        defects.push(`special-file-in-bundle:${rel}`);
      } else if (entry.name.toLowerCase().endsWith(".md")) {
        mdFiles.push({ full, rel });
      }
    }
  };
  walk(resolvedSkillDir, 0);

  const bundleChecks = [];
  const linksBySourceRel = new Map();
  const recordBundleLink = (srcRel, dstRel) => {
    if (!linksBySourceRel.has(srcRel)) linksBySourceRel.set(srcRel, new Set());
    linksBySourceRel.get(srcRel).add(dstRel);
  };

  for (const md of mdFiles) {
    let mdText = "";
    try {
      mdText = fs.readFileSync(md.full, "utf8");
    } catch {
      continue;
    }
    const cleanMd = stripCodeAndCommentsFromMarkdown(mdText);
    const linkRe = /(?<!!)\[[^\]]*\]\(([^)]+)\)/g;
    let lm;
    while ((lm = linkRe.exec(cleanMd)) !== null) {
      let rawTarget = lm[1].trim();
      if (!rawTarget) continue;
      if (rawTarget.startsWith("<") && rawTarget.includes(">")) {
        rawTarget = rawTarget.slice(1, rawTarget.indexOf(">")).trim();
      } else {
        rawTarget = rawTarget.split(/\s+["']/)[0].trim();
      }
      const noAnchor = rawTarget.split(/[?#]/)[0].trim();
      if (
        !noAnchor ||
        rawTarget.startsWith("#") ||
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(noAnchor) ||
        noAnchor.includes("{") ||
        noAnchor.includes("<")
      ) {
        continue;
      }
      let decodedAnchor = noAnchor;
      try {
        decodedAnchor = decodeURIComponent(noAnchor);
      } catch {
        decodedAnchor = noAnchor;
      }
      const resolvedTarget = path.resolve(path.dirname(md.full), decodedAnchor);
      const normTarget = normDirKey(resolvedTarget);
      if (normTarget !== normDirKey(resolvedSkillDir) && !normTarget.startsWith(rootPrefix)) {
        bundleChecks.push(`bundle-escape:${noAnchor.replace(/\\/g, "/")}`);
        continue;
      }
      const targetRel = path.relative(resolvedSkillDir, resolvedTarget).replace(/\\/g, "/");
      if (!fs.existsSync(resolvedTarget)) {
        bundleChecks.push(`broken-reference:${targetRel}`);
      } else {
        recordBundleLink(md.rel, targetRel);
      }
    }

    // Support backticked path references such as `references/guide.md` or relative `./foo.md`
    const codeSpanRe = /`((?:references|scripts|assets|\.\.?)\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.md)`/g;
    let cm;
    while ((cm = codeSpanRe.exec(cleanMd)) !== null) {
      const candidateRel = cm[1];
      for (const baseDir of [path.dirname(md.full), resolvedSkillDir]) {
        const resolvedCandidate = path.resolve(baseDir, candidateRel);
        if (normDirKey(resolvedCandidate).startsWith(rootPrefix) && fs.existsSync(resolvedCandidate)) {
          const normRel = path.relative(resolvedSkillDir, resolvedCandidate).replace(/\\/g, "/");
          if (normRel !== md.rel) recordBundleLink(md.rel, normRel);
          break;
        }
      }
    }
  }

  const directFromSkillMd = linksBySourceRel.get("SKILL.md") || new Set();
  // Merged Super-Skills (`search-first merge`) link `SKILL.md -> references/<sub-skill>/SKILL.md`,
  // where each sub-skill owns its 1-hop companion files under `references/<sub-skill>/`.
  const directFromMergedSubSkills = new Set();
  for (const linkedRel of directFromSkillMd) {
    const subMatch = linkedRel.match(/^(references\/[^/]+)\/SKILL\.md$/i);
    if (!subMatch) continue;
    const subPrefix = subMatch[1] + "/";
    const subLinks = linksBySourceRel.get(linkedRel);
    if (subLinks) {
      for (const sl of subLinks) {
        if (sl.startsWith(subPrefix)) directFromMergedSubSkills.add(sl);
      }
    }
  }
  const linkedFromAnyOther = new Set();
  for (const [srcRel, targets] of linksBySourceRel.entries()) {
    if (srcRel === "SKILL.md") continue;
    for (const t of targets) linkedFromAnyOther.add(t);
  }

  for (const md of mdFiles) {
    if (!md.rel.startsWith("references/")) continue;
    const isOneHop = directFromSkillMd.has(md.rel) || directFromMergedSubSkills.has(md.rel);
    if (!isOneHop && !linkedFromAnyOther.has(md.rel)) {
      bundleChecks.push(`orphan-reference:${md.rel}`);
    } else if (!isOneHop && linkedFromAnyOther.has(md.rel)) {
      bundleChecks.push(`two-hop-reference:${md.rel}`);
    }
  }

  const skillMd = path.join(resolvedSkillDir, "SKILL.md");
  if (fs.existsSync(skillMd)) {
    try {
      const raw = fs.readFileSync(skillMd, "utf8");
      const fmMatch = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
      if (fmMatch) {
        const block = fmMatch[1];
        const nameMatch = block.match(/^name:\s*["']?([^"'\r\n]+)["']?/m);
        const nameVal = nameMatch ? nameMatch[1].trim() : "";
        const slug = path.basename(resolvedSkillDir);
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

        if (nameVal && nameVal !== slug) bundleChecks.push("strict-name-mismatch");
        if (nameVal && (nameVal.length > 64 || !STRICT_NOCA_NAME_RE.test(nameVal))) {
          bundleChecks.push("strict-name-format");
        }
        if (descVal.length > 1024) bundleChecks.push("strict-description-too-long");
        if (kindMatch) {
          const kv = kindMatch[1].trim().toLowerCase();
          if (kv !== "planning" && kv !== "execution") bundleChecks.push("strict-invalid-kind");
        }
        for (const fmLine of block.split(/\r?\n/)) {
          const keyMatch = fmLine.match(/^([A-Za-z0-9_-]+)\s*:/);
          if (keyMatch) {
            const lowerKey = keyMatch[1].toLowerCase();
            if (NON_PORTABLE_FRONTMATTER_KEYS.has(lowerKey)) {
              bundleChecks.push(`non-portable-frontmatter:${lowerKey}`);
            }
          }
        }
      }
      for (const cliFinding of auditCliInvocationsInMarkdown(raw, { filePath: skillMd })) {
        bundleChecks.push(cliFinding.code);
      }
      securityFindings = scanSkillContentSecurity(raw, { filePath: skillMd });
      const secTags = securityFindings.map((f) => `content-security:${f.category}:L${f.line}:${f.severity}`);
      bundleChecks.push(...secTags);
    } catch {
      // handled by auditSkillFile
    }
  }

  if (strict) defects.push(...bundleChecks);
  else strictWarnings.push(...bundleChecks);

  return { ok: defects.length === 0, healthy: defects.length === 0, defects, strictWarnings, securityFindings };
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
