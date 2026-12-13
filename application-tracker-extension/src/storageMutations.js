import { AI_PROFILE_MEMORY_STORAGE_KEY, AI_SETTINGS_STORAGE_KEY, PROFILE_STORAGE_KEY, QUESTION_MEMORY_STORAGE_KEY, STORAGE_KEY } from "./constants.js";
import { createRecord, updateRecord, normalizeImportedRecord } from "./model.js";
import { normalizeProfile } from "./profile.js";
import { normalizeAiSettings } from "./aiSettings.js";
import { normalizeProfileMemory } from "./aiProfileMemory.js";
import { buildQuestionMemoryEntry, mergeQuestionMemories } from "./questionMemory.js";
import { scopeFor, MEMORY_SCOPE_VERSION, versionOf } from "./assistant/planner.js";
import { BACKUP_SCHEMA_VERSION, MAX_BACKUP_BYTES, createBackup, prepareRestore, validateRecords } from "./backup.js";
import { MEMORY_KEY, LEGACY_MEMORY_BACKUP_KEY, RECOVERY_KEY } from "./storageKeys.js";
import { INTERVIEW_KEYS } from "./interviews/state.js";
import { applyInterviewMutation } from "./interviews/storage.js";
import { handleRecordDeletion } from "./interviews/recordDeletion.js";
import { handleInterviewImport, syncRecordInterview } from "./interviews/sync.js";
import { handleTranscriptMutation } from "./interviews/transcriptStorage.js";
import { handleReviewStorage } from "./interviews/reviewStorage.js";
import { handleReviewApplication } from "./interviews/reviewApplication.js";
import { REVIEW_LOCAL_KEYS } from "./interviews/reviewState.js";
export { MUTATION_MESSAGE } from "./storageClient.js";

