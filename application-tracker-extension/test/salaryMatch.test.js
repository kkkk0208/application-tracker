import test from "node:test";
import assert from "node:assert/strict";
import { isSalaryField, isDirectSalaryQuestion, salaryAnswerFor, salaryQuestionsCompatible } from "../src/assistant/salaryMatch.js";
import { pageFacts, preparePlan, scopeFor, acceptAiItems, MEMORY_SCOPE_VERSION } from "../src/assistant/planner.js";
import { finalizePreview } from "../src/assistant/preview.js";

const url = "https://salary.example/apply?job=one";
const field = (label = "期望薪资", { type = "text", salaryUnit = "", kind = "text", ...extra } = {}) => ({
  fieldId: "salary", groupId: "page", section: "基本信息", group: "", label, labelSource: "label", supported: true, value: "", type, kind,
  constraints: { salaryUnit }, options: [], ...extra
});
const facts = (value) => pageFacts({ commonAnswers: { expectedSalary: { zh: value } } }, "zh");
const plan = (item, value = "", memories = []) => preparePlan({ fields: [item], url }, value ? facts(value) : [], memories, "zh")[0];
const memory = (question, answer, extra = {}) => ({ id: "m", question, answer, confirmed: true, language: "zh", entityId: "self", scope: "global", scopeVersion: MEMORY_SCOPE_VERSION, updatedAt: 1, ...extra });
const denied = (item, value, reason) => { const result = salaryAnswerFor(item, value); assert.equal(result.ok, false, value); if (reason) assert.match(result.reason, reason); return result; };

test("salary detection is shared but only clear salary titles gain direct matching", () => {
  for (const label of ["期望日薪", "时薪", "Expected salary", "Hourly pay", "底薪", "总包", "期望薪资（税前年薪，万元）"]) {
    assert.equal(isSalaryField(field(label)), true, label);
    assert.equal(isDirectSalaryQuestion(label), true, label);
  }
  assert.equal(isSalaryField(field("金额", { salaryUnit: "万元/年" })), true);
  for (const label of ["父亲薪资", "过往薪资", "Current salary", "是否接受薪酬", "期望薪资（推荐人的，必填）"]) assert.equal(isDirectSalaryQuestion(label), false, label);
});

test("salary period comes from the label and supports year month week day and hour", () => {
  for (const label of ["期望年薪", "期望周薪", "期望日薪", "时薪"]) denied(field(label), "税前月薪20000元", /网页要求/);
  for (const [label, value] of [["期望年薪", "年薪300000元"], ["期望月薪", "月薪20000元"], ["期望周薪", "周薪5000元"], ["期望日薪", "日薪200元"], ["时薪", "时薪30元"]]) assert.equal(salaryAnswerFor(field(label), value).ok, true, label);
});

test("public salary-unit metadata participates even when the label has no units", () => {
  denied(field("期望薪资", { salaryUnit: "税前 万元/年" }), "税前月薪20000元", /网页要求年薪/);
  denied(field("期望薪资", { salaryUnit: "HKD per month" }), "税前月薪20000元", /币种/);
  assert.equal(salaryAnswerFor(field("期望薪资", { salaryUnit: "到手 元/天" }), "实发日薪200元").ok, true);
  denied(field("期望薪资", { salaryUnit: "税前 元/天" }), "到手日薪200元", /税前|税后/);
});

test("missing salary terms report the precise information needed", () => {
  denied(field("期望年薪"), "30万", /没写是年薪、月薪/);
  denied(field("期望年薪（税前）"), "年薪30万", /没写税前或税后/);
  denied(field("期望年薪（HKD）"), "年薪30万元", /币种/);
  denied(field("期望年薪（万元）"), "年薪30", /没写金额单位/);
});

