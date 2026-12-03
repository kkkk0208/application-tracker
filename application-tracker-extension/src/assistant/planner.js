import { buildLocalProfileMemory } from "../aiProfileMemory.js";
import { optionMatch } from "./optionMatch.js";
import { dateFormatFor, formatDateValue, parseDateValue, validateDateValue } from "./dateValue.js";
import { splitName } from "./names.js";
import { entityLabel } from "./reconcile.js";
import { isSalaryField, isDirectSalaryQuestion, salaryAnswerFor, salaryQuestionsCompatible } from "./salaryMatch.js";
export { salaryAnswerFor, salaryQuestionsCompatible } from "./salaryMatch.js";

export const normalize = (v) => String(v ?? "").normalize("NFKC").replace(/[*＊:：]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
export const MEMORY_SCOPE_VERSION = 2;
const privateParameter = (name) => /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|auth(?:orization)?|api[_-]?key|key|secret|password|session(?:id)?|session[_-]?id|sid|code|state|nonce)$/i.test(name) || /(?:^|[_-])(?:token|secret|password)$/i.test(name);
const trackingParameter = (name) => /^(?:utm_.+|gclid|fbclid|msclkid)$/i.test(name);
function scopedQuery(query) {
  const params = new URLSearchParams(query);
  for (const name of [...params.keys()]) if (privateParameter(name) || trackingParameter(name)) params.delete(name);
  params.sort();
  return params.size ? `?${params}` : "";
}
export function scopeFor(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return "";
    const hash = parsed.hash.slice(1);
    let route = "";
    // Preserve SPA routes and business hash parameters; ordinary scroll anchors
    // do not identify an application and may contain opaque access tokens.
    if (/^!?\//.test(hash)) {
      const queryAt = hash.indexOf("?");
      route = "#" + (queryAt < 0 ? hash : hash.slice(0, queryAt) + scopedQuery(hash.slice(queryAt + 1)));
    } else if (hash.includes("=")) {
      const query = scopedQuery(hash.replace(/^\?/, ""));
      if (query) route = "#" + query.slice(1);
    }
    return parsed.origin + parsed.pathname + scopedQuery(parsed.search) + route;
  } catch { return ""; }
}
export function memoryScopeMatches(memory, url) {
  if (memory.scope === "global") return true;
  const scope = scopeFor(url);
  // Older page scopes discarded job IDs. Require a fresh explicit confirmation
  // instead of silently treating an old path-only scope as a verified boundary.
  return memory.scopeVersion === MEMORY_SCOPE_VERSION && !!scope && memory.scope === scope;
}
export const versionOf = (profile) => {
  // Chrome storage and runtime messaging may serialize object keys in different orders.
  const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonical(value[key])])) : value;
  const text = JSON.stringify(canonical(profile));
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}:${hash >>> 0}`;
};
export function factsFromProfile(profile, language) {
  // Read only: do not save, normalize, migrate or regenerate the user's stored profile.
  return buildLocalProfileMemory({ profile }).entries.filter((e) => !e.language || e.language === language).map((e) => ({
    id: e.key, label: e.label, value: e.value, category: e.category,
    entityId: e.key.startsWith("education.") ? e.key.split(".").slice(0, 2).join(".") : e.key.startsWith("experience.") ? e.key.split(".").slice(0, 3).join(".") : "self",
    language: e.language, sourceFields: e.sourceFields
  }));
}
// The page language decides facts, except explicit name questions such as
// 英文姓名 on a Chinese form. Those other-language names stay flagged, so AI
// catalogs and draft payloads (which filter by language) never include them.
export function pageFacts(profile, language) {
  const other = language === "en" ? "zh" : "en";
  const cross = factsFromProfile(profile, other).filter((fact) => /^identity\.(?:full_name|preferred_name)\./.test(fact.id)).map((fact) => ({ ...fact, crossLanguage: true }));
  return [...factsFromProfile(profile, language), ...cross];
}
// Remove a note only when every part is a known formatting/required marker.
// Unknown text, subjects and salary units change what is asked and stay intact.
const HARMLESS_NOTE = /^(?:(?:字数\s*[:：]?\s*)?(?:(?:不超过|最多|至多|限)\s*)?\d+\s*(?:个?字|words?|characters?)\s*(?:以内|以下)?|非必填|必填|选填|可选|optional|required|单选|多选|可多选|(?:日期\s*)?格式\s*[:：]?\s*(?:yyyy[-/.]m{1,2}(?:[-/.]d{1,2})?|d{1,2}[-/.]m{1,2}[-/.]yyyy)|yyyy[-/.]m{1,2}(?:[-/.]d{1,2})?|d{1,2}[-/.]m{1,2}[-/.]yyyy|英文|中文|english|chinese|拼音|pinyin)$/i;
const harmlessNote = (note) => String(note).split(/[,，;；、]/).every((part) => HARMLESS_NOTE.test(part.trim()));
export function cleanQuestion(value) {
  let text = String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().replace(/^[*\s]+/, "");
  text = text.replace(/^(?:第\s*\d{1,2}\s*题|q\s*\d{1,2}|\d{1,2}|[一二三四五六七八九十]{1,3})\s*[.、:)]\s*/i, "").replace(/^\(\s*\d{1,2}\s*\)\s*/, "");
  for (let round = 0; round < 3; round++) {
    const next = text.replace(/\s*\(([^()]*)\)[\s:*]*$/, (whole, note) => harmlessNote(note) ? "" : whole);
    if (next === text) break;
    text = next;
  }
  return text.replace(/[\s?:*]+$/, "").trim();
}
export function languageHint(label) {
  const text = String(label ?? "").normalize("NFKC");
  if (/英文|拼音|english|pinyin/i.test(text)) return "en";
  if (/中文|chinese/i.test(text)) return "zh";
  return "";
}
export const entityKind = (entityId = "") => /^education\./.test(entityId) ? "education" : /^experience\./.test(entityId) ? "experience" : "";
const rules = [
  ["contact.email", /^(?:(?:常用|联系|个人|本人)?(?:电子)?(?:邮箱|邮件)(?:地址)?|e-?mail(?: address)?)$/i],
  ["contact.phone", /^(?:phone(?: number)?|mobile(?: phone| number)?|cell ?phone(?: number)?|telephone(?: number)?|contact (?:number|phone)|(?:常用|联系|本人|个人)?(?:手机|移动电话)(?:号码|号)?|联系电话|电话(?:号码)?)$/i],
  ["contact.linkedin", /^(linkedin|linkedin (?:url|profile|profile url)|领英(?:链接|主页)?)$/i], ["contact.github", /^github$/i], ["contact.website", /^(?:website|personal website|portfolio|个人网站|个人主页|作品集)$/i],
  ["identity.full_name", /^(?:full name|name|legal name|full legal name|candidate name|applicant name|your name|姓名|中文姓名|真实姓名|申请人姓名|英文姓名|英文全名|姓名拼音|拼音姓名|chinese name|name in chinese|english full name|full name in english)$/i],
  ["identity.preferred_name", /^(?:preferred name|english name|英文名|英文名字)$/i],
  ["identity.surname", /^(?:姓|姓氏|surname|last name|family name)$/i], ["identity.given_name", /^(?:名|first name|given name|given names)$/i],
  ["identity.gender", /^(?:性别|gender|sex)$/i], ["identity.political_status", /^(?:政治面貌|political status)$/i],
  ["identity.ancestral_home", /^籍贯$/], ["identity.student_origin", /^(?:生源地|生源所在地)$/], ["identity.hukou", /^(?:户口所在地|户籍所在地|户籍)$/],
  ["preference.expected_city", /^(?:(?:期望|意向)(?:工作)?(?:城市|地点|工作地点)|工作地点意向|preferred (?:work )?(?:location|city))$/i],
  ["university", /^(?:(?:本科|硕士|研究生|毕业|就读|在读|所在|所读)?(?:学校|院校|高校|大学)(?:名称)?|(?:name of (?:the )?)?(?:university|institution|school|college)(?: name)?|(?:school|college) or university|university or (?:school|college)|(?:school|college)\/university|university\/(?:school|college))$/i],
  ["degree", /^(?:(?:最高|本科|硕士)?(?:学历|学位)(?:层次|名称)?|学历学位|degree(?: type| level| obtained)?|education level|level of education|highest degree)$/i],
  ["major", /^(?:(?:所学|主修|就读|本科|硕士)?专业(?:名称)?|主修|major|field of study|area of study|course of study|discipline)$/i],
  ["graduation_date", /^(?:(?:预计|预期)?毕业(?:日期|时间|年月|年份)|(?:expected |anticipated )?(?:graduation|completion) (?:date|year))$/i],
  ["start_date", /^(?:入学(?:日期|时间|年月)|(?:开始|起始)(?:日期|时间|年月)|start date|from|enrol(?:l)?ment date)$/i],
  ["end_date", /^(?:(?:结束|截止|离职)(?:日期|时间|年月)|end date|to)$/i],
  ["study_period", /^(?:在校时间|就读时间|学习时间|study period)$/i],
  ["company", /^(?:(?:实习|工作|所在|任职)?(?:公司|单位)(?:名称)?|雇主|company(?: name)?|employer(?: name)?|organi[sz]ation(?: name)?)$/i],
  ["role", /^(?:(?:实习|担任|所任|任职)?(?:职位|岗位|职务)(?:名称)?|role|position|job title|position title)$/i],
  ["description", /^(?:实习经历|(?:实习|工作)(?:内容|描述|职责)|职责描述|主要职责|岗位职责|主要工作(?:内容)?|经历描述|responsibilities|key responsibilities|duties|description|role description|job description|experience description|work description)$/i],
  ["period", /^(?:实习时间|工作时间|在职时间|起止时间|period|duration|dates)$/i],
  ["common_answer.visaSponsorship", /^(?:是否需要签证担保|签证担保|visa sponsorship)$/i], ["common_answer.rightToWork", /^(?:工作资格|工作许可|right to work|work authorization)$/i],
  ["common_answer.expectedSalary", /^(?:期望薪资|期望薪酬|期望年薪|期望月薪|期望待遇|薪资要求|expected salary|salary expectations?|desired salary)$/i],
  ["common_answer.earliestStartDate", /^(?:最早到岗日期|最早到岗时间|最早可到岗时间|到岗时间|可到岗时间|earliest start date|available start date)$/i],
  ["common_answer.currentLocation", /^(?:现居住地|现居住城市|现居城市|现居地|当前所在地|当前所在城市|目前所在城市|current location|current city|current address)$/i], ["common_answer.relocation", /^(?:是否接受搬迁|是否接受异地工作|relocation)$/i],
  ["common_answer.languageAbility", /^(?:语言能力|英语水平|外语水平|外语能力|language ability|language proficiency|language skills)$/i],
  ["common_answer.whyRole", /^(?:为什么申请(?:这个|该|此)?(?:岗位|职位)|why this (?:role|position|programme|program))\??$/i], ["common_answer.whyCompany", /^(?:为什么选择这家公司|为什么申请(?:这家|该|此)?公司|why this (?:company|firm))\??$/i],
  ["common_answer.selfIntroduction", /^(?:自我介绍|自我评价|个人简介|自我描述|introduce yourself|tell us about yourself|self.introduction)$/i],
  ["common_answer.visaSponsorship", /签证|sponsorship|\bvisa\b/i], ["common_answer.rightToWork", /工作资格|工作许可|right to work|authorized to work|work authorization/i],
  ["common_answer.expectedSalary", /期望薪资|薪酬|salary|compensation/i], ["common_answer.earliestStartDate", /到岗|入职|earliest start|notice period|available start/i],
  ["common_answer.currentLocation", /现居|当前所在地|current location|current address/i], ["common_answer.relocation", /搬迁|异地|relocat/i],
  ["common_answer.languageAbility", /语言能力|英语水平|language ability|language proficiency/i],
  ["common_answer.whyRole", /为什么.*岗位|为什么.*职位|why.*role|why.*position|why.*program/i], ["common_answer.whyCompany", /为什么.*(?:公司|我行|贵行|本行|贵司|我司|集团|银行)|why.*company|why.*firm|why.*bank/i],
  ["common_answer.selfIntroduction", /自我介绍|自我评价|introduce yourself|tell us about yourself|self.introduction/i]
];
const tentativeRules = [
  ["university", /学校|院校|university|institution|school|college/i],
  ["degree", /学历|学位|\bdegree\b|education level/i], ["major", /专业|主修|\bmajor\b|field of study/i],
  ["graduation_date", /毕业|graduation|completion date/i], ["start_date", /入学|start date|enrolment|enrollment/i]
];
const ENTITY_INTENTS = ["university", "degree", "major", "graduation_date", "start_date", "end_date", "study_period", "company", "role", "description", "period"];
// Levels the profile does not store; their sections must never borrow
// bachelor's or master's facts by page order.
const OUTSIDE_PROFILE_LEVEL = /博士|phd|doctor|高中|中学|high school|secondary school|专科|大专|中专/i;
export function intentFitsQuestion(field, intent) {
  const label = normalize(field.label);
  if (/\.(?:university|degree|major|graduation_date|start_date|end_date|period)$/.test(intent) && /^education\./.test(intent) && /所在地|地址|城市|国家|省份|排名|成绩|绩点|分数|编号|代码|是否|等级|address|location|city|country|province|rank|grade|gpa|score|number|code|whether/i.test(label)) return false;
  if (/^education\./.test(intent) && OUTSIDE_PROFILE_LEVEL.test(`${label} ${normalize(field.group)}`)) return false;
  if (/父亲|father|母亲|mother|家属|family member|紧急联系人|emergency contact/i.test(label) && !field.entityId?.startsWith("family.")) return false;
  return true;
}
export function bindingKeyFor(field, kind, splitGroups) {
  const key = `${field.groupId}#${kind}`;
  return splitGroups?.has(key) ? `${key}#${normalize(field.section)}` : key;
}
// One page-level group may hold several headed blocks (Work Experience 1/2).
// Split it by heading only when at least two headings each carry an anchor
// question, so nested headings inside one real block are never separated.
export function splitGroupsFor(fields = []) {
  const sections = new Map();
  for (const field of fields) {
    const meaning = interpretField(field, fields);
    const kind = entityKind(meaning.baseEntityId);
    if (!kind || !field.section) continue;
    const key = `${field.groupId}#${kind}`;
    if (!sections.has(key)) sections.set(key, new Map());
    const anchored = meaning.baseIntent === (kind === "education" ? "university" : "company");
    const bySection = sections.get(key);
    bySection.set(field.section, bySection.get(field.section) || anchored);
  }
  return new Set([...sections].filter(([, bySection]) => [...bySection.values()].filter(Boolean).length >= 2).map(([key]) => key));
}
const EXPERIENCE_CONTEXT = /实习|工作经历|internship|work experience|employment/;
const WORKING_EXPERIENCE_HEADING = /^working experience(?: \d+)?$/;