const backupKeys = [STORAGE_KEY, PROFILE_STORAGE_KEY, MEMORY_KEY, QUESTION_MEMORY_STORAGE_KEY, LEGACY_MEMORY_BACKUP_KEY, ...INTERVIEW_KEYS];
function interviewBackupFields(data) {
  return Object.fromEntries(INTERVIEW_KEYS.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
}
const list = (value) => Array.isArray(value) ? value : [];
const id = () => crypto.randomUUID();
const legacyEntries = (data) => list(data[QUESTION_MEMORY_STORAGE_KEY]).map((entry) => buildQuestionMemoryEntry(entry, entry.updatedAt || entry.createdAt || ""));
function migratedMemories(data) { return legacyEntries(data).map((entry) => ({ ...entry, id: entry.id || id(), confirmed: false, entityId: "self", scope: scopeFor(entry.pageUrl), origin: "legacy", history: [] })); }
function backupData(data) {
  return { ...interviewBackupFields(data), records: list(data[STORAGE_KEY]), profile: data[PROFILE_STORAGE_KEY] || {}, memories: Array.isArray(data[MEMORY_KEY]) ? data[MEMORY_KEY] : migratedMemories(data), legacyMemories: legacyEntries(data), legacyMemoryBackup: list(data[LEGACY_MEMORY_BACKUP_KEY]) };
}
function storageData(data) { return { ...interviewBackupFields(data), [STORAGE_KEY]: data.records, [PROFILE_STORAGE_KEY]: data.profile, [MEMORY_KEY]: data.memories, [QUESTION_MEMORY_STORAGE_KEY]: data.legacyMemories, [LEGACY_MEMORY_BACKUP_KEY]: data.legacyMemoryBackup }; }
export async function readBackupSnapshot(storage) {
  return createBackup(backupData(await storage.get(backupKeys)));
}

function exceedsMessageBudget(value) {
  return new Blob([JSON.stringify(value)]).size > MAX_BACKUP_BYTES;
}

async function selectedBackupFile(url) {
  const id = globalThis.chrome?.runtime?.id;
  const prefix = `blob:chrome-extension://${id}/`;
  if (!/^[a-p]{32}$/.test(id ?? "") || typeof url !== "string" || !url.startsWith(prefix) ||
      !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(url.slice(prefix.length))) {
    throw new Error("请选择当前扩展页面打开的本地 JSON 备份文件");
  }
  let file;
  try {
    const response = await fetch(url, { credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error();
    file = await response.blob();
  } catch {
    throw new Error("备份文件已失效，请重新选择本地文件");
  }
  let value;
  try { value = JSON.parse(await file.text()); }
  catch { throw new Error("无法读取 JSON，请选择插件导出的备份文件"); }
  if (file.size > MAX_BACKUP_BYTES && value?.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error("旧版备份文件超过 20 MB，请选择有效的完整备份");
  }
  return value;
}

async function restoreInput(mutation, values) {
  const sources = ["backup", "backupBlobUrl", "fromRecovery"].filter((key) => Object.hasOwn(mutation, key));
  if (sources.length !== 1) throw new Error("请选择一个备份来源");
  if (sources[0] === "backupBlobUrl") return selectedBackupFile(mutation.backupBlobUrl);
  if (sources[0] === "backup") return mutation.backup;
  if (mutation.fromRecovery !== true || !values[RECOVERY_KEY]) throw new Error("当前没有可用的恢复点");
  return values[RECOVERY_KEY];
}
function conflict(expected, actual) {
  if (expected && Object.entries(expected).some(([key, value]) => JSON.stringify(actual[key]) !== JSON.stringify(value))) throw new Error("这条内容已在另一页面修改，请重新打开并核对后保存");
}

// One queue is instantiated in the background worker; every context submits to it.
// The next mutation re-reads storage only after the preceding write has finished.
export function createMutationQueue(storage) {
  let queue = Promise.resolve();
  return (mutation) => {
    const task = queue.catch(() => {}).then(() => applyMutation(storage, mutation));
    queue = task;
    return task;
  };
}

async function applyMutation(storage, mutation) {
  if (!mutation || typeof mutation.operation !== "string") throw new Error("无效的数据操作");
  const { operation } = mutation;
  if (operation.startsWith("transcript.")) return handleTranscriptMutation(storage, mutation);
  if (["review.apply", "review.undo", "review.undoInfo"].includes(operation)) return handleReviewApplication(storage, mutation);
  if (operation.startsWith("review.")) return handleReviewStorage(storage, mutation);
  if (operation === "interviews.importFromRecords" || operation === "interviews.importCandidates") {
    return handleInterviewImport(storage, mutation);
  }
  if (/^(interviews?|questions?)\./.test(operation)) return applyInterviewMutation(storage, mutation);
  if (["record.delete", "records.previewDelete", "records.delete"].includes(operation)) {
    return handleRecordDeletion(storage, mutation);
  }
  if (operation === "records.replace") {
    const data = await storage.get(backupKeys);
    if (Object.hasOwn(mutation, "expectedRecords") && JSON.stringify(list(data[STORAGE_KEY])) !== JSON.stringify(mutation.expectedRecords)) {
      throw new Error("导入准备后本地记录发生变化，请重新导入并核对");
    }
    if (!Array.isArray(mutation.records)) throw new Error("投递记录格式不正确");
    const records = validateRecords(mutation.records.map((entry) => normalizeImportedRecord(entry)));
    const recovery = createBackup(backupData(data));
    // The worker queue snapshots the latest full state and commits it with the
    // replacement. A quota error leaves records and the old recovery untouched.
    await storage.set({ [STORAGE_KEY]: records, [RECOVERY_KEY]: recovery });
    return;
  }
  if (operation.startsWith("record.")) {
    const data = await storage.get(STORAGE_KEY);
    let records = list(data[STORAGE_KEY]);
    let result;
    let previousStatus;
    if (operation === "record.create") { result = createRecord(mutation.draft); records = [...records, result]; }
    else if (operation === "record.patch") {
      const index = records.findIndex((entry) => entry.id === mutation.id);
      if (index < 0) throw new Error("此投递记录已删除，请刷新列表");
      const existing = records[index];
      previousStatus = existing.status;
      conflict(mutation.expected, { ...existing, applicationType: existing.applicationType ?? "" });
      result = updateRecord(existing, mutation.changes); records[index] = result;
    } else throw new Error("未知的记录操作");
    await storage.set({ [STORAGE_KEY]: records });
    if (result) {
      try { await syncRecordInterview(storage, result, previousStatus); }
      catch (error) {
        // A secondary write may fail after the record commits. An unlogged
        // transition remains eligible on re-entry or explicit historical import.
        console.warn("投递记录已保存；关联面试同步未完成。", error?.message || "存储操作失败");
      }
    }
    return result;
  }
  if (operation.startsWith("memory.")) {
    const data = await storage.get([MEMORY_KEY, QUESTION_MEMORY_STORAGE_KEY, LEGACY_MEMORY_BACKUP_KEY]);
    const migrated = !Array.isArray(data[MEMORY_KEY]);
    let memories = migrated ? migratedMemories(data) : data[MEMORY_KEY];
    let result;
    if (operation === "memory.ensure") result = memories;
    else if (operation === "memory.save") {
      const draft = mutation.draft;
      const index = draft.id ? memories.findIndex((entry) => entry.id === draft.id) : -1;
      if (draft.id && index < 0) throw new Error("这条问答已删除，请刷新列表");
      const previous = memories[index];
      conflict(mutation.expected, previous || {});
      const now = new Date().toISOString();
      const scope = draft.scope === "global" ? "global" : scopeFor(draft.scope);
      result = { ...draft, scope, scopeVersion: MEMORY_SCOPE_VERSION, id: previous?.id || id(), updatedAt: now, confirmed: true, history: previous ? [...(previous.history || []), { answer: previous.answer, scope: previous.scope, updatedAt: previous.updatedAt || "" }].slice(-10) : [] };
      if (!result.question?.trim() || !result.answer?.trim() || !result.scope || !result.entityId?.trim() || !["zh", "en"].includes(result.language)) throw new Error("请完整填写问题、答案、语言、主体和适用范围");
      if (index < 0) memories.push(result); else memories[index] = result;
    } else if (operation === "memory.delete") memories = memories.filter((entry) => entry.id !== mutation.id);
    else throw new Error("未知的记忆操作");
    if (migrated || operation !== "memory.ensure") await storage.set({ [MEMORY_KEY]: memories, ...(migrated && !data[LEGACY_MEMORY_BACKUP_KEY] ? { [LEGACY_MEMORY_BACKUP_KEY]: legacyEntries(data) } : {}) });
    return result;
  }
  if (operation.startsWith("legacy.")) {
    const data = await storage.get(QUESTION_MEMORY_STORAGE_KEY);
    const existing = legacyEntries(data);
    let entries;
    if (operation === "legacy.learn") entries = mergeQuestionMemories(existing, mutation.entries);
    else if (operation === "legacy.replace") entries = mutation.memories.map((entry) => buildQuestionMemoryEntry(entry, entry.updatedAt));
    else if (operation === "legacy.delete") entries = existing.filter((entry) => entry.id !== mutation.id);
    else throw new Error("未知的历史记忆操作");
    await storage.set({ [QUESTION_MEMORY_STORAGE_KEY]: entries }); return entries;
  }
  const setters = { "profile.save": [PROFILE_STORAGE_KEY, normalizeProfile], "aiSettings.save": [AI_SETTINGS_STORAGE_KEY, normalizeAiSettings], "aiProfile.save": [AI_PROFILE_MEMORY_STORAGE_KEY, normalizeProfileMemory] };
  if (Object.hasOwn(setters, operation)) {
    const [key, normalize] = setters[operation];
    const value = normalize(mutation.value); await storage.set({ [key]: value }); return value;
  }
  if (operation === "backup.export") {
    // A large response cannot cross Chrome's runtime message channel. The trusted
    // download page can itself take a single read-only snapshot of the same keys.
    if (!mutation.forDownload) return readBackupSnapshot(storage);
    if (storage.getBytesInUse && await storage.getBytesInUse(backupKeys) > MAX_BACKUP_BYTES) return { readLocalSnapshot: true };
    const backup = await readBackupSnapshot(storage);
    return exceedsMessageBudget(backup) ? { readLocalSnapshot: true } : backup;
  }
  if (operation === "backup.recovery" || operation === "backup.recoveryInfo") {
    const recovery = (await storage.get(RECOVERY_KEY))[RECOVERY_KEY];
    if (!recovery) return null;
    if (operation === "backup.recoveryInfo") return { exportedAt: recovery.exportedAt, fromRecovery: true };
    return recovery;
  }
  if (operation === "backup.preview" || operation === "backup.import") {
    const data = await storage.get(mutation.fromRecovery === true ? [...backupKeys, RECOVERY_KEY] : backupKeys);
    const current = backupData(data);
    const input = await restoreInput(mutation, data);
    const stateVersion = versionOf(Object.fromEntries(backupKeys.map((key) => [key, data[key] ?? null])));
    const currentVersion = `${stateVersion}/${versionOf(input)}/${mutation.mode ?? "merge"}`;
    if (operation === "backup.preview") {
      const restored = prepareRestore(current, input, mutation.mode);
      return { ...restored.summary, currentVersion };
    }
    if (mutation.currentVersion !== currentVersion) throw new Error("备份来源或本地数据已变化，请重新预览再恢复");
    const restored = prepareRestore(current, input, mutation.mode);
    const recovery = createBackup(current);
    // Recovery point and imported data are committed together. Failure leaves both unchanged.
    const localReview = await storage.get(REVIEW_LOCAL_KEYS);
    const resetReview = Object.fromEntries(REVIEW_LOCAL_KEYS.filter(key => Object.hasOwn(localReview, key)).map(key => [key, {}]));
    await storage.set({ ...storageData(restored.data), ...resetReview, [RECOVERY_KEY]: recovery });
    return restored.summary;
  }
  throw new Error("未知的数据操作");
}
