import { createId } from "../model.js";
import { versionOf } from "../assistant/planner.js";
import { validateReviewOutput, validateReviewRun } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, readInterviewState, UPGRADE_MESSAGE } from "./state.js";
import { REVIEW_SETTINGS_KEY, REVIEW_PROMPT_VERSION, normalizeReviewSettings, prepareReviewPayload, reviewEndpoint } from "./reviewService.js";
import { REVIEW_ANCHORS_KEY, readReviewRecord, reviewSnapshotVersion } from "./reviewState.js";

const keys = ["interviews", "interviewTranscripts", "interviewQuestions", "interviewReviewRuns"];
const terminalStates = ["succeeded", "failed", "cancelled"];
const matching = (items, id) => (Array.isArray(items) ? items : []).filter(item => item?.interviewId === id);

function withStatus(run, status, output = null) {
  const at = new Date(Math.max(Date.now(), Date.parse(run.sentAt))).toISOString();
  return validateReviewRun({ ...run, status, finishedAt: at, output,
    error: status === "failed" ? "复盘请求未完成或返回内容无效，请重新生成。" : null });
}

async function reviewInputs(storage, interviewId, writable) {
  const state = await readInterviewState(storage, { writable, keys });
  const readOnly = state.interviewsSchemaVersion > INTERVIEWS_SCHEMA_VERSION;
  if (readOnly) return { readOnly, warning: UPGRADE_MESSAGE };
  const interview = state.interviews.find(item => item.id === interviewId);
  const transcript = matching(state.interviewTranscripts, interviewId)[0] ?? null;
  const questions = matching(state.interviewQuestions, interviewId);
  const record = await readReviewRecord(storage, interview);
  return {
    readOnly, warning: "", interview, transcript, record, runs: state.interviewReviewRuns,
    snapshotVersion: interview && transcript ? reviewSnapshotVersion(interview, transcript, questions, record) : null
  };
}

function wasChanged(anchors, input, run) {
  const anchor = anchors[input.interview?.id];
  return !anchor || anchor.runId !== run.id || anchor.snapshotVersion !== input.snapshotVersion;
}

export async function handleReviewStorage(storage, mutation) {
  const { operation } = mutation;
  if (operation === "review.saveSettings") {
    const settings = normalizeReviewSettings(mutation.settings);
    await storage.set({ [REVIEW_SETTINGS_KEY]: settings });
    return settings;
  }
  if (operation === "review.getSettings") {
    return normalizeReviewSettings((await storage.get(REVIEW_SETTINGS_KEY))[REVIEW_SETTINGS_KEY]);
  }
  if (!["review.getContext", "review.prepare", "review.start", "review.finish"].includes(operation)) throw new Error("未知的面试复盘操作");
  const { interviewId } = mutation;
  if (typeof interviewId !== "string" || !interviewId.trim()) throw new Error("缺少面试 ID");
  const writing = operation === "review.start" || operation === "review.finish";
  const input = await reviewInputs(storage, interviewId, writing);
  if (input.readOnly) {
    if (operation === "review.getContext") return { ...input, hasTranscript: false, enabled: false, latestRun: null, stale: false };
    throw new Error(UPGRADE_MESSAGE);
  }
  const stored = await storage.get([REVIEW_SETTINGS_KEY, REVIEW_ANCHORS_KEY]);
  const anchors = stored[REVIEW_ANCHORS_KEY] || {};
  if (operation === "review.finish") {
    if (!terminalStates.includes(mutation.status)) throw new Error("复盘完成状态无效");
    const run = input.runs.find(item => item.id === mutation.runId && item.interviewId === interviewId);
    // A deletion, replacement, cancellation, or newer run can own the slot now.
    if (!run || !input.interview || input.transcript?.id !== run.transcriptId || run.status !== "running" ||
      anchors[interviewId]?.runId !== run.id) return { run: null, stale: false, discarded: true };
    let finished;
    try {
      const output = mutation.status === "succeeded" ? validateReviewOutput(mutation.output, { lineCount: input.transcript.lines.length }) : null;
      finished = withStatus(run, mutation.status, output);
    } catch {
      finished = withStatus(run, "failed");
    }
    await storage.set({ interviewReviewRuns: input.runs.map(item => item.id === run.id ? finished : item) });
    return { run: finished, stale: wasChanged(anchors, input, finished), discarded: false };
  }
  const settings = normalizeReviewSettings(stored[REVIEW_SETTINGS_KEY]);
  if (operation === "review.getContext") {
    const latestRun = matching(input.runs, interviewId).at(-1) ?? null;
    return { enabled: settings.enabled, hasTranscript: Boolean(input.transcript), latestRun,
      stale: latestRun ? wasChanged(anchors, input, latestRun) : false, readOnly: false, warning: "" };
  }
  if (!settings.enabled) throw new Error("请先在面试复盘设置中启用 AI");
  if (!input.interview || !input.transcript?.lines?.length) throw new Error("请先保存这场面试的转写");
  const { includeJd, jdSummary, maskNames } = mutation;
  const payload = prepareReviewPayload({ ...input, includeJd, jdSummary, maskNames });
  const endpoint = reviewEndpoint(settings);
  const previewToken = versionOf({ snapshot: input.snapshotVersion, endpoint, model: settings.model, key: settings.apiKey, messages: payload.messages });
  if (operation === "review.prepare") {
    return { endpoint, model: settings.model, previewToken, preview: payload.preview, messages: payload.messages, charCount: payload.charCount };
  }
  if (mutation.previewToken !== previewToken) throw new Error("面试、转写或复盘设置已变化，请重新预览发送内容");
  const run = validateReviewRun({ id: createId(), interviewId, transcriptId: input.transcript.id,
    provider: new URL(endpoint).host, model: settings.model, promptVersion: REVIEW_PROMPT_VERSION, baseVersion: input.interview.version,
    status: "running", sentAt: new Date().toISOString(), finishedAt: null, output: null, acceptedIds: [], error: null });
  const previous = input.runs.map(item => item.interviewId === interviewId && item.status === "running" ? withStatus(item, "cancelled") : item);
  await storage.set({
    interviewReviewRuns: [...previous, run],
    [REVIEW_ANCHORS_KEY]: { ...anchors, [interviewId]: { runId: run.id, snapshotVersion: input.snapshotVersion } }
  });
  return { run, settings, payload };
}
