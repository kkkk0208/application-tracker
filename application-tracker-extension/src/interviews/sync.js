import { STORAGE_KEY } from "../constants.js";
import { requestStorageMutation } from "../storageClient.js";
import { createInterview } from "./model.js";
import { INTERVIEWS_SCHEMA_VERSION, UPGRADE_MESSAGE, readInterviewState } from "./state.js";

const statusRounds = new Map([
  ["first_interview", "first"], ["second_interview", "second"], ["final_interview", "final"]
]);
const heldStates = new Map([
  ["happened", { status: "done", outcome: "unknown" }],
  ["not_yet", { status: "unscheduled", outcome: "pending" }],
  ["cancelled", { status: "cancelled", outcome: "unknown" }],
  ["skip", null]
]);
const syncKeys = ["interviews", "interviewSyncLog"];
const importRounds = new Set(statusRounds.values());
const keyFor = (recordId, round) => `${recordId}:${round}`;

// Called after the record itself has been saved, in the same background queue task.
export async function syncRecordInterview(storage, record, previousStatus) {
  const round = statusRounds.get(record.status);
  if (!round || previousStatus === record.status) return;
  const state = await readInterviewState(storage, { writable: true, keys: syncKeys });
  const key = keyFor(record.id, round);
  if (Object.hasOwn(state.interviewSyncLog, key)) return;
  const existing = state.interviews.find(item => item.recordId === record.id && item.round === round);
  const interview = existing || createInterview({ recordId: record.id, round, source: "auto", syncKey: key });
  const entry = { reason: existing ? "manual_exists" : "auto", interviewId: interview.id, at: new Date().toISOString() };
  const update = { interviewSyncLog: { ...state.interviewSyncLog, [key]: entry } };
  if (!existing) update.interviews = [...state.interviews, interview];
  await storage.set(update);
}

export function buildImportCandidates(records, interviews, syncLog) {
  const used = new Set(Object.keys(syncLog));
  for (const item of interviews) if (item.recordId !== null) used.add(keyFor(item.recordId, item.round));
  const candidates = [];
  for (const record of records) {
    if (typeof record?.id !== "string" || !record.id.trim()) continue;
    // Older exports can encode the timeline as JSON text; a broken timeline
    // should not hide the current status or block the other records' previews.
    let history = record.statusHistory;
    if (typeof history === "string") {
      try { history = JSON.parse(history); } catch { history = []; }
    }
    const statuses = Array.isArray(history) ? history.map(entry => entry?.status) : [];
    for (const sourceStatus of [...statuses, record.status]) {
      const round = statusRounds.get(sourceStatus);
      if (!round) continue;
      const key = keyFor(record.id, round);
      if (used.has(key)) continue;
      used.add(key);
      candidates.push({ recordId: record.id, round, sourceStatus });
    }
  }
  return candidates;
}

function validateChoices(candidates) {
  if (!Array.isArray(candidates)) throw new Error("请选择要导入的面试轮次");
  const choices = new Map();
  const invalid = [];
  for (const [index, item] of candidates.entries()) {
    if (typeof item?.recordId !== "string" || !item.recordId.trim() ||
        !importRounds.has(item.round)) throw new Error(`第 ${index + 1} 项投递或轮次无效`);
    const key = keyFor(item.recordId, item.round);
    if (!heldStates.has(item.held)) invalid.push(key);
    if (choices.has(key) && choices.get(key) !== item.held) throw new Error(`同一场面试的选择不一致：${key}`);
    choices.set(key, item.held);
  }
  if (invalid.length) throw new Error(`请为以下面试选择是否举行：${invalid.join("、")}`);
  return choices;
}

export async function handleInterviewImport(storage, mutation) {
  const writing = mutation.operation === "interviews.importFromRecords";
  const choices = writing ? validateChoices(mutation.candidates) : null;
  const state = await readInterviewState(storage, { writable: writing, keys: syncKeys });
  if (state.interviewsSchemaVersion > INTERVIEWS_SCHEMA_VERSION) {
    return { items: [], readOnly: true, warning: UPGRADE_MESSAGE };
  }
  const data = await storage.get(STORAGE_KEY);
  const candidates = buildImportCandidates(data[STORAGE_KEY] || [], state.interviews, state.interviewSyncLog);
  if (!writing) return { items: candidates, readOnly: false, warning: "" };

  // Recompute eligibility from current storage, never from the preview's dates or history.
  const created = [];
  const log = { ...state.interviewSyncLog };
  for (const { recordId, round } of candidates) {
    const key = keyFor(recordId, round);
    const decision = heldStates.get(choices.get(key));
    if (!decision) continue;
    const item = createInterview({ recordId, round, ...decision, source: "import", syncKey: key });
    created.push(item);
    log[key] = { reason: "import", interviewId: item.id, at: item.createdAt };
  }
  if (created.length) await storage.set({ interviews: [...state.interviews, ...created], interviewSyncLog: log });
  return { created: created.length, skipped: choices.size - created.length };
}

export const listInterviewImportCandidates = () => requestStorageMutation({ operation: "interviews.importCandidates" });
export const importInterviewsFromRecords = candidates => requestStorageMutation({ operation: "interviews.importFromRecords", candidates });
