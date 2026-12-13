import test from "node:test";
import assert from "node:assert/strict";
import { createMutationQueue } from "../src/storageMutations.js";
import { STORAGE_KEY } from "../src/constants.js";
import { createRecord } from "../src/model.js";
import { buildImportCandidates } from "../src/interviews/sync.js";

const draft = (status = "applied") => ({
  company: "示例公司", role: "测试岗位", portalLink: "https://example.com/apply",
  source: "company_portal", appliedDate: "2026-10-01", nextActionDate: "2026-10-15", status
});
function setup(initial = {}) {
  const data = structuredClone(initial);
  let failSync = false;
  const storage = {
    async get(keys) {
      const names = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter(key => Object.hasOwn(data, key)).map(key => [key, structuredClone(data[key])]));
    },
    async set(values) {
      if (failSync && values.interviews?.length) throw new Error("模拟面试存储写入失败");
      Object.assign(data, structuredClone(values));
    }
  };
  const run = createMutationQueue(storage);
  return { data, run, failSync: value => { failSync = value; },
    create: status => run({ operation: "record.create", draft: draft(status) }),
    patch: (id, status) => run({ operation: "record.patch", id, changes: { status } }),
    candidates: async () => (await run({ operation: "interviews.importCandidates" })).items,
    importRows: candidates => run({ operation: "interviews.importFromRecords", candidates })
  };
}

test("进度从已投递改成一面，生成待安排面试并忽略跟进日期和状态更新时间", async () => {
  const f = setup();
  const record = await f.create();
  await f.patch(record.id, "first_interview");
  const [i] = f.data.interviews;
  assert.deepEqual([i.recordId, i.round, i.roundSeq, i.source, i.status, i.outcome, i.date, i.time],
    [record.id, "first", 1, "auto", "unscheduled", "pending", null, null]);
  assert.equal(f.data.interviewSyncLog[i.syncKey].interviewId, i.id);
  assert.equal(f.data.interviewSyncLog[i.syncKey].reason, "auto");
});

test("并发保存同一状态以及一面、二面、一面往返只各建一场", async () => {
  const f = setup();
  const r = await f.create();
  await Promise.all(["first_interview", "first_interview", "second_interview", "first_interview"].map(s => f.patch(r.id, s)));
  assert.deepEqual(f.data.interviews.map(i => i.round), ["first", "second"]);
  assert.equal(Object.keys(f.data.interviewSyncLog).length, 2);
});

test("手动创建过同轮次时仅写入已存在的标记", async () => {
  const f = setup();
  const r = await f.create();
  const manual = await f.run({ operation: "interview.create", draft: { recordId: r.id, round: "first", status: "cancelled" } });
  await f.patch(r.id, "first_interview");
  assert.deepEqual(f.data.interviews, [manual]);
  assert.equal(f.data.interviewSyncLog[r.id + ":first"].reason, "manual_exists");
});

test("缺失的同步日志补记已有自动面试后仍能完整备份", async () => {
  const f = setup();
  const r = await f.create("first_interview");
  const existing = structuredClone(f.data.interviews);
  delete f.data.interviewSyncLog;
  await f.patch(r.id, "applied");
  await f.patch(r.id, "first_interview");
  const backup = await f.run({ operation: "backup.export" });
  assert.deepEqual(backup.data.interviews, existing);
  assert.equal(backup.data.interviewSyncLog[r.id + ":first"].reason, "manual_exists");
});

test("删除自动创建的面试后再回到一面不会重建", async () => {
  const f = setup();
  const r = await f.create("first_interview");
  const [i] = f.data.interviews;
  await f.run({ operation: "interview.delete", id: i.id });
  await f.patch(r.id, "applied");
  await f.patch(r.id, "first_interview");
  assert.deepEqual(f.data.interviews, []);
  assert.equal(f.data.interviewSyncLog[i.syncKey].interviewId, i.id);
});

test("新建一面投递立即同步；直接跳到终面仅建 final 且不细分 HR", async () => {
  const f = setup();
  await f.create("first_interview");
  const r = await f.create();
  await f.patch(r.id, "final_interview");
  assert.deepEqual(f.data.interviews.map(i => [i.round, i.roundLabel]), [["first", ""], ["final", ""]]);
});

test("六种非面试进度不创建面试或改写已有面试结果", async () => {
  const f = setup();
  const r = await f.create("second_interview");
  const interviews = structuredClone(f.data.interviews);
  for (const status of ["oa", "offer", "rejected", "withdrawn", "on_hold", "applied"]) await f.patch(r.id, status);
  assert.deepEqual(f.data.interviews, interviews);
});

test("面试写入失败后投递仍已保存，重新进入该轮时可以重试", async () => {
  const f = setup();
  const r = await f.create();
  f.failSync(true);
  assert.equal((await f.patch(r.id, "first_interview")).status, "first_interview");
  assert.equal(f.data[STORAGE_KEY][0].status, "first_interview");
  assert.equal(f.data.interviewSyncLog?.[r.id + ":first"], undefined);
  f.failSync(false);
  await f.patch(r.id, "applied");
  await f.patch(r.id, "first_interview");
  assert.equal(f.data.interviews.length, 1);
});

