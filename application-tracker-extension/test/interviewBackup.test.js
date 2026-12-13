import test from "node:test";
import assert from "node:assert/strict";
import { createBackup, prepareRestore, validateBackup } from "../src/backup.js";
import { createInterview, createQuestion } from "../src/interviews/model.js";
import { emptyInterviewState, INTERVIEW_KEYS } from "../src/interviews/state.js";

const now = "2026-01-12T12:00:00.000Z";
const interview = (id, fields = {}) => ({ ...createInterview({ recordId: "example-record", round: "first", ...fields }), id });
const question = (id, parent) => ({ ...createQuestion({ interviewId: parent.id, recordId: parent.recordId, category: "other", text: "示例问题？" }), id });
function sample() {
  const meeting = interview("example-interview");
  const transcript = { id: "example-transcript", interviewId: meeting.id, source: "paste", fileName: "",
    fileFormat: "paste", lines: [{ n: 1, speaker: null, startMs: null, endMs: null, text: "示例问题？" }],
    speakerMap: {}, guide: null, importedAt: now, charCount: 5 };
  const run = { id: "example-review", interviewId: meeting.id, transcriptId: transcript.id, provider: "local", model: "fixture",
    promptVersion: "1", baseVersion: 1, status: "running", sentAt: now, finishedAt: null, output: null, acceptedIds: [], error: null };
  return { ...emptyInterviewState(), interviews: [meeting], interviewQuestions: [question("example-question", meeting)],
    interviewTranscripts: [transcript], interviewReviewRuns: [run],
    interviewSyncLog: { "example-record:first": { reason: "manual_exists", interviewId: meeting.id, at: now } } };
}
function synchronized(id, origin = "auto") {
  const key = "example-record:first";
  const meeting = interview(id, { source: origin, syncKey: key });
  return { ...emptyInterviewState(), interviews: [meeting], interviewQuestions: [question(`question-${id}`, meeting)],
    interviewSyncLog: { [key]: { reason: origin, interviewId: id, at: now } } };
}

test("v4 backups round-trip all six interview stores without exporting AI settings", () => {
  const original = sample();
  const backup = createBackup({ ...original, aiSettings: { apiKey: "EXAMPLE_ONLY" } }, now);
  assert.equal(backup.schemaVersion, 4);
  assert.equal(JSON.stringify(backup).includes("EXAMPLE_ONLY"), false);
  const checked = validateBackup(JSON.parse(JSON.stringify(backup)));
  for (const key of INTERVIEW_KEYS) assert.deepEqual(checked.data[key], original[key]);
  const preview = prepareRestore({}, backup, "replace");
  assert.deepEqual(preview.data, backup.data);
  assert.equal(preview.summary.incomingInterviews, 1);
  assert.equal(preview.summary.incomingQuestions, 1);
  assert.equal(preview.summary.resultInterviews, 1);
  assert.equal(preview.summary.resultQuestions, 1);
  assert.equal(preview.summary.preservedInterviewData, false);
});

test("old v2 and v3 backups keep every local interview store in merge and replace", () => {
  const current = sample();
  const oldFull = createBackup({}, now);
  oldFull.schemaVersion = 3;
  for (const key of INTERVIEW_KEYS) delete oldFull.data[key];
  const oldPartial = { schemaVersion: 2, exportedAt: now, profile: {}, memories: [], legacyMemories: [] };
  for (const old of [oldPartial, oldFull]) {
    for (const mode of ["replace", "merge"]) {
      const restored = prepareRestore(current, old, mode);
      for (const key of INTERVIEW_KEYS) assert.deepEqual(restored.data[key], current[key]);
      assert.equal(restored.summary.preservedInterviewData, true);
      assert.equal(restored.summary.incomingInterviews, 0);
      assert.equal(restored.summary.resultInterviews, 1);
    }
  }
  const replacement = prepareRestore(current, createBackup({}, now), "replace");
  assert.deepEqual(replacement.data.interviews, []);
  assert.equal(replacement.summary.preservedInterviewData, false);
});

test("v4 rejects incomplete files, invalid stores and unsupported future interview schema versions", () => {
  const good = createBackup({}, now);
  for (const key of INTERVIEW_KEYS) {
    const missing = structuredClone(good);
    delete missing.data[key];
    assert.throws(() => validateBackup(missing), /缺少/);
  }
  assert.throws(() => validateBackup({ ...good, data: { ...good.data, interviewQuestions: null } }), /列表/);
  assert.throws(() => validateBackup({ ...good, data: { ...good.data, interviewsSchemaVersion: 2 } }), /升级/);
  assert.throws(() => createBackup({ interviewsSchemaVersion: 2 }), /升级/);
  assert.throws(() => prepareRestore({ interviewsSchemaVersion: 2 }, good, "replace"), /升级/);
});

test("backup validation rejects broken parent links, duplicate round slots and contradictory logs", () => {
  const good = sample();
  const invalid = [
    { interviewQuestions: [{ ...good.interviewQuestions[0], interviewId: "other" }] },
    { interviewQuestions: [{ ...good.interviewQuestions[0], recordId: null }] },
    { interviews: [...good.interviews, { ...good.interviews[0], id: "duplicate-slot" }] },
    { interviewTranscripts: [{ ...good.interviewTranscripts[0], interviewId: "other" }] },
    { interviewTranscripts: [...good.interviewTranscripts, { ...good.interviewTranscripts[0], id: "another" }] },
    { interviewReviewRuns: [{ ...good.interviewReviewRuns[0], transcriptId: "other" }] },
    { interviewSyncLog: { "invalid-key": { reason: "auto", interviewId: "deleted", at: now } } },
    { interviewSyncLog: { "example-record:first": { reason: "auto", interviewId: good.interviews[0].id, at: now } } }
  ];
  for (const changes of invalid) assert.throws(() => createBackup({ ...good, ...changes }), /面试|问题|转写|同步/);
  assert.throws(() => createBackup({ ...synchronized("auto"), interviewSyncLog: {} }), /日志/);
});

