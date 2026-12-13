import { STORAGE_KEY } from "../constants.js";
import { versionOf } from "../assistant/planner.js";
import { INTERVIEWS_SCHEMA_VERSION, assertInterviewSchemaWritable } from "./state.js";
import { detachInterviewLinks, relatedKeys, removeInterviewLinks } from "./storage.js";
import { removeReviewLocalData } from "./reviewState.js";

function rows(data, key) {
  if (!Object.hasOwn(data, key)) return [];
  if (!Array.isArray(data[key])) throw new Error(`数据格式有误，请核对备份后重试（${key}）`);
  return data[key];
}

// Runs inside the same background queue as record progress changes and interview CRUD.
export async function handleRecordDeletion(storage, mutation) {
  const single = mutation.operation === "record.delete";
  const requested = single ? [mutation.id] : mutation.ids;
  if (!Array.isArray(requested) || !requested.length || requested.some((id) => typeof id !== "string" || !id.trim())) {
    throw new Error("请选择要删除的投递记录");
  }
  const ids = new Set(requested);
  const data = await storage.get([STORAGE_KEY, "interviews", "interviewsSchemaVersion"]);
  assertInterviewSchemaWritable(Object.hasOwn(data, "interviewsSchemaVersion") ? data.interviewsSchemaVersion : INTERVIEWS_SCHEMA_VERSION);
  const records = rows(data, STORAGE_KEY);
  const selected = records.filter((item) => ids.has(item.id));
  if (selected.length !== ids.size) {
    if (single && !selected.length) return;
    throw new Error("所选投递记录已变化，请重新选择后确认删除");
  }
  const interviews = rows(data, "interviews");
  const linked = interviews.filter((item) => ids.has(item.recordId));
  const interviewIds = new Set(linked.map((item) => item.id));
  if (single && interviewIds.size) throw new Error("请在记录页选择如何处理关联面试后再删除");

  const state = { interviews };
  const selectedData = { records: selected, interviews: linked };
  if (linked.length) {
    const childKeys = relatedKeys.slice(1);
    const children = await storage.get(childKeys);
    for (const key of childKeys) {
      state[key] = rows(children, key);
      selectedData[key] = state[key].filter((item) => interviewIds.has(item.interviewId));
    }
  }
  const version = versionOf(selectedData);
  if (mutation.operation === "records.previewDelete") return { interviewCount: linked.length, version };
  if (!single && mutation.expectedVersion !== version) {
    throw new Error("所选投递或关联面试资料已变化，请重新确认删除");
  }
  if (mutation.mode != null && !["detach", "cascade"].includes(mutation.mode)) {
    throw new Error("请选择保留或一起删除关联面试");
  }
  let updates = {};
  if (linked.length) {
    if (mutation.mode === "detach") updates = detachInterviewLinks(state, interviewIds);
    else if (mutation.mode === "cascade") updates = { ...removeInterviewLinks(state, interviewIds), ...await removeReviewLocalData(storage, interviewIds) };
    else throw new Error("请选择保留或一起删除关联面试");
  }
  await storage.set({ [STORAGE_KEY]: records.filter((item) => !ids.has(item.id)), ...updates });
}
