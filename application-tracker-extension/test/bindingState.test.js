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
  assert.deepEqual(checked.reviewKeys.sort(), ["a#experience#new title", "b#experience"]);
});

test("legacy choices without a previous control identity require confirmation", () => {
  const next = prepare(snapshot());
  for (const key of ["a", "a#experience"]) {
    const checked = refreshBindings([], next, { [key]: "experience.internship.1" });
    assert.equal(checked.bindings["a#experience"], "experience.unknown");
    assert.deepEqual(checked.reviewKeys.sort(), ["a#experience", "b#experience"]);
  }
});

const educationFacts = pageFacts({ masterUniversityZh: "示例硕士大学", masterMajorZh: "硕士专业",
  bachelorUniversityZh: "示例本科大学", bachelorMajorZh: "本科专业" }, "zh");
const educationBlock = (groupId, id) => [field(groupId, "学校名称", `${id}-school`, { section: "教育经历" }),
  field(groupId, "专业", `${id}-major`, { section: "教育经历" })];
const educationPage = (fields) => ({ url: "https://bank.example/apply", fields });
const educationPlan = (page, bindings = {}) => preparePlan(page, educationFacts, [], "zh", bindings);

test("inserting a first education block cannot inherit a rejected explicit swap's automatic degree", () => {
  const page = educationPage([...educationBlock("g1", "old1"), ...educationBlock("g2", "old2")]);
  const bindings = { "g1#education": "education.bachelor" };
  const old = educationPlan(page, bindings);
  assert.equal(old[0].entityId, "education.bachelor");
  assert.equal(old[2].entityId, "education.master");
  const inserted = educationPage([...educationBlock("g1", "new"), ...educationBlock("g2", "old1"), ...educationBlock("g3", "old2")]);
  const checked = refreshBindings(old, educationPlan(inserted, bindings), bindings);
  const current = reconcilePlan(checked.previousPlan, educationPlan(inserted, checked.bindings));
  assert.ok(current.every((item) => item.entityId === "education.unknown" && !item.answer && !item.selected));
  assert.deepEqual(checked.reviewKeys.sort(), ["g1#education", "g2#education", "g3#education"]);
});

test("pending identity confirmation pauses later new blocks while stable choices and other kinds survive", () => {
  const allFacts = [...educationFacts, ...facts];
  const prepareAll = (page, bindings = {}) => preparePlan(page, allFacts, [], "zh", bindings);
  const page = educationPage([...educationBlock("g1", "old1"), ...educationBlock("stable", "stable"), ...snapshot().fields]);
  const bindings = { "g1#education": "education.bachelor", "stable#education": "education.master" };
  const old = prepareAll(page, bindings);
  const edited = old.find((item) => item.fieldId === "a-role");
  Object.assign(edited, { answer: "保留的手写岗位", edited: true });
  const inserted = educationPage([...educationBlock("g1", "new"), ...educationBlock("g2", "old1"), ...educationBlock("stable", "stable"), ...snapshot().fields]);
  const checked = refreshBindings(old, prepareAll(inserted, bindings), bindings);
  let current = reconcilePlan(checked.previousPlan, prepareAll(inserted, checked.bindings));
  assert.equal(current.find((item) => item.fieldId === "stable-school").entityId, "education.master");
  assert.equal(current.find((item) => item.fieldId === "a-role").answer, "保留的手写岗位");
  assert.equal(current.find((item) => item.fieldId === "b-company").answer, "示例乙");
  assert.ok(!checked.reviewKeys.includes("stable#education"));
  assert.ok(!checked.reviewKeys.some((key) => key.endsWith("#experience")));
  const later = { ...inserted, fields: [...inserted.fields, ...educationBlock("g4", "later")] };
  const refreshed = refreshBindings(current, prepareAll(later, checked.bindings), checked.bindings, checked.reviewKeys);
  current = prepareAll(later, refreshed.bindings);
  assert.equal(current.find((item) => item.fieldId === "later-school").entityId, "education.unknown");
  assert.equal(current.find((item) => item.fieldId === "later-school").answer, "");
  assert.ok(refreshed.reviewKeys.includes("g4#education"));
  assert.equal(refreshed.bindings["stable#education"], "education.master");
  assert.equal(refreshed.bindings["a#experience"], "experience.internship.0");
});

test("explicit confirmation resolves the pause and ordinary automatic slots remain available", () => {
  const threeFacts = pageFacts({ internships: [{ companyZh: "示例甲", roleZh: "财务" },
    { companyZh: "示例乙", roleZh: "咨询" }, { companyZh: "示例丙", roleZh: "审计" }] }, "zh");
  const prepareThree = (page, bindings = {}) => preparePlan(page, threeFacts, [], "zh", bindings);
  const page = snapshot(), bindings = { "a#experience": "experience.internship.1" };
  const old = prepareThree(page, bindings);
  const changed = structuredClone(page);
  changed.fields[0].section = changed.fields[1].section = "新实习经历";
  const checked = refreshBindings(old, prepareThree(changed, bindings), bindings);
  let current = prepareThree(changed, checked.bindings), chosen = checked.bindings, reviewKeys = checked.reviewKeys;
  for (const [key, entity] of [["a#experience", "experience.internship.1"], ["b#experience", "experience.internship.0"]]) {
    const change = changeBinding(current, chosen, key, entity);
    assert.equal(change.blocked, false);
    chosen = change.bindings;
    reviewKeys = reviewKeys.filter((entry) => entry !== key);
    current = mergeBindingPlan(current, prepareThree(changed, chosen), key);
  }
  assert.deepEqual(reviewKeys, []);
  const later = { ...changed, fields: [...changed.fields, field("c", "实习单位", "c-company"), field("c", "职务", "c-role")] };
  const refreshed = refreshBindings(current, prepareThree(later, chosen), chosen, reviewKeys);
  assert.deepEqual(refreshed.reviewKeys, []);
  const result = prepareThree(later, refreshed.bindings);
  assert.equal(result.find((item) => item.fieldId === "a-company").answer, "示例乙");
  assert.equal(result.find((item) => item.fieldId === "b-company").answer, "示例甲");
  assert.equal(result.find((item) => item.fieldId === "c-company").answer, "示例丙");
});
