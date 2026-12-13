import test from "node:test";
import assert from "node:assert/strict";
import { createMutationQueue } from "../src/storageMutations.js";
import { createInterview, createQuestion } from "../src/interviews/model.js";
import { emptyInterviewState } from "../src/interviews/state.js";
import { getTranscriptCandidates } from "../src/interviews/transcriptQuestions.js";

function fixture(initial = {}) {
  const interview = createInterview({ round: "first" });
  const data = { ...emptyInterviewState(), interviews: [interview], ...initial };
  const writes = [];
  const storage = {
    async get(keys) {
      return Object.fromEntries([keys].flat().filter(key => Object.hasOwn(data, key)).map(key => [key, structuredClone(data[key])]));
    },
    async set(values) { writes.push(Object.keys(values)); Object.assign(data, structuredClone(values)); }
  };
  const mutate = createMutationQueue(storage);
  const draft = { source: "paste", fileName: "", fileFormat: "paste", guide: null, speakerMap: { "考官": "interviewer", "候选人": "me" },
    lines: [{ n: 1, speaker: "考官", startMs: null, endMs: null, text: "请介绍你自己。怎样安排任务？怎样沟通？" },
      { n: 2, speaker: "候选人", startMs: null, endMs: null, text: "我先确定目标。😀" }] };
  const save = (extra = {}) => mutate({ operation: "transcript.import", interviewId: interview.id,
    baseVersion: interview.version, expectedTranscriptVersion: null, transcript: draft, questionIds: [], ...extra });
  return { interview, data, writes, mutate, draft, save };
}

test("候选问题只使用已标为面试官的问句和导读，保留原文行号并去重", () => {
  const f = fixture();
  f.draft.guide = { qaReview: [{ question: "怎样安排任务?" }, { question: "你如何复盘" }] };
  f.draft.lines[1].text = "我可以用两个例子吗？";
  assert.deepEqual(getTranscriptCandidates(f.draft).map(item => [item.text, item.lineRange, item.source]), [
    ["怎样安排任务？", [1, 1], "text"], ["怎样沟通？", [1, 1], "text"], ["你如何复盘", null, "guide"]
  ]);
});

test("转写、显式选择的时间建议及问题在一次后台写入中保存", async () => {
  const f = fixture();
  const id = f.interview.id;
  const read = await f.mutate({ operation: "transcript.get", interviewId: id });
  assert.equal(read.transcript, null);
  assert.equal(read.transcriptVersion, null);
  const saved = await f.save({ schedule: { date: "2028-02-29", time: "15:05", durationMin: 25 }, questionIds: ["line:1:0", "line:1:0"] });
  assert.deepEqual([saved.interview.date, saved.interview.time, saved.interview.durationMin, saved.interview.status, saved.interview.version],
    ["2028-02-29", "15:05", 25, "scheduled", 2]);
  assert.equal(saved.questionsAdded, 1);
  assert.deepEqual(f.writes, [["interviews", "interviewTranscripts", "interviewQuestions"]]);
  assert.deepEqual(f.data.interviewQuestions.map(q => [q.text, q.source, q.lineRange]), [["怎样安排任务？", "import", [1, 1]]]);
  assert.equal(saved.transcript.charCount, f.draft.lines.reduce((n, line) => n + Array.from(line.text).length, 0));
});

test("不选择建议保留安排，与已有手记重复的转写问题不会再保存", async () => {
  const f = fixture();
  f.data.interviewQuestions.push(createQuestion({ interviewId: f.interview.id, text: "怎样安排任务？" }));
  const result = await f.save({ questionIds: ["line:1:0"] });
  assert.deepEqual([result.interview.date, result.interview.time, result.interview.durationMin, result.questionsAdded], [null, null, null, 0]);
  assert.equal(f.data.interviewQuestions.length, 1);
});

test("无效时间、伪造候选及无来源的说话人映射无法写入任何资料", async () => {
  const f = fixture();
  await assert.rejects(f.save({ schedule: { time: "10:00" } }), /日期/);
  await assert.rejects(f.save({ schedule: { round: "final" } }), /不支持/);
  await assert.rejects(f.save({ questionIds: ["guide:78"] }), /候选问题/);
  await assert.rejects(f.save({ transcript: { ...f.draft, speakerMap: { "未出现": "me" } } }), /说话人/);
  assert.deepEqual(f.writes, []);
});

test("重复预览、跨页变更及恢复后的转写版本冲突会保留已保存数据", async () => {
  const f = fixture();
  const saved = await f.save();
  await assert.rejects(f.save(), /另一页面/);
  const updated = await f.mutate({ operation: "transcript.updateSpeakers", interviewId: f.interview.id,
    baseVersion: saved.interview.version, expectedTranscriptVersion: saved.transcriptVersion, speakerMap: { "考官": "other" } });
  assert.equal(updated.transcript.id, saved.transcript.id);
  assert.notEqual(updated.transcriptVersion, saved.transcriptVersion);
  await assert.rejects(f.mutate({ operation: "transcript.delete", interviewId: f.interview.id, baseVersion: updated.interview.version,
    expectedTranscriptVersion: saved.transcriptVersion }), /另一页面/);
  assert.deepEqual(f.data.interviewTranscripts[0].speakerMap, { "考官": "other" });
});

test("替换或删除转写保留已写的问题，去掉旧行定位及引用旧版本的复盘", async () => {
  const f = fixture();
  const imported = await f.save({ questionIds: ["line:1:0"] });
  f.data.interviewReviewRuns.push({ interviewId: f.interview.id, transcriptId: imported.transcript.id });
  const second = await f.save({ baseVersion: imported.interview.version, expectedTranscriptVersion: imported.transcriptVersion,
    questionIds: ["line:1:1"] });
  assert.notEqual(second.transcript.id, imported.transcript.id);
  assert.equal(f.data.interviewTranscripts.length, 1);
  assert.equal(f.data.interviewReviewRuns.length, 0);
  assert.deepEqual(f.data.interviewQuestions.map(q => [q.text, q.lineRange, q.version]), [
    ["怎样安排任务？", null, 2], ["怎样沟通？", [1, 1], 1]
  ]);
  await f.mutate({ operation: "transcript.delete", interviewId: f.interview.id,
    baseVersion: second.interview.version, expectedTranscriptVersion: second.transcriptVersion });
  assert.deepEqual(f.data.interviewTranscripts, []);
  assert.ok(f.data.interviewQuestions.every(q => q.lineRange === null && q.version === 2));
});

test("较新面试数据允许转写只读查询，阻止任何写入", async () => {
  const f = fixture({ interviewsSchemaVersion: 2 });
  const result = await f.mutate({ operation: "transcript.get", interviewId: f.interview.id });
  assert.equal(result.readOnly, true);
  assert.match(result.warning, /升级/);
  await assert.rejects(f.save(), /升级/);
  assert.deepEqual(f.writes, []);
});
