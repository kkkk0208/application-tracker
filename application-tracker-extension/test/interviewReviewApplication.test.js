import test from "node:test";
import assert from "node:assert/strict";
import { STORAGE_KEY } from "../src/constants.js";
import { createInterview, createQuestion } from "../src/interviews/model.js";
import { emptyInterviewState } from "../src/interviews/state.js";
import { handleReviewApplication } from "../src/interviews/reviewApplication.js";
import { REVIEW_ANCHORS_KEY, REVIEW_UNDO_KEY, reviewSnapshotVersion } from "../src/interviews/reviewState.js";

const stamp = "2026-12-11T11:00:00.000Z";
const record = { id: "虚构投递", company: "样例", role: "分析", jdText: "仅测试用" };
const answer = (question, order = 1) => ({
  order, question, category: "behavioral", answerSummary: "先检查约束", rating: "solid", reason: "给出了步骤",
  betterPoints: ["说明验证过程"], lineRange: [1, 2], uncertain: false
});

function fixture(draft = {}) {
  const meeting = createInterview({ recordId: record.id, round: "first", ...draft });
  const transcript = {
    id: "sample-transcript", interviewId: meeting.id, source: "paste", fileName: "", fileFormat: "paste",
    lines: [
      { n: 1, speaker: "面试官", startMs: null, endMs: null, text: "你怎么验证结果？" },
      { n: 2, speaker: "我", startMs: null, endMs: null, text: "我先检查约束。" }
    ], speakerMap: { "面试官": "interviewer", "我": "me" }, guide: null, importedAt: stamp, charCount: 15
  };
  const data = { ...emptyInterviewState(), interviews: [meeting], interviewTranscripts: [transcript], [STORAGE_KEY]: [structuredClone(record)] };
  const writes = [];
  let failWrite = false;
  const storage = {
    async get(keys) {
      return Object.fromEntries([keys].flat().filter(key => Object.hasOwn(data, key)).map(key => [key, structuredClone(data[key])]));
    },
    async set(values) {
      if (failWrite) throw new Error("测试写入失败");
      writes.push(Object.keys(values));
      Object.assign(data, structuredClone(values));
    }
  };
  const currentMeeting = () => data.interviews[0];
  const currentTranscript = () => data.interviewTranscripts[0];
  const makeQuestion = (text, more = {}) => createQuestion({ interviewId: meeting.id, recordId: record.id, text, ...more });
  function addQuestion(text, more = {}) {
    const item = makeQuestion(text, more);
    data.interviewQuestions.push(item);
    return item;
  }
  async function createRun(questions = [answer("你怎么验证结果？"), answer("怎样做好复盘？", 2)], title = "run-one") {
    const run = { id: title, interviewId: meeting.id, transcriptId: currentTranscript().id, provider: "provider.example",
      model: "synthetic-model", promptVersion: "fixture", baseVersion: currentMeeting().version, status: "succeeded",
      sentAt: stamp, finishedAt: stamp, error: null, acceptedIds: [],
      output: { questions, overall: { strengths: ["步骤清楚", "现有亮点"], improvements: ["核对数字"], nextSteps: ["补充结果"] } } };
    data.interviewReviewRuns.push(run);
    data[REVIEW_ANCHORS_KEY] = { [meeting.id]: { runId: run.id,
      snapshotVersion: await reviewSnapshotVersion(currentMeeting(), currentTranscript(), data.interviewQuestions, data[STORAGE_KEY][0]) } };
    return run;
  }
  function apply(run, more = {}) {
    return handleReviewApplication(storage, { operation: "review.apply", interviewId: meeting.id, runId: run.id,
      questions: [], overall: false, ...more });
  }
  const undo = run => handleReviewApplication(storage, { operation: "review.undo", interviewId: meeting.id, runId: run.id });
  const info = () => handleReviewApplication(storage, { operation: "review.undoInfo", interviewId: meeting.id });
  return { data, writes, addQuestion, createRun, apply, undo, info, currentMeeting, failWrites: () => { failWrite = true; } };
}

test("复盘只写用户勾选的问题与经确认的总结，保留原始证据和手写内容", async () => {
  const f = fixture({ summary: "手写总结", strengths: ["现有亮点"] });
  const run = await f.createRun();
  const result = await f.apply(run, {
    questions: [{ index: 0, changes: { answerSummary: "人工修订的回答", rating: "improve" } }],
    overall: { strengths: ["现有亮点", "人工核对的亮点"], improvements: [], nextSteps: [] }
  });
  assert.deepEqual(result, { runId: run.id, added: 1, updated: 0, skipped: 0, overallApplied: true });
  assert.deepEqual(f.writes, [["interviews", "interviewQuestions", "interviewReviewRuns", REVIEW_UNDO_KEY]]);
  assert.deepEqual(f.currentMeeting().strengths, ["现有亮点", "人工核对的亮点"]);
  assert.equal(f.currentMeeting().summary, "手写总结");
  assert.deepEqual(f.currentMeeting().improvements, []);
  const [question] = f.data.interviewQuestions;
  assert.deepEqual([question.source, question.answerSummary, question.rating, question.lineRange],
    ["ai", "人工修订的回答", "improve", [1, 2]]);
  assert.deepEqual(question.editedFields, ["answerSummary", "rating"]);
  assert.deepEqual(f.data.interviewReviewRuns[0].acceptedIds, [question.id, "overall"]);
  await assert.rejects(f.apply(run, { questions: [{ index: 1 }] }), /已保存/);
});

