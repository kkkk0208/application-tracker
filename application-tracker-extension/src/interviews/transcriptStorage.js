import { createId } from "../model.js";
import { requestStorageMutation } from "../storageClient.js";
import { versionOf } from "../assistant/planner.js";
import { createQuestion, validateInterview, validateTranscript } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, UPGRADE_MESSAGE, readInterviewState } from "./state.js";
import { countTranscriptCharacters, getTranscriptCandidates, transcriptQuestionKey } from "./transcriptQuestions.js";
import { removeReviewLocalData } from "./reviewState.js";

const transcriptFields = ["source", "fileName", "fileFormat", "lines", "speakerMap", "guide"];
const scheduleFields = ["date", "time", "durationMin"];
const version = value => value ? versionOf(value) : null;
function allowedFields(object, fields, label) {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
    Object.keys(object).some(key => !fields.includes(key))) throw new Error(label + "包含不支持的字段");
  return object;
}

function withSpeakers(transcript) {
  const result = validateTranscript(transcript);
  const labels = new Set(result.lines.map(line => line.speaker));
  if (Object.keys(result.speakerMap).some(label => !labels.has(label))) throw new Error("转写中的说话人已变化，请重新核对");
  return result;
}

function chooseQuestions(transcript, ids, questions, meeting) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new Error("请重新选择要保存的问题");
  if (!ids.length) return [];
  const candidates = new Map(getTranscriptCandidates(transcript).map(candidate => [candidate.id, candidate]));
  const existing = questions.filter(question => question.interviewId === meeting.id);
  const seen = new Set(existing.map(question => transcriptQuestionKey(question.text)));
  let order = existing.reduce((last, question) => Math.max(last, question.order), 0);
  const added = [];
  for (const id of new Set(ids)) {
    const candidate = candidates.get(id);
    if (!candidate) throw new Error("候选问题已变化，请检查说话人和问题后重试");
    const key = transcriptQuestionKey(candidate.text);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(createQuestion({ interviewId: meeting.id, recordId: meeting.recordId, order: ++order,
      source: "import", text: candidate.text, lineRange: candidate.lineRange }));
  }
  return added;
}

export async function handleTranscriptMutation(storage, mutation) {
  const { operation, interviewId, baseVersion, expectedTranscriptVersion } = mutation;
  if (typeof interviewId !== "string" || !interviewId.trim()) throw new Error("缺少面试 ID");
  const importing = operation === "transcript.import";
  const removing = operation === "transcript.delete";
  const reading = operation === "transcript.get";
  if (!reading && !importing && !removing && operation !== "transcript.updateSpeakers") throw new Error("未知的转写操作");
  const state = await readInterviewState(storage, { writable: !reading, keys: reading ? ["interviewTranscripts"] : ["interviews", "interviewTranscripts"] });
  const readOnly = state.interviewsSchemaVersion > INTERVIEWS_SCHEMA_VERSION;
  const transcript = Array.isArray(state.interviewTranscripts) ?
    state.interviewTranscripts.find(entry => entry?.interviewId === interviewId) ?? null : null;
  const transcriptVersion = version(transcript);
  if (reading) return { transcript, transcriptVersion, readOnly, warning: readOnly ? UPGRADE_MESSAGE : "" };
  const previous = state.interviews.find(item => item.id === interviewId);
  if (!previous) throw new Error("这场面试已删除，请返回列表");
  if (baseVersion !== previous.version || expectedTranscriptVersion !== transcriptVersion) {
    throw new Error("面试或转写已在另一页面修改，请重新打开详情核对");
  }
  if (!importing && !transcript) throw new Error("这场面试没有转写");
  const now = new Date().toISOString();
  let nextTranscript = null;
  if (importing) {
    const draft = allowedFields(mutation.transcript, transcriptFields, "转写");
    if (!Array.isArray(draft.lines) || !draft.lines.length) throw new Error("转写至少需要一段正文");
    nextTranscript = withSpeakers({ ...draft, id: createId(), interviewId, importedAt: now,
      charCount: countTranscriptCharacters(draft.lines) });
  } else if (!removing) nextTranscript = withSpeakers({ ...transcript, speakerMap: mutation.speakerMap });
  const schedule = importing ? allowedFields(mutation.schedule ?? {}, scheduleFields, "时间建议") : {};
  const status = schedule.date && previous.status === "unscheduled" ? "scheduled" : previous.status;
  const interview = validateInterview({ ...previous, ...schedule, status, version: previous.version + 1, updatedAt: now });
  const write = { interviews: state.interviews.map(item => item.id === interviewId ? interview : item),
    interviewTranscripts: state.interviewTranscripts.filter(item => item.interviewId !== interviewId) };
  if (nextTranscript) write.interviewTranscripts.push(nextTranscript);

  let added = [];
  if (importing || removing) {
    const keys = transcript ? ["interviewQuestions", "interviewReviewRuns"] : ["interviewQuestions"];
    const related = await readInterviewState(storage, { writable: true, keys });
    const questions = related.interviewQuestions;
    const preserved = transcript ? questions.map(question => question.interviewId === interviewId && question.lineRange !== null
      ? { ...question, lineRange: null, version: question.version + 1, updatedAt: now } : question) : questions;
    if (importing) added = chooseQuestions(nextTranscript, mutation.questionIds, preserved, interview);
    if (added.length || preserved.some((item, index) => item !== questions[index])) write.interviewQuestions = [...preserved, ...added];
    if (transcript) {
      const remaining = related.interviewReviewRuns.filter(run => run.transcriptId !== transcript.id);
      if (remaining.length !== related.interviewReviewRuns.length) write.interviewReviewRuns = remaining;
      Object.assign(write, await removeReviewLocalData(storage, new Set([interviewId])));
    }
  }
  await storage.set(write);
  return { interview, transcript: nextTranscript, transcriptVersion: version(nextTranscript), questionsAdded: added.length };
}

export const getInterviewTranscript = interviewId => requestStorageMutation({ operation: "transcript.get", interviewId });
export const importInterviewTranscript = payload => requestStorageMutation({ ...payload, operation: "transcript.import" });
export const updateTranscriptSpeakers = payload => requestStorageMutation({ ...payload, operation: "transcript.updateSpeakers" });
export const deleteInterviewTranscript = payload => requestStorageMutation({ ...payload, operation: "transcript.delete" });