test("k w W and Chinese scales are explicit units and are never silently converted", () => {
  for (const value of ["年薪25k", "年薪30w", "月薪2.5W"]) denied(field("期望薪资", { salaryUnit: value.startsWith("月") ? "元/月" : "元/年" }), value, /不换算金额单位/);
  assert.equal(salaryAnswerFor(field("期望年薪", { type: "number", salaryUnit: "千/年" }), "年薪25k").answer, "25");
  assert.equal(salaryAnswerFor(field("期望年薪", { type: "number", salaryUnit: "万/年" }), "年薪30w").answer, "30");
  assert.equal(salaryAnswerFor(field("期望月薪", { type: "number", salaryUnit: "万/月" }), "2.5W/月").answer, "2.5");
  denied(field("期望年薪", { type: "number", salaryUnit: "万元/年" }), "年薪30M", /单位/);
});

test("ambiguous currency symbols and generic yuan do not establish a specific currency", () => {
  denied(field("期望月薪（HKD）"), "月薪20000元", /币种/);
  denied(field("期望月薪（CNY）"), "$20000 per month", /币种符号/);
  denied(field("期望月薪（HKD）"), "¥20000/月", /币种符号/);
  denied(field("期望月薪（USD）"), "HKD20000 per month", /USD|HKD/);
  denied(field("期望月薪", { type: "number", salaryUnit: "$/月" }), "$20000/月", /币种符号/);
  assert.equal(salaryAnswerFor(field("期望月薪", { type: "number", salaryUnit: "HKD per month" }), "HK$30,000 per month").answer, "30000");
});

test("gross net take-home and actual-paid tax aliases agree without changing the amount", () => {
  for (const value of ["税后月薪20000元", "到手月薪20000元", "实发月薪20000元", "net monthly salary 20000元"]) assert.equal(salaryAnswerFor(field("期望月薪（税后，元）"), value).ok, true, value);
  denied(field("期望月薪（税前，元）"), "到手月薪20000元", /税前|税后/);
  denied(field("期望月薪（税后，元）"), "gross monthly salary 20000元", /税前|税后/);
});

test("package base bonus and salary-count qualifications cannot disappear during matching", () => {
  for (const [label, value] of [["期望年薪（总包，万元）", "底薪年薪30万元"], ["期望年薪（base，万元）", "总包年薪30万元"],
    ["期望年薪（含奖金，万元）", "不含奖金年薪30万元"], ["期望年薪（13薪，万元）", "年薪30万元12薪"], ["期望年薪（13薪，万元）", "年薪30万元"]]) denied(field(label), value, /口径|几薪/);
  denied(field("期望年薪"), "底薪年薪30万元", /网页未注明总包或底薪/);
  const same = field("期望年薪（底薪，13薪，万元）", { type: "number" });
  assert.equal(salaryAnswerFor(same, "底薪年薪30万元13薪").answer, "30");
});

test("one salary range never supplies both minimum and maximum scalar answers", () => {
  for (const label of ["最低期望年薪（万元）", "最高期望年薪（万元）"]) denied(field(label), "15-20万元/年", /最低或最高/);
  const item = field("最低期望年薪（万元）", { type: "number" });
  const result = salaryAnswerFor(item, "15", { question: "最低期望年薪（万元）" });
  assert.equal(result.ok, true); assert.equal(result.answer, "15");
  denied(field("期望年薪（万元）", { type: "number" }), "15-20万元/年", /单个可解析金额/);
});

test("exact negotiable answers remain reviewable text and never become numeric input", () => {
  for (const value of ["面议", "Negotiable", "negotiable"]) {
    const item = field("期望薪资（税前年薪，万元）");
    assert.equal(salaryAnswerFor(item, value).ok, true);
    assert.equal(plan(item, value).answer, value);
    assert.equal(plan(item, value).status, "review");
    denied({ ...item, type: "number" }, value, /数字输入框不能/);
  }
  denied(field(), "面议，另加奖金", /口径|可核对/);
});

