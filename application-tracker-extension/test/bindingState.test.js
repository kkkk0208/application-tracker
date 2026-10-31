import test from "node:test";
import assert from "node:assert/strict";
import { pageFacts, preparePlan } from "../src/assistant/planner.js";
import { reconcilePlan } from "../src/assistant/reconcile.js";
import { freezeEditedBindings, changeBinding, mergeBindingPlan, duplicateBindingKeys, refreshBindings } from "../src/assistant/bindingState.js";

const facts = pageFacts({ internships: [{ companyZh: "示例甲", roleZh: "财务" }, { companyZh: "示例乙", roleZh: "咨询" }] }, "zh");
const field = (groupId, label, fieldId, extra = {}) => ({ fieldId, documentId: "doc", groupId, label, section: "实习经历", group: "",
  kind: "text", type: "text", supported: true, value: "", options: [], constraints: {}, ...extra });
const snapshot = () => ({ url: "https://example.com/apply", fields: [field("a", "实习单位", "a-company"), field("a", "职务", "a-role"),
  field("b", "实习单位", "b-company"), field("b", "职务", "b-role")] });
const prepare = (page, bindings = {}) => preparePlan(page, facts, [], "zh", bindings);

test("reassigning another block keeps edited answers and their employer, and reports a duplicate", () => {
  const page = snapshot(), old = prepare(page);
  Object.assign(old[3], { answer: "我核实的岗位名称", edited: true, selected: true, selectionExplicit: true });
  const change = changeBinding(old, {}, old[0].bindingKey, old[3].entityId);
  assert.equal(change.blocked, false);
  const next = mergeBindingPlan(old, prepare(page, change.bindings), old[0].bindingKey);
  assert.equal(next[3].answer, "我核实的岗位名称");
  assert.equal(next[3].entityId, "experience.internship.1");
  assert.equal(next[3].selected, true);
  assert.equal(next[0].entityId, "experience.internship.1");
  assert.deepEqual([...duplicateBindingKeys(next)].sort(), [old[0].bindingKey, old[3].bindingKey].sort());
});

test("a block with hand-written answers cannot silently change their school or employer", () => {
  const old = prepare(snapshot());
  Object.assign(old[1], { answer: "我核实的岗位名称", edited: true });
  const change = changeBinding(old, {}, old[1].bindingKey, "experience.internship.1");
  assert.equal(change.blocked, true);
  assert.equal(change.bindings[old[1].bindingKey], "experience.internship.0");
  assert.equal(old[1].answer, "我核实的岗位名称");
  const accepted = changeBinding(old, change.bindings, old[1].bindingKey, "experience.internship.0");
  assert.equal(accepted.blocked, false);
});

test("editing an unresolved block or clearing a draft freezes that choice without inventing an employer", () => {
  const page = snapshot();
  page.fields.push(field("c", "实习单位", "c-company"), field("c", "职务", "c-role"));
  const old = prepare(page);
  Object.assign(old[5], { answer: "", edited: true });
  const frozen = freezeEditedBindings(old);
  assert.equal(frozen[old[5].bindingKey], "experience.unknown");
  assert.equal(prepare(page, frozen)[5].answer, "");
});

test("refresh retains a binding only while the actual block identity agrees", () => {
  const page = snapshot(), old = prepare(page, { "a#experience": "experience.internship.1" });
  Object.assign(old[1], { answer: "保留的手写岗位", edited: true });
  const stable = refreshBindings(old, prepare(page), { "a#experience": "experience.internship.1" });
  assert.equal(stable.bindings[old[0].bindingKey], "experience.internship.1");
  assert.deepEqual(stable.reviewKeys, []);
  assert.equal(reconcilePlan(stable.previousPlan, prepare(page, stable.bindings))[1].answer, "保留的手写岗位");
  for (const change of [
    (next) => { next.fields[0].value = "另一家公司"; },
    (next) => { next.fields[0].section = next.fields[1].section = "新实习记录"; },
    (next) => { next.fields[0].fieldId = "replacement-company"; }
  ]) {
    const next = structuredClone(page); change(next);
    const checked = refreshBindings(old, prepare(next), { "a#experience": "experience.internship.1" });
    assert.equal(checked.bindings[old[0].bindingKey], "experience.unknown");
    assert.ok(checked.reviewKeys.includes(old[0].bindingKey));
    const refreshed = reconcilePlan(checked.previousPlan, prepare(next, checked.bindings));
    assert.equal(refreshed.find((item) => item.fieldId === "a-role").answer, "", "an old manual answer must not migrate into a different block");
  }
});

test("changed blocks cannot borrow another old binding while unchanged blocks and legacy choices survive", () => {
  const page = snapshot();
  const old = prepare(page, { a: "experience.internship.0", b: "experience.internship.1" });
  const next = structuredClone(page);
  next.fields[0].value = "另一家公司";
  const checked = refreshBindings(old, prepare(next), { a: "experience.internship.0", b: "experience.internship.1" });
  assert.equal(checked.bindings[old[0].bindingKey], "experience.unknown");
  assert.equal(checked.bindings[old[2].bindingKey], "experience.internship.1");
  assert.equal(Object.hasOwn(checked.bindings, "a"), false, "legacy group-only keys are not copied blindly");
});

test("raw visual identity and an assistant-filled company value remain attached to the same block", () => {
  const page = snapshot(), old = prepare(page, { "a#experience": "experience.internship.0" });
  const next = prepare(page);
  old[0] = { ...old[0], label: "实习单位", section: "截图实习经历", domLabel: "实习单位", domSection: "实习经历", visualEvidence: "截图V1" };
  old[0].value = next[0].value = "示例甲";
  const checked = refreshBindings(old, next, { "a#experience": "experience.internship.0" });
  assert.equal(checked.bindings[old[0].bindingKey], "experience.internship.0");
  assert.deepEqual(checked.reviewKeys, []);
});

test("a title change that changes a split key requires confirmation at the new key", () => {
  const page = snapshot(), old = prepare(page, { "a#experience": "experience.internship.0" });
  const next = prepare(page);
  for (const item of next.filter((entry) => entry.groupId === "a")) {
    item.bindingKey = "a#experience#new title";
    item.section = "另一条记录";
  }
  const checked = refreshBindings(old, next, { "a#experience": "experience.internship.0" });
  assert.equal(checked.bindings["a#experience#new title"], "experience.unknown");
  assert.equal(Object.hasOwn(checked.bindings, "a#experience"), false);
  assert.deepEqual(checked.reviewKeys, ["a#experience#new title"]);
});

test("legacy choices without a previous control identity require confirmation", () => {
  const next = prepare(snapshot());
  for (const key of ["a", "a#experience"]) {
    const checked = refreshBindings([], next, { [key]: "experience.internship.1" });
    assert.equal(checked.bindings["a#experience"], "experience.unknown");
    assert.deepEqual(checked.reviewKeys, ["a#experience"]);
  }
});
