import test from "node:test";
import assert from "node:assert/strict";
import { STORAGE_KEY, AI_SETTINGS_STORAGE_KEY, PROFILE_STORAGE_KEY } from "../src/constants.js";
import { createRecord } from "../src/model.js";
import { createMutationQueue } from "../src/storageMutations.js";
import { createInterview, createQuestion } from "../src/interviews/model.js";
import { emptyInterviewState } from "../src/interviews/state.js";
import { REVIEW_SETTINGS_KEY } from "../src/interviews/reviewService.js";
import { REVIEW_ANCHORS_KEY, REVIEW_UNDO_KEY } from "../src/interviews/reviewState.js";

const settings = { enabled: true, baseUrl: "https://example.test/v1", model: "fixture-model", apiKey: "fixture-review-key" };
const output = {
  questions: [{ order: 1, question: "如何整理资料？", category: "behavioral", answerSummary: "核对事项", rating: "solid",
    reason: "有明确步骤", betterPoints: ["补上可观察的结果"], lineRange: [1, 2], uncertain: false }],
  overall: { strengths: ["步骤清楚"], improvements: [], nextSteps: ["准备一个例子"] }
};

function fixture() {
  const record = createRecord({ company: "示例公司", role: "虚构岗位", status: "applied", source: "company_portal",
    portalLink: "https://example.com/job", appliedDate: "2026-01-12", jdText: "原始未选择的 JD" });
  const interview = createInterview({ recordId: record.id, round: "first", language: "zh", summary: "本地总结" });
  const transcript = { id: "transcript-fixture", interviewId: interview.id, source: "tingwu", fileName: "private-example.docx",
    fileFormat: "docx", importedAt: "2026-01-12T12:00:00.000Z", charCount: 12, speakerMap: { "原始考官名": "interviewer", "原始候选人名": "me" },
    lines: [{ n: 1, speaker: "原始考官名", startMs: 0, endMs: null, text: "如何整理资料？" },
      { n: 2, speaker: "原始候选人名", startMs: 2000, endMs: null, text: "先核对事项。" }],
    guide: { keywords: ["独立导读"], fullSummary: "导读私有摘要", chapters: [], speakerSummaries: [], qaReview: [] } };
  const data = { ...emptyInterviewState(), [STORAGE_KEY]: [record], interviews: [interview], interviewTranscripts: [transcript],
    [PROFILE_STORAGE_KEY]: { fullNameZh: "资料专用名字" }, [AI_SETTINGS_STORAGE_KEY]: { enabled: true, apiKey: "fixture-form-key" } };
  const storage = {
    async get(keys) {
      return Object.fromEntries([keys].flat().filter(key => Object.hasOwn(data, key)).map(key => [key, structuredClone(data[key])]));
    },
    async set(patch) { Object.assign(data, structuredClone(patch)); }
  };
  const queue = createMutationQueue(storage);
  const call = (operation, args = {}) => queue({ operation, interviewId: interview.id, ...args });
  const configure = () => call("review.saveSettings", { settings });
  const prepare = options => call("review.prepare", options);
  const start = async (options = {}) => {
    await configure();
    const { previewToken } = await prepare(options);
    return call("review.start", { ...options, previewToken });
  };
  return { data, interview, transcript, record, call, configure, prepare, start };
}

test("面试复盘独立关闭，开启后预览只含编号转写和允许的岗位资料", async () => {
  const f = fixture();
  assert.equal((await f.call("review.getSettings")).enabled, false);
  await assert.rejects(f.prepare(), /启用/);
  await f.configure();
  const preview = await f.prepare({ includeJd: true, jdSummary: "本人确认的 JD 摘要", maskNames: true });
  assert.equal(preview.preview, preview.messages[1].content);
  for (const text of ["示例公司", "虚构岗位", "如何整理资料", "本人确认的 JD 摘要"]) assert.ok(preview.preview.includes(text));
  for (const text of ["原始考官名", "原始候选人名", "导读私有摘要", "资料专用名字", "private-example.docx",
    "fixture-review-key", "fixture-form-key", "原始未选择的 JD"]) assert.ok(!JSON.stringify(preview).includes(text), text);
  assert.deepEqual(f.data.interviewReviewRuns, []);
});

