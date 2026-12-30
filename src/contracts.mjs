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
import { sandbox } from "./sandbox.mjs";
import { spawnSync } from "child_process";
import {
  isValidSkillSlug,
  isSafeRegexPattern,
  sha256Text,
  writeAtomicSecure,
  resolveSafeSkillPath,
  evaluateDestructiveToolCall,
  appendAuditEvent,
  readVerificationEvents,
  observedSkillIds,
  recordCompletionEvidence,
  evaluateRedGreenProof,
  redactSecretsAndPII,
  containsRawSecret
} from "./security.mjs";
import {
  normalizeText,
  stemEnglishToken,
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
  "skill_read",
  "file_exists",
  "file_matches",
  "file_not_matches",
  "json_valid",
  "command_exit_0",
  "command_output_matches",
  "red_then_green"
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
          if ((type === "command_exit_0" || type === "red_then_green") && !String(item.command || "").trim()) {
            errors.push(`Skill "${skillId}": uncheckable-verify-item "${id}" — "${type}" requires "command".`);
            return;
          }
          if (type === "red_then_green" && item.pattern !== undefined && String(item.pattern).trim()) {
            if (!isSafeRegexPattern(String(item.pattern))) {
              errors.push(`Skill "${skillId}": unsafe or invalid regex in verify "${id}" pattern: "${item.pattern}".`);
              return;
            }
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
  const keywordSlots = [];
  for (const item of structured) {
    if (!item?.term) continue;
    promptTokens.add(item.term);
    if (item.kind === "surface" || item.kind === "translit" || item.kind === "stem") {
      surfaceTokens.add(item.term);
      (keywordSlots[item.srcIdx] ??= new Set()).add(item.term);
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
    keywordSlots,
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
  if (phraseMatchesText(nkw, taskState.normPrompt)) return true;
  // Related concepts and typo guesses can help lexical ranking, but cannot
  // prove a contract clause. For example, داتابيز expands to both SQL and Firestore.
  if (!nkw.includes(" ")) return taskState.surfaceTokens.has(nkw);
  if (!/^[\p{L}\p{N}_ -]+$/u.test(nkw)) return false;
  // Match phrases at adjacent source positions. Appended translations in
  // enrichedPrompt have lost their order and can create spurious phrases.
  const words = nkw.split(/ +/).map(stemEnglishToken);
  const slots = taskState.keywordSlots || [];
  return slots.some((slot, start) =>
    slot.has(words[0]) && words.every((word, offset) => slots[start + offset]?.has(word))
  );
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
const CONTRACT_VAR_RE = /\{\{([A-Za-z_][A-Za-z0-9_-]{0,31})\}\}/g;
const SAFE_VAR_VALUE_RE = /^[A-Za-z0-9._/@:+-]+$/;
const EXPLICIT_CHECK_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function resolveContractTemplate(rawValue, vars = {}, { isPath = false } = {}) {
  const s = String(rawValue ?? "");
  const matches = [...s.matchAll(CONTRACT_VAR_RE)];
  if (matches.length === 0) return { ok: true, value: s, usedVars: {}, varNames: [] };

  const varNames = [...new Set(matches.map((m) => m[1]))];
  const missing = [];
  const usedVars = {};
  for (const name of varNames) {
    const val = vars && typeof vars === "object" && Object.prototype.hasOwnProperty.call(vars, name)
      ? String(vars[name] ?? "").trim()
      : "";
    if (!val) {
      missing.push(name);
      continue;
    }
    if (val.length > 260 || containsRawSecret(val) || !SAFE_VAR_VALUE_RE.test(val)) {
      return {
        ok: false,
        status: "fail",
        reason: `Rejected unsafe value for template variable "{{${name}}}".`
      };
    }
    if (val.split(/[\\/]/).includes("..")) {
      return {
        ok: false,
        status: "fail",
        reason: `Rejected path traversal in template variable "{{${name}}}".`
      };
    }
    if (isPath && (path.isAbsolute(val) || val.startsWith("/") || /^[A-Za-z]:/.test(val))) {
      return {
        ok: false,
        status: "fail",
        reason: `Template variable "{{${name}}}" must be a relative path.`
      };
    }
    usedVars[name] = val;
  }
  if (missing.length > 0) {
    return {
      ok: false,
      status: "unverifiable",
      reason: `Missing template variable(s): ${missing.map((n) => `{{${n}}}`).join(", ")}; pass --var key=value (or --target <path>).`
    };
  }
  const value = s.replace(CONTRACT_VAR_RE, (_, k) => usedVars[k]);
  return { ok: true, value, usedVars, varNames };
}

export function verifySkillContract(
  skillDocOrFile,
  {
    skillId = null,
    cwd = process.cwd(),
    auditPath = null,
    attestations = {},
    allowCommands = false,
    sandboxInputs = null,
    workspaceTrusted = false,
    sinceMs = 3_600_000,
    sessionId = null,
    vars = {}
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
    workspaceOrigin = Boolean(resolveSafeSkillPath(skillDocOrFile, [path.join(cwd, ".agents", "skills")]));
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

  const recentEvents = readVerificationEvents(auditPath, { sessionId, sinceMs, cwd });
  const checks = [];

  for (const item of parsed.contract.verify || []) {
    const reqRef = `${resolvedId}:${item.id}`;
    if (item.kind === "engine") {
      if (item.type === "skill_read") {
        const observed = observedSkillIds(recentEvents).includes(resolvedId);
        checks.push({
          id: item.id,
          kind: "engine",
          type: item.type,
          required: item.required !== false,
          status: observed ? "pass" : "unverifiable",
          evidence: observed ? `Observed skill read for ${resolvedId}` : `No observed skill read for ${resolvedId}`
        });
      } else if (item.type === "file_exists") {
        const tpl = resolveContractTemplate(item.path, vars, { isPath: true });
        if (!tpl.ok) {
          checks.push({ id: item.id, kind: "engine", type: item.type, required: item.required !== false, status: tpl.status, evidence: tpl.reason });
          continue;
        }
        const resolvedPath = tpl.value;
        if (resolvedPath.startsWith("*.")) {
          const hit = findGlobExtMatch(cwd, resolvedPath, 3);
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: hit ? "pass" : "fail",
            evidence: hit ? `Found ${path.relative(cwd, hit).replace(/\\/g, "/")}` : `No file matching ${resolvedPath} in ${cwd}`
          });
          continue;
        }
        const safeFile = resolveContainedFile(cwd, resolvedPath);
        if (!safeFile) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Path escapes workspace root: ${resolvedPath}`
          });
          continue;
        }
        let ok = false;
        let detail = `Missing file: ${resolvedPath}`;
        try {
          if (fs.existsSync(safeFile) && fs.statSync(safeFile).isFile()) {
            const st = fs.statSync(safeFile);
            ok = st.size > 0;
            detail = ok ? `Exists (${st.size} bytes): ${resolvedPath}` : `File is empty: ${resolvedPath}`;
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
        const tpl = resolveContractTemplate(item.path, vars, { isPath: true });
        if (!tpl.ok) {
          checks.push({ id: item.id, kind: "engine", type: item.type, required: item.required !== false, status: tpl.status, evidence: tpl.reason });
          continue;
        }
        const resolvedPath = tpl.value;
        const safeFile = resolveContainedFile(cwd, resolvedPath);
        if (!safeFile) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Path escapes workspace root: ${resolvedPath}`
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
            evidence: `Missing file: ${resolvedPath}`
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
            evidence: `File exceeds 1 MB inspection limit: ${resolvedPath}`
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
            ? `${item.type} satisfied on ${resolvedPath}`
            : item.type === "file_matches"
              ? `Pattern /${item.pattern}/ not found in ${resolvedPath}`
              : `Forbidden pattern /${item.pattern}/ matched in ${resolvedPath}`
        });
      } else if (item.type === "json_valid") {
        const tpl = resolveContractTemplate(item.path, vars, { isPath: true });
        if (!tpl.ok) {
          checks.push({ id: item.id, kind: "engine", type: item.type, required: item.required !== false, status: tpl.status, evidence: tpl.reason });
          continue;
        }
        const resolvedPath = tpl.value;
        const safeFile = resolveContainedFile(cwd, resolvedPath);
        if (!safeFile || !fs.existsSync(safeFile)) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: !safeFile ? `Path escapes workspace root: ${resolvedPath}` : `Missing JSON file: ${resolvedPath}`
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
            evidence: `Valid JSON: ${resolvedPath}`
          });
        } catch (err) {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: "fail",
            evidence: `Invalid JSON in ${resolvedPath}: ${err.message}`
          });
        }
      } else if (item.type === "red_then_green") {
        const tpl = resolveContractTemplate(item.command, vars, { isPath: false });
        if (!tpl.ok) {
          checks.push({ id: item.id, kind: "engine", type: "red_then_green", required: item.required !== false, status: tpl.status, evidence: tpl.reason });
          continue;
        }
        const rg = evaluateRedGreenProof(recentEvents, tpl.value, { outputPattern: item.pattern || null });
        checks.push({
          id: item.id,
          kind: "engine",
          type: "red_then_green",
          required: item.required !== false,
          status: rg.status === "unverified" ? "unverifiable" : rg.status,
          evidence: rg.reason
        });
      } else if (item.type === "command_exit_0" || item.type === "command_output_matches") {
        const tpl = resolveContractTemplate(item.command, vars, { isPath: false });
        if (!tpl.ok) {
          checks.push({ id: item.id, kind: "engine", type: item.type, required: item.required !== false, status: tpl.status, evidence: tpl.reason });
          continue;
        }
        const resolvedCmd = tpl.value;
        const effectiveRef = tpl.varNames.length > 0
          ? `${reqRef}@vars:${sha256Text(stableCanonicalJson(tpl.usedVars)).slice(0, 12)}`
          : reqRef;
        // Never allow agent attestation to fake an engine command check!
        const normTarget = String(resolvedCmd || "").trim().replace(/\s+/g, " ");
        const latest = [...recentEvents].reverse().find((ev) =>
          (ev.event === "evidence" && ev.type === "command_exec" && ev.ref === effectiveRef &&
            ev.source === "contract-engine" && ev.contractHash === parsed.contractHash) ||
          (ev.event === "tool_command" && String(ev.command || "").trim().replace(/\s+/g, " ") === normTarget)
        );

        if (allowCommands && (sandboxInputs || !workspaceOrigin || workspaceTrusted)) {
          const gate = evaluateDestructiveToolCall("Bash", resolvedCmd);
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
          const exec = sandboxInputs ? sandbox(["/bin/sh", "-c", resolvedCmd], {
            inputs: sandboxInputs, cwd, timeout: item.timeout_ms || 15000
          }) : spawnSync(resolvedCmd, {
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
          if (auditPath && !sandboxInputs) {
            recordCompletionEvidence(auditPath, {
              type: "command_exec",
              source: "contract-engine",
              contractHash: parsed.contractHash,
              cwd,
              ref: effectiveRef,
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
            evidence: sandboxInputs ? "Sandbox inputs only. " + summary : summary
          });
        } else if (latest?.stale) {
          checks.push({ id: item.id, kind: "engine", type: item.type, required: item.required !== false,
            status: "unverifiable", evidence: "Workspace changed or snapshot unavailable. Rerun the check." });
        } else if (latest?.event === "evidence") {
          checks.push({
            id: item.id,
            kind: "engine",
            type: item.type,
            required: item.required !== false,
            status: latest.ok ? "pass" : "fail",
            evidence: latest.summary || `Recorded command_exec=${latest.ok}`
          });
        } else {
          const hookCmd = latest;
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
              skipped: true,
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
            (!ev.contractHash || ev.contractHash === parsed.contractHash) &&
            (ev.ref === reqRef || ev.ref === item.id) &&
            ev.ok === true &&
            String(ev.summary || "").trim().length >= 4
        );
      if (directText.length >= 4) {
        const safeText = redactSecretsAndPII(directText).slice(0, 220);
        if (auditPath && !sandboxInputs) {
          recordCompletionEvidence(auditPath, {
            type: "attestation",
            cwd,
            contractHash: parsed.contractHash,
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
  const skippedCommandCount = checks.filter((c) => c.skipped === true).length;
  const status =
    failed.length > 0
      ? "fail"
      : unverifiable.length > 0 || checks.length === 0 || (requiredChecks.length === 0 && checks.every((c) => c.status !== "pass"))
        ? "unverifiable"
        : "pass";
  const passedCount = checks.filter((c) => c.status === "pass").length;
  const summary = `${status}: ${passedCount}/${checks.length} checks passed, ${failed.length} failed, ${unverifiable.length} unverifiable`;

  if (auditPath && !sandboxInputs) {
    appendAuditEvent(auditPath, {
      event: "contract_verified",
      skillId: resolvedId,
      contractHash: parsed.contractHash || null,
      status,
      passedCount,
      failedCount: failed.length,
      unverifiableCount: unverifiable.length,
      skippedCommandCount,
      sessionId
    });
  }

  return {
    skillId: resolvedId,
    hasContract: true,
    ...(sandboxInputs ? { commandScope: "sandbox-only" } : {}),
    contractVersion: parsed.contract.version,
    contractHash: parsed.contractHash || null,
    skillHash: parsed.skillHash || null,
    status,
    skippedCommandCount,
    checks,
    pendingVerifyItems: checks.filter((c) => c.status !== "pass").map((c) => ({
      skillId: resolvedId,
      id: c.id,
      kind: c.kind,
      type: c.type,
      required: c.required !== false,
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

// ============================================================================
// Phase 3 — Deterministic Preview-Only Contract Draft Generator
// ============================================================================

const DRAFT_NEG_HEADING_RE =
  /^(?:when\s+not\s+to\s+use|not\s+for|do\s+not\s+use|don'?t\s+use|anti[- ]triggers?|out\s+of\s+scope|non[- ]goals?|exclusions?)/i;
const DRAFT_POS_HEADING_RE = /^(?:when\s+to\s+use|triggers?|use\s+cases?|applies\s+when)/i;
const DRAFT_REQ_HEADING_RE = /^(?:prerequisites?|requirements?|dependencies|inputs?)/i;
const DRAFT_PROD_HEADING_RE = /^(?:outputs?|produces?|deliverables?|artifacts?)/i;
const DRAFT_VERIFY_HEADING_RE = /^(?:verification|verify|testing|tests?|checklist|acceptance\s+criteria)/i;

const DRAFT_KNOWN_EXTS = new Set([
  ".sql", ".rules", ".svg", ".json", ".yaml", ".yml", ".prisma", ".ts", ".tsx",
  ".js", ".mjs", ".cjs", ".py", ".go", ".rs", ".swift", ".kt", ".dart", ".md",
  ".pdf", ".docx", ".xlsx", ".pptx", ".css", ".html", ".sh", ".toml", ".graphql",
  ".gql", ".csv", ".xml", ".godot", ".pdb", ".glb", ".glsl"
]);

const DRAFT_IGNORED_FILES = new Set([
  "skill.md", "readme.md", "changelog.md", "license.md", "contributing.md",
  "agents.md", "claude.md", "gemini.md", "package.json", "package-lock.json",
  "tsconfig.json", "pnpm-lock.yaml", "yarn.lock"
]);

const DRAFT_KNOWN_ERRORS = [
  "TypeError:", "ReferenceError:", "SyntaxError:", "RangeError:", "AssertionError",
  "PERMISSION_DENIED", "ENOENT", "ECONNREFUSED", "SQLITE_ERROR",
  "401 Unauthorized", "403 Forbidden", "500 Internal"
];

const DRAFT_KNOWN_TOOLS = [
  "git", "node", "npm", "pnpm", "yarn", "bun", "python", "python3", "pytest",
  "psql", "docker", "kubectl", "terraform", "firebase", "flutter", "dart",
  "cargo", "go", "gh", "curl", "jq", "ffmpeg", "ffprobe", "aws", "gcloud", "tsc", "eslint"
];

const DRAFT_DOMAIN_SIGNAL_MAP = [
  ["postgres", "postgres"], ["postgresql", "postgres"], ["sql", "sql"],
  ["firestore", "firestore"], ["firebase", "firebase"], ["svg", "design"],
  ["logo", "logo"], ["test", "testing"], ["tdd", "testing"], ["vitest", "testing"],
  ["jest", "testing"], ["pytest", "testing"], ["security", "security"],
  ["hmac", "security"], ["docker", "devops"], ["kubernetes", "devops"],
  ["react", "frontend"], ["nextjs", "frontend"], ["migration", "migration"],
  ["prisma", "prisma"], ["openapi", "api"], ["swagger", "api"],
  ["graphql", "graphql"], ["csv", "csv"], ["yaml", "yaml"]
];

const DRAFT_SAFE_VERIFY_CMD_RE =
  /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|check|build)(?::[a-z0-9_-]+)?|node\s+(?:--[a-z-]+(?:=\S+)?\s+)*(?:--test|--check)\b|npx\s+(?:vitest|jest|tsc|eslint)\b|pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|go\s+test\b|cargo\s+(?:test|check)\b|flutter\s+(?:test|analyze)\b|dart\s+(?:test|analyze)\b|tsc\s+--noEmit\b)/i;

function extractDraftFrontmatter(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fmMatch) return { name: "", description: "", tags: [], body: text };
  const block = fmMatch[1];
  const body = text.slice(fmMatch[0].length);
  const nameMatch = block.match(/^name:\s*["']?([^"'\r\n]+)["']?/m);
  const name = nameMatch ? nameMatch[1].trim() : "";

  let description = "";
  const descMatch = block.match(/^description:\s*(.*)$/m);
  if (descMatch) {
    const val = descMatch[1].trim();
    if (val === ">" || val === ">-" || val === "|" || val === "|-" || val === "") {
      const rest = block.slice(descMatch.index + descMatch[0].length).split(/\r?\n/);
      const collected = [];
      for (const line of rest) {
        if (!line.trim()) continue;
        if (/^\s+/.test(line)) collected.push(line.trim());
        else break;
      }
      description = collected.join(" ");
    } else {
      description = val.replace(/^["']|["']$/g, "").trim();
    }
  }

  const tags = [];
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const tm = lines[i].match(/^(?:tags|categories|category):\s*(.*)$/i);
    if (!tm) continue;
    const inline = tm[1].trim();
    if (inline) {
      const unwrapped = inline.startsWith("[") && inline.endsWith("]") ? inline.slice(1, -1) : inline;
      for (const part of unwrapped.split(",")) {
        const clean = part.trim().replace(/^["']|["']$/g, "").trim();
        if (clean && !tags.includes(clean)) tags.push(clean);
      }
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const item = lines[j].match(/^\s+-\s+(.+)$/);
        if (item) {
          const clean = item[1].trim().replace(/^["']|["']$/g, "").trim();
          if (clean && !tags.includes(clean)) tags.push(clean);
        } else if (lines[j].trim()) {
          break;
        }
      }
    }
  }
  return { name, description, tags, body };
}

function stripExistingContractFences(body) {
  return String(body || "").replace(
    /^```[ \t]*(?:(?:yaml|yml|json)[ \t]+contract|contract)[ \t]*\r?\n[\s\S]*?\r?\n```[ \t]*$/gim,
    ""
  );
}

function parseDraftSections(body) {
  const sections = [{ heading: "", lower: "", lines: [] }];
  let current = sections[0];
  let inFence = false;
  for (const line of String(body || "").split(/\r?\n/)) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      current.lines.push(line);
      continue;
    }
    if (!inFence) {
      const hm = line.match(/^#{2,3}\s+(.+)$/);
      if (hm) {
        const heading = hm[1].trim();
        current = { heading, lower: heading.toLowerCase(), lines: [] };
        sections.push(current);
        continue;
      }
    }
    current.lines.push(line);
  }
  return sections;
}

function pushUniqueCapped(arr, val, maxLen) {
  const clean = redactSecretsAndPII(String(val || "")).trim();
  if (!clean || arr.length >= maxLen) return;
  const lower = clean.toLowerCase();
  if (!arr.some((x) => x.toLowerCase() === lower)) arr.push(clean);
}

function extractDraftFileNames(text, { includeIgnored = false } = {}) {
  const found = [];
  const src = String(text || "");
  const backtickMatches = src.matchAll(/`([A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8})`/g);
  for (const m of backtickMatches) {
    const fn = m[1];
    const lower = fn.toLowerCase();
    const ext = lower.slice(lower.lastIndexOf("."));
    if (!DRAFT_KNOWN_EXTS.has(ext)) continue;
    if (!includeIgnored && DRAFT_IGNORED_FILES.has(lower)) continue;
    if (fn.includes("..") || fn.includes("/") || fn.includes("\\")) continue;
    if (!found.includes(fn)) found.push(fn);
  }
  if (/\bDockerfile\b/.test(src) && !found.includes("Dockerfile")) found.push("Dockerfile");
  return found;
}

function extractDraftExtensions(text) {
  const exts = [];
  for (const m of String(text || "").matchAll(/(?:^|[\s(`"'/,])(\.[a-z][a-z0-9]{1,7})\b/gi)) {
    const ext = m[1].toLowerCase();
    if (DRAFT_KNOWN_EXTS.has(ext) && !exts.includes(ext)) exts.push(ext);
  }
  return exts;
}

function normalizeArabicAttachedLam(phrase) {
  return String(phrase || "")
    .replace(/^لل(?=[\u0600-\u06FF]{2,})/u, "ال")
    .replace(/^ل(?=[\u0600-\u06FF]{3,})/u, "");
}

const ARABIC_NEG_LINE_RE =
  /^\s*[-*•]?\s*(?:\*\*(?:when\s+not\s+to\s+use|not\s+for|do\s+not\s+use|متى\s+لا\s+تستخدم|ممنوع)\*\*[:\s-]*|(?:do\s+not|don'?t)\s+use\b|not\s+for\b|avoid\b|(?:لا\s+تستخدم(?:ها|ه)?|ممنوع|تجنب|غير\s+مخصص(?:ة)?)(?=$|\s|[:،,.!?؟-]))/iu;

function extractNegativePhrases(text) {
  const out = [];
  const lines = String(text || "").split(/\r?\n/);
  for (const rawLine of lines) {
    if (containsRawSecret(rawLine)) continue;
    const cleaned = rawLine
      .replace(/^\s*[-*•]\s+/, "")
      .replace(/^\s*\*\*(?:when\s+not\s+to\s+use|not\s+for|do\s+not\s+use|متى\s+لا\s+تستخدم|ممنوع)\*\*[:\s-]*/iu, "")
      .replace(/^\s*(?:do\s+not|don'?t)\s+use(?:\s+(?:this\s+skill\s+)?(?:for|when|with|on))?[:\s-]*/i, "")
      .replace(/^\s*(?:not\s+for|avoid(?:\s+using)?(?:\s+for)?)[:\s-]*/i, "")
      .replace(
        /^\s*(?:لا\s+تستخدم(?:ها|ه)?|ممنوع(?:\s+استخدام(?:ها|ه)?)?|تجنب(?:\s+استخدام(?:ها|ه)?)?|غير\s+مخصص(?:ة)?)(?:\s+(?:في|عند|مع|على|لـ)|\s+(?=ل[\u0600-\u06FF]{2,}))?[:\s-]*/iu,
        ""
      )
      .replace(/[.!?؟]+$/, "")
      .trim();
    if (!cleaned || cleaned.length < 3 || cleaned.startsWith("```")) continue;
    const parts = cleaned.split(/\s*(?:,|;|\bor\b|،|أو)\s*/iu);
    for (const part of parts) {
      const phrase = normalizeArabicAttachedLam(
        part.replace(/^["'`]+|["'`]+$/g, "").replace(/^(?:the|a|an)\s+/i, "").trim()
      );
      if (phrase.length >= 3 && phrase.length <= 48) {
        pushUniqueCapped(out, phrase, 6);
      }
    }
  }
  return out;
}

function extractInlineNegativeClauses(text) {
  const out = [];
  const patterns = [
    /(?:do\s+not\s+use|don'?t\s+use|when\s+not\s+to\s+use|not\s+for)\s+(?:this\s+skill\s+)?(?:for|when|with|on|:)\s*([^\n.]+)/gi,
    /(?:لا\s+تستخدم(?:ها|ه)?|ممنوع(?:\s+استخدام(?:ها|ه)?)?|تجنب(?:\s+استخدام(?:ها|ه)?)?|غير\s+مخصص(?:ة)?)\s+(?:(?:في|عند|مع|على|لـ|:)\s*([^\n.؟]+)|(ل[\u0600-\u06FF][^\n.؟]*))/giu
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(String(text || ""))) !== null) {
      if (containsRawSecret(m[0])) continue;
      for (const p of extractNegativePhrases(m[1] || m[2] || "")) {
        pushUniqueCapped(out, p, 6);
      }
    }
  }
  return out;
}

function slugifyCheckId(prefix, label, seenIds) {
  const base = `${prefix}-${String(label || "check").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "item"}`;
  let id = base;
  let n = 2;
  while (seenIds.has(id)) {
    id = `${base}-${n++}`;
  }
  seenIds.add(id);
  return id;
}

/**
 * Serializes a normalized contract object into a canonical fenced ```yaml contract block
 * using JSON.stringify quoting so special chars, regexes, and Arabic text round-trip losslessly.
 */
export function serializeContractYamlBlock(contract) {
  const c = contract || {};
  const fmtArr = (arr) => `[${(Array.isArray(arr) ? arr : []).map((x) => JSON.stringify(String(x))).join(", ")}]`;
  const lines = [
    "```yaml contract",
    `version: ${JSON.stringify(String(c.version || "1.0"))}`,
    `precedence: ${Number.isFinite(Number(c.precedence)) ? Number(c.precedence) : 50}`,
    "triggers:",
    `  keywords: ${fmtArr(c.triggers?.keywords)}`,
    `  file_types: ${fmtArr(c.triggers?.file_types)}`,
    `  error_patterns: ${fmtArr(c.triggers?.error_patterns)}`,
    `  signals: ${fmtArr(c.triggers?.signals)}`,
    "anti_triggers:",
    `  keywords: ${fmtArr(c.anti_triggers?.keywords)}`,
    `  file_types: ${fmtArr(c.anti_triggers?.file_types)}`,
    `  patterns: ${fmtArr(c.anti_triggers?.patterns)}`,
    "requires:",
    `  files: ${fmtArr(c.requires?.files)}`,
    `  tools: ${fmtArr(c.requires?.tools)}`,
    `  permissions: ${fmtArr(c.requires?.permissions)}`,
    `  skills: ${fmtArr(c.requires?.skills)}`,
    "produces:",
    `  files: ${fmtArr(c.produces?.files)}`,
    `  artifacts: ${fmtArr(c.produces?.artifacts)}`,
    "verify:"
  ];
  const verifyItems = Array.isArray(c.verify) ? c.verify : [];
  if (verifyItems.length === 0) {
    lines[lines.length - 1] = "verify: []";
  } else {
    for (const v of verifyItems) {
      lines.push(`  - id: ${JSON.stringify(String(v.id))}`);
      lines.push(`    kind: ${JSON.stringify(String(v.kind))}`);
      lines.push(`    type: ${JSON.stringify(String(v.type))}`);
      if (v.required === false) lines.push("    required: false");
      if (v.path) lines.push(`    path: ${JSON.stringify(String(v.path))}`);
      if (v.command) lines.push(`    command: ${JSON.stringify(String(v.command))}`);
      if (v.pattern) lines.push(`    pattern: ${JSON.stringify(String(v.pattern))}`);
      if (v.prompt) lines.push(`    prompt: ${JSON.stringify(String(v.prompt))}`);
      if (v.timeout_ms) lines.push(`    timeout_ms: ${Number(v.timeout_ms)}`);
    }
  }
  const conflicts = Array.isArray(c.conflicts) ? c.conflicts : [];
  if (conflicts.length === 0) {
    lines.push("conflicts: []");
  } else {
    lines.push("conflicts:");
    for (const cf of conflicts) {
      lines.push(`  - with: ${JSON.stringify(String(cf.with))}`);
      if (cf.reason) lines.push(`    reason: ${JSON.stringify(String(cf.reason))}`);
      lines.push(`    precedence: ${JSON.stringify(String(cf.precedence || "unresolved"))}`);
    }
  }
  lines.push("```");
  return lines.join("\n");
}

/**
 * Pure, preview-only deterministic contract drafter.
 * Extracts lexical/structural clauses from a SKILL.md string without modifying disk,
 * never fabricates engine checks, and redacts any raw secrets encountered in source prose.
 */
export function draftSkillContract(
  rawContent,
  {
    skillId = null,
    filePath = null,
    maxChecklistItems = 3,
    maxCommands = 3,
    maxPromptChars = 180
  } = {}
) {
  const raw = String(rawContent || "");
  const fm = extractDraftFrontmatter(raw);
  const resolvedId = skillId || fm.name || (filePath ? path.basename(path.dirname(filePath)) : "draft-skill");
  const existing = parseSkillContract(raw, { skillId: resolvedId, filePath });

  const cleanBody = stripExistingContractFences(fm.body);
  const sections = parseDraftSections(cleanBody);
  const posTextParts = [fm.description];
  const negTextParts = [];
  const reqTextParts = [];
  const prodTextParts = [];
  const verifySections = [];

  for (const sec of sections) {
    const joined = sec.lines.join("\n");
    if (sec.lower && DRAFT_NEG_HEADING_RE.test(sec.lower)) {
      negTextParts.push(joined);
    } else {
      if (sec.lower && DRAFT_POS_HEADING_RE.test(sec.lower)) posTextParts.push(joined);
      if (sec.lower && DRAFT_REQ_HEADING_RE.test(sec.lower)) reqTextParts.push(joined);
      if (sec.lower && DRAFT_PROD_HEADING_RE.test(sec.lower)) prodTextParts.push(joined);
      if (sec.lower && DRAFT_VERIFY_HEADING_RE.test(sec.lower)) verifySections.push(sec);
      // Still scan non-negative sections for inline "Do NOT use..." clauses
      const inlineNegs = extractInlineNegativeClauses(joined);
      if (inlineNegs.length > 0) negTextParts.push(inlineNegs.join("\n"));
    }
  }
  for (const inlineNeg of extractInlineNegativeClauses(fm.description)) {
    negTextParts.push(inlineNeg);
  }

  const positiveCombined = [fm.name, fm.description, ...fm.tags, ...sections.filter((s) => !(s.lower && DRAFT_NEG_HEADING_RE.test(s.lower))).map((s) => s.lines.join("\n"))].join("\n");
  const posNoSecrets = positiveCombined.split(/\r?\n/).filter((l) => !containsRawSecret(l)).join("\n");
  const reqCombined = reqTextParts.join("\n").split(/\r?\n/).filter((l) => !containsRawSecret(l)).join("\n");
  const prodCombined = prodTextParts.join("\n").split(/\r?\n/).filter((l) => !containsRawSecret(l)).join("\n");
  const negCombined = negTextParts.join("\n");

  // 1. Triggers
  const triggerKeywords = [];
  const idPhrase = resolvedId.replace(/[-_]+/g, " ").trim();
  if (idPhrase.length >= 3) pushUniqueCapped(triggerKeywords, idPhrase, 8);
  for (const t of fm.tags) pushUniqueCapped(triggerKeywords, t, 8);

  const posBullets = [];
  for (const part of posTextParts) {
    for (const line of String(part || "").split(/\r?\n/)) {
      if (containsRawSecret(line)) continue;
      const bm = line.match(/^\s*[-*•]\s+(.+)$/);
      if (bm) {
        const cleaned = bm[1].replace(/`/g, "").replace(/[.!?]+$/, "").trim();
        if (cleaned.length >= 4 && cleaned.length <= 64) posBullets.push(cleaned);
      }
    }
  }
  for (const b of posBullets) pushUniqueCapped(triggerKeywords, b, 8);

  const triggerFileTypes = [];
  for (const fn of extractDraftFileNames(prodCombined)) pushUniqueCapped(triggerFileTypes, fn, 6);
  for (const ext of extractDraftExtensions(posNoSecrets)) pushUniqueCapped(triggerFileTypes, ext, 6);
  for (const fn of extractDraftFileNames(reqCombined)) pushUniqueCapped(triggerFileTypes, fn, 6);

  const triggerErrors = [];
  for (const errTok of DRAFT_KNOWN_ERRORS) {
    if (posNoSecrets.includes(errTok) && isSafeRegexPattern(errTok)) {
      pushUniqueCapped(triggerErrors, errTok, 4);
    }
  }

  const triggerSignals = [];
  const lowerPos = posNoSecrets.toLowerCase();
  for (const t of fm.tags) pushUniqueCapped(triggerSignals, t.toLowerCase(), 5);
  for (const [needle, sig] of DRAFT_DOMAIN_SIGNAL_MAP) {
    if (lowerPos.includes(needle)) pushUniqueCapped(triggerSignals, sig, 5);
  }

  // 2. Anti-triggers (only from explicit negative sections / inline clauses)
  const antiKeywords = extractNegativePhrases(negCombined);
  const antiFileTypes = extractDraftExtensions(negCombined).slice(0, 4);

  // 3. Requires
  const reqFiles = extractDraftFileNames(reqCombined).slice(0, 4);
  const reqTools = [];
  for (const tool of DRAFT_KNOWN_TOOLS) {
    const toolRe = new RegExp(`(?:\`${tool}\`|\\b${tool}\\s+CLI\\b)`, "i");
    if (toolRe.test(reqCombined)) pushUniqueCapped(reqTools, tool, 6);
  }

  // 4. Produces (concrete files only from Outputs/Produces sections or explicit create/write/generate clauses)
  const producedFiles = [];
  for (const fn of extractDraftFileNames(prodCombined)) {
    pushUniqueCapped(producedFiles, fn, 6);
  }
  const explicitWriteRe = /\b(?:create|write|writes|generate|generates|emit|emits|output|outputs)\s+`([A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8})`/gi;
  let wm;
  while ((wm = explicitWriteRe.exec(posNoSecrets)) !== null) {
    const fn = wm[1];
    const lower = fn.toLowerCase();
    const ext = lower.slice(lower.lastIndexOf("."));
    if (DRAFT_KNOWN_EXTS.has(ext) && !DRAFT_IGNORED_FILES.has(lower) && !fn.includes("..")) {
      pushUniqueCapped(producedFiles, fn, 6);
    }
  }

  // 5. Verify (strictly real engine checks from concrete files/commands + honest attested checklists)
  const verify = [];
  const seenVerifyIds = new Set();

  for (const pf of producedFiles) {
    const isJson = pf.toLowerCase().endsWith(".json");
    verify.push({
      id: slugifyCheckId(isJson ? "valid-json" : "file", pf, seenVerifyIds),
      kind: "engine",
      type: isJson ? "json_valid" : "file_exists",
      path: pf,
      required: true
    });
  }

  const seenCmds = new Set();
  for (const sec of verifySections) {
    let inBash = false;
    for (const rawLine of sec.lines) {
      const trimmed = rawLine.trim();
      if (/^```/.test(trimmed)) {
        inBash = !inBash && /^```(?:bash|sh|shell|powershell|ps1|zsh|cmd)?\s*$/i.test(trimmed);
        continue;
      }
      if (!inBash) continue;
      if (!trimmed || trimmed.startsWith("#") || trimmed.includes("<") || trimmed.includes("..")) continue;
      if (containsRawSecret(trimmed)) continue;
      if (!DRAFT_SAFE_VERIFY_CMD_RE.test(trimmed)) continue;
      if (evaluateDestructiveToolCall("Bash", trimmed).blocked) continue;
      if (seenCmds.has(trimmed) || seenCmds.size >= maxCommands) continue;
      seenCmds.add(trimmed);
      verify.push({
        id: slugifyCheckId("cmd", trimmed, seenVerifyIds),
        kind: "engine",
        type: "command_exit_0",
        command: trimmed,
        required: true
      });
    }
  }

  const checklistPrompts = [];
  for (const sec of verifySections) {
    for (const rawLine of sec.lines) {
      if (containsRawSecret(rawLine)) continue;
      const bm = rawLine.match(/^\s*(?:[-*•]|\d+\.)\s+(.+)$/);
      if (!bm) continue;
      const text = redactSecretsAndPII(bm[1].replace(/`/g, "")).trim();
      if (text.length >= 8 && text.length <= maxPromptChars) pushUniqueCapped(checklistPrompts, text, maxChecklistItems);
    }
  }
  for (const prompt of checklistPrompts) {
    verify.push({
      id: slugifyCheckId("attested", prompt.split(/\s+/).slice(0, 3).join("-"), seenVerifyIds),
      kind: "attested",
      type: "checklist",
      prompt,
      required: true
    });
  }

  if (verify.length === 0) {
    verify.push({
      id: slugifyCheckId("attested", "outputs-reviewed", seenVerifyIds),
      kind: "attested",
      type: "checklist",
      prompt: `Confirm outputs and instructions from "${resolvedId}" were checked with concrete evidence before claiming completion.`,
      required: true
    });
  }

  const candidateContract = {
    version: "1.0",
    precedence: 50,
    triggers: {
      keywords: triggerKeywords,
      file_types: triggerFileTypes,
      error_patterns: triggerErrors,
      signals: triggerSignals
    },
    anti_triggers: {
      keywords: antiKeywords,
      file_types: antiFileTypes,
      patterns: []
    },
    requires: {
      files: reqFiles,
      tools: reqTools,
      permissions: [],
      skills: []
    },
    produces: {
      files: producedFiles,
      artifacts: []
    },
    verify,
    conflicts: []
  };

  const checked = validateContract(candidateContract, { skillId: resolvedId });
  const yamlBlock = serializeContractYamlBlock(checked.contract);
  const roundTrip = parseSkillContract(yamlBlock, { skillId: resolvedId, filePath });

  const reviewNotes = [];
  if (existing.hasContract) {
    reviewNotes.push(
      `Skill already declares a contract (valid=${existing.valid}, hash=${existing.contractHash || "none"}); preview below is generated strictly from documentation prose.`
    );
  }
  if (antiKeywords.length === 0 && antiFileTypes.length === 0) {
    reviewNotes.push("No negative/exclusion clauses found in SKILL.md; add anti_triggers manually to prevent false activations.");
  }
  if (verify.filter((v) => v.kind === "engine").length === 0) {
    reviewNotes.push("No concrete output files or safe test commands found; no engine checks were fabricated (attested checklist only).");
  }
  if (raw !== raw.split(/\r?\n/).filter((l) => !containsRawSecret(l)).join("\n")) {
    reviewNotes.push("One or more lines containing raw secrets were skipped during extraction.");
  }
  reviewNotes.push("Preview only — review triggers, anti_triggers, and verify checks before pasting into SKILL.md.");

  return {
    skillId: resolvedId,
    filePath: filePath || null,
    draftOnly: true,
    written: false,
    requiresHumanApproval: true,
    alreadyHasContract: existing.hasContract,
    existingContractValid: existing.hasContract ? existing.valid : null,
    existingContractHash: existing.hasContract ? existing.contractHash : null,
    proposedContract: checked.contract,
    yamlBlock,
    validation: {
      valid: roundTrip.valid && checked.valid,
      errors: [...checked.errors, ...roundTrip.errors].filter((v, i, a) => a.indexOf(v) === i),
      warnings: checked.warnings
    },
    reviewNotes
  };
}

const ARABIC_TRANSLIT_MAP = {
  ا: "a", أ: "a", إ: "i", آ: "a", ء: "",
  ب: "b", ت: "t", ة: "h", ث: "th", ج: "j",
  ح: "h", خ: "kh", د: "d", ذ: "dh", ر: "r",
  ز: "z", س: "s", ش: "sh", ص: "s", ض: "d",
  ط: "t", ظ: "z", ع: "a", غ: "gh", ف: "f",
  ق: "q", ك: "k", ل: "l", م: "m", ن: "n",
  ه: "h", و: "w", ؤ: "w", ي: "y", ى: "y", ئ: "y"
};

function transliterateArabicToAsciiSlug(input) {
  const clean = String(input || "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "");
  let buf = "";
  for (const ch of clean) {
    if (/[a-zA-Z0-9]/.test(ch)) buf += ch.toLowerCase();
    else if (Object.prototype.hasOwnProperty.call(ARABIC_TRANSLIT_MAP, ch)) buf += ARABIC_TRANSLIT_MAP[ch];
    else buf += " ";
  }
  return buf
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 5)
    .join("-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function slugifyRuleSectionHeading(heading, { prefix = "", seenSlugs = new Set(), index = 1 } = {}) {
  const raw = String(heading || "").trim();
  const parenMatch = raw.match(/\(([A-Za-z][A-Za-z0-9 _/-]{3,})\)/);
  let baseSlug = "";
  if (parenMatch) {
    baseSlug = parenMatch[1].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }
  if (!baseSlug || baseSlug.length < 3) {
    const hasArabic = /[\u0600-\u06FF]/.test(raw);
    const latinOnly = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    baseSlug = !hasArabic && latinOnly.length >= 3 ? latinOnly : transliterateArabicToAsciiSlug(raw);
  }
  if (!baseSlug || baseSlug.length < 2) baseSlug = `rule-section-${index}`;
  const cleanPrefix = String(prefix || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const combined = (cleanPrefix ? `${cleanPrefix}-${baseSlug}` : baseSlug)
    .replace(/-+/g, "-")
    .slice(0, 58)
    .replace(/^-+|-+$/g, "");
  let candidate = isValidSkillSlug(combined) && !combined.includes("--") ? combined : `rule-${index}`;
  let suffix = 2;
  while (seenSlugs.has(candidate)) {
    const stem = combined.slice(0, 54).replace(/-+$/g, "") || `rule-${index}`;
    candidate = `${stem}-${suffix++}`;
  }
  seenSlugs.add(candidate);
  return candidate;
}

function extractBilingualHeadingKeywords(heading, bodyText) {
  const kws = [];
  const rawH = String(heading || "").replace(/^#+\s*/, "").trim();
  if (!rawH) return kws;
  const noParen = rawH.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (noParen.length >= 3 && noParen.length <= 64) pushUniqueCapped(kws, noParen, 8);
  const paren = rawH.match(/\(([^)]{3,64})\)/);
  if (paren) pushUniqueCapped(kws, paren[1].replace(/[-_]+/g, " ").trim(), 8);
  if (rawH !== noParen && rawH.length <= 64) pushUniqueCapped(kws, rawH, 8);

  // Extract distinctive Arabic & technical terms from heading + body bullets (e.g. اللودنس, الكونتراست, LUFS, WCAG)
  const arStop = new Set(["التأكد", "التحقق", "مراجعة", "جميع", "قبل", "بعد", "على", "إلى", "بدون", "ممنوع", "تستخدم", "معايير", "قواعد", "فحص", "ضبط"]);
  const words = `${noParen}\n${String(bodyText || "")}`
    .replace(/```[\s\S]*?```/g, " ")
    .match(/[\u0600-\u06FF]{4,}|[A-Z]{3,}[A-Z0-9-]*/g) || [];
  for (const w of words) {
    if (arStop.has(w)) continue;
    pushUniqueCapped(kws, w, 8);
    if (w.startsWith("ال") && w.length >= 6) pushUniqueCapped(kws, w.slice(2), 8);
  }
  return kws;
}

/**
 * Deterministically converts a prose Markdown rules document (e.g. `PRODUCTION_RULES.md`,
 * `AGENTS.md`, checklists) into one or more portable `SKILL.md` bundles with machine-checkable
 * `yaml contract` blocks.
 *
 * Non-negotiable safety rule:
 *   Preview-only by default (`write = false`). Never writes files unless `write === true`
 *   AND `outDir` is explicitly provided after human approval.
 */
function sanitizeRuleHeadingText(rawHeading, fallbackLabel = "Rule Section") {
  const safe = redactSecretsAndPII(String(rawHeading || ""))
    .replace(/\[REDACTED(?:_[A-Z0-9_]+)?\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return safe || fallbackLabel;
}

const RULE_DIRECTIVE_KEY_MAP = new Map([
  ["cmd", "command"],
  ["command", "command"],
  ["أمر", "command"],
  ["امر", "command"],
  ["فحص", "command"],
  ["matches", "matches"],
  ["pattern", "matches"],
  ["نمط", "matches"],
  ["يطابق", "matches"],
  ["not-matches", "not_matches"],
  ["not_matches", "not_matches"],
  ["forbid", "not_matches"],
  ["لا-يطابق", "not_matches"],
  ["لا_يطابق", "not_matches"],
  ["يمنع", "not_matches"],
  ["file", "file"],
  ["path", "file"],
  ["ملف", "file"],
  ["مسار", "file"],
  ["json", "json"],
  ["ملف-json", "json"],
  ["ملف_json", "json"],
  ["red-green", "red_green"],
  ["red_then_green", "red_green"],
  ["red_green", "red_green"],
  ["timeout", "timeout_ms"],
  ["timeout_ms", "timeout_ms"],
  ["id", "check_id"],
  ["check-id", "check_id"],
  ["check_id", "check_id"],
  ["معرف", "check_id"],
  ["كود", "check_id"]
]);

const RULE_PLACEHOLDER_RE = /<[A-Za-z][A-Za-z0-9_./:\s-]*>/;
const RULE_DIRECTIVE_LINE_RE = /^([A-Za-z\u0600-\u06FF][A-Za-z0-9\u0600-\u06FF_-]*)\s*:\s*(.+)$/u;
const RULE_SHELL_FENCE_RE = /^```(?:bash|sh|shell|zsh|powershell|ps1|cmd)?\s*$/i;

function stripWrappingQuotesOrTicks(rawVal) {
  const s = String(rawVal || "").trim();
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === "`" && last === "`") || (first === '"' && last === '"') || (first === "'" && last === "'")) {
      return s.slice(1, -1).trim();
    }
  }
  return s;
}

function sanitizeRuleCheckPath(rawPath) {
  const cleaned = stripWrappingQuotesOrTicks(rawPath).replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!cleaned) return null;
  if (/[\x00-\x1f\x7f]/.test(cleaned)) return null;
  if (RULE_PLACEHOLDER_RE.test(cleaned) || containsRawSecret(cleaned)) return null;
  if (path.isAbsolute(cleaned) || cleaned.startsWith("/") || cleaned.startsWith("//") || /^[A-Za-z]:/.test(cleaned)) {
    return null;
  }
  const parts = cleaned.split("/");
  if (parts.some((seg) => !seg || seg === "..")) return null;
  return parts.join("/");
}

function parseDirectivePair(rawText) {
  const trimmed = stripWrappingQuotesOrTicks(rawText);
  const m = trimmed.match(RULE_DIRECTIVE_LINE_RE);
  if (!m) return null;
  const canonical = RULE_DIRECTIVE_KEY_MAP.get(m[1].toLowerCase());
  if (!canonical) return null;
  const value = stripWrappingQuotesOrTicks(m[2]);
  if (!value) return null;
  return { key: canonical, value };
}

function splitAtTopLevelPipe(text) {
  const parts = [];
  let buf = "";
  let inTick = false;
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && (inDouble || inSingle || bracketDepth > 0)) {
      buf += ch;
      escaped = true;
      continue;
    }
    if (ch === "`" && !inSingle && !inDouble) {
      inTick = !inTick;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inTick && !inSingle) {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (ch === "'" && !inTick && !inDouble) {
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (!inTick && !inSingle && !inDouble) {
      if (ch === "[") bracketDepth++;
      else if (ch === "]" && bracketDepth > 0) bracketDepth--;
      else if (ch === "|" && bracketDepth === 0) {
        parts.push(buf.trim());
        buf = "";
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function extractInlineCheckDirectives(proseLine) {
  const s = String(proseLine || "");
  const directives = [];
  let cleanProse = s;
  let searchFrom = 0;
  while (searchFrom < cleanProse.length) {
    const open = cleanProse.indexOf("[", searchFrom);
    if (open === -1) break;
    // Balanced scan skipping backticks and quoted strings
    let depth = 0;
    let inTick = false;
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    let close = -1;
    for (let i = open; i < cleanProse.length; i++) {
      const ch = cleanProse[i];
      if (escaped) { escaped = false; continue; }
      if (ch === "\\" && (inDouble || inSingle || depth > 0)) { escaped = true; continue; }
      if (ch === "`" && !inSingle && !inDouble) { inTick = !inTick; continue; }
      if (ch === '"' && !inTick && !inSingle) { inDouble = !inDouble; continue; }
      if (ch === "'" && !inTick && !inDouble) { inSingle = !inSingle; continue; }
      if (!inTick && !inSingle && !inDouble) {
        if (ch === "[") depth++;
        else if (ch === "]") {
          depth--;
          if (depth === 0) { close = i; break; }
        }
      }
    }
    if (close === -1) break;
    const inner = cleanProse.slice(open + 1, close).trim();
    const segments = splitAtTopLevelPipe(inner);
    const parsedSegs = segments.map(parseDirectivePair);
    if (parsedSegs.length > 0 && parsedSegs.every(Boolean)) {
      for (const pair of parsedSegs) directives.push(pair);
      cleanProse = (cleanProse.slice(0, open) + " " + cleanProse.slice(close + 1)).replace(/\s+/g, " ").trim();
      searchFrom = open;
    } else {
      searchFrom = open + 1;
    }
  }
  return { cleanProse, directives };
}

function validateRuleCommand(rawCmd, notes, label) {
  const cmd = String(rawCmd || "").trim();
  if (!cmd) return null;
  if (containsRawSecret(cmd)) {
    notes.push(`Rejected command for "${label}": contains a raw secret or credential.`);
    return null;
  }
  if (RULE_PLACEHOLDER_RE.test(cmd)) {
    notes.push(`Rejected command for "${label}": replace placeholder (<...>) before generating an engine check.`);
    return null;
  }
  const gate = evaluateDestructiveToolCall("Bash", cmd);
  if (gate.blocked) {
    notes.push(`Rejected command for "${label}": blocked by safety gate (${gate.ruleId}).`);
    return null;
  }
  return cmd;
}

function validateRulePattern(rawPat, notes, label) {
  const pat = String(rawPat || "").trim();
  if (!pat) return null;
  if (containsRawSecret(pat)) {
    notes.push(`Rejected regex pattern for "${label}": contains a raw secret.`);
    return null;
  }
  if (RULE_PLACEHOLDER_RE.test(pat)) {
    notes.push(`Rejected regex pattern for "${label}": replace placeholder (<...>) before generating an engine check.`);
    return null;
  }
  if (!isSafeRegexPattern(pat)) {
    notes.push(`Rejected unsafe or invalid regex pattern for "${label}".`);
    return null;
  }
  return pat;
}

function detectToolsInCommand(cmd) {
  const found = [];
  const lower = String(cmd || "").toLowerCase();
  for (const tool of DRAFT_KNOWN_TOOLS) {
    if (new RegExp(`(?:^|[\\s;|&(])${tool}(?=$|[\\s;|&)])`, "i").test(lower)) {
      found.push(tool);
    }
  }
  return found;
}

function parseStructuredRuleChecks(lines, { maxChecks = 25 } = {}) {
  const verifyItems = [];
  const seenVerifyIds = new Set();
  const seenEngineKeys = new Set();
  const toolsDetected = [];
  const producedFiles = [];
  const notes = [];
  const unanchoredProse = [];

  const rules = [];
  let currentRule = null;
  let inFence = false;
  let isShellFence = false;
  const fencedCmds = [];
  const linesArr = Array.isArray(lines) ? lines : [];

  const addTool = (cmd) => {
    for (const t of detectToolsInCommand(cmd)) {
      pushUniqueCapped(toolsDetected, t, 12);
    }
  };
  const pushEngineKey = (key) => {
    if (seenEngineKeys.has(key)) return false;
    seenEngineKeys.add(key);
    return true;
  };

  for (let i = 0; i < linesArr.length; i++) {
    const rawLine = linesArr[i];
    const trimmed = rawLine.trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      if (!inFence) {
        inFence = true;
        isShellFence = RULE_SHELL_FENCE_RE.test(trimmed);
      } else {
        inFence = false;
        isShellFence = false;
      }
      continue;
    }
    if (inFence) {
      if (!isShellFence || !trimmed || trimmed.startsWith("#")) continue;
      let pattern = null;
      const nextRaw = i + 1 < linesArr.length ? linesArr[i + 1].trim() : "";
      const nextMatch = nextRaw.match(/^#\s*(?:matches|expect|pattern|نمط|يطابق)\s*:\s*(.+)$/iu);
      if (nextMatch) {
        pattern = stripWrappingQuotesOrTicks(nextMatch[1]);
        i++;
      }
      fencedCmds.push({ command: trimmed, pattern });
      continue;
    }

    if (/^#{2,3}\s+/.test(trimmed)) {
      currentRule = null;
      continue;
    }

    const childMatch = rawLine.match(/^(?:[ ]{2,}|\t+)(?:[-*•]|\d+\.)\s+(.+)$/);
    if (childMatch) {
      if (!currentRule) continue;
      const pair = parseDirectivePair(childMatch[1]);
      if (pair) {
        currentRule.directives.push(pair);
      }
      continue;
    }

    const topMatch = rawLine.match(/^[ ]{0,1}(?:[-*•]|\d+\.)\s+(.+)$/);
    if (topMatch) {
      if (ARABIC_NEG_LINE_RE.test(rawLine)) {
        currentRule = null;
        continue;
      }
      const { cleanProse, directives } = extractInlineCheckDirectives(topMatch[1]);
      const proseClean = redactSecretsAndPII(cleanProse.replace(/`/g, "")).trim();
      currentRule = {
        prose: proseClean || topMatch[1].trim(),
        directives
      };
      rules.push(currentRule);
    }
  }

  let totalRulesParsed = rules.length;
  let emittedCount = 0;
  let truncated = false;

  const tryPushItem = (item) => {
    if (emittedCount >= maxChecks) {
      truncated = true;
      return false;
    }
    verifyItems.push(item);
    emittedCount++;
    return true;
  };

  const sanitizeExplicitCheckId = (rawId, label) => {
    const cleaned = stripWrappingQuotesOrTicks(rawId).trim().toLowerCase();
    if (!cleaned) return null;
    if (!EXPLICIT_CHECK_ID_RE.test(cleaned)) {
      notes.push(`Rejected invalid check id "${rawId}" for "${label}" (use letters, digits, ., _, -).`);
      return null;
    }
    let id = cleaned;
    let n = 2;
    while (seenVerifyIds.has(id)) {
      id = `${cleaned}-${n++}`;
    }
    if (id !== cleaned) {
      notes.push(`Duplicate check id "${cleaned}" for "${label}" disambiguated to "${id}".`);
    }
    seenVerifyIds.add(id);
    return id;
  };
  const resolveCheckId = (explicitId, fallbackPrefix, fallbackLabel, label) => {
    if (explicitId) {
      const safe = sanitizeExplicitCheckId(explicitId, label);
      if (safe) return safe;
    }
    return slugifyCheckId(fallbackPrefix, fallbackLabel, seenVerifyIds);
  };

  for (const rule of rules) {
    const label = rule.prose.slice(0, 48) || "rule";
    // Group directives sequentially so modifiers (matches/not_matches/timeout_ms/check_id) bind cleanly
    const groups = [];
    let curGroup = null;
    let pendingExplicitId = null;
    let ruleAttestedId = null;
    for (const d of rule.directives) {
      if (d.key === "check_id") {
        if (curGroup && !curGroup.explicitId) {
          curGroup.explicitId = d.value;
        } else {
          pendingExplicitId = d.value;
          ruleAttestedId = d.value;
        }
      } else if (d.key === "command" || d.key === "file" || d.key === "json" || d.key === "red_green") {
        curGroup = {
          kind: d.key,
          value: d.value,
          matches: null,
          not_matches: null,
          timeout_ms: null,
          explicitId: pendingExplicitId
        };
        pendingExplicitId = null;
        groups.push(curGroup);
      } else if (curGroup) {
        curGroup[d.key] = d.value;
      } else {
        notes.push(`Ignored orphan directive "${d.key}" in "${label}" (pair it with cmd:, file:, or json:).`);
      }
    }

    let emittedEngineForRule = false;
    for (const g of groups) {
      const timeoutNum = g.timeout_ms != null ? Number(g.timeout_ms) : null;
      const validTimeout =
        timeoutNum !== null && Number.isInteger(timeoutNum) && timeoutNum >= 500 && timeoutNum <= 120_000
          ? timeoutNum
          : null;

      if (g.kind === "command") {
        const cmd = validateRuleCommand(g.value, notes, label);
        if (!cmd) continue;
        if (g.matches !== null) {
          const pat = validateRulePattern(g.matches, notes, label);
          if (!pat) continue;
          if (!pushEngineKey(`command_output_matches|${cmd}|${pat}`)) { emittedEngineForRule = true; continue; }
          addTool(cmd);
          const item = {
            id: resolveCheckId(g.explicitId, "cmd-match", label, label),
            kind: "engine",
            type: "command_output_matches",
            command: cmd,
            pattern: pat,
            required: true
          };
          if (validTimeout) item.timeout_ms = validTimeout;
          tryPushItem(item);
          emittedEngineForRule = true;
        } else {
          if (!pushEngineKey(`command_exit_0|${cmd}`)) { emittedEngineForRule = true; continue; }
          addTool(cmd);
          const item = {
            id: resolveCheckId(g.explicitId, "cmd", cmd, label),
            kind: "engine",
            type: "command_exit_0",
            command: cmd,
            required: true
          };
          if (validTimeout) item.timeout_ms = validTimeout;
          tryPushItem(item);
          emittedEngineForRule = true;
        }
      } else if (g.kind === "red_green") {
        const cmd = validateRuleCommand(g.value, notes, label);
        if (!cmd) continue;
        let pat = null;
        if (g.matches !== null) {
          pat = validateRulePattern(g.matches, notes, label);
          if (!pat) continue;
        }
        if (!pushEngineKey(`red_then_green|${cmd}|${pat || ""}`)) { emittedEngineForRule = true; continue; }
        addTool(cmd);
        const item = {
          id: resolveCheckId(g.explicitId, "red-green", cmd, label),
          kind: "engine",
          type: "red_then_green",
          command: cmd,
          required: true
        };
        if (pat) item.pattern = pat;
        tryPushItem(item);
        emittedEngineForRule = true;
      } else if (g.kind === "json") {
        const safePath = sanitizeRuleCheckPath(g.value);
        if (!safePath) {
          notes.push(`Rejected unsafe or placeholder json path for "${label}".`);
          continue;
        }
        if (!pushEngineKey(`json_valid|${safePath}`)) { emittedEngineForRule = true; continue; }
        pushUniqueCapped(producedFiles, safePath, 12);
        tryPushItem({
          id: resolveCheckId(g.explicitId, "valid-json", safePath, label),
          kind: "engine",
          type: "json_valid",
          path: safePath,
          required: true
        });
        emittedEngineForRule = true;
      } else if (g.kind === "file") {
        const safePath = sanitizeRuleCheckPath(g.value);
        if (!safePath) {
          notes.push(`Rejected unsafe or placeholder file path for "${label}".`);
          continue;
        }
        pushUniqueCapped(producedFiles, safePath, 12);
        if (g.matches !== null || g.not_matches !== null) {
          if (g.matches !== null) {
            const pat = validateRulePattern(g.matches, notes, label);
            if (pat) {
              if (pushEngineKey(`file_matches|${safePath}|${pat}`)) {
                tryPushItem({
                  id: resolveCheckId(g.explicitId, "file-match", safePath, label),
                  kind: "engine",
                  type: "file_matches",
                  path: safePath,
                  pattern: pat,
                  required: true
                });
              }
              emittedEngineForRule = true;
            }
          }
          if (g.not_matches !== null) {
            const pat = validateRulePattern(g.not_matches, notes, label);
            if (pat) {
              if (pushEngineKey(`file_not_matches|${safePath}|${pat}`)) {
                tryPushItem({
                  id: resolveCheckId(g.explicitId, "file-forbid", safePath, label),
                  kind: "engine",
                  type: "file_not_matches",
                  path: safePath,
                  pattern: pat,
                  required: true
                });
              }
              emittedEngineForRule = true;
            }
          }
        } else if (pushEngineKey(`file_exists|${safePath}`)) {
          tryPushItem({
            id: resolveCheckId(g.explicitId, "file", safePath, label),
            kind: "engine",
            type: "file_exists",
            path: safePath,
            required: true
          });
          emittedEngineForRule = true;
        } else {
          emittedEngineForRule = true;
        }
      }
    }

    if (!emittedEngineForRule) {
      const promptText = rule.prose.slice(0, 240).trim();
      if (promptText.length >= 4) {
        tryPushItem({
          id: resolveCheckId(ruleAttestedId, "attested", promptText.split(/\s+/).slice(0, 3).join("-"), label),
          kind: "attested",
          type: "checklist",
          prompt: promptText,
          required: true
        });
        unanchoredProse.push(promptText);
      }
    }
  }

  for (const fc of fencedCmds) {
    const cmd = validateRuleCommand(fc.command, notes, "fenced-command");
    if (!cmd) continue;
    if (fc.pattern) {
      const pat = validateRulePattern(fc.pattern, notes, "fenced-command");
      if (!pat) continue;
      if (!pushEngineKey(`command_output_matches|${cmd}|${pat}`)) continue;
      addTool(cmd);
      totalRulesParsed++;
      tryPushItem({
        id: slugifyCheckId("cmd-match", cmd, seenVerifyIds),
        kind: "engine",
        type: "command_output_matches",
        command: cmd,
        pattern: pat,
        required: true
      });
    } else {
      if (!pushEngineKey(`command_exit_0|${cmd}`)) continue;
      addTool(cmd);
      totalRulesParsed++;
      tryPushItem({
        id: slugifyCheckId("cmd", cmd, seenVerifyIds),
        kind: "engine",
        type: "command_exit_0",
        command: cmd,
        required: true
      });
    }
  }

  if (truncated) {
    notes.push(`Truncated rules to maxChecks=${maxChecks} (totalRulesParsed=${totalRulesParsed}). Pass --max-checks <N> to include all rules.`);
  }

  return {
    verifyItems,
    seenVerifyIds,
    seenEngineKeys,
    toolsDetected,
    producedFiles,
    totalRulesParsed,
    truncated,
    notes,
    unanchoredProse
  };
}

function suggestCheckTemplatesForProse(proseRules) {
  const suggestions = [];
  const seen = new Set();
  const addSuggestion = (rule, category, template) => {
    const key = `${category}|${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push({ rule, category, template });
  };
  for (const rule of Array.isArray(proseRules) ? proseRules : []) {
    const text = String(rule || "");
    if (/\b(?:1080\s*[x×]\s*1920|1920\s*[x×]\s*1080|720\s*[x×]\s*1280|resolution|aspect\s+ratio)\b|الأبعاد|الدقة/iu.test(text)) {
      const dim = text.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/);
      const pattern = dim ? `^${dim[1]}x${dim[2]}$` : "^1080x1920$";
      addSuggestion(
        text,
        "video-resolution",
        `  - cmd: \`ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0:s=x <path/to/video.mp4>\`\n  - matches: \`${pattern}\``
      );
    }
    if (/\b(?:lufs|dbtp|true\s+peak|loudness)\b|اللودنس|لودنس|القمة\s+الحقيقية/iu.test(text)) {
      addSuggestion(
        text,
        "audio-loudness",
        "  - cmd: `ffmpeg -nostats -i <path/to/media> -filter_complex ebur128=peak=true -f null -`\n  - matches: `I:\\s*-1[34]\\.\\d\\s*LUFS`"
      );
    }
    if (/\b(?:wcag|4\.5\s*:\s*1|3\s*:\s*1|contrast)\b|الكونتراست|كونتراست|التباين/iu.test(text)) {
      addSuggestion(
        text,
        "contrast-wcag",
        "  - cmd: `node <path/to/check-contrast.mjs>`\n  - matches: `PASS|>=\\s*4\\.5`"
      );
    }
    if (/\b(?:json|qc[\s-]?report|report)\b|تقرير/iu.test(text)) {
      addSuggestion(text, "json-report", "  - json: `<path/to/report.json>`");
    }
  }
  return suggestions;
}

export function convertProseRulesToSkillContracts(
  rawMarkdown,
  {
    filePath = null,
    prefix = "",
    single = false,
    outDir = null,
    write = false,
    maxChecks = 25,
    includeSkillRead = true,
    requireSkillRead = false,
    suggestChecks = false
  } = {}
) {
  const safeMaxChecks = Number.isInteger(Number(maxChecks)) && Number(maxChecks) >= 1
    ? Math.min(100, Number(maxChecks))
    : 25;
  // Strip multiline PEM private key blocks BEFORE splitting lines so base64 bodies never survive without headers!
  const raw = String(rawMarkdown || "")
    .replace(/^\uFEFF/, "")
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, "");
  const lines = raw.split(/\r?\n/);
  const defaultTitle = sanitizeRuleHeadingText(
    filePath ? path.basename(filePath, path.extname(filePath)) : "production-rules",
    "production-rules"
  );
  let docTitle = defaultTitle;
  const h2Blocks = [];
  let current = null;
  let inFence = false;
  const preambleLines = [];

  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) inFence = !inFence;
    if (!inFence) {
      const h1 = line.match(/^#\s+(.+)$/);
      if (h1 && !current && docTitle === defaultTitle) {
        docTitle = sanitizeRuleHeadingText(h1[1].trim(), defaultTitle);
        continue;
      }
      const h2 = !single && line.match(/^##\s+(.+)$/);
      if (h2) {
        if (current) h2Blocks.push(current);
        current = { heading: sanitizeRuleHeadingText(h2[1].trim(), "Rule Section"), lines: [] };
        continue;
      }
    }
    if (current) current.lines.push(line);
    else preambleLines.push(line);
  }
  if (current) h2Blocks.push(current);

  const sections =
    h2Blocks.length > 0
      ? h2Blocks
      : [{ heading: docTitle, lines: preambleLines }];

  const seenSlugs = new Set();
  const skills = [];
  const writtenFiles = [];
  const safeOutRoot = outDir ? path.resolve(outDir) : null;

  sections.forEach((sec, idx) => {
    const bodyRaw = sec.lines.join("\n").trim();
    if (!bodyRaw) return;
    const safeHeading = sanitizeRuleHeadingText(sec.heading, `Rule Section ${idx + 1}`);
    const skillId = slugifyRuleSectionHeading(safeHeading, { prefix, seenSlugs, index: idx + 1 });
    const secretLinesSkipped = sec.lines.filter((l) => containsRawSecret(l)).length;
    const safeLines = sec.lines
      .filter((l) => !containsRawSecret(l))
      .map((l) => redactSecretsAndPII(l));
    const positiveLines = safeLines.filter((l) => !ARABIC_NEG_LINE_RE.test(l));
    const positiveBody = positiveLines.join("\n").trim();
    const cleanSectionBody = safeLines.join("\n").trim();
    const firstBullet = positiveLines
      .map((l) => l.trim().replace(/^[-*•]\s+|^\d+\.\s+/, "").replace(/[`*_]/g, "").trim())
      .find((l) => l && !l.startsWith("#") && !l.startsWith("```") && l.length >= 10);
    const rawDesc = firstBullet
      ? `${safeHeading} — ${firstBullet}`
      : `${safeHeading} rules and verification contract.`;
    const description = rawDesc.replace(/\s+/g, " ").slice(0, 200);

    const positiveBulletsForVerify = positiveLines
      .filter((l) => /^\s*(?:[-*•]|\d+\.)\s+/.test(l))
      .join("\n");
    const syntheticBody = /^###\s+/m.test(cleanSectionBody)
      ? `# ${safeHeading}\n\n## Rules\n\n${cleanSectionBody}`
      : `# ${safeHeading}\n\n## Rules\n\n${cleanSectionBody}\n\n## Verification\n\n${positiveBulletsForVerify || `- Verify ${safeHeading} compliance.`}`;

    const syntheticSkillWithoutContract = [
      "---",
      `name: ${skillId}`,
      `description: ${JSON.stringify(description)}`,
      "---",
      "",
      syntheticBody
    ].join("\n");

    const draft = draftSkillContract(syntheticSkillWithoutContract, {
      skillId,
      filePath,
      maxChecklistItems: safeMaxChecks,
      maxCommands: safeMaxChecks,
      maxPromptChars: 240
    });
    const structured = parseStructuredRuleChecks(safeLines, { maxChecks: safeMaxChecks });
    const extraKeywords = extractBilingualHeadingKeywords(safeHeading, positiveBody);
    const mergedKeywords = [];
    for (const kw of [...extraKeywords, ...(draft.proposedContract.triggers?.keywords || [])]) {
      pushUniqueCapped(mergedKeywords, kw, 8);
    }
    const negativeLines = extractInlineNegativeClauses(cleanSectionBody);
    for (const rawL of safeLines) {
      if (ARABIC_NEG_LINE_RE.test(rawL)) {
        for (const np of extractNegativePhrases(rawL)) negativeLines.push(np);
      }
    }
    const mergedAnti = [...(draft.proposedContract.anti_triggers?.keywords || [])];
    for (const ak of negativeLines) pushUniqueCapped(mergedAnti, ak, 6);

    // Filter out negative lines & anti-trigger tokens (including ال-stripped variants) from positive triggers
    const antiPhraseLower = mergedAnti.map((a) => a.toLowerCase());
    const antiTokenLower = new Set();
    for (const ap of antiPhraseLower) {
      antiTokenLower.add(ap);
      for (const tok of ap.split(/\s+/)) {
        if (tok.length >= 3) {
          antiTokenLower.add(tok);
          if (tok.startsWith("ال") && tok.length >= 5) antiTokenLower.add(tok.slice(2));
        }
      }
    }
    const cleanTriggers = mergedKeywords.filter((k) => {
      const lk = k.toLowerCase();
      if (antiTokenLower.has(lk)) return false;
      if (lk.startsWith("ال") && antiTokenLower.has(lk.slice(2))) return false;
      return !ARABIC_NEG_LINE_RE.test(k);
    });

    const verify = [];
    if (includeSkillRead) {
      verify.push({ id: "skill-loaded", kind: "engine", type: "skill_read", required: Boolean(requireSkillRead) });
      structured.seenVerifyIds.add("skill-loaded");
    }
    for (const item of structured.verifyItems) {
      verify.push(item);
    }
    let ruleCheckCount = structured.verifyItems.length;
    for (const dv of draft.proposedContract.verify || []) {
      if (dv.kind !== "engine") continue;
      if (ruleCheckCount >= safeMaxChecks) break;
      const key =
        dv.type === "file_exists" || dv.type === "json_valid"
          ? `${dv.type}|${dv.path}`
          : dv.type === "command_exit_0"
            ? `command_exit_0|${dv.command}`
            : null;
      if (!key || structured.seenEngineKeys.has(key)) continue;
      structured.seenEngineKeys.add(key);
      const id = structured.seenVerifyIds.has(dv.id)
        ? slugifyCheckId(dv.type === "json_valid" ? "valid-json" : "check", dv.path || dv.command || dv.id, structured.seenVerifyIds)
        : (structured.seenVerifyIds.add(dv.id), dv.id);
      verify.push({ ...dv, id });
      ruleCheckCount++;
    }
    // Fallback to draft's attested items only when section contained plain paragraph prose (no bullets/fences)
    if (structured.verifyItems.length === 0 && ruleCheckCount === 0) {
      for (const dv of draft.proposedContract.verify || []) {
        if (dv.kind === "attested" && ruleCheckCount < safeMaxChecks) {
          const id = structured.seenVerifyIds.has(dv.id)
            ? slugifyCheckId("attested", dv.id, structured.seenVerifyIds)
            : (structured.seenVerifyIds.add(dv.id), dv.id);
          verify.push({ ...dv, id });
          ruleCheckCount++;
        }
      }
    }

    const mergedTools = [];
    for (const t of [...(draft.proposedContract.requires?.tools || []), ...structured.toolsDetected]) {
      pushUniqueCapped(mergedTools, t, 12);
    }
    const mergedFiles = [];
    for (const f of [...(draft.proposedContract.produces?.files || []), ...structured.producedFiles]) {
      pushUniqueCapped(mergedFiles, f, 12);
    }

    const suggestedChecks = suggestChecks ? suggestCheckTemplatesForProse(structured.unanchoredProse) : [];
    const reviewNotes = [...structured.notes];
    if (secretLinesSkipped > 0) {
      reviewNotes.push(`Skipped ${secretLinesSkipped} line(s) containing a raw secret or credential (never emitted into SKILL.md or checks).`);
    }
    if (suggestedChecks.length > 0) {
      reviewNotes.push(
        `Generated ${suggestedChecks.length} check template hint(s) for prose rules (NOT added to verify — replace <path> and re-run from-rules).`
      );
    }

    const engineCheckCount = verify.filter((v) => v.kind === "engine").length;
    const attestedCheckCount = verify.filter((v) => v.kind === "attested").length;

    const updatedContract = {
      ...draft.proposedContract,
      triggers: {
        ...draft.proposedContract.triggers,
        keywords: cleanTriggers.length > 0 ? cleanTriggers : [skillId.replace(/-/g, " ")]
      },
      anti_triggers: {
        ...draft.proposedContract.anti_triggers,
        keywords: mergedAnti
      },
      requires: {
        ...draft.proposedContract.requires,
        tools: mergedTools
      },
      produces: {
        ...draft.proposedContract.produces,
        files: mergedFiles
      },
      verify
    };

    const checked = validateContract(updatedContract, { skillId });
    const yamlBlock = serializeContractYamlBlock(checked.contract);
    const skillMarkdown = `${syntheticSkillWithoutContract}\n\n${yamlBlock}\n`;
    const roundTrip = parseSkillContract(skillMarkdown, { skillId });

    let targetFile = safeOutRoot ? path.join(safeOutRoot, skillId, "SKILL.md") : null;
    if (write && safeOutRoot && targetFile) {
      const normRoot = (process.platform === "win32" ? safeOutRoot.toLowerCase() : safeOutRoot) + path.sep;
      const normTarget = process.platform === "win32" ? targetFile.toLowerCase() : targetFile;
      if (!isValidSkillSlug(skillId) || !normTarget.startsWith(normRoot)) {
        throw new Error(`Unsafe generated skill destination for "${skillId}"`);
      }
      writeAtomicSecure(targetFile, skillMarkdown);
      writtenFiles.push(targetFile);
    }

    skills.push({
      skillId,
      heading: safeHeading,
      targetFile,
      engineCheckCount,
      attestedCheckCount,
      totalRulesParsed: structured.totalRulesParsed,
      reviewNotes,
      suggestedChecks,
      proposedContract: checked.contract,
      yamlBlock,
      skillMarkdown,
      validation: {
        valid: checked.valid && roundTrip.valid,
        errors: [...checked.errors, ...roundTrip.errors].filter((v, i, a) => a.indexOf(v) === i),
        warnings: checked.warnings
      }
    });
  });

  return {
    sourceFile: filePath || null,
    draftOnly: !Boolean(write && safeOutRoot),
    written: Boolean(write && safeOutRoot && writtenFiles.length > 0),
    requiresHumanApproval: !Boolean(write && safeOutRoot),
    outDir: safeOutRoot,
    writtenFiles,
    skills
  };
}