test("numeric salary output strips known units only from one compatible amount", () => {
  const annual = field("期望薪资（税前年薪，万元）", { type: "number" });
  assert.equal(salaryAnswerFor(annual, "税前年薪30万元").answer, "30");
  const monthly = field("Expected salary (gross)", { type: "number", salaryUnit: "HKD per month" });
  assert.equal(salaryAnswerFor(monthly, "gross HKD30,000 per month").answer, "30000");
  denied(annual, "税前年薪30万元，补贴1万元", /单个可解析金额/);
  denied(field("期望薪资", { type: "number" }), "20000", /网页未注明薪资周期/);
  denied(field("期望年薪", { type: "number" }), "年薪30万", /网页未注明金额单位/);
  denied(field("期望年薪", { type: "number", salaryUnit: "万/年" }), "USD30万/年", /网页未注明币种/);
});

test("preparePlan uses complete qualified salary facts for text and numeric fields", () => {
  const text = field("期望薪资（税前年薪，万元）");
  const typed = plan(text, "税前年薪30万元");
  assert.equal(typed.answer, "税前年薪30万元"); assert.equal(typed.status, "review");
  const numeric = plan({ ...text, type: "number" }, "税前年薪30万元");
  assert.equal(numeric.answer, "30"); assert.equal(numeric.status, "review");
  const missing = plan(text, "30万");
  assert.equal(missing.answer, ""); assert.match(missing.reason, /没写是年薪、月薪/);
  for (const label of ["父亲薪资", "过往薪资", "Current salary", "是否接受薪酬", "期望薪资（推荐人的，必填）"]) assert.equal(plan(field(label), "税前年薪30万元").answer, "", label);
});

test("local salary memories and cross-job suggestions share guard output and preserve stored content", () => {
  const item = field("期望薪资（税前）", { type: "number", salaryUnit: "万元/年" });
  const same = memory("期望薪资（税前，万元/年）", "税前年薪30万元");
  const snapshot = JSON.stringify(same);
  assert.equal(plan(item, "", [same]).answer, "30");
  assert.equal(JSON.stringify(same), snapshot, "matching never rewrites the user's memory");
  const elsewhere = { ...same, scope: scopeFor("https://other.example/job=two") };
  const offered = plan(item, "", [elsewhere]);
  assert.equal(offered.answer, ""); assert.equal(offered.selected, false); assert.equal(offered.memorySuggestion?.answer, "30");
  const mismatched = memory("期望月薪（税前，元）", "20000", { scope: elsewhere.scope });
  const rejected = plan(item, "", [mismatched]);
  assert.equal(rejected.answer, ""); assert.equal(rejected.memorySuggestion, undefined); assert.match(rejected.reason, /网页要求年薪/);
});

test("source question and saved unit metadata cannot contradict the actual answer", () => {
  const item = field("期望年薪（税前，万元）");
  const result = salaryAnswerFor(item, "税后年薪30万元", { question: "期望年薪（税前，万元）" });
  assert.equal(result.ok, false); assert.match(result.reason, /税前或税后口径有冲突/);
  assert.equal(salaryQuestionsCompatible(field("期望年薪"), "期望月薪").ok, false);
  const m = memory("期望薪资", "30", { constraints: { salaryUnit: "税前 万元/年" } });
  assert.equal(plan({ ...item, type: "number" }, "", [m]).answer, "30");
});

test("generic pay questions and salary account fields keep their unrelated confirmed memories", () => {
  for (const [label, answer] of [["Do you pay tuition fees?", "Yes"], ["How do you pay for travel?", "By company card"], ["Is salary negotiable?", "Yes"], ["是否接受薪酬方案", "是"], ["工资卡号", "123456"], ["薪资发放账号", "123456"], ["Salary bank account number", "123456"]]) {
    assert.equal(isSalaryField(field(label)), false, label);
    assert.equal(plan(field(label), "", [memory(label, answer)]).answer, answer, label);
  }
  assert.equal(isSalaryField(field("Hourly pay")), true);
  assert.equal(isSalaryField(field("Expected pay")), true);
});

