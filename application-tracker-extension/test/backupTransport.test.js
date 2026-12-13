import test from "node:test";
import assert from "node:assert/strict";
import { BACKUP_SCHEMA_VERSION, MAX_BACKUP_BYTES, createBackup } from "../src/backup.js";
import { createMutationQueue, readBackupSnapshot } from "../src/storageMutations.js";
import { RECOVERY_KEY } from "../src/storageKeys.js";
import { createInterview } from "../src/interviews/model.js";

const extensionId = "abcdefghijklmnoabcdefghijklmnopa";
const ownURL = `blob:chrome-extension://${extensionId}/a00a0101-0000-4000-a000-000000000002`;
const now = "2026-01-03T04:05:06.000Z";
function fixture() {
  const data = {};
  const reads = [];
  const storage = {
    async get(request) {
      const keys = Array.isArray(request) ? request : [request];
      reads.push(keys);
      return Object.fromEntries(keys.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
    },
    async set(update) { Object.assign(data, update); }
  };
  return { data, reads, storage, apply: createMutationQueue(storage) };
}
function mockBlob(t, read) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { runtime: { id: extensionId } } });
  t.after(() => original ? Object.defineProperty(globalThis, "chrome", original) : delete globalThis.chrome);
  return t.mock.method(globalThis, "fetch", async (url) => new Response(await read(url)));
}

test("small downloads use the original backup; large downloads use one credential-free storage snapshot", async () => {
  const f = fixture();
  assert.equal((await f.apply({ operation: "backup.export", forDownload: true })).schemaVersion, BACKUP_SCHEMA_VERSION);
  f.data.interviews = [createInterview({ round: "other", summary: "x".repeat(MAX_BACKUP_BYTES) })];
  f.data.secret = "EXAMPLE_UNUSED_SETTING";
  assert.deepEqual(await f.apply({ operation: "backup.export", forDownload: true }), { readLocalSnapshot: true });
  f.reads.length = 0;
  const backup = await readBackupSnapshot(f.storage);
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0].includes("secret"), false);
  assert.deepEqual(backup.data.interviews, f.data.interviews);
  assert.equal((await f.apply({ operation: "backup.export" })).data.interviews.length, 1);
});

test("large v4 file preview and restore use only the local extension blob URL", async (t) => {
  const f = fixture();
  const incoming = createBackup({ interviews: [createInterview({ round: "first" })] }, now);
  const body = JSON.stringify(incoming) + " ".repeat(MAX_BACKUP_BYTES);
  const fetching = mockBlob(t, (url) => { assert.equal(url, ownURL); return body; });
  const source = { backupBlobUrl: ownURL, mode: "replace" };
  const preview = await f.apply({ operation: "backup.preview", ...source });
  assert.equal(preview.incomingInterviews, 1);
  assert.equal(f.data.interviews, undefined);
  await f.apply({ operation: "backup.import", ...source, currentVersion: preview.currentVersion });
  assert.deepEqual(f.data.interviews, incoming.data.interviews);
  assert.deepEqual(f.data[RECOVERY_KEY].data.interviews, []);
  assert.equal(fetching.mock.callCount(), 2);
});

test("blob transport rejects external origins, malformed IDs and mixed sources before fetching", async (t) => {
  const f = fixture();
  const fetching = mockBlob(t, () => { throw Error("unexpected fetch"); });
  for (const url of ["https://example.invalid/backup", ownURL.replace(extensionId, "a".repeat(32)), ownURL + "?file",
    ownURL + "#part", ownURL.replace("blob:chrome-extension:", "blob:https:"), ownURL + "/extra", ownURL.replace("/a00a", "/%61" )]) {
    await assert.rejects(f.apply({ operation: "backup.preview", backupBlobUrl: url }), /本地 JSON/);
  }
  await assert.rejects(f.apply({ operation: "backup.preview", backupBlobUrl: ownURL, backup: {} }), /一个备份来源/);
  assert.equal(fetching.mock.callCount(), 0);
  assert.deepEqual(f.data, {});
});

test("v3 files above the old 20 MB limit still fail before writing", async (t) => {
  const f = fixture();
  const body = JSON.stringify({ schemaVersion: 3 }) + " ".repeat(MAX_BACKUP_BYTES);
  mockBlob(t, () => body);
  await assert.rejects(f.apply({ operation: "backup.preview", backupBlobUrl: ownURL }), /旧版备份文件超过 20 MB/);
  assert.deepEqual(f.data, {});
});

test("a changed file or restore mode invalidates confirmation and keeps the old recovery point", async (t) => {
  const f = fixture();
  const original = createBackup({}, now);
  const changed = createBackup({ interviews: [createInterview({ round: "final" })] }, now);
  let file = original;
  mockBlob(t, () => JSON.stringify(file));
  const source = { backupBlobUrl: ownURL, mode: "merge" };
  const preview = await f.apply({ operation: "backup.preview", ...source });
  await assert.rejects(f.apply({ operation: "backup.import", ...source, mode: "replace", currentVersion: preview.currentVersion }), /重新预览/);
  file = changed;
  await assert.rejects(f.apply({ operation: "backup.import", ...source, currentVersion: preview.currentVersion }), /重新预览/);
  assert.deepEqual(f.data, {});
});

test("recovery metadata stays small and a changed recovery point with the same timestamp must be previewed again", async () => {
  const f = fixture();
  assert.equal(await f.apply({ operation: "backup.recoveryInfo" }), null);
  f.data[RECOVERY_KEY] = createBackup({}, now);
  assert.deepEqual(await f.apply({ operation: "backup.recoveryInfo" }), { fromRecovery: true, exportedAt: now });
  const source = { mode: "replace", fromRecovery: true };
  const preview = await f.apply({ operation: "backup.preview", ...source });
  f.data[RECOVERY_KEY] = createBackup({ interviews: [createInterview({ round: "first" })] }, now);
  await assert.rejects(f.apply({ operation: "backup.import", ...source, currentVersion: preview.currentVersion }), /重新预览/);
  assert.equal(f.data.interviews, undefined);
  const next = await f.apply({ operation: "backup.preview", ...source });
  await f.apply({ operation: "backup.import", ...source, currentVersion: next.currentVersion });
  assert.equal(f.data.interviews.length, 1);
});
