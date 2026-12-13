import { validateInterview, validateQuestion, validateTranscript, validateReviewRun, validateSyncLogEntry } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, INTERVIEW_KEYS, assertInterviewSchemaWritable } from "./state.js";

const reject = (message) => { throw new Error(`备份校验失败：${message}`); };
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const slotOf = (interview) => JSON.stringify([interview.recordId, interview.round, interview.roundSeq]);
const groupOf = (interview) => JSON.stringify([interview.recordId, interview.round]);
const indexById = (entries) => new Map(entries.map((item) => [item.id, item]));

function validateList(items, validate, label) {
  if (!Array.isArray(items) || items.length > 50000) reject(`${label}应为不超过 50000 项的列表`);
  const output = items.map((item) => validate(item));
  if (new Set(output.map((item) => item.id)).size !== output.length) reject(`${label}中存在重复 ID`);
  return output;
}

function validateSyncLog(value) {
  if (!isObject(value)) reject("面试同步日志应为对象");
  const entries = Object.entries(value);
  if (entries.length > 50000) reject("面试同步日志超过 50000 项");
  return Object.fromEntries(entries.map(([key, entry]) => [key, validateSyncLogEntry(key, entry)]));
}

export function validateInterviewData(data) {
  if (!INTERVIEW_KEYS.every((key) => Object.hasOwn(data, key))) reject("面试备份缺少数据项");
  assertInterviewSchemaWritable(data.interviewsSchemaVersion);
  if (data.interviewsSchemaVersion !== INTERVIEWS_SCHEMA_VERSION) reject("面试数据版本无效");
  const interviews = validateList(data.interviews, validateInterview, "面试");
  const questions = validateList(data.interviewQuestions, validateQuestion, "面试问题");
  const transcripts = validateList(data.interviewTranscripts, validateTranscript, "转写");
  const log = validateSyncLog(data.interviewSyncLog);

  const interviewsById = indexById(interviews);
  const occupiedSlots = new Set();
  for (const interview of interviews) {
    if (interview.recordId !== null) {
      const slot = slotOf(interview);
      if (occupiedSlots.has(slot)) reject("同一投递的面试轮次与序号重复");
      occupiedSlots.add(slot);
    }
    if (interview.syncKey) {
      const entry = log[interview.syncKey];
      // A pre-existing meeting can be rediscovered after a missing log was initialized.
      if (!entry || entry.interviewId !== interview.id ||
          (entry.reason !== interview.source && entry.reason !== "manual_exists")) reject("面试与原同步日志不一致");
    }
  }
  for (const [key, item] of Object.entries(log)) {
    const owner = interviewsById.get(item.interviewId);
    // A log survives deletion, and a later edit can change the interview's round or record.
    if (owner && item.reason !== "manual_exists" && (owner.syncKey !== key || owner.source !== item.reason)) {
      reject("面试同步日志与对应面试不一致");
    }
  }
  for (const question of questions) {
    const interview = interviewsById.get(question.interviewId);
    if (!interview || question.recordId !== interview.recordId) reject("问题与所属面试的关联无效");
  }
  if (new Set(transcripts.map((item) => item.interviewId)).size !== transcripts.length) reject("同一场面试有多份转写");
  const transcriptsById = indexById(transcripts);
  for (const transcript of transcripts) {
    if (!interviewsById.has(transcript.interviewId)) reject("转写引用的面试不存在");
  }
  const runs = validateList(data.interviewReviewRuns, (run) => {
    const transcript = transcriptsById.get(run?.transcriptId);
    if (!transcript || transcript.interviewId !== run.interviewId) reject("复盘与面试或转写的关联无效");
    return validateReviewRun(run, { lineCount: transcript.lines.length });
  }, "复盘记录");
  return { interviews, interviewQuestions: questions, interviewTranscripts: transcripts,
    interviewReviewRuns: runs, interviewSyncLog: log, interviewsSchemaVersion: INTERVIEWS_SCHEMA_VERSION };
}

function sameTranscriptEvidence(left, right) {
  if (left.interviewId !== right.interviewId || left.id !== right.id || left.lines.length !== right.lines.length) return false;
  const roles = Object.entries(left.speakerMap);
  if (roles.length !== Object.keys(right.speakerMap).length || roles.some(([key, role]) => right.speakerMap[key] !== role)) return false;
  return left.lines.every((line, index) => {
    const other = right.lines[index];
    return line.text === other.text && line.speaker === other.speaker && line.startMs === other.startMs && line.endMs === other.endMs;
  });
}