test("a generic yuan marker is preserved without treating it as USD HKD or CNY", () => {
  for (const item of [field("期望年薪（元）"), field("期望年薪", { salaryUnit: "元/年" })]) {
    denied(item, "USD30000 per year", /币种/);
    denied(item, "HKD30000 per year", /币种/);
  }
  const numeric = field("期望年薪", { type: "number", salaryUnit: "万元/年" });
  assert.equal(salaryAnswerFor(numeric, "年薪30万元").answer, "30");
  denied(numeric, "CNY30万/年", /币种/);
  for (const label of ["Expected salary (HK$ per month)", "Expected salary (US$ per year)"]) assert.equal(isDirectSalaryQuestion(label), true, label);
});

test("legacy AI option proposals cannot bypass salary units or choose an unrelated interval", () => {
  const item = field("期望年薪", { kind: "select", type: "select-one", salaryUnit: "万元/年", options: [{ id: "30", text: "30万元/年" }, { id: "40", text: "40万元/年" }] });
  const source = facts("30万元/年");
  const prepared = preparePlan({ fields: [item], url }, source, [], "zh")[0];
  const proposal = (optionId) => ({ fieldId: prepared.fieldId, entityId: prepared.entityId, kind: "option", optionId, factIds: ["common_answer.expectedSalary.zh"] });
  assert.equal(acceptAiItems({ items: [proposal("30")] }, [prepared], source).accepted[0]?.answer, "30万元/年");
  assert.equal(acceptAiItems({ items: [proposal("40")] }, [prepared], source).accepted.length, 0);
  assert.equal(acceptAiItems({ items: [proposal("30")] }, [prepared], facts("20000元/月")).accepted.length, 0);
  const ranges = { ...prepared, options: [{ id: "a", text: "10-20万元/年" }, { id: "b", text: "20-30万元/年" }] };
  assert.equal(acceptAiItems({ items: [proposal("a")] }, [ranges], facts("20万元/年")).accepted.length, 0);
  const prose = { ...prepared, kind: "textarea", type: "textarea", narrative: true, options: [] };
  assert.equal(acceptAiItems({ items: [{ ...proposal(null), kind: "draft", text: "虚构的100万美元" }] }, [prose], source).accepted.length, 0);
});

test("a text answer cannot lose salary terms supplied only by its source question", () => {
  const cases = [
    [field(), memory("期望薪资（万元/年）", "30"), /薪资周期/],
    [field("期望薪资（万元）"), memory("期望薪资（万元/年）", "30万元"), /薪资周期/],
    [field("期望月薪（元）"), memory("期望月薪（税前，元）", "月薪20000元"), /税前或税后/],
    [field("期望年薪"), memory("期望年薪（万）", "30/年"), /金额单位/],
    [field("期望薪资（千）"), memory("期望薪资（HKD，千）", "30千"), /币种/],
    [field("期望月薪"), memory("期望月薪（元）", "20000"), /金额单位/]
  ];
  for (const [item, saved, reason] of cases) {
    const snapshot = JSON.stringify(saved);
    const direct = salaryAnswerFor(item, saved.answer, { question: saved.question });
    assert.equal(direct.ok, false, saved.question); assert.match(direct.reason, reason);
    const local = finalizePreview([plan(item, "", [saved])])[0];
    assert.equal(local.answer, ""); assert.equal(local.selected, false);
    const otherJob = plan(item, "", [{ ...saved, scope: scopeFor("https://other.example/job=two") }]);
    assert.equal(otherJob.answer, ""); assert.equal(otherJob.memorySuggestion, undefined);
    assert.equal(JSON.stringify(saved), snapshot, "checking the answer does not rewrite the stored memory");
  }
});

