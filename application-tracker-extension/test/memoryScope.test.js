import test from "node:test";
import assert from "node:assert/strict";
import { generalMemoryByDefault, learningLanguage, learningQuestion } from "../src/assistant/memoryScope.js";
import { interpretField, preparePlan, scopeFor, MEMORY_SCOPE_VERSION } from "../src/assistant/planner.js";

const field = (label, extra = {}) => ({ fieldId: "f", groupId: "page", label, kind: "text", type: "text",
  supported: true, value: "", options: [], constraints: {}, section: "基本信息", group: "", ...extra });
const learned = (label, extra = {}, bindings = {}) => {
  const question = field(label, extra);
  return { ...question, ...interpretField(question, [question], bindings), answer: "示例答案" };
};

test("clear personal facts may default to general memory", () => {
  for (const label of ["姓名", "常用邮箱", "联系电话", "籍贯", "生源地", "现居住城市", "语言能力"]) {
    assert.equal(generalMemoryByDefault(learned(label)), true, label);
  }
  const education = learned("学校名称", { groupId: "edu", section: "本科教育" });
  assert.equal(generalMemoryByDefault(education), true);
  const experience = learned("实习单位", { groupId: "exp", section: "实习经历" }, { "exp#experience": "experience.internship.0" });
  assert.equal(generalMemoryByDefault(experience), true);
});

test("job-specific, unknown and sensitive answers stay on the current link by default", () => {
  for (const label of ["申请岗位", "岗位编号", "推荐人", "其他说明", "期望城市", "期望薪资（税前年薪）",
    "期望薪资（港币/月）", "最早到岗日期", "是否需要签证担保", "政治面貌", "性别"]) {
    assert.equal(generalMemoryByDefault(learned(label)), false, label);
  }
  assert.equal(generalMemoryByDefault(learned("实习单位", { section: "实习经历" })), false, "unresolved experience");
  assert.equal(generalMemoryByDefault(learned("电话", { section: "父亲信息" })), false, "another person's fact");
});

test("uncertainty and answer form prevent a general default even for known personal facts", () => {
  const personal = learned("常用邮箱");
  for (const change of [{ sensitive: true }, { narrative: true }, { kind: "textarea" }, { ruleConfidence: "low" },
    { ruleConfidence: undefined }, { needsSemanticReview: true }, { answer: " " }, { answer: "a".repeat(61) },
    { entityId: "family.father" }, { intent: "" }]) {
    assert.equal(generalMemoryByDefault({ ...personal, ...change }), false, JSON.stringify(change));
  }
  assert.equal(generalMemoryByDefault(), false);
});

test("the default learning scope cannot automatically reuse an application role at another bank", () => {
  const question = field("申请岗位");
  const jobA = "https://bank-a.example/apply?jobId=1";
  const jobB = "https://bank-b.example/apply?jobId=2";
  const item = { ...preparePlan({ fields: [question], url: jobA }, [], [], "zh")[0], answer: "金融科技管培生" };
  const scope = generalMemoryByDefault(item) ? "global" : scopeFor(jobA);
  const memory = { id: "role-a", updatedAt: 1, confirmed: true, question: question.label, answer: item.answer,
    entityId: item.entityId, language: "zh", scope, scopeVersion: MEMORY_SCOPE_VERSION };
  const [otherJob] = preparePlan({ fields: [question], url: jobB }, [], [memory], "zh");
  assert.equal(otherJob.answer, "");
  assert.equal(otherJob.selected, false);
  assert.equal(otherJob.memorySuggestion.answer, item.answer, "the user may still explicitly choose the offered answer");
  const [sameJob] = preparePlan({ fields: [question], url: jobA }, [], [memory], "zh");
  assert.equal(sameJob.answer, item.answer, "reuse on the intended link is retained");
});

test("learning an explicitly English name on a Chinese page keeps English metadata", () => {
  const english = { ...learned("英文姓名"), answer: "Yi Lin", language: "zh" };
  assert.equal(learningLanguage(english, "zh"), "en");
  assert.equal(learningLanguage({ ...english, label: "中文姓名", language: "en" }, "en"), "zh");
  assert.equal(learningLanguage({ ...english, label: "Surname", fieldLanguage: "en" }, "zh"), "en");
  assert.equal(learningLanguage({ label: "英文成绩", intent: "", language: "zh", fieldLanguage: "en" }, "en"), "zh", "non-name memories retain their page language");
});

test("learning a numeric salary keeps an adjacent website unit in the remembered question", () => {
  const salary = { ...learned("期望薪资"), answer: "30", constraints: { salaryUnit: "万元/年" } };
  assert.equal(learningQuestion(salary), "期望薪资（万元/年）");
  assert.equal(learningQuestion({ ...salary, label: "期望薪资（万元/年）" }), "期望薪资（万元/年）", "an existing unit is not duplicated");
  assert.equal(generalMemoryByDefault(salary), false, "the numeric salary remains scoped to this link by default");
});

test("learning never adds a salary unit to an unrelated question or invents a missing unit", () => {
  assert.equal(learningQuestion({ ...learned("联系电话"), constraints: { salaryUnit: "万元/年" } }), "联系电话");
  assert.equal(learningQuestion({ ...learned("期望薪资"), answer: "30" }), "期望薪资");
  assert.equal(learningQuestion(), "");
});

test("learning preserves hourly and daily units even when the planner has no salary intent", () => {
  for (const [label, unit] of [["时薪", "元/小时"], ["日薪", "元/天"], ["Hourly pay", "HKD/hour"], ["Daily wage", "元/日"]]) {
    assert.equal(learningQuestion({ label, baseIntent: "", intent: "", answer: "30", constraints: { salaryUnit: unit } }), `${label}（${unit}）`);
  }
});

test("a stray salary unit does not turn a non-salary label into a remembered salary question", () => {
  for (const label of ["联系电话", "工资卡号", "日薪补贴发放账号"]) {
    assert.equal(learningQuestion({ label, answer: "30", constraints: { salaryUnit: "元/天" } }), label);
  }
  assert.equal(learningQuestion({ label: "联系电话", baseIntent: "common_answer.expectedSalary", constraints: { salaryUnit: "元/天" } }), "联系电话");
});
