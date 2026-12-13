import { STORAGE_KEY } from "../constants.js";
import { requestStorageMutation } from "../storageClient.js";
import { createInterview, createQuestion, validateInterview, validateQuestion, INTERVIEW_ROUNDS } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, UPGRADE_MESSAGE, readInterviewState } from "./state.js";
import { removeReviewLocalData } from "./reviewState.js";

export const relatedKeys = ["interviews", "interviewQuestions", "interviewTranscripts", "interviewReviewRuns"];
const metadata = ["id", "version", "createdAt", "updatedAt", "source"];

function fieldsObject(value, forbidden = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请输入有效的面试或问题资料");
  for (const name of forbidden) {
    if (Object.hasOwn(value, name)) throw new Error(`不能修改系统字段 ${name}`);
  }
  return value;
}

function requireId(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("缺少有效的记录 ID");
}

function findEntity(items, id) {
  requireId(id);
  const entry = items.find((item) => item.id === id);
  if (!entry) throw new Error("记录已删除或不存在，请刷新后重试");
  return entry;
}

function checkVersion(entry, baseVersion) {
  if (entry.version !== baseVersion) throw new Error("版本冲突：记录已更改，请刷新后核对");
}

function updateEntity(entry, changes, validate) {
  return validate({ ...entry, ...changes, version: entry.version + 1, updatedAt: new Date().toISOString() });
}

async function requireLinkedRecord(storage, recordId) {
  if (recordId === null) return;
  requireId(recordId);
  const result = await storage.get(STORAGE_KEY);
  findEntity(result[STORAGE_KEY] ?? [], recordId);
}

function nextSequence(items, recordId, round) {
  if (recordId !== null) requireId(recordId);
  if (!INTERVIEW_ROUNDS.includes(round)) throw new Error("面试轮次无效");
  if (recordId === null) return 1;
  let last = 0;
  for (const item of items) {
    if (item.recordId === recordId && item.round === round) last = Math.max(last, item.roundSeq);
  }
  return last + 1;
}

function checkSequence(items, interview) {
  if (interview.recordId !== null && items.some((item) => item.id !== interview.id && item.recordId === interview.recordId
    && item.round === interview.round && item.roundSeq === interview.roundSeq)) {
    throw new Error("这条投递已有相同轮次和场次序号的面试");
  }
}

function listStatus(state) {
  const readOnly = state.interviewsSchemaVersion > INTERVIEWS_SCHEMA_VERSION;
  return { schemaVersion: state.interviewsSchemaVersion, readOnly, warning: readOnly ? UPGRADE_MESSAGE : "" };
}

function listItems(state, key, filters, exactFields) {
  const criteria = fieldsObject(filters ?? {});
  const isInterview = key === "interviews";
  const supported = [...exactFields, ...(isInterview ? ["dateFrom", "dateTo"] : ["search", "tag"])];
  if (Object.keys(criteria).some((field) => !supported.includes(field))) throw new Error("未知的筛选条件");
  const status = listStatus(state);
  const values = state[key];
  if (values != null && !Array.isArray(values)) throw new Error(status.warning || "数据格式错误");
  const items = (values ?? []).filter((item) => {
    if (!item || exactFields.some((field) => Object.hasOwn(criteria, field) && criteria[field] !== item[field])) return false;
    if (criteria.dateFrom && (!item.date || item.date < criteria.dateFrom)) return false;
    if (criteria.dateTo && (!item.date || item.date > criteria.dateTo)) return false;
    if (criteria.tag && !item.tags?.includes(criteria.tag)) return false;
    return !criteria.search || String(item.text ?? "").toLowerCase().includes(String(criteria.search).toLowerCase());
  });
  return { items, ...status };
}

function interviewIndex(state) {
  const result = listItems(state, "interviews", {}, []);
  const fields = ["id", "recordId", "round", "roundLabel", "roundSeq", "date", "time", "timezone", "format",
    "status", "outcome", "createdAt", "updatedAt", "version"];
  // Keep private notes and original answers on the detail pages.
  result.items = result.items.filter(item => typeof item.id === "string" && item.id.trim())
    .map(item => Object.fromEntries(fields.map(key => [key, item[key]])));
  return result;
}

const hasText = value => typeof value === "string" && Boolean(value.trim());
const hasPoints = value => Array.isArray(value) && value.some(hasText);