test("发送必须经过和设置、原文及发送选项完全对应的预览", async () => {
  const f = fixture();
  await f.configure();
  const { previewToken } = await f.prepare({ maskNames: true });
  await assert.rejects(f.call("review.start", { maskNames: false, previewToken }), /重新预览/);
  await f.call("review.saveSettings", { settings: { ...settings, apiKey: "updated-example-key" } });
  await assert.rejects(f.call("review.start", { maskNames: true, previewToken }), /重新预览/);
  assert.deepEqual(f.data.interviewReviewRuns, []);
});

test("成功的结果先进入预览，等待期间手动加题会让结果标为过时", async () => {
  const f = fixture();
  const { run } = await f.start();
  const manual = await f.call("question.create", { draft: { interviewId: f.interview.id, text: "手动题" } });
  const saved = await f.call("review.finish", { runId: run.id, status: "succeeded", output });
  assert.deepEqual(saved.run.output, output);
  assert.equal(saved.stale, true);
  assert.deepEqual(f.data.interviewQuestions, [manual]);
  assert.equal((await f.call("review.getContext")).stale, true);
});

test("失败或无效结果只记录状态，后台再次校验真实原文行数", async () => {
  const f = fixture();
  const { run } = await f.start();
  const invalid = structuredClone(output);
  invalid.questions[0].lineRange[1] = 99;
  const saved = await f.call("review.finish", { runId: run.id, status: "succeeded", output: invalid });
  assert.equal(saved.run.status, "failed");
  assert.equal(saved.run.output, null);
  assert.deepEqual(f.data.interviewQuestions, []);
});

test("取消、后发请求和删除面试都能丢弃迟到的结果", async () => {
  const f = fixture();
  const first = (await f.start()).run;
  const second = (await f.start()).run;
  assert.equal(f.data.interviewReviewRuns[0].status, "cancelled");
  assert.equal((await f.call("review.finish", { runId: first.id, status: "succeeded", output })).discarded, true);
  await f.call("review.finish", { runId: second.id, status: "cancelled" });
  assert.equal((await f.call("review.finish", { runId: second.id, status: "succeeded", output })).discarded, true);
  const third = (await f.start()).run;
  await f.call("interview.delete", { id: f.interview.id });
  assert.equal((await f.call("review.finish", { runId: third.id, status: "succeeded", output })).discarded, true);
  assert.deepEqual(f.data.interviewReviewRuns, []);
  assert.deepEqual(f.data[REVIEW_ANCHORS_KEY], {});
});

test("转写替换失效旧复盘，JSON 备份排除 AI Key 和临时复盘权限", async () => {
  const f = fixture();
  const { run } = await f.start();
  const current = await f.call("transcript.get");
  f.data[REVIEW_UNDO_KEY] = { [f.interview.id]: { runId: "old" } };
  const { source, fileName, fileFormat, lines, guide, speakerMap } = f.transcript;
  await f.call("transcript.import", { baseVersion: f.interview.version, expectedTranscriptVersion: current.transcriptVersion,
    transcript: { source, fileName, fileFormat, lines, guide, speakerMap }, questionIds: [] });
  assert.equal((await f.call("review.finish", { runId: run.id, status: "succeeded", output })).discarded, true);
  assert.deepEqual(f.data[REVIEW_UNDO_KEY], {});
  const exported = await f.call("backup.export");
  for (const value of [REVIEW_SETTINGS_KEY, REVIEW_UNDO_KEY, REVIEW_ANCHORS_KEY, settings.apiKey, "fixture-form-key"]) {
    assert.ok(!JSON.stringify(exported).includes(value));
  }
});
