import { createQuestion, validateInterview, validateQuestion, validateReviewRun } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, readInterviewState } from "./state.js";
import { REVIEW_ANCHORS_KEY, REVIEW_UNDO_KEY, readReviewRecord, reviewSnapshotVersion } from "./reviewState.js";
import { transcriptQuestionKey } from "./transcriptQuestions.js";

const questionFields = {
  question: "text", category: "category", categoryLabel: "categoryLabel", answerSummary: "answerSummary",
  rating: "rating", reason: "reason", betterPoints: "betterPoints"
};
const overallFields = ["strengths", "improvements", "nextSteps"];
const stateKeys = ["interviews", "interviewTranscripts", "interviewQuestions", "interviewReviewRuns"];
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const lookup = (index, id) => index && Object.hasOwn(index, id) ? index[id] : null;

function fields(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error(label + "包含不支持的项目，请重新核对。");
  }
  return value;
}

function applyTime(entity, now) {
  return { ...entity, version: entity.version + 1, updatedAt: now };
}

function checkUndoOwnership(undo, transcript, runId) {
  return undo && transcript && undo.runId === runId && undo.transcriptId === transcript.id;
}

function previewQuestion(raw, changes, meeting, order) {
  fields(changes, Object.keys(questionFields), "所选问题");
  const baseline = {
    text: raw.question, category: raw.category, categoryLabel: "", answerSummary: raw.answerSummary,
    rating: raw.rating, reason: raw.reason, betterPoints: raw.betterPoints
  };
  const draft = { ...baseline };
  const editedFields = [];
  for (const [from, value] of Object.entries(changes)) {
    const to = questionFields[from];
    draft[to] = value;
    if (!equal(value, baseline[to])) editedFields.push(to);
  }
  return createQuestion({ ...draft, interviewId: meeting.id, recordId: meeting.recordId, order, source: "ai",
    uncertain: raw.uncertain, lineRange: raw.lineRange, editedFields });
}

function questionUpdates(previous, proposed, now) {
  const protectedFields = new Set(previous.editedFields);
  // A protected custom label also protects its category. A protected category
  // must not receive a label meant for another category.
  if (protectedFields.has("categoryLabel") && previous.categoryLabel) protectedFields.add("category");
  if (protectedFields.has("category") && previous.category !== proposed.category) protectedFields.add("categoryLabel");
  const before = {}, after = {};
  const edited = new Set(previous.editedFields);
  for (const key of [...Object.values(questionFields), "lineRange", "uncertain"]) {
    if (protectedFields.has(key)) continue;
    if (!equal(proposed[key], previous[key]) || proposed.editedFields.includes(key)) {
      before[key] = previous[key];
      after[key] = proposed[key];
      if (proposed.editedFields.includes(key)) edited.add(key);
    }
  }
  if (!Object.keys(after).length) return null;
  const editedFields = [...edited];
  const question = validateQuestion(applyTime({ ...previous, ...after, editedFields }, now));
  return { question, undo: { id: question.id, before, after, addedEditedFields: editedFields.filter(key => !protectedFields.has(key)) } };
}

function applyQuestions(selection, results, current, meeting, now) {
  if (!Array.isArray(selection)) throw new Error("请勾选要保存的问题。");
  const indexes = new Set(), chosenKeys = new Set();
  const matching = new Map();
  let lastOrder = 0;
  for (const question of current) {
    lastOrder = Math.max(lastOrder, question.order);
    const key = transcriptQuestionKey(question.text);
    const previous = matching.get(key);
    if (!previous || previous.source === "ai" && question.source !== "ai") matching.set(key, question);
  }
  const added = [], updated = new Map(), undo = [];
  let skipped = 0;
  for (const item of selection) {
    const { index, changes = {} } = fields(item, ["index", "changes"], "所选问题");
    if (!Number.isSafeInteger(index) || !Object.hasOwn(results, index) || indexes.has(index)) throw new Error("所选问题已变化，请重新核对。");
    indexes.add(index);
    const raw = results[index];
    const proposed = previewQuestion(raw, changes, meeting, lastOrder + 1);
    const sourceKey = transcriptQuestionKey(raw.question), editedKey = transcriptQuestionKey(proposed.text);
    const sourceMatch = matching.get(sourceKey), editedMatch = matching.get(editedKey);
    // The original wording identifies a repeat score. An edit that collides
    // with another saved question must not overwrite that question's evidence.
    if (chosenKeys.has(editedKey) || editedMatch && sourceMatch !== editedMatch ||
      sourceMatch && sourceMatch.source !== "ai") {
      skipped++;
      continue;
    }
    const previous = sourceMatch;
    if (previous) {
      if (updated.has(previous.id)) { skipped++; continue; }
      const change = questionUpdates(previous, proposed, now);
      if (!change) { skipped++; continue; }
      updated.set(previous.id, change.question);
      undo.push(change.undo);
      chosenKeys.add(transcriptQuestionKey(change.question.text));
    } else {
      lastOrder++;
      added.push(proposed);
      undo.push({ id: proposed.id, created: proposed });
      chosenKeys.add(editedKey);
    }
  }
  return { added, updated, skipped, undo };
}