function overviewIndex(state) {
  const result = interviewIndex(state);
  const completed = new Set(result.items.filter(meeting => meeting.status === "done").map(meeting => meeting.id));
  const reviewed = new Set();
  // Use material still saved on the interview. A generated preview, raw
  // transcript, or unannotated question alone does not complete the review.
  for (const meeting of state.interviews ?? []) {
    if (meeting && completed.has(meeting.id) && (
      Number.isInteger(meeting.selfRating) || hasText(meeting.summary) ||
      [meeting.strengths, meeting.improvements, meeting.nextSteps].some(hasPoints)
    )) reviewed.add(meeting.id);
  }
  const questions = Array.isArray(state.interviewQuestions) ? state.interviewQuestions : [];
  for (const question of questions) {
    if (question && completed.has(question.interviewId) && (
      hasText(question.rating) || hasText(question.answerSummary) || hasText(question.reason) || hasPoints(question.betterPoints)
    )) reviewed.add(question.interviewId);
  }
  return { ...result, reviewedIds: [...reviewed] };
}

async function createManualInterview(storage, draft) {
  fieldsObject(draft);
  if (Object.hasOwn(draft, "source") && draft.source !== "manual") throw new Error("自动和导入面试请使用对应的同步操作");
  const { interviews } = await readInterviewState(storage, { writable: true, keys: ["interviews"] });
  const interview = createInterview({
    ...draft,
    roundSeq: Object.hasOwn(draft, "roundSeq") ? draft.roundSeq : nextSequence(interviews, draft.recordId ?? null, draft.round)
  });
  await requireLinkedRecord(storage, interview.recordId);
  checkSequence(interviews, interview);
  await storage.set({ interviews: [...interviews, interview] });
  return interview;
}

async function patchInterview(storage, { id, baseVersion, changes }) {
  fieldsObject(changes, [...metadata, "syncKey"]);
  const reassign = Object.hasOwn(changes, "recordId");
  const state = await readInterviewState(storage, { writable: true, keys: reassign ? ["interviews", "interviewQuestions"] : ["interviews"] });
  const previous = findEntity(state.interviews, id);
  checkVersion(previous, baseVersion);
  const interview = updateEntity(previous, changes, validateInterview);
  checkSequence(state.interviews, interview);
  const write = { interviews: state.interviews.map((item) => item.id === id ? interview : item) };
  if (interview.recordId !== previous.recordId) {
    await requireLinkedRecord(storage, interview.recordId);
    write.interviewQuestions = state.interviewQuestions.map((item) => item.interviewId === id
      ? updateEntity(item, { recordId: interview.recordId }, validateQuestion) : item);
  }
  await storage.set(write);
  return interview;
}

async function createLinkedQuestion(storage, draft) {
  fieldsObject(draft);
  const { interviews, interviewQuestions } = await readInterviewState(storage, { writable: true, keys: ["interviews", "interviewQuestions"] });
  const parent = findEntity(interviews, draft.interviewId);
  if (Object.hasOwn(draft, "recordId") && draft.recordId !== parent.recordId) throw new Error("问题关联的投递与面试不一致");
  const question = createQuestion({ ...draft, recordId: parent.recordId });
  await storage.set({ interviewQuestions: [...interviewQuestions, question] });
  return question;
}

async function changeQuestion(storage, mutation) {
  const { interviewQuestions } = await readInterviewState(storage, { writable: true, keys: ["interviewQuestions"] });
  const previous = findEntity(interviewQuestions, mutation.id);
  if (mutation.operation === "question.delete") {
    if (Object.hasOwn(mutation, "baseVersion")) checkVersion(previous, mutation.baseVersion);
    await storage.set({ interviewQuestions: interviewQuestions.filter((item) => item.id !== previous.id) });
    return;
  }
  checkVersion(previous, mutation.baseVersion);
  const changes = fieldsObject(mutation.changes, [...metadata, "interviewId", "recordId", "editedFields"]);
  const edited = Object.keys(changes).filter((name) => JSON.stringify(previous[name]) !== JSON.stringify(changes[name]));
  const editedFields = [...new Set([...previous.editedFields, ...edited])];
  const question = updateEntity(previous, { ...changes, editedFields }, validateQuestion);
  await storage.set({ interviewQuestions: interviewQuestions.map((item) => item.id === question.id ? question : item) });
  return question;
}

