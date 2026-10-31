import test from "node:test";
import assert from "node:assert/strict";
import { preparePlan, scopeFor, MEMORY_SCOPE_VERSION } from "../src/assistant/planner.js";
import { acceptPairs } from "../src/assistant/aiPairing.js";

const url = "https://bank.example/apply?job=one";
const field = (label) => ({ fieldId: "f", groupId: "page", label, labelSource: "label", kind: "text", type: "text",
  supported: true, value: "", options: [], constraints: {}, section: "基本信息", group: "" });
const memory = (question, language, answer, scope = "global") => ({ id: "m", question, language, answer,
  entityId: "self", scope, scopeVersion: MEMORY_SCOPE_VERSION, confirmed: true, updatedAt: 1 });
const plan = (label, memories = [], language = "zh") => preparePlan({ fields: [field(label)], url }, [], memories, language);
const accept = (label, remembered, language, transform = "none") => acceptPairs({ pairs: [{ fieldId: "f", source: "memory",
  factId: null, memoryId: remembered.id, transform }] }, plan(label, [], language), [], [remembered],
{ url, language, batchIds: new Set(["f"]) });

test("a name question's explicit language cannot override incompatible memory metadata locally", () => {
  for (const [label, language, answer] of [["英文姓名", "zh", "林一"], ["英文姓名", "zh", "Yi Lin"],
    ["姓名拼音", "zh", "Lin Yi"], ["名（英文）", "zh", "Yi"], ["中文姓名", "en", "Yi Lin"], ["中文姓名", "en", "林一"]]) {
    for (const scope of ["global", scopeFor(url), scopeFor("https://other-bank.example/apply?job=two")]) {
      const [item] = plan(label, [memory(label, language, answer, scope)], language);
      assert.equal(item.answer, "", `${label}: incompatible stored language must not supply an answer`);
      assert.equal(item.memorySuggestion, undefined, "the same mismatch must not become a one-click suggestion");
      assert.equal(item.selected, false);
    }
  }
});

test("local name memory follows the explicitly requested language across page languages", () => {
  for (const [label, question, storedLanguage, pageLanguage, answer] of [
    ["英文姓名", "英文姓名", "en", "zh", "Yi Lin"],
    ["姓名（英文，必填）", "Full name", "en", "zh", "Yi Lin"],
    ["姓名拼音", "姓名拼音", "en", "zh", "Lin Yi"],
    ["名（英文）", "Given name", "en", "zh", "Yi"],
    ["姓（英文）", "Surname", "en", "zh", "Lin"],
    ["中文姓名", "中文姓名", "zh", "en", "林一"]
  ]) {
    for (const scope of ["global", scopeFor(url)]) {
      const [item] = plan(label, [memory(question, storedLanguage, answer, scope)], pageLanguage);
      assert.equal(item.answer, answer, `${label} on a ${pageLanguage} page`);
      assert.equal(item.memoryId, "m");
    }
    const [otherJob] = plan(label, [memory(question, storedLanguage, answer,
      scopeFor("https://other-bank.example/apply?job=two"))], pageLanguage);
    assert.equal(otherJob.answer, "", "another job's answer is still not inserted");
    assert.equal(otherJob.selected, false);
    assert.equal(otherJob.memorySuggestion?.answer, answer, "the existing explicit-use offer is retained");
  }
  assert.equal(plan("其他技能", [memory("其他技能", "en", "SQL")], "zh")[0].answer, "",
    "the local exception is limited to name fields with an explicit requested language");
});

test("ordinary same-language name and non-name memories remain reusable", () => {
  for (const [label, language, answer] of [["姓名", "zh", "林一"], ["Full name", "en", "Yi Lin"],
    ["英文姓名", "en", "Yi Lin"], ["中文姓名", "zh", "林一"], ["其他技能", "zh", "SQL"]]) {
    const [item] = plan(label, [memory(label, language, answer)], language);
    assert.equal(item.answer, answer, label);
    assert.equal(item.memoryId, "m");
  }
});

test("AI memory pairing also rejects mismatched stored language despite identical explicit name labels", () => {
  for (const [label, language, answer] of [["英文姓名", "zh", "林一"], ["中文姓名", "en", "Yi Lin"]]) {
    const result = accept(label, memory(label, language, answer), language);
    assert.equal(result.accepted.length, 0, label);
    assert.equal(result.errors.length, 1);
  }
});

test("AI retains its same-page-language gate and cannot transform a memory to bypass it", () => {
  for (const [label, language, answer] of [["姓名", "zh", "林一"], ["Full name", "en", "Yi Lin"],
    ["英文姓名", "en", "Yi Lin"], ["其他技能", "zh", "SQL"]]) {
    const result = accept(label, memory(label, language, answer), language);
    assert.equal(result.accepted[0]?.answer, answer, label);
  }
  const EnglishName = memory("英文姓名", "en", "Yi Lin");
  assert.equal(accept("英文姓名", EnglishName, "zh").accepted.length, 0,
    "a cross-page-language memory outside the existing catalog is not newly admitted by this fix");
  assert.equal(accept("First name", memory("Full name", "en", "Yi Lin"), "en", "given_name").accepted.length, 0,
    "memory entries cannot use the fact-only name split operation");
});