function blockHeading(field, label = normalize(field.label), cleaned = normalize(cleanQuestion(field.label))) {
  // A fieldset legend can be the question itself instead of a block heading.
  const group = normalize(field.group);
  return group !== label && group !== cleaned ? group : "";
}

function hasWorkingExperienceHeading(section, group, context) {
  return !EXPERIENCE_CONTEXT.test(context)
    && (WORKING_EXPERIENCE_HEADING.test(section) || WORKING_EXPERIENCE_HEADING.test(group));
}

export function interpretField(field, fields = [], bindings = {}, options = {}) {
  const label = normalize(field.label);
  const cleaned = normalize(cleanQuestion(field.label));
  const blockGroup = blockHeading(field, label, cleaned);
  const section = normalize(field.section);
  const context = normalize(`${section} ${blockGroup}`);
  let entityId = "self";
  const subjectText = `${label} ${context}`;
  if (/父亲|father|母亲|mother|家庭|family|紧急联系人|emergency contact/.test(subjectText)) entityId = /父亲|father/.test(subjectText) ? "family.father" : /母亲|mother/.test(subjectText) ? "family.mother" : "family.unknown";
  const anchored = (text) => rules.find(([, pattern]) => pattern.source.startsWith("^") && pattern.test(text));
  const loose = (text) => rules.find(([, pattern]) => !pattern.source.startsWith("^") && pattern.test(text));
  const direct = anchored(label) || (cleaned !== label ? anchored(cleaned) : undefined) || loose(label) || (cleaned !== label ? loose(cleaned) : undefined);
  let intent = direct?.[0] || tentativeRules.find(([, pattern]) => pattern.test(label))?.[0] || "";
  let ruleConfidence = direct?.[1].source.startsWith("^") ? "high" : intent ? "low" : "none";
  if (isDirectSalaryQuestion(field.label)) { intent = "common_answer.expectedSalary"; ruleConfidence = "high"; }
  if (/民族|ethnicity|出生|birth|身份证|national id|奖惩|处分|disciplin|award|证书|certificat|研究|research/.test(label)) intent = "";
  const baseIntent = intent;
  const education = /学校|教育|学历|本科|硕士|学士|education|bachelor|master|university|college/.test(context) || ["university", "degree", "major", "graduation_date", "study_period"].includes(intent);
  const experienceQuestion = !intent || ENTITY_INTENTS.includes(intent) || intent === "common_answer.expectedSalary" && ruleConfidence === "low";
  const experience = EXPERIENCE_CONTEXT.test(context) || ["company", "role", "description", "period"].includes(intent)
    || experienceQuestion && hasWorkingExperienceHeading(section, blockGroup, context);
  const explicitFor = (kind) => {
    if (!kind) return "";
    const own = bindings[bindingKeyFor(field, kind, options.splitGroups)];
    if (own && entityKind(own) === kind) return own;
    // Older sessions keyed bindings by group only. Apply them only to fields of
    // the same kind, so choosing an internship never rebinds e-mail or phone.
    const legacy = bindings[field.groupId];
    return entityKind(legacy) === kind ? legacy : "";
  };
  let visualGroupUnresolved = false;
  if (entityId === "self" && education) {
    const peers = fields.filter((f) => /学校|院校|university|institution|school/i.test(f.label));
    // A degree word in a heading shared by several blocks ("本科及以上",
    // "请从本科开始填写") describes the list, not one block.
    const blockKey = (peer) => bindingKeyFor(peer, "education", options.splitGroups);
    const sharedSection = Boolean(field.section) && new Set(peers.filter((f) => f.section === field.section).map(blockKey)).size > 1;
    const degreeText = sharedSection ? `${label} ${blockGroup}` : `${label} ${context}`;
    // A partial visual observation establishes only that field's degree level.
    // Do not mix it with default master's facts for unobserved sibling fields.
    const visualPeer = fields.some((f) => blockKey(f) === blockKey(field) && f.visualEvidence && /本科|学士|硕士|研究生|undergraduate|bachelor|postgraduate|master/i.test(`${f.label} ${f.section} ${f.group}`));
    visualGroupUnresolved = visualPeer && !/本科|学士|硕士|研究生|undergraduate|bachelor|postgraduate|master/.test(degreeText) && !explicitFor("education");
    entityId = /本科|学士|undergraduate|bachelor/.test(degreeText) ? "education.bachelor" : /硕士|研究生|postgraduate|master/.test(degreeText) ? "education.master" : visualGroupUnresolved ? "education.unknown" : new Set(peers.map(blockKey)).size <= 1 ? "education.master" : "education.unknown";
  } else if (entityId === "self" && experience) entityId = "experience.unknown";
  const baseEntityId = entityId;
  const kind = entityKind(baseEntityId);
  const bindingKey = kind ? bindingKeyFor(field, kind, options.splitGroups) : "";
  const explicit = explicitFor(kind);
  const auto = kind && !explicit && !visualGroupUnresolved ? options.auto?.[bindingKey] || "" : "";
  // Screenshot refresh relies on knowing the user bound this group at all,
  // even for a field whose DOM label alone does not reveal its kind yet.
  const groupBound = Boolean(bindings[field.groupId]) || Object.keys(bindings).some((key) => key.startsWith(`${field.groupId}#`) && bindings[key]);
  entityId = explicit || auto || entityId;
  if (ENTITY_INTENTS.includes(intent)) {
    let part = intent === "study_period" ? "period" : intent;
    if (part === "end_date" && entityKind(entityId) === "education") part = "graduation_date";
    intent = `${entityId}.${part}`;
  }
  if (intent && entityId.startsWith("family") && !intent.startsWith(`${entityId}.`)) intent = `${entityId}.${intent}`;
  if (!intentFitsQuestion({ ...field, entityId }, intent)) intent = "";
  if (field.contextConflicts?.length && !explicit) ruleConfidence = "low";
  if (!intent) ruleConfidence = "none";
  return { intent, baseIntent: intent ? baseIntent : "", entityId, baseEntityId, bindingKey, bindingExplicit: Boolean(explicit) || groupBound, bindingAuto: Boolean(auto), fieldLanguage: languageHint(field.label), visualGroupUnresolved, ruleConfidence, needsSemanticReview: ruleConfidence !== "high", sensitive: /visa|rightToWork|Salary|earliestStartDate/.test(intent) || entityId.startsWith("family") || /证件|身份证|出生|民族|性别|national id|birth|ethnicity|gender/i.test(label), narrative: /whyRole|whyCompany|selfIntroduction|description/.test(intent) || field.kind === "textarea" };
}
export function validateValue(field, value) {
  if (!field.supported) return field.reason || "此字段暂不支持";
  if (typeof value !== "string" || !value.trim()) return "请补充答案";
  if (field.constraints?.maxLength && value.length > field.constraints.maxLength) return "答案超过网页字数限制";
  if (field.kind === "cascader") {
    let path;
    try { path = JSON.parse(value); } catch { return "请填写从上级到下级的选项路径数组"; }
    if (!Array.isArray(path) || !path.length || !path.every((part) => typeof part === "string" && part.trim())) return "请填写完整的级联选项路径";
  }
  if (field.options?.length && field.kind !== "cascader") {
    let values;
    try { values = field.constraints?.multiple ? JSON.parse(value) : [value]; } catch { return "请从选项中选择"; }
    if (!Array.isArray(values) || !values.length || new Set(values).size !== values.length) return "选项格式不正确";
    if (values.some((v) => !optionMatch(field.options, v))) return "未找到唯一匹配选项";
  }
  if (field.kind === "date") return validateDateValue(field, value);
  if (field.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) return "需要完整且有效的年月日";
  if (field.type === "month" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return "需要 YYYY-MM 格式";
  if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "邮箱格式不正确";
  if (field.type === "number" && (!Number.isFinite(Number(value)) || (field.constraints.min && Number(value) < Number(field.constraints.min)) || (field.constraints.max && Number(value) > Number(field.constraints.max)))) return "数值不在网页允许范围内";
  return "";
}
export function answerForFact(field, value) {
  let result = value;
  if (field.kind === "date" && field.dateRange) {
    const range = parsePeriod(value);
    const format = dateFormatFor(field);
    const parts = range?.start && range?.end ? [formatDateValue(range.start, format), formatDateValue(range.end, format)] : [];
    if (parts.length && parts.every(Boolean)) result = JSON.stringify(parts);
  } else if (field.kind === "date" && !field.dateRange) {
    result = formatDateValue(value, dateFormatFor(field)) || value;
  } else if (field.datePart) {
    const match = String(value).match(/^(\d{4})[-./](\d{1,2})(?:[-./](\d{1,2}))?$/);
    if (!match) return "";
    const part = match[{ year: 1, month: 2, day: 3 }[field.datePart]];
    if (!part) return "";
    result = String(Number(part));
    const matches = field.options.filter((op) => !op.disabled && /^\d+[年月日]?$/.test(op.text) && Number(op.text.replace(/[年月日]/g, "")) === Number(part));
    if (matches.length === 1) result = matches[0].text;
  } else if (field.type === "month" && /^\d{4}[-./]\d{1,2}$/.test(value)) {
    const [year, month] = value.split(/[-./]/); result = `${year}-${month.padStart(2, "0")}`;
  }
  if (field.options?.length && !field.constraints?.multiple && field.kind !== "cascader") {
    const option = optionMatch(field.options, result);
    if (option) result = option.text;
  }
  return result;
}
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
// Reads a free-text period like 2025.06-2025.08, 2025年6月至今 or Jun 2025 – Aug 2025.
export function parsePeriod(value) {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFKC");
  const tokens = [];
  const pattern = /(\d{4})\s*[-/.年]\s*(\d{1,2})(?!\d)(?:\s*[-/.月]\s*(\d{1,2})(?!\d)\s*日?)?\s*月?|(?<![\d])(\d{1,2})\s*[/.]\s*(\d{4})(?!\d)|\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{4})/gi;
  for (const match of text.matchAll(pattern)) {
    const [year, month, day] = match[1] ? [match[1], match[2], match[3]] : match[5] ? [match[5], match[4], ""] : [match[7], String(MONTHS[match[6].toLowerCase().slice(0, 4)] || MONTHS[match[6].toLowerCase().slice(0, 3)]), ""];
    const candidate = `${year}-${String(month).padStart(2, "0")}${day ? `-${String(day).padStart(2, "0")}` : ""}`;
    if (parseDateValue(candidate)) tokens.push(candidate);
  }
  const open = /至今|现在|目前|present|now|current|today/i.test(text);
  if (tokens.length === 2) return { start: tokens[0], end: tokens[1] };
  if (tokens.length === 1 && open) return { start: tokens[0], end: "" };
  return null;
}
// Facts computed from existing profile values for local matching only. They
// never enter AI catalogs or draft payloads, which keep using profile facts.
export function derivedFacts(facts = []) {
  const result = [];
  const ids = new Set(facts.map((fact) => fact.id));
  for (const fact of facts) {
    const period = /^(experience\.[^.]+\.(\d+))\.period$/.exec(fact.id);
    if (period) {
      const range = parsePeriod(fact.value);
      const number = Number(period[2]) + 1;
      for (const [part, value, name] of [["start_date", range?.start, "开始时间"], ["end_date", range?.end, "结束时间"]]) {
        if (value && !ids.has(`${period[1]}.${part}`)) result.push({ id: `${period[1]}.${part}`, label: `实习 ${number} ${name}`, value, category: "experience", entityId: fact.entityId, language: "", sourceFields: fact.sourceFields, derived: "date" });
      }
    }
    const name = /^identity\.full_name\.(zh|en)$/.exec(fact.id);
    if (name) {
      for (const part of ["surname", "given_name"]) {
        const value = splitName(fact.value, part);
        if (value) result.push({ id: `identity.${part}.${name[1]}`, label: name[1] === "zh" ? (part === "surname" ? "姓" : "名") : (part === "surname" ? "Surname" : "Given name"), value, category: "identity", entityId: "self", language: name[1], sourceFields: fact.sourceFields, derived: "name", ...(fact.crossLanguage ? { crossLanguage: true } : {}) });
      }
    }
  }
  for (const level of ["master", "bachelor"]) {
    const start = facts.find((fact) => fact.id === `education.${level}.start_date`);
    const end = facts.find((fact) => fact.id === `education.${level}.graduation_date`);
    const from = parseDateValue(start?.value ?? ""), to = parseDateValue(end?.value ?? "");
    const show = (date) => `${date.year}.${String(date.month).padStart(2, "0")}${date.day ? `.${String(date.day).padStart(2, "0")}` : ""}`;
    if (from && to && !ids.has(`education.${level}.period`)) result.push({ id: `education.${level}.period`, label: level === "master" ? "硕士在校时间" : "本科在校时间", value: `${show(from)}-${show(to)}`, category: "education", entityId: `education.${level}`, language: "", sourceFields: [...(start.sourceFields || []), ...(end.sourceFields || [])], derived: "date" });
  }
  return result;
}
const BLOCK_CONTEXT = { education: /教育|学历|学校|education|academic/i, experience: /实习|工作经历|工作经验|internship|work experience|employment|professional experience/i };
const BLOCK_ANCHOR = { education: "university", experience: "company" };
const CHRONOLOGICAL = /从本科|由低到高|按时间顺序|时间先后|chronolog|oldest first/i;
const hasExperienceGroupingConflict = (block) => block.workingExperienceHeading
  && [...block.experienceAnchors.values()].some((ids) => ids.size > 1);