async function detachRecord(storage, recordId) {
  requireId(recordId);
  const state = await readInterviewState(storage, { writable: true, keys: ["interviews", "interviewQuestions"] });
  const ids = new Set(state.interviews.filter((item) => item.recordId === recordId).map((item) => item.id));
  if (ids.size) await storage.set(detachInterviewLinks(state, ids));
  return ids.size;
}

export function detachInterviewLinks(state, ids) {
  return {
    interviews: state.interviews.map((item) => ids.has(item.id) ? updateEntity(item, { recordId: null }, validateInterview) : item),
    interviewQuestions: state.interviewQuestions.map((item) => ids.has(item.interviewId) ? updateEntity(item, { recordId: null }, validateQuestion) : item)
  };
}

export function removeInterviewLinks(state, ids) {
  const write = { interviews: state.interviews.filter((item) => !ids.has(item.id)) };
  for (const key of relatedKeys.slice(1)) {
    const kept = state[key].filter((item) => !ids.has(item.interviewId));
    if (kept.length !== state[key].length) write[key] = kept;
  }
  // A sync tombstone survives deletion so this round cannot be recreated by a status change.
  return write;
}

async function deleteInterviews(storage, mutation) {
  const single = mutation.operation === "interview.delete";
  requireId(single ? mutation.id : mutation.recordId);
  const state = await readInterviewState(storage, { writable: true, keys: relatedKeys });
  const targets = single ? [findEntity(state.interviews, mutation.id)] : state.interviews.filter((item) => item.recordId === mutation.recordId);
  if (single && Object.hasOwn(mutation, "baseVersion")) checkVersion(targets[0], mutation.baseVersion);
  const ids = new Set(targets.map((item) => item.id));
  if (ids.size) await storage.set({ ...removeInterviewLinks(state, ids), ...await removeReviewLocalData(storage, ids) });
  return ids.size;
}

export async function applyInterviewMutation(storage, mutation) {
  switch (mutation.operation) {
    case "interview.create": return createManualInterview(storage, mutation.draft);
    case "interview.patch": return patchInterview(storage, mutation);
    case "interview.delete":
    case "interviews.deleteByRecord": return deleteInterviews(storage, mutation);
    case "interviews.detachRecord": return detachRecord(storage, mutation.recordId);
    case "question.create": return createLinkedQuestion(storage, mutation.draft);
    case "question.patch":
    case "question.delete": return changeQuestion(storage, mutation);
    case "interviews.info": return listStatus(await readInterviewState(storage, { keys: [] }));
    case "interviews.index":
      return interviewIndex(await readInterviewState(storage, { keys: ["interviews"] }));
    case "interviews.overview":
      return overviewIndex(await readInterviewState(storage, { keys: ["interviews", "interviewQuestions"] }));
    case "interviews.list": {
      const state = await readInterviewState(storage, { keys: ["interviews"] });
      return listItems(state, "interviews", mutation.filters, ["id", "recordId", "round", "status", "outcome", "format", "language", "source"]);
    }
    case "questions.list": {
      const state = await readInterviewState(storage, { keys: ["interviewQuestions"] });
      return listItems(state, "interviewQuestions", mutation.filters, ["id", "interviewId", "recordId", "category", "rating", "source", "uncertain"]);
    }
    case "interviews.nextRoundSeq": {
      const state = await readInterviewState(storage, { keys: ["interviews"] });
      if (listStatus(state).readOnly) throw new Error(UPGRADE_MESSAGE);
      return nextSequence(state.interviews, mutation.recordId, mutation.round);
    }
    default: throw new Error("未知的面试或问题操作");
  }
}

export const listInterviews = (filters = {}) => requestStorageMutation({ operation: "interviews.list", filters });
export const listInterviewIndex = () => requestStorageMutation({ operation: "interviews.index" });
export const listInterviewOverview = () => requestStorageMutation({ operation: "interviews.overview" });
export const listInterviewsByRecord = (recordId) => listInterviews({ recordId });
export const listQuestions = (filters = {}) => requestStorageMutation({ operation: "questions.list", filters });
export const nextRoundSeq = (recordId, round) => requestStorageMutation({ operation: "interviews.nextRoundSeq", recordId, round });
