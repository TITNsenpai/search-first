import { estimateTokens } from "./capsule.mjs";
import { sha256Text } from "./security.mjs";

// Loss-averse: preserve unknown sections, fenced blocks and the complete
// contract. Only whole, explicitly supplementary sections can be deferred.
const OPTIONAL = /^(?:examples?|samples?|background|references?|further reading|history|changelog|faq|appendix|أمثلة|امثله|أمثله|مراجع|المراجع|خلفية)(?:\s|$|[:.])/iu;
const CONSTRAINT = /\b(?:must|never|always|required|forbidden|mandatory|avoid|do not|don't|shall|cannot|only if|unless|before|ensure|confirm|verify|verification|warning|important|security|danger|permissions?|contract|anti_triggers|requires|constraints?|guardrails?|safety)\b|يجب|ممنوع|تحذير|ضروري|تأكد|تحقق|إياك|لا\s|ماتعمل|أمان|قيود/i;

export function compactInstructions(raw, { budget, query = "", header = "", maxChars = Infinity } = {}) {
  if (budget != null && (!Number.isInteger(budget) || budget < 1 || budget > 100000)) {
    throw Error("Invalid token budget (1..100000)");
  }
  const full = header + raw.trim();
  const original = estimateTokens(full);
  const fits = text => estimateTokens(text) <= (budget ?? Infinity) && text.length <= maxChars;
  const result = (text, deferred = 0) => ({
    text, estimated: estimateTokens(text), original, deferred, key: sha256Text(sha256Text(full) + text).slice(0, 16)
  });
  if (fits(full) && original <= 400) return result(full);
  const groups = [{ title: "", lines: [], keep: true }];
  let fence = "";
  const protectedHeadings = [];
  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    if (fence) {
      if (line.trim().startsWith(fence)) fence = "";
    } else if (/^\s*(?:\x60{3,}|~{3,})/.test(line)) {
      fence = line.trim().match(/^(?:\x60+|~+)/)[0];
    } else if (/^#{1,6}\s/.test(line)) {
      const title = line.replace(/^#+\s+/, "").trim();
      const level = line.match(/^#+/)[0].length;
      protectedHeadings.length = level - 1;
      protectedHeadings.push(CONSTRAINT.test(title) || /rules|instructions|checks|tests|core|قواعد|تعليمات/i.test(title));
      groups.push({ title, lines: [], keep: protectedHeadings.some(Boolean) || !OPTIONAL.test(title) });
    }
    groups.at(-1).lines.push(line);
  }
  const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || []);
  for (const group of groups) {
    group.body = group.lines.join("\n").trim();
    if (group.keep || CONSTRAINT.test(group.body)) group.keep = true;
    else group.score = [...new Set(group.body.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || [])]
      .filter(term => terms.has(term)).length;
  }
  const render = () => {
    const skipped = groups.filter(g => !g.keep).length;
    return skipped ? header + groups.filter(g => g.keep && g.body).map(g => g.body).join("\n\n") +
      "\n[Deferred " + skipped + " optional sections. Request full for details.]" : full;
  };
  const required = render();
  if (!fits(required)) {
    if (fits(full)) return result(full);
    throw Error("Required instructions exceed budget. Need " + estimateTokens(required) +
      " estimated tokens and " + required.length + " characters. Nothing loaded.");
  }
  // Expand for complex tasks and high-overlap examples. The target is soft.
  const target = Math.max(420, estimateTokens(required)) + Math.min(600, 50 * terms.size);
  for (const g of groups.filter(g => !g.keep).sort((a, b) => b.score - a.score).slice(0, 40)) {
    g.keep = true;
    const text = render();
    if (!fits(text) || (g.score < 2 && estimateTokens(text) > target)) g.keep = false;
  }
  const text = render();
  if (fits(full) && (estimateTokens(text) >= original || !groups.some(g => g.keep && g.body))) return result(full);
  if (!groups.some(g => g.keep && g.body)) throw Error("No instructions fit this budget.");
  return result(text, groups.filter(g => !g.keep).length);
}