// A colliding parent must not attach its questions or transcripts to a different interview.
// A locally deleted synchronized interview stays deleted when an older snapshot is merged.
export function mergeInterviewData(current, incoming) {
  let conflicts = 0;
  let renumbered = 0;
  const byId = indexById(current.interviews);
  const localSlots = new Set(current.interviews.filter((item) => item.recordId !== null).map(slotOf));
  const localGroups = new Set(current.interviews.filter((item) => item.recordId !== null).map(groupOf));
  const highestSeq = new Map();
  for (const item of [...current.interviews, ...incoming.interviews]) {
    const group = groupOf(item);
    highestSeq.set(group, Math.max(highestSeq.get(group) ?? 0, item.roundSeq));
  }
  const deletedIds = new Set(Object.values(current.interviewSyncLog).map((item) => item.interviewId).filter((id) => !byId.has(id)));
  const blocked = new Set();
  for (const item of incoming.interviews) {
    const local = byId.get(item.id);
    if (local) {
      conflicts++;
      if (local.syncKey !== item.syncKey) blocked.add(item.id);
    } else if (deletedIds.has(item.id) || item.syncKey && (Object.hasOwn(current.interviewSyncLog, item.syncKey) || localGroups.has(groupOf(item)))) {
      conflicts++;
      blocked.add(item.id);
    } else if (item.recordId !== null && localSlots.has(slotOf(item))) {
      const group = groupOf(item);
      const next = highestSeq.get(group) + 1;
      if (!Number.isSafeInteger(next)) reject("同类面试场次序号已满，请先核对场次");
      byId.set(item.id, { ...item, roundSeq: next });
      highestSeq.set(group, next);
      renumbered++;
    } else {
      byId.set(item.id, item);
    }
  }

  function append(existing, added, canAdd, canonicalize = (item) => item) {
    const ids = new Set(existing.map((item) => item.id));
    const result = [...existing];
    for (const item of added) {
      if (ids.has(item.id) || blocked.has(item.interviewId) || !canAdd(item)) conflicts++;
      else result.push(canonicalize(item));
    }
    return result;
  }
  const existingTranscripts = indexById(current.interviewTranscripts);
  const withTranscript = new Map(current.interviewTranscripts.map((item) => [item.interviewId, item]));
  const incompatibleEvidence = new Set();
  for (const incomingTranscript of incoming.interviewTranscripts) {
    const existing = withTranscript.get(incomingTranscript.interviewId) || existingTranscripts.get(incomingTranscript.id);
    if (existing && !sameTranscriptEvidence(existing, incomingTranscript)) incompatibleEvidence.add(incomingTranscript.interviewId);
  }
  const transcripts = append(current.interviewTranscripts, incoming.interviewTranscripts, (item) => !withTranscript.has(item.interviewId));
  const questions = append(current.interviewQuestions, incoming.interviewQuestions,
    (item) => !incompatibleEvidence.has(item.interviewId) || item.lineRange === null && item.source !== "ai",
    (item) => ({ ...item, recordId: byId.get(item.interviewId).recordId }));
  const transcriptsById = indexById(transcripts);
  const runs = append(current.interviewReviewRuns, incoming.interviewReviewRuns, (item) => {
    const transcript = transcriptsById.get(item.transcriptId);
    return transcript?.interviewId === item.interviewId && !incompatibleEvidence.has(item.interviewId);
  });
  const log = { ...current.interviewSyncLog };
  for (const [key, entry] of Object.entries(incoming.interviewSyncLog)) {
    if (Object.hasOwn(log, key)) continue;
    const owner = byId.get(entry.interviewId);
    if (owner && entry.reason !== "manual_exists" && owner.syncKey !== key) { conflicts++; continue; }
    log[key] = entry;
  }
  const data = validateInterviewData({ interviews: [...byId.values()], interviewQuestions: questions,
    interviewTranscripts: transcripts, interviewReviewRuns: runs, interviewSyncLog: log,
    interviewsSchemaVersion: INTERVIEWS_SCHEMA_VERSION });
  return { data, conflicts, renumbered };
}