function applyOverall(selection, result, meeting) {
  if (selection === false || selection === undefined) return {};
  const draft = selection === true ? result : fields(selection, overallFields, "总结");
  const changes = {};
  for (const key of overallFields) {
    if (!Array.isArray(draft[key]) || draft[key].some(value => typeof value !== "string")) {
      throw new Error("请检查总结中的亮点、改进和下一步。");
    }
    const seen = new Set(meeting[key].map(value => value.trim()));
    const additions = [];
    // Existing material can have been written by the user. Append only the
    // chosen new lines and retain the user's original wording and order.
    for (const value of draft[key]) {
      const trimmed = value.trim();
      if (trimmed && !seen.has(trimmed)) { seen.add(trimmed); additions.push(trimmed); }
    }
    if (additions.length) changes[key] = { before: meeting[key], after: [...meeting[key], ...additions] };
  }
  return changes;
}

async function applyReview(storage, mutation, state, extra, meeting, transcript) {
  const anchor = lookup(extra[REVIEW_ANCHORS_KEY], meeting.id);
  const run = state.interviewReviewRuns.find(item => item.id === mutation.runId && item.interviewId === meeting.id);
  if (!run || run.status !== "succeeded" || run.transcriptId !== transcript.id || run.acceptedIds.length || anchor?.runId !== run.id) {
    throw new Error("这次复盘预览已失效或已保存，请重新生成。");
  }
  const record = await readReviewRecord(storage, meeting);
  const snapshot = await reviewSnapshotVersion(meeting, transcript, state.interviewQuestions, record);
  if (snapshot !== anchor.snapshotVersion || run.baseVersion !== meeting.version) {
    throw new Error("面试、转写或问题已经变化，请保留现有修改并重新生成复盘。");
  }
  const { output } = validateReviewRun(run, { lineCount: transcript.lines.length });
  const selected = mutation.questions ?? [];
  const now = new Date().toISOString();
  const current = state.interviewQuestions.filter(item => item.interviewId === meeting.id);
  const { added, updated, skipped, undo } = applyQuestions(selected, output.questions, current, meeting, now);
  const overall = applyOverall(mutation.overall, output.overall, meeting);
  const overallApplied = Object.keys(overall).length > 0;
  const response = { runId: run.id, added: added.length, updated: updated.size, skipped, overallApplied };
  const acceptedIds = undo.map(change => change.id);
  if (overallApplied) acceptedIds.push("overall");
  if (!acceptedIds.length) return response;

  const notes = Object.fromEntries(Object.entries(overall).map(([key, change]) => [key, change.after]));
  const savedMeeting = validateInterview(applyTime({ ...meeting, ...notes }, now));
  const savedRun = validateReviewRun({ ...run, acceptedIds }, { lineCount: transcript.lines.length });
  const undoEntry = structuredClone({ runId: run.id, transcriptId: transcript.id, questions: undo, overall });
  await storage.set({
    interviews: state.interviews.map(item => item.id === meeting.id ? savedMeeting : item),
    interviewQuestions: [...state.interviewQuestions.map(item => updated.get(item.id) ?? item), ...added],
    interviewReviewRuns: state.interviewReviewRuns.map(item => item.id === run.id ? savedRun : item),
    [REVIEW_UNDO_KEY]: { ...extra[REVIEW_UNDO_KEY], [meeting.id]: undoEntry }
  });
  return response;
}

