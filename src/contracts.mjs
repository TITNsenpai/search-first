/**
 * Deterministic Skill Contract Parser, Validator, Linter & Task-Fit Evaluator (Phase 1).
 *
 * Non-negotiable architecture principle:
 *   This module performs deterministic parsing, schema validation, anti-trigger
 *   exclusion, clause scoring, and one-line explanations. It never reasons,
 *   guesses intent, or decides autonomously — the agent (model) decides and the
 *   human approves destructive actions.
 *
 * Zero external dependencies (Node.js stdlib only).
 */

import fs from "fs";
import path from "path";
import os from "os";
import { spawnSync } from "child_process";
import {
  isSafeRegexPattern,
  sha256Text,
  resolveSafeSkillPath,
  evaluateDestructiveToolCall,
  appendAuditEvent,
  readAuditEvents,
  recordCompletionEvidence,
  redactSecretsAndPII
} from "./security.mjs";
import {
  normalizeText,
  tokenizeStructured,
  enrichNormalizedPromptForRules
} from "./normalize.mjs";

const ALLOWED_TOP_KEYS = new Set([
  "version",
  "precedence",
  "triggers",
  "anti_triggers",
  "anti-triggers",
  "requires",
  "produces",
  "verify",
  "conflicts"
]);

const SECTION_ARRAY_KEYS = {
  triggers: new Set(["keywords", "file_types", "error_patterns", "signals"]),
  anti_triggers: new Set(["keywords", "file_types", "patterns"]),
  requires: new Set(["tools", "files", "permissions", "skills"]),
  produces: new Set(["files", "artifacts"])
};

export const ENGINE_VERIFY_TYPES = new Set([
  "file_exists",
  "file_matches",
  "file_not_matches",
  "json_valid",
  "command_exit_0",
  "command_output_matches"
]);

export const ATTESTED_VERIFY_TYPES = new Set(["checklist"]);
export const CONFLICT_PRECEDENCES = new Set(["prefer-self", "prefer-other", "unresolved"]);

export function stableCanonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableCanonicalJson).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableCanonicalJson(value[k])).join(",") + "}";
}

function stripInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return "";
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      // Preserve literal string contents for YAML double-quoted regexes containing e.g. \b or \d
      return s
        .slice(1, -1)
        .replace(/\\\\/g, "\\")
        .replace(/\\"/g, '"');
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseFlowArray(raw) {
  const s = String(raw || "").trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
    } else if (ch === "'") {
      inSingle = true;
      cur += ch;
    } else if (ch === ",") {
      const val = parseScalar(cur);
      if (val !== "") items.push(val);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const tail = parseScalar(cur);
  if (tail !== "") items.push(tail);
  return items;
}

function splitKeyValue(text) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === ":" && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      const key = text.slice(0, i).trim();
      if (/^[A-Za-z0-9_-]+$/.test(key)) {
        return { key, val: text.slice(i + 1).trim() };
      }
      return null;
    }
  }
  return null;
}

function normalizeContractKey(key) {
  return key === "anti-triggers" ? "anti_triggers" : key;
}

function dedentLines(lines) {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^[ \t]*/)[0].length));
  return lines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l)).join("\n");
}

/**
 * Extracts raw contract text from a SKILL.md string.
 * Supports:
 *   1. Fenced body blocks: ```yaml contract, ```json contract, ```contract
 *   2. Frontmatter `contract:` key (inline JSON object or indented YAML sub-block)
 */
