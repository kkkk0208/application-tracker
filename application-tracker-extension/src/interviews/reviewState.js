import { STORAGE_KEY } from "../constants.js";
import { versionOf } from "../assistant/planner.js";

// These local keys protect pending writes and one undo action. JSON backups
// contain the durable runs and results, not an approval to write or undo them.
export const REVIEW_ANCHORS_KEY = "applicationTracker.interviews.reviewAnchors";
export const REVIEW_UNDO_KEY = "applicationTracker.interviews.reviewUndo";
export const REVIEW_LOCAL_KEYS = [REVIEW_ANCHORS_KEY, REVIEW_UNDO_KEY];

export async function readReviewRecord(storage, interview) {
  if (!interview?.recordId) return null;
  const data = await storage.get(STORAGE_KEY);
  const records = data[STORAGE_KEY];
  return (Array.isArray(records) ? records : []).find(record => record.id === interview.recordId) ?? null;
}

export function reviewSnapshotVersion(interview, transcript, questions, record) {
  return versionOf({
    interview, transcript,
    questions: questions.filter(question => question.interviewId === interview.id),
    record: record && { id: record.id, company: record.company, role: record.role, jdText: record.jdText }
  });
}

export async function removeReviewLocalData(storage, interviewIds) {
  const current = await storage.get(REVIEW_LOCAL_KEYS);
  const updates = {};
  for (const key of REVIEW_LOCAL_KEYS) {
    const previous = Object.entries(current[key] || {});
    const remaining = previous.filter(([id]) => !interviewIds.has(id));
    if (remaining.length !== previous.length) updates[key] = Object.fromEntries(remaining);
  }
  return updates;
}