function undoQuestion(change, question, now) {
  if (!question) {
    // A created question may already have been deleted by the user.
    if (change.created) return null;
    throw new Error("已被编辑或删除的问题不能安全撤销。");
  }
  if (change.created) {
    if (Object.entries(change.created).some(([key, value]) => !equal(question[key], value))) {
      throw new Error("这次新增的问题已修改，撤销会丢失修改。");
    }
    return null;
  }
  for (const [key, value] of Object.entries(change.after)) {
    if (!equal(question[key], value) || question.editedFields.includes(key) !== change.addedEditedFields.includes(key)) {
      throw new Error("这次写入的问题后来已修改，撤销会覆盖修改。");
    }
  }
  const editedFields = question.editedFields.filter(key => !change.addedEditedFields.includes(key));
  return validateQuestion(applyTime({ ...question, ...change.before, editedFields }, now));
}

async function undoReview(storage, mutation, state, extra, meeting, transcript) {
  const undoIndex = extra[REVIEW_UNDO_KEY] ?? {};
  const receipt = lookup(undoIndex, meeting.id);
  if (!checkUndoOwnership(receipt, transcript, mutation.runId)) throw new Error("找不到可撤销的本次写入。");
  const now = new Date().toISOString();
  const changes = new Map(), current = new Map(state.interviewQuestions
    .filter(item => item.interviewId === meeting.id).map(item => [item.id, item]));
  let removed = 0, restored = 0;
  for (const change of receipt.questions) {
    const question = current.get(change.id);
    if (!question && state.interviewQuestions.some(item => item.id === change.id)) {
      throw new Error("这次写入的问题已移动到其他面试，无法撤销。");
    }
    const reverted = undoQuestion(change, question, now);
    if (question && reverted === null) removed++;
    if (reverted) restored++;
    changes.set(change.id, reverted);
  }
  const notes = {};
  for (const [key, change] of Object.entries(receipt.overall)) {
    if (!equal(meeting[key], change.after)) throw new Error("本次写入的总结后来已修改，撤销会覆盖修改。");
    notes[key] = change.before;
  }
  const revised = validateInterview(applyTime({ ...meeting, ...notes }, now));
  const nextUndo = { ...undoIndex };
  delete nextUndo[meeting.id];
  await storage.set({
    interviews: state.interviews.map(item => item.id === meeting.id ? revised : item),
    interviewQuestions: state.interviewQuestions.flatMap(question => {
      if (!changes.has(question.id)) return [question];
      const result = changes.get(question.id);
      return result ? [result] : [];
    }),
    [REVIEW_UNDO_KEY]: nextUndo
  });
  return { runId: receipt.runId, removed, restored };
}

export async function handleReviewApplication(storage, mutation) {
  const { operation, interviewId } = mutation;
  if (typeof interviewId !== "string" || !interviewId.trim()) throw new Error("缺少面试 ID。");
  const info = operation === "review.undoInfo";
  if (!info && operation !== "review.apply" && operation !== "review.undo") throw new Error("未知的复盘写入操作。");
  const state = await readInterviewState(storage, { keys: info ? ["interviews", "interviewTranscripts"] : stateKeys, writable: !info });
  if (info && state.interviewsSchemaVersion > INTERVIEWS_SCHEMA_VERSION) return { runId: null };
  const extra = await storage.get(operation === "review.apply" ? [REVIEW_UNDO_KEY, REVIEW_ANCHORS_KEY] : REVIEW_UNDO_KEY);
  const meeting = state.interviews.find(item => item.id === interviewId);
  const transcript = state.interviewTranscripts.find(item => item.interviewId === interviewId);
  if (info) {
    const receipt = lookup(extra[REVIEW_UNDO_KEY], interviewId);
    return { runId: meeting && receipt && checkUndoOwnership(receipt, transcript, receipt.runId) ? receipt.runId : null };
  }
  if (!meeting || !transcript) throw new Error("这场面试或转写已删除，请刷新详情。");
  if (operation === "review.apply") return applyReview(storage, mutation, state, extra, meeting, transcript);
  return undoReview(storage, mutation, state, extra, meeting, transcript);
}