test("历史候选只含轮次和来源状态，撤回、重复历史和已有日志均正确处理", () => {
  const r = { id: "示例", status: "withdrawn", statusHistory:
    ["first_interview", "second_interview", "final_interview", "first_interview"].map(status => ({ status, date: "2026-11-01" })) };
  const items = buildImportCandidates([r], [{ recordId: r.id, round: "second" }], { "示例:final": {} });
  assert.deepEqual(items, [{ recordId: r.id, round: "first", sourceStatus: "first_interview" }]);
});

test("面试数据来自新版时仍可保存投递，自动同步和历史导入均保留新版数据", async () => {
  const future = { interviewsSchemaVersion: 2, interviews: [{ id: "future", futureProperty: true }] };
  const f = setup(future);
  const r = await f.create("first_interview");
  assert.equal(f.data[STORAGE_KEY][0].id, r.id);
  const preview = await f.run({ operation: "interviews.importCandidates" });
  assert.equal(preview.readOnly, true);
  assert.match(preview.warning, /升级/);
  await assert.rejects(f.importRows([{ recordId: r.id, round: "first", held: "happened" }]), /升级/);
  const { [STORAGE_KEY]: saved, ...preserved } = f.data;
  assert.deepEqual(preserved, future);
});

test("旧时间线文本仍可读取，损坏的单条时间线保留当前轮次", () => {
  const items = buildImportCandidates([
    { id: "old", status: "rejected", statusHistory: '[{"status":"second_interview"}]' },
    { id: "other", status: "final_interview", statusHistory: "broken" },
    { status: "first_interview" }
  ], [], {});
  assert.deepEqual(items.map(i => [i.recordId, i.round]), [["old", "second"], ["other", "final"]]);
});

test("批量替换不触发同步，历史导入按四种明确选择写入并去重", async () => {
  const f = setup();
  const records = Array.from({ length: 4 }, () => createRecord(draft("first_interview")));
  await f.run({ operation: "records.replace", records });
  assert.equal(f.data.interviews?.length || 0, 0);
  const held = ["happened", "not_yet", "cancelled", "skip"];
  const choices = (await f.candidates()).map((item, index) => ({ ...item, held: held[index] }));
  assert.equal(choices.length, 4);
  assert.deepEqual(await f.importRows(choices), { created: 3, skipped: 1 });
  assert.deepEqual(f.data.interviews.map(i => [i.status, i.outcome, i.source, i.date, i.time]), [
    ["done", "unknown", "import", null, null], ["unscheduled", "pending", "import", null, null],
    ["cancelled", "unknown", "import", null, null]
  ]);
  assert.ok(Object.values(f.data.interviewSyncLog).every(entry => entry.reason === "import"));
  assert.deepEqual((await f.candidates()).map(item => item.recordId), [records[3].id]);
  assert.deepEqual(await f.importRows(choices), { created: 0, skipped: 4 });
  assert.deepEqual(f.data[STORAGE_KEY], records);
});

test("漏选面试是否举行时返回缺失轮次，整批均不写入", async () => {
  const f = setup();
  const data = [{ recordId: "a", round: "first", held: "happened" }, { recordId: "b", round: "second" }, { recordId: "c", round: "final" }];
  await assert.rejects(f.importRows(data), /b:second.*c:final/);
  assert.deepEqual(f.data, {});
});

test("导入前重新核对投递与已有面试，过期或伪造候选不建面试", async () => {
  const r = createRecord(draft("second_interview"));
  const f = setup({ [STORAGE_KEY]: [r] });
  const [real] = await f.candidates();
  await f.run({ operation: "interview.create", draft: { recordId: r.id, round: "second" } });
  const choices = [real, { recordId: r.id, round: "first" }, { recordId: "已删除", round: "second" }].map(c => ({ ...c, held: "happened" }));
  assert.deepEqual(await f.importRows(choices), { created: 0, skipped: 3 });
  assert.equal(f.data.interviews.length, 1);
});

test("恢复点和备份预览使用面试版本，回滚不会根据投递状态补建面试", async () => {
  const f = setup();
  const r = await f.create("first_interview");
  const backup = await f.run({ operation: "backup.export" });
  const preview = await f.run({ operation: "backup.preview", mode: "replace", backup });
  await f.run({ operation: "interview.create", draft: { recordId: r.id, round: "hr" } });
  await assert.rejects(f.run({ operation: "backup.import", mode: "replace", backup, currentVersion: preview.currentVersion }), /重新预览/);
  await f.run({ operation: "records.replace", records: [createRecord(draft("final_interview"))] });
  const recovery = await f.run({ operation: "backup.recovery" });
  assert.equal(recovery.data.interviews.length, 2);
  const current = await f.run({ operation: "backup.preview", mode: "replace", backup: recovery });
  await f.run({ operation: "backup.import", mode: "replace", backup: recovery, currentVersion: current.currentVersion });
  assert.deepEqual(f.data.interviews, recovery.data.interviews);
  assert.deepEqual(f.data.interviewSyncLog, recovery.data.interviewSyncLog);
});
