import assert from "node:assert/strict";
import test from "node:test";
import {
  createInterview, createQuestion, validateInterview, validateQuestion, validateTranscript, validateReviewRun, validateSyncLogEntry
} from "../src/interviews/model.js";

const when = "2028-02-29T12:34:56.000Z";
const baseInterview = { recordId: "record-example", round: "first" };
const baseQuestion = { interviewId: "example-interview", text: "介绍一个虚构项目。" };

test("面试草稿生成独立 ID、版本和本地时区，保留仅日期与跨时区信息", () => {
  const item = createInterview(baseInterview);
  assert.notEqual(item.id, createInterview(baseInterview).id);
  assert.equal(item.createdAt, item.updatedAt);
  assert.equal(item.version, 1);
  assert.equal(item.roundSeq, 1);
  assert.equal(item.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(item.date, null);
  assert.equal(item.time, null);
  assert.equal(item.outcome, "pending");
  assert.equal(item.source, "manual");
  const partial = createInterview({ ...baseInterview, date: "2028-02-29", timezone: "Asia/Hong_Kong" });
  assert.equal(partial.time, null);
  assert.equal(validateInterview({ ...partial, time: "23:59" }).time, "23:59");
  assert.equal(validateInterview({ ...partial, createdAt: "2028-02-29T01:00:00+08:00" }).timezone, "Asia/Hong_Kong");
});

test("面试所有轮次、形式、语言、状态、结果、自评枚举可保存", () => {
  const fields = {
    round: ["ai_interview", "phone_screen", "first", "second", "third", "final", "hr", "superday", "assessment_centre", "group", "other"],
    format: ["video", "phone", "onsite", "one_way_video", "ai", "other", null],
    language: ["zh", "en", "mixed", null], status: ["unscheduled", "scheduled", "done", "cancelled"],
    outcome: ["pending", "passed", "rejected", "withdrawn", "unknown"], selfRating: [null, 1, 2, 3, 4, 5]
  };
  for (const [key, values] of Object.entries(fields)) {
    for (const value of values) assert.equal(createInterview({ ...baseInterview, [key]: value })[key], value);
  }
});

test("面试拒绝错误枚举、非法日期时间、时区、轮次序号、可空整数和列表", () => {
  for (const invalid of [
    { round: "oa" }, { format: "hybrid" }, { language: "other" }, { status: "offer" },
    { outcome: "done" }, { source: "copied" }, { selfRating: 0 }, { selfRating: 6 },
    { roundSeq: 0 }, { roundSeq: 1.5 }, { date: "2027-02-29" }, { date: "2028-2-2" },
    { time: "12:30" }, { date: "2028-02-29", time: "24:00" }, { date: "2028-02-29", time: "22:63" },
    { timezone: "Nowhere/Example" }, { timezone: "+08:00" }, { durationMin: 1.5 }, { durationMin: -1 },
    { recordId: "" }, { summary: 22 }, { improvements: [false] }, { strengths: "a" }, { unexpected: true }
  ]) assert.throws(() => createInterview({ ...baseInterview, ...invalid }), Error, JSON.stringify(invalid));
  assert.throws(() => validateInterview({ ...createInterview(baseInterview), updatedAt: "2027-02-31T00:00:00Z" }), /日期/);
});

test("创建时拒绝伪造的系统字段，读取完整实体时严格校验版本与时间戳", () => {
  for (const field of ["id", "createdAt", "updatedAt", "version"]) {
    assert.throws(() => createInterview({ ...baseInterview, [field]: "unexpected" }), /系统生成/);
    assert.throws(() => createQuestion({ ...baseQuestion, [field]: "unexpected" }), /系统生成/);
  }
  const item = createInterview(baseInterview);
  delete item.roundLabel;
  assert.throws(() => validateInterview(item), /roundLabel/);
  const question = createQuestion(baseQuestion);
  assert.throws(() => validateQuestion({ ...question, version: -1 }), /version/);
  assert.throws(() => validateQuestion({ ...question, createdAt: "yesterday" }), /createdAt/);
});

test("手动面试没有同步键，自动和导入面试脱离投递或细化轮次后可保留原始键", () => {
  assert.throws(() => createInterview({ ...baseInterview, syncKey: "record-example:first" }), /syncKey/);
  for (const source of ["auto", "import"]) {
    assert.throws(() => createInterview({ ...baseInterview, source }), /syncKey/);
    assert.throws(() => createInterview({ ...baseInterview, source, syncKey: "different:first" }), /syncKey/);
    const item = createInterview({ recordId: "id:with-colon", round: "final", source, syncKey: "id:with-colon:final" });
    assert.equal(validateInterview({ ...item, recordId: null, round: "hr" }).syncKey, "id:with-colon:final");
  }
});

test("同步日志校验来源、原始轮次、面试 ID 和写入时间", () => {
  const entry = { reason: "auto", interviewId: "example-interview", at: when };
  for (const reason of ["auto", "manual_exists", "import"]) {
    assert.equal(validateSyncLogEntry("id:with-colon:final", { ...entry, reason }).reason, reason);
  }
  for (const key of ["", " :first", "example:hr", "example:first\n"]) {
    assert.throws(() => validateSyncLogEntry(key, entry), /syncKey/);
  }
  for (const invalid of [{ interviewId: null }, { reason: "manual" }, { at: "昨天" }, { unknown: true }]) {
    assert.throws(() => validateSyncLogEntry("example:first", { ...entry, ...invalid }));
  }
});

test("面试和问题的数组与输入隔离，可空评级与问题自定义题型保留", () => {
  const strengths = ["示例亮点"], tags = ["示例标签"];
  const item = createInterview({ ...baseInterview, strengths });
  const question = createQuestion({ ...baseQuestion, tags, category: "other", categoryLabel: "示例题型" });
  tags.pop();
  strengths.pop();
  assert.deepEqual(item.strengths, ["示例亮点"]);
  assert.deepEqual(question.tags, ["示例标签"]);
  assert.equal(question.categoryLabel, "示例题型");
  assert.equal(question.rating, null);
  assert.equal(question.uncertain, false);
  assert.equal(question.recordId, null);
});

test("问题接受全部题型、评级、来源，拒绝无题干、主体和非法行号", () => {
  const enums = {
    category: ["self_intro", "motivation", "resume", "behavioral", "technical", "case", "english", "reverse", "other"],
    rating: [null, "strong", "solid", "improve", "missed"], source: ["manual", "ai", "import"]
  };
  for (const [key, values] of Object.entries(enums)) {
    for (const value of values) assert.equal(createQuestion({ ...baseQuestion, [key]: value })[key], value);
  }
  assert.deepEqual(createQuestion({ ...baseQuestion, lineRange: [2, 2] }).lineRange, [2, 2]);
  for (const invalid of [
    { text: " " }, { interviewId: null }, { category: "offer" }, { rating: "passed" }, { source: "auto" }, { order: 0.5 },
    { lineRange: [2, 1] }, { lineRange: [0, 1] }, { lineRange: [1] }, { lineRange: null, uncertain: 0 },
    { editedFields: [5] }, { tags: null }, { extra: true }, { category: "case", categoryLabel: "别的题型" }
  ]) assert.throws(() => createQuestion({ ...baseQuestion, ...invalid }), Error, JSON.stringify(invalid));
});

function transcript() {
  return {
    id: "transcript-example", interviewId: baseQuestion.interviewId, source: "tingwu", fileName: "example.docx",
    fileFormat: "docx", lines: [{ n: 1, speaker: "示例发言人", startMs: null, endMs: null, text: "示例内容" }],
    speakerMap: { 示例发言人: "me" }, guide: {
      keywords: ["示例"], fullSummary: "摘要", chapters: [{ startMs: 0, title: "开场", summary: "" }],
      speakerSummaries: [{ speaker: "示例发言人", summary: "" }],
      qaReview: [{ askSpeakers: ["甲", "乙"], question: "演示问题", answerSpeakers: ["丙"], answer: "" }]
    }, importedAt: when, charCount: 4
  };
}

test("转写保留说话人、行号、可空时间及结构化听悟导读，兼容四种来源", () => {
  const original = transcript();
  assert.deepEqual(validateTranscript(original), original);
  for (const [source, fileFormat] of [["capswriter", "txt"], ["capswriter", "srt"], ["capswriter", "json"], ["paste", "paste"], ["other", "docx"]]) {
    const item = { ...original, source, fileFormat };
    delete item.guide;
    assert.equal(validateTranscript(item).guide, null);
  }
  for (const role of ["me", "interviewer", "other"]) {
    assert.equal(validateTranscript({ ...original, speakerMap: { 示例发言人: role } }).speakerMap.示例发言人, role);
  }
});

test("转写拒绝错误来源格式、错误行号、说话人、负时间和导读未知字段", () => {
  const item = transcript(), line = item.lines[0];
  for (const invalid of [
    { source: "unlisted" }, { fileFormat: "srt" }, { source: "paste", fileFormat: "docx" }, { fileFormat: "pdf" },
    { lines: [{ ...line, n: 2 }] }, { lines: [{ ...line, startMs: 100, endMs: 50 }] },
    { lines: [{ ...line, endMs: -1 }] }, { lines: [{ ...line, speaker: 0 }] },
    { speakerMap: { 示例发言人: "unmapped" } }, { charCount: -1 }, { guide: { ...item.guide, token: "example" } },
    { guide: { ...item.guide, qaReview: [{ askSpeakers: "单值", question: "题", answerSpeakers: [], answer: "" }] } }
  ]) assert.throws(() => validateTranscript({ ...item, ...invalid }), Error, JSON.stringify(invalid));
});

function reviewRun() {
  return {
    id: "review-example", interviewId: baseQuestion.interviewId, transcriptId: "transcript-example",
    provider: "示例服务", model: "示例模型", promptVersion: "v1", baseVersion: 1, status: "running",
    sentAt: when, finishedAt: null, output: null, acceptedIds: [], error: null
  };
}

const output = {
  questions: [{ order: 1, question: "演示问题", category: "other", answerSummary: "", rating: null,
    reason: "", betterPoints: [], lineRange: [1, 2], uncertain: true }],
  overall: { strengths: [], improvements: [], nextSteps: [] }
};

test("复盘校验运行中、成功、失败、取消四种状态与来源行号上限", () => {
  const run = reviewRun();
  assert.deepEqual(validateReviewRun(run), run);
  const success = { ...run, status: "succeeded", finishedAt: when, output };
  assert.deepEqual(validateReviewRun(success, { lineCount: 2 }), success);
  assert.throws(() => validateReviewRun(success, { lineCount: 1 }), /超出转写范围/);
  for (const status of ["failed", "cancelled"]) {
    assert.equal(validateReviewRun({ ...run, status, finishedAt: when, error: "演示原因" }).status, status);
  }
});

test("复盘拒绝矛盾的执行结果、未知嵌套字段、非法题型或评级", () => {
  const run = reviewRun();
  const success = { ...run, status: "succeeded", finishedAt: when, output };
  for (const invalid of [
    { status: "unknown" }, { status: "running", finishedAt: when }, { finishedAt: null },
    { finishedAt: "2027-01-01T12:34:56Z" }, { status: "failed" }, { output: null }, { baseVersion: 0 },
    { output: { ...output, extra: true } }, { output: { ...output, overall: { ...output.overall, unknown: "extra" } } },
    { output: { ...output, questions: [{ ...output.questions[0], category: "oa" }] } },
    { output: { ...output, questions: [{ ...output.questions[0], rating: "bad" }] } },
    { output: { ...output, questions: [{ ...output.questions[0], lineRange: null }] } },
    { status: "cancelled", output: null, acceptedIds: ["example-question"] }
  ]) assert.throws(() => validateReviewRun({ ...success, ...invalid }), Error, JSON.stringify(invalid));
});
