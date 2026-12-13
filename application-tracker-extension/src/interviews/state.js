export const INTERVIEWS_SCHEMA_VERSION = 1;
export const INTERVIEW_KEYS = Object.freeze([
  "interviews", "interviewQuestions", "interviewTranscripts", "interviewReviewRuns",
  "interviewSyncLog", "interviewsSchemaVersion"
]);
export const UPGRADE_MESSAGE = "面试数据来自较新版本，当前只能读取，请升级扩展后再修改";

export function emptyInterviewState() {
  return {
    interviews: [], interviewQuestions: [], interviewTranscripts: [], interviewReviewRuns: [],
    interviewSyncLog: {}, interviewsSchemaVersion: INTERVIEWS_SCHEMA_VERSION
  };
}

function checkVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error("面试数据版本无效，请核对备份");
}

export function assertInterviewSchemaWritable(version) {
  checkVersion(version);
  if (version > INTERVIEWS_SCHEMA_VERSION) throw new Error(UPGRADE_MESSAGE);
}

function checkContainer(key, value) {
  if (key === "interviewsSchemaVersion") return;
  const valid = key === "interviewSyncLog"
    ? value !== null && typeof value === "object" && !Array.isArray(value)
    : Array.isArray(value);
  if (!valid) throw new Error(`面试数据格式错误：${key}，请核对备份`);
}

// The background mutation queue owns both this read and any initialization write.
// A list query on initialized storage never fetches the transcript documents.
export async function readInterviewState(storage, { writable = false, keys = INTERVIEW_KEYS } = {}) {
  if (!keys.every((key) => INTERVIEW_KEYS.includes(key))) throw new Error("未知的面试存储键");
  const requested = [...new Set([...keys, "interviewsSchemaVersion"])];
  let data = await storage.get(requested);
  const firstRead = !Object.hasOwn(data, "interviewsSchemaVersion");
  if (firstRead && requested.length < INTERVIEW_KEYS.length) data = await storage.get(INTERVIEW_KEYS);
  const version = Object.hasOwn(data, "interviewsSchemaVersion") ? data.interviewsSchemaVersion : INTERVIEWS_SCHEMA_VERSION;
  checkVersion(version);
  if (writable) assertInterviewSchemaWritable(version);
  if (version > INTERVIEWS_SCHEMA_VERSION) return data;

  const defaults = emptyInterviewState();
  const missing = {};
  for (const key of firstRead ? INTERVIEW_KEYS : requested) {
    if (!Object.hasOwn(data, key)) missing[key] = defaults[key];
    else checkContainer(key, data[key]);
  }
  if (Object.keys(missing).length) await storage.set(missing);
  const initialized = { ...data, ...missing };
  return Object.fromEntries(requested.map((key) => [key, initialized[key]]));
}
