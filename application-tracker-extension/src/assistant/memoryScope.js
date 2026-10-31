import { isSalaryField, isDirectSalaryQuestion } from "./salaryMatch.js";

// This chooses only the initial scope shown in the learning preview. The user
// can still choose either scope before saving; short text alone is not proof
// that an answer applies to a different job.
const SELF_FACTS = new Set([
  "identity.full_name", "identity.preferred_name", "identity.surname", "identity.given_name",
  "contact.email", "contact.phone", "contact.linkedin", "contact.github", "contact.website",
  "identity.ancestral_home", "identity.student_origin", "identity.hukou",
  "common_answer.currentLocation", "common_answer.languageAbility"
]);

export function generalMemoryByDefault(item = {}) {
  const answer = typeof item.answer === "string" ? item.answer.trim() : "";
  if (!answer || answer.length > 60 || item.narrative || item.kind === "textarea" || item.sensitive
    || item.ruleConfidence !== "high" || item.needsSemanticReview) return false;
  if (item.entityId === "self") return SELF_FACTS.has(item.intent);
  // A fact about one identified past experience stays tied to that entity.
  // Unknown blocks and facts about family members must be scoped explicitly.
  if (/^education\.(?:master|bachelor)$/.test(item.entityId || "")) {
    return ["university", "degree", "major", "start_date", "graduation_date", "period"]
      .some((part) => item.intent === `${item.entityId}.${part}`);
  }
  if (/^experience\.[^.]+\.\d+$/.test(item.entityId || "")) {
    return ["company", "role", "start_date", "end_date", "period"]
      .some((part) => item.intent === `${item.entityId}.${part}`);
  }
  return false;
}

// The page may be Chinese while explicitly asking for an English name. Keep
// that answer's language when it is saved, including after a fill result was
// merged into the question in the learning preview.
export function learningLanguage(item = {}, fallback = "zh") {
  if (/^identity\.(?:full_name|preferred_name|surname|given_name)$/.test(item.baseIntent || item.intent || "")) {
    const label = String(item.label || "").normalize("NFKC");
    if (/英文|拼音|english|pinyin/i.test(label)) return "en";
    if (/中文|chinese/i.test(label)) return "zh";
    if (["zh", "en"].includes(item.fieldLanguage)) return item.fieldLanguage;
  }
  return item.language || fallback;
}

// Preserve the website's numeric salary unit as part of the remembered
// question. A bare answer such as "30" must not lose its 万元/年 context.
export function learningQuestion(item = {}) {
  const question = String(item.label || "");
  const unit = typeof item.constraints?.salaryUnit === "string" ? item.constraints.salaryUnit.trim() : "";
  const knownSalary = (item.baseIntent || item.intent) === "common_answer.expectedSalary" && isSalaryField({ label: question });
  // Bare 时薪 / 日薪 may not have a planner intent yet. Require a direct salary
  // title in that case; a stray unit alone must not relabel another question.
  if (!unit || !(knownSalary || isDirectSalaryQuestion(question))) return question;
  const compact = (value) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  return compact(question).includes(compact(unit)) ? question : `${question}（${unit}）`;
}