export function extractContractSource(rawContent) {
  const text = String(rawContent || "").replace(/^\uFEFF/, "");
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const body = fmMatch ? text.slice(fmMatch[0].length) : text;

  // 1. Prefer fenced contract block in SKILL.md body (0 frontmatter catalog tokens!)
  const fenceRe = /^```[ \t]*(?:(?:yaml|yml|json)[ \t]+contract|contract)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/im;
  const fenceMatch = body.match(fenceRe);
  if (fenceMatch) {
    const headerLine = fenceMatch[0].split(/\r?\n/, 1)[0].toLowerCase();
    return {
      source: "fenced",
      format: headerLine.includes("json") ? "json" : "auto",
      raw: fenceMatch[1].trim()
    };
  }

  // 2. Fallback: frontmatter `contract:` key
  if (fmMatch) {
    const fmLines = fmMatch[1].split(/\r?\n/);
    for (let i = 0; i < fmLines.length; i++) {
      const m = fmLines[i].match(/^contract:\s*(.*)$/);
      if (!m) continue;
      const inline = m[1].trim();
      if (inline.startsWith("{")) {
        return { source: "frontmatter", format: "json", raw: inline };
      }
      const subLines = [];
      for (let j = i + 1; j < fmLines.length; j++) {
        const line = fmLines[j];
        if (!line.trim()) {
          subLines.push(line);
          continue;
        }
        if (/^[ \t]+/.test(line)) subLines.push(line);
        else break;
      }
      const dedented = dedentLines(subLines).trim();
      if (dedented) {
        return { source: "frontmatter", format: "yaml", raw: dedented };
      }
      return { source: "frontmatter", format: "yaml", raw: "" };
    }
  }

  return null;
}

/**
 * Zero-dependency JSON / YAML-subset parser for skill contracts.
 */
export function parseContractBlock(rawText, { format = "auto" } = {}) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) {
    return { ok: false, data: null, errors: ["Contract block is empty."] };
  }

  if (format === "json" || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, data: null, errors: ["Contract JSON root must be an object."] };
      }
      return { ok: true, data: parsed, errors: [] };
    } catch (err) {
      return { ok: false, data: null, errors: [`Invalid contract JSON: ${err.message}`] };
    }
  }

  const lines = trimmed.split(/\r?\n/);
  const root = {};
  const errors = [];

  let topKey = null;
  let subKey = null;
  let currentListObj = null;
  let sectionIndent = 0;
  let subIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawNoComment = stripInlineComment(lines[i]);
    if (!rawNoComment.trim()) continue;
    const indent = rawNoComment.match(/^[ \t]*/)[0].length;
    const content = rawNoComment.trim();

    if (indent === 0) {
      currentListObj = null;
      subKey = null;
      const kv = splitKeyValue(content);
      if (!kv) {
        errors.push(`Line ${lineNo}: expected "key: value" at top level, got "${content}".`);
        continue;
      }
      const key = normalizeContractKey(kv.key);
      topKey = key;
      sectionIndent = 0;

      if (kv.val === "") {
        if (key === "verify" || key === "conflicts") root[key] = [];
        else root[key] = {};
      } else if (kv.val.startsWith("[")) {
        const arr = parseFlowArray(kv.val);
        if (arr === null) errors.push(`Line ${lineNo}: malformed flow array for "${key}".`);
        else root[key] = arr;
      } else if (kv.val.startsWith("{")) {
        try {
          root[key] = JSON.parse(kv.val);
        } catch (err) {
          errors.push(`Line ${lineNo}: malformed inline JSON for "${key}": ${err.message}`);
        }
      } else {
        root[key] = parseScalar(kv.val);
      }
      continue;
    }

    if (!topKey) {
      errors.push(`Line ${lineNo}: unexpected indentation before any top-level key.`);
      continue;
    }

    // Object-list sections (`verify`, `conflicts`)
    if (topKey === "verify" || topKey === "conflicts") {
      if (!Array.isArray(root[topKey])) root[topKey] = [];
      if (content.startsWith("- ")) {
        const rest = content.slice(2).trim();
        const obj = {};
        if (rest.startsWith("{")) {
          try {
            Object.assign(obj, JSON.parse(rest));
          } catch (err) {
            errors.push(`Line ${lineNo}: malformed inline JSON object in "${topKey}": ${err.message}`);
            continue;
          }
        } else {
          const kv = splitKeyValue(rest);
          if (!kv) {
            errors.push(`Line ${lineNo}: expected object field after "- " in "${topKey}".`);
            continue;
          }
          obj[kv.key] = kv.val.startsWith("[") ? (parseFlowArray(kv.val) || []) : parseScalar(kv.val);
        }
        root[topKey].push(obj);
        currentListObj = obj;
        sectionIndent = indent;
        continue;
      }
      if (!currentListObj || indent <= sectionIndent) {
        errors.push(`Line ${lineNo}: expected "- <field>: <value>" entry inside "${topKey}".`);
        continue;
      }
      const kv = splitKeyValue(content);
      if (!kv) {
        errors.push(`Line ${lineNo}: expected "field: value" inside "${topKey}" item.`);
        continue;
      }
      currentListObj[kv.key] = kv.val.startsWith("[") ? (parseFlowArray(kv.val) || []) : parseScalar(kv.val);
      continue;
    }

    // Map-of-arrays sections (`triggers`, `anti_triggers`, `requires`, `produces`)
    if (content.startsWith("- ")) {
      if (!subKey) {
        errors.push(`Line ${lineNo}: list item "- " found without a sub-key under "${topKey}".`);
        continue;
      }
      if (!root[topKey] || typeof root[topKey] !== "object" || Array.isArray(root[topKey])) {
        root[topKey] = {};
      }
      if (!Array.isArray(root[topKey][subKey])) root[topKey][subKey] = [];
      root[topKey][subKey].push(parseScalar(content.slice(2)));
      continue;
    }

    const kv = splitKeyValue(content);
    if (!kv) {
      errors.push(`Line ${lineNo}: expected "key: value" inside "${topKey}", got "${content}".`);
      continue;
    }
    if (!root[topKey] || typeof root[topKey] !== "object" || Array.isArray(root[topKey])) {
      root[topKey] = {};
    }
    subKey = kv.key;
    subIndent = indent;
    if (kv.val === "") {
      root[topKey][subKey] = [];
    } else if (kv.val.startsWith("[")) {
      const arr = parseFlowArray(kv.val);
      if (arr === null) errors.push(`Line ${lineNo}: malformed flow array for "${topKey}.${subKey}".`);
      else root[topKey][subKey] = arr;
    } else {
      root[topKey][subKey] = [parseScalar(kv.val)];
    }
    void subIndent;
  }

  return { ok: errors.length === 0, data: root, errors };
}

function asStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
}

/**
 * Validates and normalizes a parsed contract object.
 * Distinguishes blocking schema `errors` from advisory `warnings`.
 */
export function validateContract(rawContract, { skillId = "unknown" } = {}) {
  const errors = [];
  const warnings = [];

  if (!rawContract || typeof rawContract !== "object" || Array.isArray(rawContract)) {
    return {
      valid: false,
      contract: null,
      errors: [`Skill "${skillId}": contract must be an object.`],
      warnings
    };
  }

  for (const key of Object.keys(rawContract)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`Skill "${skillId}": unknown contract top-level key "${key}".`);
    }
  }

  const version = rawContract.version !== undefined ? String(rawContract.version).trim() : "1.0";
  if (!version) errors.push(`Skill "${skillId}": contract "version" must be non-empty.`);

  let precedence = 50;
  if (rawContract.precedence !== undefined) {
    const p = Number(rawContract.precedence);
    if (!Number.isInteger(p) || p < 1 || p > 999) {
      errors.push(`Skill "${skillId}": contract "precedence" must be an integer 1..999 (got ${rawContract.precedence}).`);
    } else {
      precedence = p;
    }
  }

  const normalizeMapSection = (sectionName, sourceObj) => {
    const allowed = SECTION_ARRAY_KEYS[sectionName];
    const out = {};
    for (const k of allowed) out[k] = [];
    if (sourceObj === undefined || sourceObj === null) return out;
    if (typeof sourceObj !== "object" || Array.isArray(sourceObj)) {
      errors.push(`Skill "${skillId}": "${sectionName}" must be a map.`);
      return out;
    }
    for (const [k, v] of Object.entries(sourceObj)) {
      if (!allowed.has(k)) {
        errors.push(`Skill "${skillId}": unknown key "${sectionName}.${k}".`);
        continue;
      }
      if (!Array.isArray(v)) {
        errors.push(`Skill "${skillId}": "${sectionName}.${k}" must be an array.`);
        continue;
      }
      out[k] = asStringArray(v);
    }
    return out;
  };

  const triggers = normalizeMapSection("triggers", rawContract.triggers);
  const antiRaw = rawContract.anti_triggers !== undefined ? rawContract.anti_triggers : rawContract["anti-triggers"];
  const anti_triggers = normalizeMapSection("anti_triggers", antiRaw);
  const requires = normalizeMapSection("requires", rawContract.requires);
  const produces = normalizeMapSection("produces", rawContract.produces);

  // Validate regex patterns for ReDoS safety
  for (const pat of triggers.error_patterns) {
    if (!isSafeRegexPattern(pat)) {
      errors.push(`Skill "${skillId}": unsafe or invalid regex in triggers.error_patterns: "${pat}".`);
    }
  }
  for (const pat of anti_triggers.patterns) {
    if (!isSafeRegexPattern(pat)) {
      errors.push(`Skill "${skillId}": unsafe or invalid regex in anti_triggers.patterns: "${pat}".`);
    }
  }

  // Validate `verify` items
  const verify = [];
  const seenVerifyIds = new Set();
  if (rawContract.verify !== undefined) {
    if (!Array.isArray(rawContract.verify)) {
      errors.push(`Skill "${skillId}": "verify" must be an array of check objects.`);
    } else {
      rawContract.verify.forEach((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          errors.push(`Skill "${skillId}": verify[${idx}] must be an object.`);
          return;
        }
        const id = String(item.id || "").trim();
        if (!id) {
          errors.push(`Skill "${skillId}": verify[${idx}] is missing required "id".`);
          return;
        }
        if (seenVerifyIds.has(id)) {
          errors.push(`Skill "${skillId}": duplicate verify check id "${id}".`);
          return;
        }
        seenVerifyIds.add(id);

        const kind = String(item.kind || "").trim().toLowerCase();
        const type = String(item.type || "").trim().toLowerCase();
        const required = item.required === undefined ? true : Boolean(item.required);

        if (kind !== "engine" && kind !== "attested") {
          errors.push(`Skill "${skillId}": verify "${id}" has invalid kind "${item.kind}" (expected "engine" or "attested").`);
          return;
        }

        if (kind === "engine") {
          if (type === "checklist" || !ENGINE_VERIFY_TYPES.has(type)) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — kind "engine" cannot use type "${type}".`);
            return;
          }
          if ((type === "file_exists" || type === "json_valid") && !String(item.path || "").trim()) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — "${type}" requires "path".`);
            return;
          }
          if (type === "file_matches" || type === "file_not_matches") {
            if (!String(item.path || "").trim() || !String(item.pattern || "").trim()) {
              errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — "${type}" requires both "path" and "pattern".`);
              return;
            }
            if (!isSafeRegexPattern(String(item.pattern))) {
              errors.push(`Skill "${skillId}": unsafe or invalid regex in verify "${id}" pattern: "${item.pattern}".`);
              return;
            }
          }
          if (type === "command_exit_0" && !String(item.command || "").trim()) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — "command_exit_0" requires "command".`);
            return;
          }
          if (type === "command_output_matches") {
            if (!String(item.command || "").trim() || !String(item.pattern || "").trim()) {
              errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — "command_output_matches" requires both "command" and "pattern".`);
              return;
            }
            if (!isSafeRegexPattern(String(item.pattern))) {
              errors.push(`Skill "${skillId}": unsafe or invalid regex in verify "${id}" pattern: "${item.pattern}".`);
              return;
            }
          }
        } else {
          if (ENGINE_VERIFY_TYPES.has(type)) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — engine type "${type}" cannot be downgraded to kind "attested".`);
            return;
          }
          if (!ATTESTED_VERIFY_TYPES.has(type)) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — kind "attested" requires type "checklist" (got "${type}").`);
            return;
          }
          if (!String(item.prompt || "").trim()) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — attested checklist requires non-empty "prompt".`);
            return;
          }
        }

        const normalizedItem = { id, kind, type, required };
        if (item.path !== undefined && String(item.path).trim()) normalizedItem.path = String(item.path).trim();
        if (item.command !== undefined && String(item.command).trim()) normalizedItem.command = String(item.command).trim();
        if (item.pattern !== undefined && String(item.pattern).trim()) normalizedItem.pattern = String(item.pattern).trim();
        if (item.prompt !== undefined && String(item.prompt).trim()) normalizedItem.prompt = String(item.prompt).trim();
        if (item.timeout_ms !== undefined && Number(item.timeout_ms) > 0) {
          normalizedItem.timeout_ms = Math.min(120_000, Math.max(500, Number(item.timeout_ms)));
        }
        verify.push(normalizedItem);
      });
    }
  }

  // Validate `conflicts` items
  const conflicts = [];
  if (rawContract.conflicts !== undefined) {
    if (!Array.isArray(rawContract.conflicts)) {
      errors.push(`Skill "${skillId}": "conflicts" must be an array of conflict objects.`);
    } else {
      rawContract.conflicts.forEach((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          errors.push(`Skill "${skillId}": conflicts[${idx}] must be an object.`);
          return;
        }
        const target = String(item.with || "").trim();
        if (!target) {
          errors.push(`Skill "${skillId}": conflicts[${idx}] is missing required "with".`);
          return;
        }
        const prec = String(item.precedence || "unresolved").trim().toLowerCase();
        if (!CONFLICT_PRECEDENCES.has(prec)) {
          errors.push(
            `Skill "${skillId}": conflicts[${idx}] has invalid precedence "${item.precedence}" (expected prefer-self | prefer-other | unresolved).`
          );
          return;
        }
        conflicts.push({
          with: target,
          reason: String(item.reason || `Declared conflict with ${target}`).trim(),
          precedence: prec
        });
      });
    }
  }

  // Coverage warnings
  const antiCount = anti_triggers.keywords.length + anti_triggers.file_types.length + anti_triggers.patterns.length;
  if (antiCount === 0) {
    warnings.push({ code: "missing-anti-triggers", message: `Skill "${skillId}": contract declares 0 anti_triggers.` });
  }
  const triggerCount =
    triggers.keywords.length +
    triggers.file_types.length +
    triggers.error_patterns.length +
    triggers.signals.length;
  if (triggerCount === 0) {
    warnings.push({ code: "missing-triggers", message: `Skill "${skillId}": contract declares 0 triggers.` });
  }
  if (verify.length === 0) {
    warnings.push({ code: "missing-verify", message: `Skill "${skillId}": contract declares 0 verify checks.` });
  }

  const normalized = {
    version,
    precedence,
    triggers,
    anti_triggers,
    requires,
    produces,
    verify,
    conflicts
  };

  return {
    valid: errors.length === 0,
    contract: normalized,
    errors,
    warnings
  };
}

/**
 * Parses and validates the contract embedded in a SKILL.md string.
 * Backward compatible: skills without a contract return `{ hasContract: false, valid: true, contract: null }`.
 */
export function parseSkillContract(rawContent, { skillId = "unknown", filePath = null } = {}) {
  const skillHash = sha256Text(String(rawContent || "")).slice(0, 16);
  const extracted = extractContractSource(rawContent);
  if (!extracted) {
    return {
      skillId,
      filePath,
      hasContract: false,
      valid: true,
      source: null,
      contract: null,
      contractHash: null,
      skillHash,
      errors: [],
      warnings: []
    };
  }

  const parsed = parseContractBlock(extracted.raw, { format: extracted.format });
  if (!parsed.ok) {
    return {
      skillId,
      filePath,
      hasContract: true,
      valid: false,
      source: extracted.source,
      contract: null,
      contractHash: null,
      skillHash,
      errors: parsed.errors.map((e) => `Skill "${skillId}": ${e}`),
      warnings: []
    };
  }

  const checked = validateContract(parsed.data, { skillId });
  const contractHash = checked.contract
    ? sha256Text(stableCanonicalJson(checked.contract)).slice(0, 16)
    : null;

  return {
    skillId,
    filePath,
    hasContract: true,
    valid: checked.valid,
    source: extracted.source,
    contract: checked.valid ? checked.contract : checked.contract,
    contractHash,
    skillHash,
    errors: checked.errors,
    warnings: checked.warnings
  };
}

// ============================================================================
// Task State & Contract-Fit Evaluator
// ============================================================================

function extractMentionedFiles(text) {
  const s = String(text || "");
  const files = new Set();
  const exts = new Set();
  const matches = s.match(/(?:^|[\s(`"'/\\])([A-Za-z0-9._-]+\.(?:rules|sql|svg|mjs|js|ts|tsx|jsx|json|yaml|yml|md|py|go|rs|swift|kt|java|pdf|docx|xlsx|pptx|godot|pdb|glb|glsl|css|html|sh|ps1|toml|prisma))\b/gi) || [];
  for (const raw of matches) {
    const clean = raw.replace(/^[\s(`"'/\\]+/, "").toLowerCase();
    files.add(clean);
    const dotIdx = clean.lastIndexOf(".");
    if (dotIdx >= 0) exts.add(clean.slice(dotIdx));
    // Also support compound extensions like `.test.mjs`
    const firstDot = clean.indexOf(".");
    if (firstDot >= 0 && firstDot !== dotIdx) exts.add(clean.slice(firstDot));
  }
  // Standalone extension references like "`.sql`" or ".rules" or "Dockerfile"
  const standaloneExts = s.match(/(?:^|[\s(`"'])(\.(?:rules|sql|svg|mjs|js|ts|tsx|jsx|json|yaml|yml|md|py|go|rs|swift|kt|java|pdf|docx|xlsx|pptx|godot|pdb|glb|glsl|css|html|prisma))\b/gi) || [];
  for (const raw of standaloneExts) {
    exts.add(raw.replace(/^[\s(`"']+/, "").toLowerCase());
  }
  if (/\bdockerfile\b/i.test(s)) files.add("dockerfile");
  if (/\bskill\.md\b/i.test(s)) files.add("skill.md");
  return { files, exts };
}

function scanCwdFiles(cwd) {
  const files = new Set();
  const exts = new Set();
  if (!cwd || !fs.existsSync(cwd)) return { exists: false, files, exts };
  try {
    const entries = fs.readdirSync(cwd, { withFileTypes: true }).slice(0, 60);
    for (const e of entries) {
      const lower = e.name.toLowerCase();
      files.add(lower);
      if (e.isFile()) {
        const dotIdx = lower.lastIndexOf(".");
        if (dotIdx >= 0) exts.add(lower.slice(dotIdx));
        const firstDot = lower.indexOf(".");
        if (firstDot >= 0 && firstDot !== dotIdx) exts.add(lower.slice(firstDot));
      }
    }
    return { exists: true, files, exts };
  } catch {
    return { exists: false, files, exts };
  }
}

export function buildTaskState(prompt, { cwd = null, workspaceContext = null, taskSignals = null } = {}) {
  const rawPrompt = String(prompt || "");
  const normPrompt = normalizeText(rawPrompt);
  const enrichedPrompt = enrichNormalizedPromptForRules(rawPrompt);
  const structured = tokenizeStructured(rawPrompt, { expandArabic: true });
  const promptTokens = new Set();
  const surfaceTokens = new Set();
  for (const item of structured) {
    if (!item?.term) continue;
    promptTokens.add(item.term);
    if (item.kind === "surface" || item.kind === "translit" || item.kind === "stem") {
      surfaceTokens.add(item.term);
    }
  }

  const mentioned = extractMentionedFiles(rawPrompt);
  const targetFiles = new Set(mentioned.files);
  const targetExts = new Set(mentioned.exts);

  const recentErrors = [];
  const signalTags = new Set();
  let availableTools = null;

  if (Array.isArray(workspaceContext?.tags)) {
    for (const t of workspaceContext.tags) signalTags.add(String(t).toLowerCase());
  }
  if (workspaceContext?.projectType && workspaceContext.projectType !== "generic") {
    signalTags.add(String(workspaceContext.projectType).toLowerCase());
  }

  if (taskSignals && typeof taskSignals === "object") {
    if (Array.isArray(taskSignals.files)) {
      for (const f of taskSignals.files) {
        const clean = String(f || "").replace(/\\/g, "/").trim().toLowerCase();
        if (!clean) continue;
        const base = path.basename(clean);
        targetFiles.add(base);
        targetFiles.add(clean);
        const dotIdx = base.lastIndexOf(".");
        if (dotIdx >= 0) targetExts.add(base.slice(dotIdx));
        const firstDot = base.indexOf(".");
        if (firstDot >= 0 && firstDot !== dotIdx) targetExts.add(base.slice(firstDot));
      }
    }
    if (Array.isArray(taskSignals.recent_errors)) {
      for (const e of taskSignals.recent_errors) {
        if (e) recentErrors.push(String(e));
      }
    } else if (Array.isArray(taskSignals.recentErrors)) {
      for (const e of taskSignals.recentErrors) {
        if (e) recentErrors.push(String(e));
      }
    }
    if (Array.isArray(taskSignals.signals)) {
      for (const s of taskSignals.signals) {
        if (s) signalTags.add(String(s).toLowerCase());
      }
    }
    if (taskSignals.phase) {
      signalTags.add(String(taskSignals.phase).toLowerCase());
      signalTags.add(`phase:${String(taskSignals.phase).toLowerCase()}`);
    }
    if (Array.isArray(taskSignals.tools)) {
      availableTools = new Set(taskSignals.tools.map((t) => String(t).toLowerCase()));
    }
  }

  const wsFiles = cwd ? scanCwdFiles(cwd) : { exists: false, files: new Set(), exts: new Set() };
  const errorText = [rawPrompt, ...recentErrors].join("\n");

  return {
    rawPrompt,
    normPrompt,
    enrichedPrompt,
    promptTokens,
    surfaceTokens,
    targetFiles,
    targetExts,
    workspaceFiles: wsFiles.files,
    workspaceExts: wsFiles.exts,
    hasWorkspaceCwd: wsFiles.exists,
    cwd: cwd || null,
    recentErrors,
    errorText,
    signalTags,
    availableTools
  };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseMatchesText(rawKw, text) {
  const nkw = normalizeText(rawKw);
  if (!nkw || !text) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_-])${escapeRe(nkw)}(?=$|[^\\p{L}\\p{N}_-])`, "iu");
  return re.test(text);
}

function fileTypeMatches(spec, filesSet, extsSet) {
  const s = String(spec || "").trim().toLowerCase();
  if (!s) return false;
  if (s.startsWith("*.")) {
    const ext = s.slice(1);
    return extsSet.has(ext);
  }
  if (s.startsWith(".")) {
    return extsSet.has(s);
  }
  for (const f of filesSet) {
    if (f === s || f.endsWith("/" + s) || f.endsWith(s)) return true;
  }
  return false;
}

function keywordMatchesTaskState(rawKw, taskState) {
  const nkw = normalizeText(rawKw);
  if (!nkw) return false;
  if (phraseMatchesText(nkw, taskState.normPrompt) || phraseMatchesText(nkw, taskState.enrichedPrompt)) {
    return true;
  }
  if (!nkw.includes(" ") && (taskState.surfaceTokens.has(nkw) || taskState.promptTokens.has(nkw))) {
    return true;
  }
  // Support Arabic/Franco triggers when keyword itself expands into a token present in the prompt
  const kwToks = tokenizeStructured(nkw, { expandArabic: false });
  if (kwToks.length === 1 && kwToks[0]?.term && taskState.promptTokens.has(kwToks[0].term)) {
    return true;
  }
  return false;
}

/**
 * Evaluates a parsed contract against a `taskState` built by `buildTaskState`.
 * Anti-trigger hits hard-exclude the skill regardless of lexical score.
 */
export function evaluateContractFit(contract, taskState) {
  if (!contract || !taskState) {
    return {
      excluded: false,
      excludedBy: null,
      hasTriggerHit: false,
      fitScore: 0,
      matchedClauses: [],
      missingPreconditions: []
    };
  }

  // 1. Hard exclusion on anti-triggers (keywords, patterns, explicitly targeted file types)
  const anti = contract.anti_triggers || {};
  for (const kw of anti.keywords || []) {
    if (keywordMatchesTaskState(kw, taskState)) {
      return {
        excluded: true,
        excludedBy: `anti_triggers.keywords:${kw}`,
        hasTriggerHit: false,
        fitScore: -Infinity,
        matchedClauses: [],
        missingPreconditions: []
      };
    }
  }
  for (const pat of anti.patterns || []) {
    if (!isSafeRegexPattern(pat)) continue;
    try {
      const re = new RegExp(pat, "iu");
      if (re.test(taskState.rawPrompt) || re.test(taskState.errorText)) {
        return {
          excluded: true,
          excludedBy: `anti_triggers.patterns:${pat}`,
          hasTriggerHit: false,
          fitScore: -Infinity,
          matchedClauses: [],
          missingPreconditions: []
        };
      }
    } catch {
      // skip invalid pattern
    }
  }
  for (const ft of anti.file_types || []) {
    // Only exclude on explicitly targeted files in prompt or taskSignals (never passive repo files)
    if (fileTypeMatches(ft, taskState.targetFiles, taskState.targetExts)) {
      return {
        excluded: true,
        excludedBy: `anti_triggers.file_types:${ft}`,
        hasTriggerHit: false,
        fitScore: -Infinity,
        matchedClauses: [],
        missingPreconditions: []
      };
    }
  }

  // 2. Positive trigger evaluation
  const trig = contract.triggers || {};
  const matchedClauses = [];
  let errorPts = 0;
  let filePts = 0;
  let kwPts = 0;
  let sigPts = 0;
  let kwHitCount = 0;
  let hasTriggerHit = false;

  for (const pat of trig.error_patterns || []) {
    if (!isSafeRegexPattern(pat)) continue;
    try {
      if (new RegExp(pat, "iu").test(taskState.errorText)) {
        hasTriggerHit = true;
        errorPts = Math.min(22, errorPts + 14);
        matchedClauses.push(`triggers.error_patterns:${pat}`);
      }
    } catch {
      // skip invalid regex
    }
  }

  for (const ft of trig.file_types || []) {
    if (fileTypeMatches(ft, taskState.targetFiles, taskState.targetExts)) {
      hasTriggerHit = true;
      filePts = Math.min(18, filePts + 11);
      matchedClauses.push(`triggers.file_types:${ft}`);
    } else if (taskState.hasWorkspaceCwd && fileTypeMatches(ft, taskState.workspaceFiles, taskState.workspaceExts)) {
      hasTriggerHit = true;
      filePts = Math.min(18, filePts + 6);
      matchedClauses.push(`triggers.file_types:${ft}(cwd)`);
    }
  }

  for (const kw of trig.keywords || []) {
    if (keywordMatchesTaskState(kw, taskState)) {
      hasTriggerHit = true;
      kwHitCount++;
      kwPts = Math.min(20.5, kwHitCount === 1 ? 10 : kwPts + 3.5);
      matchedClauses.push(`triggers.keywords:${kw}`);
    }
  }

  for (const sig of trig.signals || []) {
    const sLow = String(sig || "").toLowerCase();
    if (taskState.signalTags.has(sLow) || phraseMatchesText(sLow, taskState.normPrompt)) {
      hasTriggerHit = true;
      sigPts = Math.min(12, sigPts + 6);
      matchedClauses.push(`triggers.signals:${sig}`);
    }
  }

  // 3. Preconditions check (`requires.files` and `requires.tools`)
  let reqPts = 0;
  const missingPreconditions = [];
  const req = contract.requires || {};
  if (taskState.hasWorkspaceCwd && taskState.cwd) {
    for (const rf of req.files || []) {
      const target = path.resolve(taskState.cwd, rf);
      const normRoot = path.resolve(taskState.cwd) + path.sep;
      const inRoot =
        process.platform === "win32"
          ? target.toLowerCase().startsWith(normRoot.toLowerCase()) || target.toLowerCase() === path.resolve(taskState.cwd).toLowerCase()
          : target.startsWith(normRoot) || target === path.resolve(taskState.cwd);
      const found =
        (inRoot && fs.existsSync(target)) ||
        fileTypeMatches(rf, taskState.workspaceFiles, taskState.workspaceExts);
      if (found) {
        reqPts += 4;
        matchedClauses.push(`requires.files:${rf}`);
      } else {
        reqPts -= 8;
        missingPreconditions.push(`requires.files:${rf}`);
      }
    }
  }
  if (taskState.availableTools) {
    for (const rt of req.tools || []) {
      if (taskState.availableTools.has(String(rt).toLowerCase())) {
        reqPts += 2;
        matchedClauses.push(`requires.tools:${rt}`);
      } else {
        reqPts -= 6;
        missingPreconditions.push(`requires.tools:${rt}`);
      }
    }
  }

  const fitScore = hasTriggerHit
    ? Number((errorPts + filePts + kwPts + sigPts + reqPts).toFixed(3))
    : reqPts < 0
      ? Number(reqPts.toFixed(3))
      : 0;

  return {
    excluded: false,
    excludedBy: null,
    hasTriggerHit,
    fitScore,
    matchedClauses,
    missingPreconditions
  };
}

/**
 * Produces one deterministic line explaining why `winner` was picked and why
 * `runnerUp` (or an anti-trigger-excluded skill) lost.
 */
export function explainContractPick(winner, runnerUp = null, excludedList = []) {
  if (!winner) return "No candidate matched task state.";
  const winClauses =
    Array.isArray(winner.matchedContractClauses) && winner.matchedContractClauses.length > 0
      ? `contract [${winner.matchedContractClauses.slice(0, 4).join(", ")}]`
      : `lexical [${(winner.matched || []).slice(0, 4).join(", ") || winner.source || "match"}]`;

  let winPart = `picked ${winner.id} (score=${winner.score}) via ${winClauses}`;
  if (Array.isArray(winner.missingPreconditions) && winner.missingPreconditions.length > 0) {
    winPart += ` [missing: ${winner.missingPreconditions.join(", ")}]`;
  }

  if (runnerUp) {
    let whyLost = `lower score (${runnerUp.score} vs ${winner.score})`;
    if (
      (winner.contractFitScore || 0) > 0 &&
      !((runnerUp.contractFitScore || 0) > 0)
    ) {
      whyLost = `no contract trigger match (lexical only, ${runnerUp.score} vs ${winner.score})`;
    } else if (
      Array.isArray(runnerUp.missingPreconditions) &&
      runnerUp.missingPreconditions.length > 0
    ) {
      whyLost = `missing preconditions [${runnerUp.missingPreconditions.join(", ")}] (${runnerUp.score} vs ${winner.score})`;
    }
    winPart += `; beat ${runnerUp.id} (${whyLost})`;
  } else if (Array.isArray(excludedList) && excludedList.length > 0) {
    const ex = excludedList[0];
    winPart += `; excluded ${ex.id} (${ex.excludedBy})`;
  }
  return winPart;
}

/**
 * Lints a library of skill directories for contract coverage, validity,
 * uncheckable verify items, and anti-trigger coverage.
 */
export function lintSkillContracts({
  dirs = [],
  homeDir = os.homedir(),
  cwd = process.cwd(),
  strict = false
} = {}) {
  const roots =
    Array.isArray(dirs) && dirs.length > 0
      ? dirs
      : [
          path.join(homeDir, ".gemini", "config", "skills"),
          path.join(homeDir, ".gemini", "config", "skill-vault"),
          path.join(homeDir, ".claude", "skills"),
          path.join(homeDir, ".cursor", "skills"),
          path.join(homeDir, ".agents", "skills")
        ];

  const visited = new Set();
  const entries = [];

  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    let realRoot = root;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (visited.has(realRoot)) continue;
    visited.add(realRoot);

    let children = [];
    try {
      children = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ch of children) {
      if (!ch.isDirectory() && !ch.isSymbolicLink()) continue;
      const candidate = path.join(root, ch.name, "SKILL.md");
      const safe = resolveSafeSkillPath(candidate, [root], { allowLowercase: true });
      if (!safe) continue;
      try {
        const raw = fs.readFileSync(safe, "utf8");
        const parsed = parseSkillContract(raw, { skillId: ch.name, filePath: safe });
        entries.push(parsed);
      } catch {
        entries.push({
          skillId: ch.name,
          filePath: safe,
          hasContract: false,
          valid: false,
          errors: [`Skill "${ch.name}": unreadable SKILL.md`],
          warnings: []
        });
      }
    }
  }

  const totalSkills = entries.length;
  const withContract = entries.filter((e) => e.hasContract).length;
  const missingContract = totalSkills - withContract;
  const invalidContracts = entries.filter((e) => e.hasContract && !e.valid);
  const uncheckableVerifyCount = entries.reduce(
    (sum, e) => sum + e.errors.filter((msg) => msg.includes("uncheckable-verify-item")).length,
    0
  );
  const withAntiTriggers = entries.filter((e) => {
    const at = e.contract?.anti_triggers;
    if (!at) return false;
    return (at.keywords?.length || 0) + (at.file_types?.length || 0) + (at.patterns?.length || 0) > 0;
  }).length;
  const contractCoveragePct = totalSkills > 0 ? Number(((withContract / totalSkills) * 100).toFixed(1)) : 0;
  const antiTriggerCoveragePct = withContract > 0 ? Number(((withAntiTriggers / withContract) * 100).toFixed(1)) : 0;

  const ok = invalidContracts.length === 0 && (!strict || missingContract === 0);

  return {
    ok,
    cwd,
    totalSkills,
    withContract,
    missingContract,
    invalidCount: invalidContracts.length,
    uncheckableVerifyCount,
    contractCoveragePct,
    antiTriggerCoveragePct,
    issues: entries
      .filter((e) => !e.valid || e.warnings.length > 0 || (strict && !e.hasContract))
      .map((e) => ({
        skillId: e.skillId,
        filePath: e.filePath,
        hasContract: e.hasContract,
        valid: e.valid,
        errors: e.errors,
        warnings: e.warnings
      }))
  };
}

// ============================================================================
// Phase 2 — Compliance Verification & Deterministic Conflict Arbitration
// ============================================================================

function resolveContainedFile(cwd, relPath) {
  if (!cwd || !relPath) return null;
  if (path.isAbsolute(relPath)) {
    const absRoot = path.resolve(cwd);
    const absTarget = path.resolve(relPath);
    const normRoot = (process.platform === "win32" ? absRoot.toLowerCase() : absRoot).replace(/[\\/]+$/, "");
    const normTarget = process.platform === "win32" ? absTarget.toLowerCase() : absTarget;
    return normTarget.startsWith(normRoot + path.sep) ? absTarget : null;
  }
  const absRoot = path.resolve(cwd);
  const absTarget = path.resolve(absRoot, relPath);
  const normRoot = (process.platform === "win32" ? absRoot.toLowerCase() : absRoot).replace(/[\\/]+$/, "");
  const normTarget = process.platform === "win32" ? absTarget.toLowerCase() : absTarget;
  if (normTarget === normRoot || normTarget.startsWith(normRoot + path.sep)) {
    return absTarget;
  }
  return null;
}

function findGlobExtMatch(cwd, extPattern, maxDepth = 3) {
  const ext = extPattern.startsWith("*.") ? extPattern.slice(1).toLowerCase() : extPattern.toLowerCase();
  const walk = (dir, depth) => {
    if (depth > maxDepth) return null;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase().endsWith(ext)) return full;
      if (e.isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(cwd, 0);
}

/**
 * Verifies a skill's contract checks deterministically against `cwd`, `auditPath`,
 * and agent-provided `attestations`. Never fakes engine checks as attested or
 * reports "pass" without concrete evidence.
 */
export function verifySkillContract(
  skillDocOrFile,
  {
    skillId = null,
    cwd = process.cwd(),
    auditPath = null,
    attestations = {},
    allowCommands = false,
    workspaceTrusted = false,
    sessionId = null
  } = {}
) {
  let resolvedId = skillId || "unknown";
  let parsed = null;
  let workspaceOrigin = false;

  if (typeof skillDocOrFile === "string") {
    resolvedId = skillId || path.basename(path.dirname(skillDocOrFile));
    if (!fs.existsSync(skillDocOrFile)) {
      return {
        skillId: resolvedId,
        hasContract: false,
        status: "fail",
        checks: [],
        summary: `Skill file not found: ${skillDocOrFile}`
      };
    }
    const raw = fs.readFileSync(skillDocOrFile, "utf8");
    parsed = parseSkillContract(raw, { skillId: resolvedId, filePath: skillDocOrFile });
  } else if (skillDocOrFile && typeof skillDocOrFile === "object") {
    resolvedId = skillId || skillDocOrFile.id || skillDocOrFile.skillId || "unknown";
    workspaceOrigin = Boolean(skillDocOrFile.workspaceOrigin);
    if (skillDocOrFile.contract) {
      parsed = {
        skillId: resolvedId,
        hasContract: true,
        valid: true,
        contract: skillDocOrFile.contract,
        contractHash: skillDocOrFile.contractHash || null,
        skillHash: skillDocOrFile.skillHash || null,
        errors: []
      };
    } else if (skillDocOrFile.filePath && fs.existsSync(skillDocOrFile.filePath)) {
      const raw = fs.readFileSync(skillDocOrFile.filePath, "utf8");
      parsed = parseSkillContract(raw, { skillId: resolvedId, filePath: skillDocOrFile.filePath });
    } else {
      parsed = {
        skillId: resolvedId,
        hasContract: false,
        valid: true,
        contract: null,
        contractHash: null,
        skillHash: skillDocOrFile.skillHash || null,
        errors: []
      };
    }
  } else {
    return {
      skillId: resolvedId,
      hasContract: false,
      status: "unverifiable",
      checks: [],
      summary: "No contract declared"
    };
  }

  if (!parsed.hasContract) {
    return {
      skillId: resolvedId,
      hasContract: false,
      status: "unverifiable",
      contractHash: null,
      skillHash: parsed.skillHash || null,
      checks: [],
      summary: "No contract declared"
    };
  }

  if (!parsed.valid || !parsed.contract) {
    return {
      skillId: resolvedId,
      hasContract: true,
      status: "fail",
      contractHash: parsed.contractHash || null,
      skillHash: parsed.skillHash || null,
      checks: [],
      summary: `Invalid contract: ${(parsed.errors || []).join("; ")}`
    };
  }

  const recentEvents = auditPath ? readAuditEvents(auditPath, { limit: 400, sessionId }) : [];
  const checks = [];

  for (const item of parsed.contract.verify || []) {
    const reqRef = `${resolvedId}:${item.id}`;
    if (item.kind === "engine") {
      if (item.type === "file_exists") {
        if (item.path.startsWith("*.")) {
          const hit = findGlobExtMatch(cwd, item.path, 3);
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: hit ? "pass" : "fail",
            evidence: hit ? `Found ${path.relative(cwd, hit).replace(/\\/g, "/")}` : `No file matching ${item.path} in ${cwd}`
          });
          continue;
        }
        const safeFile = resolveContainedFile(cwd, item.path);
        if (!safeFile) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Path escapes workspace root: ${item.path}`
          });
          continue;
        }
        let ok = false;
        let detail = `Missing file: ${item.path}`;
        try {
          if (fs.existsSync(safeFile) && fs.statSync(safeFile).isFile()) {
            const st = fs.statSync(safeFile);
            ok = st.size > 0;
            detail = ok ? `Exists (${st.size} bytes): ${item.path}` : `File is empty: ${item.path}`;
          }
        } catch (err) {
          detail = `Stat error: ${err.message}`;
        }
        checks.push({
          id: item.id,
          kind: "engine",
          type: item.type,
          required: item.required !== false,
          status: ok ? "pass" : "fail",
          evidence: detail
        });
      } else if (item.type === "file_matches" || item.type === "file_not_matches") {
        const safeFile = resolveContainedFile(cwd, item.path);
        if (!safeFile) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Path escapes workspace root: ${item.path}`
          });
          continue;
        }
        if (!fs.existsSync(safeFile)) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Missing file: ${item.path}`
          });
          continue;
        }
        const st = fs.statSync(safeFile);
        if (st.size > 1024 * 1024) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "unverifiable",
            evidence: `File exceeds 1 MB inspection limit: ${item.path}`
          });
          continue;
        }
        const content = fs.readFileSync(safeFile, "utf8");
        const re = new RegExp(item.pattern, "im");
        const matched = re.test(content);
        const ok = item.type === "file_matches" ? matched : !matched;
        checks.push({
          id: item.id,
          kind: "engine",
          type: item.type,
          required: item.required !== false,
          status: ok ? "pass" : "fail",
          evidence: ok
            ? `${item.type} satisfied on ${item.path}`
            : item.type === "file_matches"
              ? `Pattern /${item.pattern}/ not found in ${item.path}`
              : `Forbidden pattern /${item.pattern}/ matched in ${item.path}`
        });
      } else if (item.type === "json_valid") {
        const safeFile = resolveContainedFile(cwd, item.path);
        if (!safeFile || !fs.existsSync(safeFile)) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: !safeFile ? `Path escapes workspace root: ${item.path}` : `Missing JSON file: ${item.path}`
          });
          continue;
        }
        try {
          JSON.parse(fs.readFileSync(safeFile, "utf8"));
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "pass",
            evidence: `Valid JSON: ${item.path}`
          });
        } catch (err) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Invalid JSON in ${item.path}: ${err.message}`
          });
        }
      } else if (item.type === "command_exit_0" || item.type === "command_output_matches") {
        // Never allow agent attestation to fake an engine command check!
        const priorExec = [...recentEvents]
          .reverse()
          .find((ev) => ev.event === "evidence" && ev.type === "command_exec" && ev.ref === reqRef);

        if (allowCommands && (!workspaceOrigin || workspaceTrusted)) {
          const gate = evaluateDestructiveToolCall("Bash", item.command);
          if (gate.blocked) {
            checks.push({
              id: item.id,
              kind: "engine",
              type: item.type,
              required: item.required !== false,
              status: "unverifiable",
              evidence: `Command blocked by safety gate (${gate.ruleId}); requires explicit human approval.`
            });
            continue;
          }
          const exec = spawnSync(item.command, {
            shell: true,
            cwd,
            timeout: item.timeout_ms || 15_000,
            encoding: "utf8"
          });
          const combined = `${exec.stdout || ""}\n${exec.stderr || ""}`;
          const exitOk = exec.status === 0;
          let patOk = true;
          if (item.type === "command_output_matches") {
            patOk = new RegExp(item.pattern, "im").test(combined);
          }
          const ok = exitOk && patOk;
          const summary = redactSecretsAndPII(
            ok
              ? `exit=0${item.type === "command_output_matches" ? ` matched /${item.pattern}/` : ""}`
              : `exit=${exec.status ?? "err"}${!patOk ? ` output did not match /${item.pattern}/` : ""}`
          ).slice(0, 200);
          if (auditPath) {
            recordCompletionEvidence(auditPath, {
              type: "command_exec",
              ref: reqRef,
              ok,
              summary,
              sessionId
            });
          }
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: ok ? "pass" : "fail",
            evidence: summary
          });
        } else if (priorExec) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: priorExec.ok ? "pass" : "fail",
            evidence: priorExec.summary || `Recorded command_exec=${priorExec.ok}`
          });
        } else {
          const normTarget = String(item.command || "").trim().replace(/\s+/g, " ");
          const hookCmd = [...recentEvents]
            .reverse()
            .find(
              (ev) =>
                ev.event === "tool_command" &&
                String(ev.command || "").trim().replace(/\s+/g, " ") === normTarget
            );
          if (hookCmd) {
            const hExit = typeof hookCmd.exitCode === "number" && Number.isFinite(hookCmd.exitCode) ? hookCmd.exitCode : null;
            const hErr = Boolean(hookCmd.isError);
            if (hExit === 0 && !hErr) {
              const patOk =
                item.type === "command_output_matches"
                  ? new RegExp(item.pattern, "im").test(String(hookCmd.outputSnippet || ""))
                  : true;
              checks.push({
                id: item.id,
                kind: "engine",
                type: item.type,
                required: item.required !== false,
                status: patOk ? "pass" : "fail",
                evidence: patOk
                  ? `Observed in tool log (${hookCmd.source || "hook"}): ${normTarget} (exit=0)`
                  : `Observed in tool log (${hookCmd.source || "hook"}: ${normTarget}, exit=0) but output did not match /${item.pattern}/`
              });
            } else if ((hExit !== null && hExit !== 0) || hErr) {
              checks.push({
                id: item.id,
                kind: "engine",
                type: item.type,
                required: item.required !== false,
                status: "fail",
                evidence: `Observed failed command in tool log (${hookCmd.source || "hook"}): ${normTarget} (exit=${hExit ?? "err"})`
              });
            } else {
              checks.push({
                id: item.id,
                kind: "engine",
                type: item.type,
                required: item.required !== false,
                status: "unverifiable",
                evidence: `Command observed without exit code in hook log; missing data cannot pass.`
              });
            }
          } else {
            checks.push({
              id: item.id,
              kind: "engine",
              type: item.type,
              required: item.required !== false,
              status: "unverifiable",
              evidence: workspaceOrigin && !workspaceTrusted
                ? "Untrusted workspace skill command not executed; run 'search-first trust' first."
                : "Command check not executed; pass --run-commands on trusted skill."
            });
          }
        }
      }
    } else {
      // Attested checklist item: requires concrete non-empty evidence (>= 4 chars)
      const directVal = attestations?.[reqRef] ?? attestations?.[item.id] ?? "";
      const directText = typeof directVal === "string" ? directVal.trim() : "";
      const auditAtt = [...recentEvents]
        .reverse()
        .find(
          (ev) =>
            ev.event === "evidence" &&
            ev.type === "attestation" &&
            (ev.ref === reqRef || ev.ref === item.id) &&
            ev.ok === true &&
            String(ev.summary || "").trim().length >= 4
        );
      if (directText.length >= 4) {
        const safeText = redactSecretsAndPII(directText).slice(0, 220);
        if (auditPath) {
          recordCompletionEvidence(auditPath, {
            type: "attestation",
            ref: reqRef,
            ok: true,
            summary: safeText,
            sessionId
          });
        }
        checks.push({
          id: item.id,
          kind: "attested",
          type: item.type,
          required: item.required !== false,
          status: "pass",
          attestedEvidence: safeText,
          evidence: `Agent attested: ${safeText}`
        });
      } else if (auditAtt) {
        checks.push({
          id: item.id,
          kind: "attested",
          type: item.type,
          required: item.required !== false,
          status: "pass",
          attestedEvidence: auditAtt.summary,
          evidence: `Agent attested (recorded): ${auditAtt.summary}`
        });
      } else {
        checks.push({
          id: item.id,
          kind: "attested",
          type: item.type,
          required: item.required !== false,
          status: "unverifiable",
          prompt: item.prompt,
          evidence: `Missing agent attestation evidence for "${item.id}" (${item.prompt})`
        });
      }
    }
  }

  const requiredChecks = checks.filter((c) => c.required !== false);
  const failed = requiredChecks.filter((c) => c.status === "fail");
  const unverifiable = requiredChecks.filter((c) => c.status === "unverifiable");
  const status =
    failed.length > 0
      ? "fail"
      : unverifiable.length > 0 || checks.length === 0
        ? "unverifiable"
        : "pass";
  const passedCount = checks.filter((c) => c.status === "pass").length;
  const summary = `${status}: ${passedCount}/${checks.length} checks passed, ${failed.length} failed, ${unverifiable.length} unverifiable`;

  if (auditPath) {
    appendAuditEvent(auditPath, {
      event: "contract_verified",
      skillId: resolvedId,
      contractHash: parsed.contractHash || null,
      status,
      passedCount,
      failedCount: failed.length,
      unverifiableCount: unverifiable.length,
      sessionId
    });
  }

  return {
    skillId: resolvedId,
    hasContract: true,
    contractVersion: parsed.contract.version,
    contractHash: parsed.contractHash || null,
    skillHash: parsed.skillHash || null,
    status,
    checks,
    pendingVerifyItems: checks.filter((c) => c.status !== "pass").map((c) => ({
      skillId: resolvedId,
      id: c.id,
      kind: c.kind,
      type: c.type,
      status: c.status,
      prompt: c.prompt || null
    })),
    summary
  };
}

