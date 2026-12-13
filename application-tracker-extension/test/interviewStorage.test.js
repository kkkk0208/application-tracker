import test from "node:test";
import assert from "node:assert/strict";
import { STORAGE_KEY } from "../src/constants.js";
import { createInterview } from "../src/interviews/model.js";
import { emptyInterviewState, INTERVIEW_KEYS, readInterviewState } from "../src/interviews/state.js";
import { applyInterviewMutation } from "../src/interviews/storage.js";
import { createMutationQueue } from "../src/storageMutations.js";

const a = "synthetic-application-a";
const b = "synthetic-application-b";
function fixture(initial = {}) {
  let data = structuredClone({ [STORAGE_KEY]: [{ id: a }, { id: b }], ...initial });
  const reads = [], writes = [];
  const storage = {
    async get(keys) {
      const names = Array.isArray(keys) ? keys : [keys];
      reads.push(names);
      return Object.fromEntries(names.filter((name) => Object.hasOwn(data, name)).map((name) => [name, structuredClone(data[name])]));
    },
    async set(values) {
      writes.push(Object.keys(values)); data = { ...data, ...structuredClone(values) };
    }
  };
  const mutate = (operation, payload = {}) => applyInterviewMutation(storage, { operation, ...payload });
  const interview = (recordId = a, draft = {}) => mutate("interview.create", { draft: { recordId, round: "first", ...draft } });
  const question = (interviewId, draft = {}) => mutate("question.create", { draft: { interviewId, text: "举一个虚构案例", ...draft } });
  return { storage, mutate, interview, question, reads, writes, snapshot: () => structuredClone(data) };
}

test("first interview read initializes exactly six keys and repeated lists never fetch transcript bodies", async () => {
  const f = fixture();
  assert.deepEqual(await f.mutate("interviews.list"), { items: [], schemaVersion: 1, warning: "", readOnly: false });
  assert.deepEqual(Object.keys(f.snapshot()).filter((key) => key !== STORAGE_KEY).sort(), [...INTERVIEW_KEYS].sort());
  assert.equal(f.writes.length, 1);
  f.reads.length = 0;
  await f.mutate("interviews.list");
  await f.mutate("questions.list");
  assert.deepEqual(f.reads, [["interviews", "interviewsSchemaVersion"], ["interviewQuestions", "interviewsSchemaVersion"]]);
  assert.equal(f.writes.length, 1);
});

test("partial interview schema initialization preserves surviving stored entities", async () => {
  const existing = createInterview({ round: "hr", recordId: null });
  const f = fixture({ interviews: [existing] });
  assert.deepEqual((await f.mutate("interviews.list")).items, [existing]);
  assert.ok(!f.writes[0].includes("interviews"));
  assert.deepEqual(f.snapshot().interviews, [existing]);
});

test("malformed interview containers and invalid schema versions cannot be replaced by empty state", async () => {
  for (const initial of [{ interviews: null }, { interviewSyncLog: [] }, { interviewsSchemaVersion: 0 }, { interviewsSchemaVersion: "2" }]) {
    const f = fixture(initial);
    await assert.rejects(readInterviewState(f.storage, { writable: true }), /格式|版本/);
    assert.equal(f.writes.length, 0);
  }
});

test("newer interview schemas allow read-only lists and block all writes or migration", async () => {
  const newer = { interviewsSchemaVersion: 2, interviews: [{ id: "future", round: "future_round", futureField: true }] };
  const f = fixture(newer);
  const before = f.snapshot();
  const result = await f.mutate("interviews.list");
  assert.equal(result.readOnly, true);
  assert.match(result.warning, /升级扩展/);
  assert.deepEqual(result.items, newer.interviews);
  assert.deepEqual((await f.mutate("questions.list")).items, []);
  await assert.rejects(f.interview(), /升级扩展/);
  await assert.rejects(f.mutate("interviews.detachRecord", { recordId: a }), /升级扩展/);
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.writes.length, 0);
});

test("manual interview creation validates the linked record and rejects forged auto provenance", async () => {
  const f = fixture();
  const saved = await f.interview();
  assert.equal(saved.recordId, a);
  assert.equal(saved.source, "manual");
  assert.equal(saved.version, 1);
  assert.equal(saved.syncKey, null);
  await assert.rejects(f.interview("missing"), /不存在/);
  await assert.rejects(f.interview(a, { source: "auto", syncKey: a + ":first" }), /同步/);
  assert.deepEqual(f.snapshot().interviews, [saved]);
});

test("queued manual interviews allocate different round sequences within the same application", async () => {
  const f = fixture();
  const queued = createMutationQueue(f.storage);
  const draft = { round: "first", recordId: a };
  const [first, second] = await Promise.all([
    queued({ operation: "interview.create", draft }), queued({ operation: "interview.create", draft })
  ]);
  assert.equal(first.roundSeq, 1);
  assert.equal(second.roundSeq, 2);
  assert.equal(await queued({ operation: "interviews.nextRoundSeq", recordId: a, round: "first" }), 3);
  assert.equal((await f.interview(b)).roundSeq, 1);
  assert.equal((await f.interview(null)).roundSeq, 1);
  assert.equal((await f.interview(null)).roundSeq, 1);
  await assert.rejects(f.interview(a, { roundSeq: 2 }), /场次序号/);
});

