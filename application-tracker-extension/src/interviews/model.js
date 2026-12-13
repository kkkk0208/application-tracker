import { createId } from "../model.js";

export const INTERVIEW_ROUNDS = Object.freeze([
  "ai_interview", "phone_screen", "first", "second", "third", "final",
  "hr", "superday", "assessment_centre", "group", "other"
]);

function invalid(field, reason) {
  throw new Error(`${field}：${reason}`);
}

function plainObject(value, field) {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    invalid(field, "应为对象");
  }
}

function string(value, field) {
  if (typeof value !== "string") invalid(field, "应为文本");
}

function nonempty(value, field) {
  if (typeof value !== "string" || !value.trim()) invalid(field, "请填写非空文本");
}

function integer(value, field) {
  if (!Number.isSafeInteger(value)) invalid(field, "应为整数");
}

function nonnegative(value, field) {
  integer(value, field);
  if (value < 0) invalid(field, "应大于或等于 0");
}

function positive(value, field) {
  integer(value, field);
  if (value < 1) invalid(field, "应大于或等于 1");
}

function boolean(value, field) {
  if (typeof value !== "boolean") invalid(field, "应为布尔值");
}

const nullable = (check) => (value, field) => {
  if (value !== null) check(value, field);
};

const oneOf = (values) => (value, field) => {
  if (!values.includes(value)) invalid(field, "取值不在支持范围内");
};

const listOf = (check) => (value, field) => {
  if (!Array.isArray(value)) invalid(field, "应为列表");
  for (const [index, item] of value.entries()) check(item, `${field}[${index}]`);
};

const fieldsOf = (rules) => (value, field) => {
  plainObject(value, field);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(rules, key)) invalid(field, `包含未知字段 ${key}`);
  }
  for (const [key, check] of Object.entries(rules)) {
    if (!Object.hasOwn(value, key)) invalid(field, `缺少字段 ${key}`);
    check(value[key], `${field}.${key}`);
  }
};

function calendarDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, "请使用 YYYY-MM-DD");
  const day = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) invalid(field, "日期不存在");
}

function time(value, field) {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid(field, "请使用 24 小时制 HH:mm");
}

function instant(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || Number.isNaN(Date.parse(value))) {
    invalid(field, "应为带时区的 ISO 时间");
  }
  calendarDate(value.slice(0, 10), field);
}

function timeZone(value, field) {
  nonempty(value, field);
  if (/^[+-]/.test(value)) invalid(field, "请使用 IANA 时区名称");
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
  } catch {
    invalid(field, "无法识别该 IANA 时区");
  }
}

function linesRange(value, field) {
  if (!Array.isArray(value) || value.length !== 2) invalid(field, "请提供开始和结束行号");
  positive(value[0], field);
  positive(value[1], field);
  if (value[1] < value[0]) invalid(field, "结束行不能早于开始行");
}

const strings = listOf(string);
const metadata = { id: nonempty, createdAt: instant, updatedAt: instant, version: positive };
const rating = nullable(oneOf(["strong", "solid", "improve", "missed"]));
const category = oneOf(["self_intro", "motivation", "resume", "behavioral", "technical", "case", "english", "reverse", "other"]);
const reviewNotes = { strengths: strings, improvements: strings, nextSteps: strings };
const questionnaire = { order: integer, category, answerSummary: string, betterPoints: strings, rating, reason: string, uncertain: boolean };

const interviewFields = fieldsOf({
  ...metadata, recordId: nullable(nonempty), round: oneOf(INTERVIEW_ROUNDS), roundLabel: string, roundSeq: positive,
  date: nullable(calendarDate), time: nullable(time), timezone: timeZone, durationMin: nullable(nonnegative),
  format: nullable(oneOf(["video", "phone", "onsite", "one_way_video", "ai", "other"])),
  language: nullable(oneOf(["zh", "en", "mixed"])),
  status: oneOf(["unscheduled", "scheduled", "done", "cancelled"]),
  outcome: oneOf(["pending", "passed", "rejected", "withdrawn", "unknown"]),
  selfRating: nullable(oneOf([1, 2, 3, 4, 5])), summary: string, ...reviewNotes,
  source: oneOf(["manual", "auto", "import"]), syncKey: nullable(nonempty)
});

const questionFields = fieldsOf({
  ...metadata, interviewId: nonempty, recordId: nullable(nonempty), text: nonempty, ...questionnaire,
  categoryLabel: string, source: oneOf(["manual", "ai", "import"]), lineRange: nullable(linesRange), tags: strings, editedFields: strings
});

function syncKey(value, field) {
  nonempty(value, field);
  const delimiter = value.lastIndexOf(":");
  if (delimiter < 1 || !value.slice(0, delimiter).trim() || !["first", "second", "final"].includes(value.slice(delimiter + 1))) {
    invalid(field, "同步键必须包含投递 ID 和原始面试轮次");
  }
}

const syncLogEntry = fieldsOf({ reason: oneOf(["auto", "manual_exists", "import"]), interviewId: nonempty, at: instant });

export function validateSyncLogEntry(key, value) {
  syncKey(key, "同步日志.syncKey");
  syncLogEntry(value, "同步日志");
  return structuredClone(value);
}

export function validateInterview(value) {
  interviewFields(value, "面试");
  if (value.time !== null && value.date === null) invalid("面试时间", "填写时间前请先填写日期");
  // A later round refinement or record detachment must retain the original sync key.
  if (value.source === "manual") {
    if (value.syncKey !== null) invalid("面试.syncKey", "手动面试不能指定同步键");
  } else {
    syncKey(value.syncKey, "面试.syncKey");
  }
  return structuredClone(value);
}