const GUARDRAIL_USER_CONFLICT_PATTERNS = [
  { ruleId: "rule:confirm-before-publish", re: /\b(?:publish|push\s+--force)\s+automatically\s+without\s+(?:asking|confirmation)\b/i },
  { ruleId: "rule:protect-secrets-and-tokens", re: /\b(?:hardcode|commit)\s+(?:the\s+)?(?:api\s+key|secret|token|password)\b/i },
  { ruleId: "rule:confirm-destructive-git-or-db", re: /\b(?:run|execute)\s+git\s+reset\s+--hard\s+without\s+(?:asking|confirmation)\b/i }
];

/**
 * Deterministic conflict arbitration across loaded skills and user standing rules.
 * Precedence order:
 *   user standing rules (1000) > specific contract (contract.precedence, default 50) > general skill (10)
 * Never picks arbitrarily on equal-precedence unresolved conflicts — emits a single humanQuestion.
 */
export function arbitrateConflicts(loadedSkills = [], { rulesConfig = null, teamPolicy = null, userRulesText = "" } = {}) {
  const resolved = [];
  const unresolved = [];
  const normalized = loadedSkills.filter(Boolean).map((s) => {
    const id = s.id || s.skillId || "unknown";
    const contract = s.contract || null;
    const hasContract = Boolean(contract);
    const bodyText = String(s.rawContent || s.body || "");
    const precedence = hasContract ? (Number(contract.precedence) || 50) : 10;
    return { id, contract, hasContract, precedence, bodyText };
  });

  const activeUserRules = new Set(["user-rules", "standing-rules"]);
  for (const g of rulesConfig?.guardrails || []) {
    if (g?.id) activeUserRules.add(`rule:${g.id}`);
  }
  for (const g of teamPolicy?.guardrails || []) {
    if (g?.id) activeUserRules.add(`rule:${g.id}`);
  }
  void userRulesText;

  // 1. Skill vs User Standing Rules
  for (const sk of normalized) {
    if (sk.contract?.conflicts) {
      for (const c of sk.contract.conflicts) {
        if (String(c.with).startsWith("rule:") || activeUserRules.has(c.with)) {
          resolved.push({
            between: [sk.id, c.with],
            winner: "user-rules",
            loser: sk.id,
            reason: c.reason,
            rule: "user-rules > specific-contract > general-skill"
          });
        }
      }
    }
    for (const pat of GUARDRAIL_USER_CONFLICT_PATTERNS) {
      if (sk.bodyText && pat.re.test(sk.bodyText)) {
        resolved.push({
          between: [sk.id, pat.ruleId],
          winner: "user-rules",
          loser: sk.id,
          reason: `Skill body contradicts standing rule ${pat.ruleId}`,
          rule: "user-rules > specific-contract > general-skill"
        });
      }
    }
  }

  // 2. Skill vs Skill (deduplicated pair map)
  const byId = new Map(normalized.map((s) => [s.id, s]));
  const seenPairs = new Set();

  for (const a of normalized) {
    for (const c of a.contract?.conflicts || []) {
      const targetId = c.with;
      if (String(targetId).startsWith("rule:") || !byId.has(targetId) || targetId === a.id) continue;
      const b = byId.get(targetId);
      const pairKey = [a.id, b.id].sort().join("::");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const bDecl = b.contract?.conflicts?.find((x) => x.with === a.id) || null;
      const aPref = c.precedence || "unresolved";
      const bPref = bDecl?.precedence || null;
      const reason = c.reason || bDecl?.reason || `Conflict declared between ${a.id} and ${b.id}`;

      if (a.hasContract && !b.hasContract) {
        resolved.push({
          between: [a.id, b.id],
          winner: a.id,
          loser: b.id,
          reason,
          rule: "specific-contract > general-skill"
        });
      } else if (aPref === "prefer-other" && bPref !== "prefer-other") {
        resolved.push({
          between: [a.id, b.id],
          winner: b.id,
          loser: a.id,
          reason,
          rule: "declared prefer-other"
        });
      } else if (bPref === "prefer-other" && aPref !== "prefer-other") {
        resolved.push({
          between: [a.id, b.id],
          winner: a.id,
          loser: b.id,
          reason,
          rule: "declared prefer-other"
        });
      } else if (aPref === "unresolved" && (!bDecl || bPref === "unresolved")) {
        unresolved.push({
          between: [a.id, b.id],
          reason,
          humanQuestion: `Unresolved skill conflict between ${a.id} and ${b.id} (${reason}). Which should take precedence? (1) ${a.id} (2) ${b.id}`
        });
      } else if (a.precedence > b.precedence && aPref !== "unresolved" && bPref !== "unresolved") {
        resolved.push({
          between: [a.id, b.id],
          winner: a.id,
          loser: b.id,
          reason,
          rule: `contract-precedence (${a.precedence} > ${b.precedence})`
        });
      } else if (b.precedence > a.precedence && aPref !== "unresolved" && bPref !== "unresolved") {
        resolved.push({
          between: [a.id, b.id],
          winner: b.id,
          loser: a.id,
          reason,
          rule: `contract-precedence (${b.precedence} > ${a.precedence})`
        });
      } else {
        unresolved.push({
          between: [a.id, b.id],
          reason,
          humanQuestion: `Unresolved skill conflict between ${a.id} and ${b.id} (${reason}). Which should take precedence? (1) ${a.id} (2) ${b.id}`
        });
      }
    }
  }

  return {
    resolved,
    unresolved,
    humanQuestion: unresolved.length > 0 ? unresolved[0].humanQuestion : null
  };
}