test("重新生成按原文问题去重，保留手写题和已修改字段", async () => {
  const f = fixture();
  const ai = f.addQuestion("你怎么验证结果?", {
    source: "ai", tags: ["用户标签"], order: 6, answerSummary: "手写答案", rating: "strong", editedFields: ["answerSummary"]
  });
  const manual = f.addQuestion("怎样做好复盘？", { source: "import", answerSummary: "原始笔记" });
  const run = await f.createRun([answer("你怎么验证结果？"), answer("怎样做好复盘?", 2), answer("你怎么验证结果?", 3)]);
  assert.deepEqual(await f.apply(run, { questions: [{ index: 0 }, { index: 1 }, { index: 2 }] }),
    { runId: run.id, added: 0, updated: 1, skipped: 2, overallApplied: false });
  const revised = f.data.interviewQuestions[0];
  assert.deepEqual([revised.id, revised.order, revised.tags, revised.answerSummary, revised.rating, revised.lineRange],
    [ai.id, 6, ["用户标签"], "手写答案", "solid", [1, 2]]);
  assert.deepEqual(f.data.interviewQuestions[1], manual);
});

test("预览改写的问题与既有问题同名时，不将其他原文的答案写入该题", async () => {
  const f = fixture();
  const existing = f.addQuestion("另一个问题？", { source: "ai", answerSummary: "专属回答" });
  const run = await f.createRun();
  const result = await f.apply(run, { questions: [{ index: 0, changes: { question: existing.text } }] });
  assert.equal(result.skipped, 1);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.data.interviewQuestions, [existing]);
});

test("发送后问题、关联投递或转写变化，以及被更新的预览，都会拒绝写入", async () => {
  for (const change of [
    f => f.addQuestion("请求后新写的问题"),
    f => { f.data[STORAGE_KEY][0].role = "新的名称"; },
    f => { f.data.interviewTranscripts[0].speakerMap = { "我": "interviewer" }; },
    f => { f.data.interviews[0].version++; }
  ]) {
    const f = fixture();
    const run = await f.createRun();
    change(f);
    await assert.rejects(f.apply(run, { questions: [{ index: 0 }] }), /已经变化/);
    assert.equal(f.writes.length, 0);
  }
  const f = fixture();
  const first = await f.createRun();
  await f.createRun([answer("第二次复盘")], "run-two");
  await assert.rejects(f.apply(first, { questions: [{ index: 0 }] }), /失效/);
  assert.equal(f.writes.length, 0);
});

test("非法题型、位置和改写的证据字段触发校验，写入失败没有半份数据", async () => {
  const f = fixture();
  const run = await f.createRun();
  for (const questions of [
    [{ index: 10 }],
    [{ index: 0, changes: { lineRange: [1, 1] } }],
    [{ index: 1, changes: { category: "任意枚举" } }],
    [{ index: 0 }, { index: 0 }]
  ]) await assert.rejects(f.apply(run, { questions }));
  const before = structuredClone(f.data);
  f.failWrites();
  await assert.rejects(f.apply(run, { questions: [{ index: 0 }], overall: true }), /测试写入失败/);
  assert.deepEqual(f.data, before);
});

test("一键撤销只删除本次新题和恢复本次字段，后续的独立笔记与问题继续保留", async () => {
  const f = fixture({ strengths: ["以前的亮点"], summary: "手写摘要" });
  const existing = f.addQuestion("你怎么验证结果？", { source: "ai", answerSummary: "上次评分", rating: "strong" });
  const run = await f.createRun();
  await f.apply(run, { questions: [{ index: 0, changes: { answerSummary: "这次人工调整" } }, { index: 1 }], overall: true });
  assert.deepEqual(await f.info(), { runId: run.id });
  const manual = f.addQuestion("后来新增的题");
  f.data.interviews[0] = { ...f.currentMeeting(), summary: "后来更新的手写摘要", version: 3 };
  const reworded = f.data.interviewQuestions[0];
  f.data.interviewQuestions[0] = { ...reworded, tags: ["后来添加"], editedFields: [...reworded.editedFields, "tags"], version: 3 };
  assert.deepEqual(await f.undo(run), { runId: run.id, removed: 1, restored: 1 });
  assert.deepEqual(await f.info(), { runId: null });
  assert.deepEqual([f.currentMeeting().summary, f.currentMeeting().strengths], ["后来更新的手写摘要", ["以前的亮点"]]);
  const [restored, untouched] = f.data.interviewQuestions;
  assert.deepEqual([restored.id, restored.answerSummary, restored.rating, restored.tags, restored.editedFields, restored.version],
    [existing.id, "上次评分", "strong", ["后来添加"], ["tags"], 4]);
  assert.deepEqual(untouched, manual);
  await assert.rejects(f.undo(run), /找不到/);
  await assert.rejects(f.apply(run, { questions: [{ index: 0 }] }), /已保存/);
});

test("受影响的问题或总结由用户继续修改后，比对冲突并保留全部数据", async () => {
  for (const change of [
    f => { f.data.interviewQuestions[0].rating = "strong"; },
    f => { f.data.interviews[0].strengths.push("后来手写在同一组"); }
  ]) {
    const f = fixture();
    const run = await f.createRun();
    await f.apply(run, { questions: [{ index: 0 }], overall: true });
    change(f);
    const afterEdit = structuredClone(f.data);
    await assert.rejects(f.undo(run), /撤销会/);
    assert.deepEqual(f.data, afterEdit);
    assert.equal(f.writes.length, 1);
  }
});