test("complete salary answers and explicitly matching page units remain usable", () => {
  for (const [item, saved] of [
    [field(), memory("期望薪资（万元/年）", "30万元/年")],
    [field(), memory("期望薪资（税前，万元/年）", "税前年薪30万元")],
    [field("期望月薪"), memory("期望月薪（元）", "月薪20000元")],
    [field("期望薪资", { salaryUnit: "万元/年" }), memory("期望薪资（万元/年）", "30")]
  ]) {
    assert.equal(plan(item, "", [saved]).answer, saved.answer);
    const other = plan(item, "", [{ ...saved, scope: scopeFor("https://other.example/job=two") }]);
    assert.equal(other.answer, ""); assert.equal(other.selected, false);
    assert.equal(other.memorySuggestion?.answer, saved.answer, "an offered answer retains the complete original terms");
  }
});

test("a numeric answer cannot strip tax qualifications absent from the page", () => {
  const item = field("期望年薪", { type: "number", salaryUnit: "万元/年" });
  for (const value of ["税前年薪30万元", "到手年薪30万元"]) denied(item, value, /网页未注明税前或税后/);
  const saved = memory("期望年薪（税前，万元）", "30");
  const result = salaryAnswerFor(item, saved.answer, { question: saved.question });
  assert.equal(result.ok, false); assert.match(result.reason, /网页未注明税前或税后/);
  assert.equal(plan(item, "", [saved]).answer, "");
  assert.equal(plan(item, "", [{ ...saved, scope: scopeFor("https://other.example/job=two") }]).memorySuggestion, undefined);
  const explicit = field("期望年薪（税前）", { type: "number", salaryUnit: "万元/年" });
  assert.equal(salaryAnswerFor(explicit, "税前年薪30万元").answer, "30");
  assert.equal(salaryAnswerFor(explicit, saved.answer, { question: saved.question }).answer, "30");
});

test("a salary choice accepts only one available whole-text negotiable option", () => {
  const item = field("期望薪资", { kind: "select", type: "select-one", options: [{ text: "面议" }, { text: "10-20万/年" }] });
  assert.equal(salaryAnswerFor(item, "面议").answer, "面议");
  assert.equal(plan(item, "面议").answer, "面议"); assert.equal(plan(item, "面议").status, "review");
  for (const options of [[{ text: "面议" }, { text: "面议" }], [{ text: "面议", disabled: true }],
    [{ text: "Negotiable" }], [{ text: "面议（另加奖金）" }], [{ text: "待遇另议", value: "面议" }]]) {
    denied({ ...item, options }, "面议", /唯一可选的同字/);
  }
  assert.equal(salaryAnswerFor({ ...item, options: [{ text: "面议", disabled: true }, { text: "面议" }] }, "面议").answer, "面议");
  denied({ ...item, type: "number" }, "面议", /数字输入框/);
  denied({ ...item, constraints: { multiple: true } }, "面议", /网页选项/);
});

test("starting salary is a salary title but does not establish a minimum", () => {
  for (const label of ["期望起薪", "起薪要求（月薪）", "期望起始工资", "Expected starting salary", "Starting pay"]) {
    assert.equal(isSalaryField(field(label)), true, label);
    assert.equal(isDirectSalaryQuestion(label), true, label);
  }
  const starting = field("期望起薪（月薪）");
  assert.equal(plan(starting, "月薪20000元").answer, "月薪20000元", "an explicit same-period expected salary can be reused");
  denied(field("最低期望年薪（万元）"), "起薪年薪30万元", /最低或最高/);
  assert.equal(salaryAnswerFor(field("期望年薪（万元）"), "起薪年薪30万元").ok, true);
  for (const label of ["父亲起薪", "当前起薪", "Previous starting salary", "是否接受起薪"]) {
    assert.equal(isDirectSalaryQuestion(label), false, label);
    assert.equal(plan(field(label), "月薪20000元").answer, "", label);
  }
});