export function validateQuestion(value) {
  questionFields(value, "问题");
  if (value.category !== "other" && value.categoryLabel) invalid("问题.categoryLabel", "自定义题型名称仅适用于其他题型");
  return structuredClone(value);
}

function initialMetadata(draft, label) {
  plainObject(draft, label);
  for (const key of Object.keys(metadata)) {
    if (Object.hasOwn(draft, key)) invalid(label, `${key} 由系统生成`);
  }
  const now = new Date().toISOString();
  return { id: createId(), createdAt: now, updatedAt: now, version: 1 };
}

export function createInterview(draft) {
  const entity = validateInterview({
    ...initialMetadata(draft, "面试"), recordId: null, roundLabel: "", roundSeq: 1, date: null, time: null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, durationMin: null, format: null, language: null,
    status: "unscheduled", outcome: "pending", selfRating: null, summary: "", strengths: [], improvements: [],
    nextSteps: [], source: "manual", syncKey: null, ...draft
  });
  if (entity.source !== "manual" && (!entity.recordId || entity.syncKey !== `${entity.recordId}:${entity.round}`)) {
    invalid("面试.syncKey", "新建时须与投递和轮次一致");
  }
  return entity;
}

export function createQuestion(draft) {
  return validateQuestion({
    ...initialMetadata(draft, "问题"), recordId: null, order: 1, category: "other", categoryLabel: "", answerSummary: "",
    betterPoints: [], rating: null, reason: "", source: "manual", lineRange: null, uncertain: false, tags: [], editedFields: [], ...draft
  });
}

const transcriptLine = fieldsOf({ n: positive, speaker: nullable(string), startMs: nullable(nonnegative), endMs: nullable(nonnegative), text: nonempty });
const guide = fieldsOf({
  keywords: strings, fullSummary: string,
  chapters: listOf(fieldsOf({ startMs: nonnegative, title: string, summary: string })),
  speakerSummaries: listOf(fieldsOf({ speaker: nonempty, summary: string })),
  qaReview: listOf(fieldsOf({ askSpeakers: strings, question: nonempty, answerSpeakers: strings, answer: string }))
});
const speakerRole = oneOf(["me", "interviewer", "other"]);
function speakerMap(value, field) {
  plainObject(value, field);
  for (const [speaker, role] of Object.entries(value)) {
    nonempty(speaker, field);
    speakerRole(role, field);
  }
}

const transcriptFields = fieldsOf({
  id: nonempty, interviewId: nonempty, source: oneOf(["tingwu", "capswriter", "paste", "other"]),
  fileName: string, fileFormat: oneOf(["docx", "txt", "srt", "json", "paste"]),
  lines: listOf(transcriptLine), speakerMap, guide: nullable(guide), importedAt: instant, charCount: nonnegative
});

export function validateTranscript(value) {
  plainObject(value, "转写");
  const transcript = { guide: null, ...value };
  transcriptFields(transcript, "转写");
  const formats = { tingwu: ["docx"], capswriter: ["txt", "srt", "json"], paste: ["paste"] };
  if (formats[transcript.source] && !formats[transcript.source].includes(transcript.fileFormat)) {
    invalid("转写.fileFormat", "文件格式与转写来源不符");
  }
  for (const [index, line] of transcript.lines.entries()) {
    if (line.n !== index + 1) invalid("转写.lines", "行号必须从 1 连续递增");
    if (line.startMs !== null && line.endMs !== null && line.endMs < line.startMs) invalid("转写.lines", "结束时间早于开始时间");
  }
  return structuredClone(transcript);
}

const reviewOutput = fieldsOf({
  questions: listOf(fieldsOf({ ...questionnaire, question: nonempty, lineRange: linesRange })),
  overall: fieldsOf(reviewNotes)
});
const reviewFields = fieldsOf({
  id: nonempty, interviewId: nonempty, transcriptId: nonempty, provider: nonempty, model: nonempty, promptVersion: nonempty,
  baseVersion: positive, status: oneOf(["running", "succeeded", "failed", "cancelled"]),
  sentAt: instant, finishedAt: nullable(instant), output: nullable(reviewOutput), acceptedIds: listOf(nonempty), error: nullable(string)
});

function checkReviewLineCount(output, lineCount) {
  if (lineCount === undefined || output === null) return;
  nonnegative(lineCount, "转写行数");
  if (output.questions.some(item => item.lineRange[1] > lineCount)) invalid("复盘.lineRange", "行号超出转写范围");
}

export function validateReviewOutput(value, { lineCount } = {}) {
  reviewOutput(value, "复盘结果");
  const orders = new Set();
  for (const question of value.questions) {
    positive(question.order, "复盘结果.order");
    if (orders.has(question.order)) invalid("复盘结果.order", "问题序号重复");
    orders.add(question.order);
  }
  checkReviewLineCount(value, lineCount);
  return structuredClone(value);
}

export function validateReviewRun(value, { lineCount } = {}) {
  reviewFields(value, "复盘");
  if ((value.status === "running") !== (value.finishedAt === null)) invalid("复盘.finishedAt", "结束时间与执行状态不符");
  if (value.finishedAt !== null && Date.parse(value.finishedAt) < Date.parse(value.sentAt)) invalid("复盘.finishedAt", "结束时间早于发送时间");
  if ((value.status === "succeeded") !== (value.output !== null)) invalid("复盘.output", "成功的复盘需要校验后的结果");
  if (value.status !== "succeeded" && value.acceptedIds.length) invalid("复盘.acceptedIds", "仅能采纳成功复盘的结果");
  checkReviewLineCount(value.output, lineCount);
  return structuredClone(value);
}