function experienceAnchor(field, meaning) {
  if (meaning.ruleConfidence !== "high" || ["none", "placeholder"].includes(field.labelSource)) return "";
  const intent = meaning.baseIntent;
  if (intent === "company") return intent;
  // A set of year/month/day controls is one date, rather than several dates.
  return !field.datePart && !field.dateRange && field.type !== "time" && ["start_date", "end_date"].includes(intent) ? intent : "";
}

// Education and internship blocks on the page, in page order. Each block is
// what one "经历对应" choice covers.
export function experienceBlocks(fields = [], meanings = []) {
  const blocks = new Map();
  fields.forEach((field, index) => {
    const meaning = meanings[index];
    const kind = entityKind(meaning?.baseEntityId);
    if (!kind || !meaning.bindingKey) return;
    if (!blocks.has(meaning.bindingKey)) blocks.set(meaning.bindingKey, { key: meaning.bindingKey, kind, groupId: field.groupId, section: field.section || "", group: field.group || "", fieldIds: [], entities: new Set(), intents: [], values: [], text: "", visual: false, workingExperienceHeading: false, experienceAnchors: new Map() });
    const block = blocks.get(meaning.bindingKey);
    if (kind === "experience") {
      const section = normalize(field.section), group = blockHeading(field);
      block.workingExperienceHeading ||= hasWorkingExperienceHeading(section, group, `${section} ${group}`);
      const anchor = experienceAnchor(field, meaning);
      if (anchor) {
        if (!block.experienceAnchors.has(anchor)) block.experienceAnchors.set(anchor, new Set());
        block.experienceAnchors.get(anchor).add(field.fieldId);
      }
    }
    block.fieldIds.push(field.fieldId);
    block.entities.add(meaning.baseEntityId);
    if (meaning.baseIntent) block.intents.push(meaning.baseIntent);
    if (field.value && meaning.baseIntent) block.values.push([meaning.baseIntent, field.value, field]);
    block.text += ` ${field.label} ${field.group || ""}`;
    block.visual ||= meaning.visualGroupUnresolved === true;
  });
  return [...blocks.values()];
}
// Build stable page-order slots before applying explicit choices. Selecting
// unknown leaves a hole; moving a known entry can swap with an automatic slot.
// School/company/degree anchors pin identity. Other values only check conflicts.
export function autoBindings(fields = [], meanings = [], facts = [], bindings = {}, blocks = experienceBlocks(fields, meanings)) {
  const result = {};
  const local = [...facts, ...derivedFacts(facts)];
  for (const kind of ["education", "experience"]) {
    const unknown = `${kind}.unknown`;
    const entities = kind === "education" ? ["education.master", "education.bachelor"].filter((id) => facts.some((fact) => fact.entityId === id))
      : [...new Set(facts.filter((fact) => entityKind(fact.entityId) === kind && !fact.entityId.endsWith(".unknown")).map((fact) => fact.entityId))];
    const own = blocks.filter((block) => block.kind === kind);
    const explicitOf = (block) => hasExperienceGroupingConflict(block) ? ""
      : [bindings[block.key], bindings[block.groupId]].find((entity) => entityKind(entity) === kind) || "";
    const identityIntent = (intent) => intent === BLOCK_ANCHOR[kind] || kind === "education" && intent === "degree";
    const hitsFor = ([intent, value, field]) => {
      const part = kind === "education" && intent === "end_date" ? "graduation_date" : intent === "study_period" ? "period" : intent;
      return entities.filter((entity) => local.some((fact) => fact.entityId === entity && fact.id.replace(/\.(?:zh|en)$/, "") === `${entity}.${part}`
        && normalize(answerForFact(field, fact.value)) === normalize(value)));
    };
    const valuesFit = (block, entity) => block.values.every((entry) => hitsFor(entry).includes(entity));
    const pins = new Map(), excluded = new Set(), ambiguous = new Set();
    let unresolvedIdentity = false;
    for (const block of own) {
      const explicit = explicitOf(block);
      if (OUTSIDE_PROFILE_LEVEL.test(`${block.section} ${block.text}`)) { excluded.add(block.key); continue; }
      const repeatedAnchor = block.intents.filter((intent) => intent === BLOCK_ANCHOR[kind]).length > 1;
      if (repeatedAnchor || hasExperienceGroupingConflict(block)) {
        ambiguous.add(block.key);
        if (!explicit || explicit.endsWith(".unknown")) unresolvedIdentity = true;
        continue;
      }
      const named = [...block.entities].filter((id) => !id.endsWith(".unknown"));
      const explicitLevel = kind === "education" && /本科|学士|硕士|研究生|undergraduate|bachelor|postgraduate|master/i.test(`${block.section} ${block.text}`);
      const anchors = block.values.filter(([intent]) => identityIntent(intent));
      if (anchors.length && (!explicit || explicit.endsWith(".unknown"))) {
        const candidates = entities.filter((entity) => anchors.every((entry) => hitsFor(entry).includes(entity)));
        if (candidates.length === 1 && (!explicitLevel || !named.length || named.includes(candidates[0])) && valuesFit(block, candidates[0])) pins.set(block.key, candidates[0]);
        else { ambiguous.add(block.key); unresolvedIdentity = true; }
      } else if (explicitLevel && named.length === 1) {
        if (!explicit && !valuesFit(block, named[0])) { ambiguous.add(block.key); unresolvedIdentity = true; }
        else pins.set(block.key, named[0]);
      }
    }
    // Duplicate exact anchors are still ambiguous; neither block borrows facts.
    for (const [key, entity] of [...pins]) {
      if ([...pins].some(([other, value]) => other !== key && value === entity)) {
        ambiguous.add(key); unresolvedIdentity = true;
      }
    }
    for (const key of ambiguous) pins.delete(key);
    const slots = new Map(pins);
    const used = new Set(pins.values());
    const order = kind === "education" && own.some((block) => CHRONOLOGICAL.test(block.section)) ? [...entities].reverse() : entities;
    const positional = own.filter((block) => !pins.has(block.key) && !excluded.has(block.key) && !ambiguous.has(block.key) && !block.visual
      && (block.workingExperienceHeading || BLOCK_CONTEXT[kind].test(`${block.section} ${block.group}`) || kind === "education" && own.length === 1 && block.entities.has("education.master"))
      && (block.intents.includes(BLOCK_ANCHOR[kind]) || kind === "education" && own.length === 1));
    if (!unresolvedIdentity) {
      // Explicit unknowns participate here, retaining their original slot.
      for (const block of positional) {
        const next = order.find((entity) => !used.has(entity));
        if (!next) break;
        slots.set(block.key, next); used.add(next);
      }
      for (const block of positional) {
        const target = slots.get(block.key);
        if (target && !explicitOf(block) && !valuesFit(block, target)) { unresolvedIdentity = true; break; }
      }
    }
    // An unknown or conflicting existing identity makes the whole list's
    // ordering uncertain. Keep only exact anchors and explicit user choices.
    if (unresolvedIdentity) for (const block of positional) slots.delete(block.key);
    for (const block of own) {
      const target = explicitOf(block);
      if (!target || target.endsWith(".unknown")) continue;
      const previous = slots.get(block.key) || unknown;
      const other = own.find((candidate) => candidate !== block && slots.get(candidate.key) === target && !explicitOf(candidate) && !pins.has(candidate.key));
      if (other) slots.set(other.key, previous);
      slots.set(block.key, target);
    }
    for (const block of own) result[block.key] = explicitOf(block) || slots.get(block.key) || unknown;
  }
  return result;
}
const questionKey = (text) => normalize(cleanQuestion(text));
export function salaryValueFitsQuestion(field, value) {
  return salaryAnswerFor(field, value).ok;
}
const memorySalaryUnit = (memory) => memory.constraints?.salaryUnit || memory.salaryUnit || "";
// A broad intent alone cannot establish equivalent language, salary period,
// tax basis, currency or amount units. Reuse this guard in local and AI paths.
export function memoryQuestionCompatible(memory, field, language = "zh") {
  const own = interpretField(field);
  const remembered = interpretField({ ...field, label: memory.question, section: memory.section || field.section, group: memory.group || field.group });
  if (/^identity\.(?:full_name|preferred_name|surname|given_name)$/.test(own.baseIntent || remembered.baseIntent)) {
    const wanted = languageHint(field.label) || language;
    if (memory.language !== wanted || (languageHint(memory.question) || memory.language || language) !== wanted) return false;
  }
  const salary = isSalaryField(field) || isSalaryField({ label: memory.question, constraints: { salaryUnit: memorySalaryUnit(memory) } });
  return !salary || (typeof memory.answer === "string"
    ? salaryAnswerFor(field, memory.answer, { question: memory.question, salaryUnit: memorySalaryUnit(memory) }).ok
    : salaryQuestionsCompatible(field, memory.question, memorySalaryUnit(memory)).ok);
}
function sameAskedFact(memory, field, meaning, language) {
  if (!memoryQuestionCompatible(memory, field, language)) return false;
  if (questionKey(memory.question) === questionKey(field.label)) return true;
  if (meaning.ruleConfidence !== "high" || !meaning.baseIntent) return false;
  const remembered = interpretField({ ...field, label: memory.question, section: memory.section || field.section, group: memory.group || field.group });
  return remembered.ruleConfidence === "high" && remembered.baseIntent === meaning.baseIntent;
}
export function preparePlan(snapshot, facts, memories = [], language = "zh", bindings = {}) {
  const fields = snapshot.fields;
  const splitGroups = splitGroupsFor(fields);
  const base = fields.map((field) => interpretField(field, fields, {}, { splitGroups }));
  const blocks = experienceBlocks(fields, base);
  const groupingConflicts = new Set(blocks.filter(hasExperienceGroupingConflict).map((block) => block.key));
  const auto = autoBindings(fields, base, facts, bindings, blocks);
  const local = [...facts, ...derivedFacts(facts)];
  return fields.map((field, index) => {
    const unbound = base[index];
    if (groupingConflicts.has(unbound.bindingKey)) {
      return { ...field, ...unbound, experienceGroupingConflict: true, supported: false,
        answer: "", source: "", factIds: [], selected: false, status: field.value ? "filled" : "unsupported",
        reason: "网页的多段工作经历没有分开识别，请定位后在网页手动填写" };
    }
    const meaning = interpretField(field, fields, bindings, { splitGroups, auto });
    const unresolved = meaning.entityId.endsWith(".unknown") && !meaning.visualGroupUnresolved;
    const item = { ...field, ...meaning, answer: "", source: "", factIds: [], selected: false, status: !field.supported ? "unsupported" : field.value ? "filled" : "missing", reason: meaning.visualGroupUnresolved ? "截图仅确认了同组部分题目的学历，请核对此题或指定对应经历" : field.reason || (unresolved && field.supported ? "还没确定对应哪段经历，请在上方「经历对应」选择" : "资料中没有明确答案") };
    if (!field.supported || field.value) return item;
    const wanted = meaning.fieldLanguage || language;
    const salaryField = meaning.baseIntent === "common_answer.expectedSalary" || isSalaryField(field);
    const matched = local.filter((f) => !meaning.needsSemanticReview && meaning.intent && (f.id === meaning.intent || f.id === `${meaning.intent}.${wanted}`) && f.entityId === meaning.entityId);
    const fact = matched.length === 1 ? matched[0] : null;
    const salaryFact = fact && salaryField ? salaryAnswerFor(field, fact.value) : null;
    if (salaryFact && !salaryFact.ok) item.reason = salaryFact.reason;
    if (fact && (!salaryFact || salaryFact.ok)) {
      item.answer = answerForFact(field, salaryFact ? salaryFact.answer : fact.value);
      item.source = `个人信息 · ${fact.label}`;
      item.factIds = [fact.id];
      // Split names and other-language names depend on name order conventions.
      item.status = meaning.sensitive || meaning.narrative || field.kind === "custom-select" || fact.derived === "name" || fact.crossLanguage ? "review" : "ready";
      item.reason = salaryFact ? salaryFact.reason : meaning.bindingAuto ? `按页面顺序对应「${entityLabel(meaning.entityId)}」，可在上方修改` : meaning.entityId === "education.master" ? "使用硕士资料，请核对教育分组" : "来自现有个人信息";
    } else {
      // Explicit name questions can request a different language from the page.
      // Keep every other memory under the existing page-language boundary.
      const memoryLanguage = /^identity\.(?:full_name|preferred_name|surname|given_name)$/.test(meaning.baseIntent) ? wanted : language;
      const possible = memories.filter((m) => m.confirmed && m.language === memoryLanguage && m.entityId === meaning.entityId && typeof m.answer === "string" && m.answer.trim());
      const checked = possible.map((memory) => {
        const salary = salaryField && isSalaryField({ label: memory.question, constraints: { salaryUnit: memorySalaryUnit(memory) } })
          ? salaryAnswerFor(field, memory.answer, { question: memory.question, salaryUnit: memorySalaryUnit(memory) }) : null;
        return { memory, salary };
      });
      if (!salaryFact && salaryField) {
        const failed = checked.find(({ salary }) => salary && !salary.ok);
        if (failed) item.reason = failed.salary.reason;
      }
      const usable = checked.filter(({ memory, salary }) => (!salary || salary.ok) && sameAskedFact(memory, field, meaning, language))
        .map(({ memory, salary }) => salary ? { ...memory, answer: salary.answer } : memory);
      const matches = usable.filter((m) => memoryScopeMatches(m, snapshot.url));
      if (matches.length === 1) {
        item.answer = matches[0].answer;
        item.source = "已确认问答记忆";
        item.memoryId = matches[0].id;
        item.memoryVersion = matches[0].updatedAt;
        item.needsSemanticReview = false;
        item.status = "review";
        item.reason = "请核对答案是否仍适用于本次申请";
      } else if (matches.length > 1) item.reason = "记忆存在多个答案，请人工选择";
      else {
        // An answer saved for another job link is only offered, never added to
        // the fill batch. Long answers usually name another company.
        const answers = [...new Set(usable.map((m) => m.answer))];
        const memory = answers.length === 1 && !meaning.narrative && answers[0].length <= 200 ? usable.find((m) => m.answer === answers[0]) : null;
        const offered = memory ? answerForFact(field, memory.answer) : "";
        if (memory && offered && !validateValue(item, offered)) {
          item.memorySuggestion = { memoryId: memory.id, memoryVersion: memory.updatedAt, answer: offered };
          item.reason = "别的岗位存过这个答案，确认适用后可直接使用";
        }
      }
    }
    if (item.answer) {
      const error = validateValue(item, item.answer);
      if (error) { item.status = "review"; item.reason = error; }
      item.selected = item.status === "ready" && !error;
    }
    return item;
  });
}
export function eligibleFacts(item, facts) {
  if (item.entityId.includes("unknown") || item.needsSemanticReview) return [];
  return facts.filter((f) => {
    if (item.intent && f.entityId === item.entityId && (f.id === item.intent || f.id.startsWith(`${item.intent}.`))) return true;
    if (item.narrative && /whyRole|whyCompany|selfIntroduction/.test(item.intent)) return ["education", "experience"].includes(f.category);
    return item.narrative && /description/.test(item.intent) && f.entityId === item.entityId;
  });
}
export function acceptAiItems(raw, plan, facts) {
  const items = Array.isArray(raw?.items) ? raw.items : [];
  const counts = new Map();
  for (const item of items) counts.set(item.fieldId, (counts.get(item.fieldId) || 0) + 1);
  const accepted = [];
  const errors = [];
  for (const proposal of items) {
    const item = plan.find((p) => p.fieldId === proposal.fieldId);
    const reject = (reason) => errors.push({ fieldId: proposal.fieldId, reason });
    if (!item || counts.get(proposal.fieldId) !== 1 || !item.supported || item.value || item.edited) { reject("字段未知、重复、已有内容或已被编辑"); continue; }
    const allowed = eligibleFacts(item, facts);
    if (proposal.entityId !== item.entityId || !Array.isArray(proposal.factIds) || !proposal.factIds.length || proposal.factIds.some((id) => !allowed.some((f) => f.id === id))) { reject("来源不足或主体不匹配"); continue; }
    let answer;
    if (proposal.kind === "fact") {
      if (proposal.factIds.length !== 1) { reject("直接事实必须引用唯一资料"); continue; }
      const fact = allowed.find((f) => f.id === proposal.factIds[0]);
      const salary = isSalaryField(item) || fact.id.startsWith("common_answer.expectedSalary") ? salaryAnswerFor(item, fact.value) : null;
      if (salary && !salary.ok) { reject(salary.reason); continue; }
      answer = answerForFact(item, salary ? salary.answer : fact.value);
    } else if (proposal.kind === "option") {
      const option = item.options.find((op) => op.id === proposal.optionId && !op.disabled);
      if (!option || item.constraints.multiple) { reject("选项不存在或不是单选题"); continue; }
      if (isSalaryField(item) || allowed.some((fact) => fact.id.startsWith("common_answer.expectedSalary"))) {
        const fact = proposal.factIds.length === 1 ? allowed.find((entry) => entry.id === proposal.factIds[0]) : null;
        const salary = fact ? salaryAnswerFor(item, fact.value) : null;
        if (!salary?.ok) { reject(salary?.reason || "薪资选项需要唯一、口径明确的资料"); continue; }
        if (optionMatch(item.options, salary.answer) !== option) { reject("薪资选项与资料不是整段相同，不能按区间或子串猜测"); continue; }
      }
      answer = option.text;
    } else if (proposal.kind === "draft" && item.narrative) {
      if (allowed.some((fact) => fact.id.startsWith("common_answer.expectedSalary"))) { reject("薪资金额只能引用口径明确的资料，不能由草稿生成"); continue; }
      answer = proposal.text;
    }
    else { reject("此字段不允许生成自由文本事实"); continue; }
    const error = validateValue(item, answer);
    if (error) { reject(error); continue; }
    accepted.push({ fieldId: item.fieldId, answer, factIds: proposal.factIds, status: "review", selected: false, source: "AI 草稿 · " + proposal.factIds.map((id) => facts.find((f) => f.id === id).label).join("、"), reason: "请核对后选中填写" });
  }
  return { accepted, errors };
}