test("strict optimistic interview and question patches leave later edits untouched", async () => {
  const f = fixture();
  const i = await f.interview();
  const q = await f.question(i.id);
  const edit = { id: i.id, baseVersion: 1, changes: { summary: "准备案例" } };
  assert.equal((await f.mutate("interview.patch", edit)).version, 2);
  await assert.rejects(f.mutate("interview.patch", edit), /版本冲突/);
  await assert.rejects(f.mutate("interview.patch", { id: i.id, changes: {} }), /版本冲突/);
  const qEdit = { id: q.id, baseVersion: 1, changes: { rating: "solid" } };
  const updated = await f.mutate("question.patch", qEdit);
  assert.equal(updated.version, 2);
  assert.deepEqual(updated.editedFields, ["rating"]);
  const before = f.snapshot();
  await assert.rejects(f.mutate("question.patch", qEdit), /版本冲突/);
  await assert.rejects(f.mutate("question.delete", { id: q.id, baseVersion: 1 }), /版本冲突/);
  await assert.rejects(f.mutate("interview.patch", { id: i.id, baseVersion: 2, changes: { id: "forged" } }), /系统字段/);
  assert.deepEqual(f.snapshot(), before);
});

test("question creation derives the application from its interview and rejects inconsistent links", async () => {
  const f = fixture();
  const i = await f.interview();
  const q = await f.question(i.id);
  assert.equal(q.recordId, a);
  await assert.rejects(f.question("unknown"), /不存在/);
  await assert.rejects(f.question(i.id, { recordId: b }), /不一致/);
  await assert.rejects(f.mutate("question.patch", { id: q.id, baseVersion: 1, changes: { recordId: b } }), /系统字段/);
  await f.mutate("question.delete", { id: q.id });
  assert.deepEqual(f.snapshot().interviewQuestions, []);
});

test("interview reassignment propagates question links and their versions in one write", async () => {
  const f = fixture();
  const i = await f.interview();
  const q = await f.question(i.id);
  const beforeWrites = f.writes.length;
  const changed = await f.mutate("interview.patch", { id: i.id, baseVersion: i.version, changes: { recordId: b } });
  const currentQ = f.snapshot().interviewQuestions[0];
  assert.equal(currentQ.id, q.id);
  assert.equal(changed.recordId, b);
  assert.equal(currentQ.recordId, b);
  assert.equal(currentQ.version, q.version + 1);
  assert.equal(f.writes.length, beforeWrites + 1);
  assert.deepEqual(f.writes.at(-1).sort(), ["interviews", "interviewQuestions"].sort());
  await assert.rejects(f.mutate("question.patch", { id: q.id, baseVersion: q.version, changes: {} }), /版本冲突/);
});

test("detach and cascade delete preserve unrelated interviews and historical sync tombstones", async () => {
  const auto = createInterview({ recordId: a, round: "first", source: "auto", syncKey: a + ":first" });
  const log = { [auto.syncKey]: { reason: "auto", interviewId: auto.id, at: auto.createdAt } };
  const f = fixture({ ...emptyInterviewState(), interviews: [auto], interviewSyncLog: log });
  const q = await f.question(auto.id);
  const sibling = await f.interview(b);
  const another = await f.question(sibling.id);
  assert.equal(await f.mutate("interviews.detachRecord", { recordId: a }), 1);
  let data = f.snapshot();
  assert.equal(data.interviews[0].recordId, null);
  assert.equal(data.interviews[0].syncKey, auto.syncKey);
  assert.equal(data.interviewQuestions.find((item) => item.id === q.id).recordId, null);
  await f.mutate("interview.delete", { id: auto.id });
  data = f.snapshot();
  assert.deepEqual(data.interviewSyncLog, log);
  assert.deepEqual(data.interviews, [sibling]);
  assert.deepEqual(data.interviewQuestions, [another]);
  assert.equal(await f.mutate("interviews.deleteByRecord", { recordId: b }), 1);
  assert.equal(await f.mutate("interviews.deleteByRecord", { recordId: b }), 0);
  assert.deepEqual(f.snapshot().interviewQuestions, []);
});

test("interview filters and question bank filters respect each interview and explicit null values", async () => {
  const f = fixture();
  const i = await f.interview(a, { date: "2026-09-02" });
  const j = await f.interview(b, { round: "second" });
  const q = await f.question(i.id, { text: "Why this team?", category: "motivation", tags: ["案例"] });
  await f.question(j.id, { rating: "solid" });
  assert.deepEqual((await f.mutate("interviews.list", { filters: { recordId: a } })).items, [i]);
  assert.deepEqual((await f.mutate("interviews.list", { filters: { dateFrom: "2026-09-01", dateTo: "2026-09-30" } })).items, [i]);
  assert.deepEqual((await f.mutate("questions.list", { filters: { search: "WHY", tag: "案例", category: "motivation", rating: null } })).items, [q]);
});