test("recovery preserves detached meetings, historical sync keys, missing record IDs and gaps in round numbers", () => {
  const original = synchronized("detached");
  original.interviews[0] = { ...original.interviews[0], recordId: null, round: "hr" };
  original.interviewQuestions[0].recordId = null;
  original.interviews.push(interview("other-detached", { recordId: null, round: "hr" }));
  original.interviews.push(interview("old-record", { roundSeq: 3 }));
  original.interviewSyncLog["example-record:final"] = { reason: "auto", interviewId: "deleted", at: now };
  const saved = createBackup(original, now);
  const restored = prepareRestore({}, saved, "replace").data;
  for (const key of INTERVIEW_KEYS) assert.deepEqual(restored[key], original[key]);
});

test("a merge keeps the local synchronized meeting and cannot resurrect a locally deleted one", () => {
  const current = synchronized("local");
  const incoming = createBackup(synchronized("incoming", "import"), now);
  const kept = prepareRestore(current, incoming, "merge");
  assert.deepEqual(kept.data.interviews, current.interviews);
  assert.deepEqual(kept.data.interviewQuestions, current.interviewQuestions);
  assert.deepEqual(kept.data.interviewSyncLog, current.interviewSyncLog);
  assert.equal(kept.summary.conflictCount, 2);
  current.interviews = [];
  current.interviewQuestions = [];
  const deleted = prepareRestore(current, incoming, "merge");
  assert.deepEqual(deleted.data.interviews, []);
  assert.deepEqual(deleted.data.interviewQuestions, []);
  assert.deepEqual(deleted.data.interviewSyncLog, current.interviewSyncLog);
});

test("new questions added by backup merge follow a locally detached parent and colliding transcripts remain local", () => {
  const backup = createBackup(sample(), now);
  const current = sample();
  current.interviews[0].recordId = null;
  current.interviewQuestions = [];
  current.interviewTranscripts[0].id = "new-local-transcript";
  current.interviewReviewRuns = [];
  const merged = prepareRestore(current, backup, "merge").data;
  assert.equal(merged.interviewQuestions[0].recordId, null);
  assert.equal(merged.interviewTranscripts[0].id, "new-local-transcript");
  assert.deepEqual(merged.interviewReviewRuns, []);
  assert.doesNotThrow(() => createBackup(merged));
});

test("valid synchronized legacy record IDs with line breaks survive backup and restore", () => {
  const recordId = "example\nrecord";
  const syncKey = recordId + ":first";
  const automatic = interview("legacy-auto", { recordId, source: "auto", syncKey });
  const current = { ...emptyInterviewState(), interviews: [automatic],
    interviewSyncLog: { [syncKey]: { reason: "auto", interviewId: automatic.id, at: now } } };
  const restored = prepareRestore({}, createBackup(current), "replace");
  assert.deepEqual(restored.data.interviews, current.interviews);
  assert.deepEqual(restored.data.interviewSyncLog, current.interviewSyncLog);
});

test("different manual meetings with colliding round sequences both survive and repeated merges stay stable", () => {
  const local = interview("local-manual");
  const first = interview("incoming-manual");
  const second = interview("other-incoming", { roundSeq: 2 });
  const backup = createBackup({ interviews: [first, second], interviewQuestions: [question("incoming-q", first)] });
  const merged = prepareRestore({ interviews: [local] }, backup, "merge");
  assert.deepEqual(merged.data.interviews.map((item) => [item.id, item.roundSeq]), [
    ["local-manual", 1], ["incoming-manual", 3], ["other-incoming", 2]
  ]);
  assert.equal(merged.summary.renumberedInterviews, 1);
  assert.equal(merged.data.interviewQuestions[0].interviewId, first.id);
  const repeat = prepareRestore(merged.data, backup, "merge");
  assert.deepEqual(repeat.data, merged.data);
  assert.equal(repeat.summary.renumberedInterviews, 0);
});

test("an automatic interview overlapping a local manual round cannot attach its questions to that local meeting", () => {
  const local = interview("local-manual", { roundSeq: 2 });
  const merged = prepareRestore({ interviews: [local] }, createBackup(synchronized("imported-auto")), "merge");
  assert.deepEqual(merged.data.interviews, [local]);
  assert.deepEqual(merged.data.interviewQuestions, []);
  assert.equal(merged.data.interviewSyncLog["example-record:first"].interviewId, "imported-auto");
  assert.doesNotThrow(() => createBackup(merged.data));
});

test("same-ID transcripts with changed evidence do not acquire reviews or questions based on the other text", () => {
  const incoming = sample();
  incoming.interviewQuestions[0].lineRange = [1, 1];
  const backup = createBackup(incoming);
  const local = structuredClone(incoming);
  local.interviewReviewRuns = [];
  local.interviewQuestions = [];
  const unchanged = prepareRestore(local, backup, "merge");
  assert.equal(unchanged.data.interviewReviewRuns.length, 1);
  assert.equal(unchanged.data.interviewQuestions.length, 1);
  local.interviewTranscripts[0].lines[0].text = "另一次回答";
  const changed = prepareRestore(local, backup, "merge");
  assert.deepEqual(changed.data.interviewTranscripts, local.interviewTranscripts);
  assert.deepEqual(changed.data.interviewReviewRuns, []);
  assert.deepEqual(changed.data.interviewQuestions, []);
});
