import test from "node:test";
import assert from "node:assert/strict";
import { preparePlan } from "../src/assistant/planner.js";
import { acceptPairs, buildPairingPayload } from "../src/assistant/aiPairing.js";

const url = "https://bank.example/apply?job=salary-test";
function proposal({ label = "期望薪资", value, source = "fact", type = "text", kind = "text", constraints = {},
  question = label, sourceUnit = "", language = "zh", options = [] }) {
  const field = { fieldId: "salary", groupId: "page", label, labelSource: "label", kind, type,
    supported: true, value: "", constraints, options, section: "基本信息", group: "" };
  const plan = preparePlan({ fields: [field], url }, [], [], language);
  const fact = { id: `common_answer.expectedSalary.${language}`, label: "期望薪资", value, entityId: "self", language };
  const memory = { id: "salary-memory", question, answer: value, language, entityId: "self", scope: "global",
    confirmed: true, updatedAt: 1, constraints: { salaryUnit: sourceUnit } };
  const pair = { fieldId: "salary", source, factId: source === "fact" ? fact.id : null,
    memoryId: source === "memory" ? memory.id : null, transform: "none" };
  return acceptPairs({ pairs: [pair] }, plan, [fact], [memory], { url, language, batchIds: new Set(["salary"]) });
}
function rejectsAnswer(input, why = "the salary proposal must not supply a filled answer") {
  const result = proposal(input);
  assert.ok(result.accepted.every((item) => !item.answer), `${why}: ${JSON.stringify(input)}`);
  assert.ok(result.errors.length > 0, "a rejected salary has an explanation");
  assert.ok(result.errors.every((error) => typeof error.reason === "string" && error.reason.trim()));
}

test("AI salary facts and memories honor units outside the label", () => {
  for (const source of ["fact", "memory"]) {
    rejectsAnswer({ source, value: "税前月薪20000元", constraints: { salaryUnit: "万元/年" } });
    rejectsAnswer({ source, value: "税前月薪20000元", constraints: { salaryUnit: "HKD per month" } });
  }
  rejectsAnswer({ source: "memory", value: "30", constraints: { salaryUnit: "万元/年" }, sourceUnit: "元/月" });
});

test("AI salary memory retains its source question and saved unit qualifications", () => {
  rejectsAnswer({ source: "memory", label: "期望年薪（万元）", question: "期望月薪（万元）", value: "2.5" });
  rejectsAnswer({ source: "memory", label: "期望薪资", constraints: { salaryUnit: "万元/年" },
    question: "期望薪资", sourceUnit: "万元/月", value: "2.5" });
  rejectsAnswer({ source: "memory", label: "最低期望薪资（万元/年）", question: "最高期望薪资（万元/年）", value: "20" });
});

test("AI salary pairing does not guess missing periods or convert amount scales", () => {
  for (const source of ["fact", "memory"]) {
    for (const value of ["25k", "30w", "2.5W/月", "300000元/年"]) {
      rejectsAnswer({ source, question: "期望薪资", value, constraints: { salaryUnit: "万元/年" } });
    }
    const unresolved = proposal({ source, question: "期望薪资", value: "30万元", constraints: { salaryUnit: "万元/年" } });
    assert.match(unresolved.errors.map((error) => error.reason).join(" "), /周期|年薪|月薪/,
      "the AI rejection explains that the salary period is missing");
  }
});

test("AI salary pairing checks every requested period and currency", () => {
  const cases = [
    { label: "期望日薪（元/天）", value: "税前月薪6000元" },
    { label: "时薪", constraints: { salaryUnit: "元/小时" }, value: "税前月薪6000元" },
    { label: "期望薪资（元/周）", value: "税前月薪6000元" },
    { label: "Expected salary (HKD per month)", value: "$30000 per month", language: "en" },
    { label: "Expected salary (USD per year)", value: "HKD300000 per year", language: "en" }
  ];
  for (const input of cases) for (const source of ["fact", "memory"]) {
    rejectsAnswer({ ...input, source, question: "期望薪资" });
  }
});

test("AI salary pairing cannot drop tax, package, bonus or salary-count qualifiers", () => {
  const cases = [
    { label: "期望薪资（税前，元/月）", value: "到手20000元/月" },
    { label: "期望薪资（税后，元/月）", value: "gross 20000元/月" },
    { label: "期望薪资（总包，万元/年）", value: "底薪30万元/年" },
    { label: "期望薪资（不含奖金，万元/年）", value: "含奖金30万元/年" },
    { label: "期望薪资（底薪，13薪，元/月）", value: "底薪20000元/月，12薪" }
  ];
  for (const input of cases) for (const source of ["fact", "memory"]) {
    rejectsAnswer({ ...input, source, question: "期望薪资" });
  }
});

test("AI cannot use one salary range as both minimum and maximum or as a scalar number", () => {
  for (const source of ["fact", "memory"]) {
    for (const label of ["最低期望薪资（万元/年）", "最高期望薪资（万元/年）"]) {
      rejectsAnswer({ source, label, question: "期望薪资（万元/年）", value: "15-20万元/年" });
    }
    rejectsAnswer({ source, type: "number", constraints: { salaryUnit: "万元/年" }, value: "15-20万元/年" });
  }
});

test("AI uses the shared salary output for an exactly compatible numeric input", () => {
  for (const source of ["fact", "memory"]) {
    const input = { source, label: "期望薪资（税前）", type: "number", constraints: { salaryUnit: "万元/年" },
      question: "期望薪资（税前，万元/年）", value: "税前年薪30万元" };
    const result = proposal(input);
    assert.equal(result.accepted.find((item) => item.answer)?.answer, "30", `${source} must strip only proved matching units`);
    assert.equal(result.accepted.find((item) => item.answer)?.status, "review");
    rejectsAnswer({ ...input, constraints: { salaryUnit: "万元/年", max: "20" } }, "ordinary numeric limits still apply");
    rejectsAnswer({ ...input, value: "HKD30000 per month" });
  }
});

test("exact negotiable salary answers stay reviewable text and never become a number", () => {
  for (const source of ["fact", "memory"]) for (const value of ["面议", "Negotiable"]) {
    const input = { source, label: "期望薪资（税前年薪，万元）", value };
    const result = proposal(input);
    assert.equal(result.accepted.find((item) => item.answer)?.answer, value);
    assert.equal(result.accepted.find((item) => item.answer)?.status, "review");
    rejectsAnswer({ ...input, type: "number" });
  }
});

test("salary interval choices cannot be selected by a numeric substring", () => {
  for (const source of ["fact", "memory"]) {
    rejectsAnswer({ source, value: "20万元/年", kind: "select", constraints: { salaryUnit: "万元/年" },
      options: [{ text: "10-20万元/年" }, { text: "20-30万元/年" }] });
  }
});

test("the AI request exposes only the page salary-unit metadata alongside other allowed constraints", () => {
  const field = { fieldId: "f", groupId: "page", label: "期望薪资", kind: "text", type: "text", supported: true,
    value: "SENTINEL_PAGE_VALUE", answer: "SENTINEL_ANSWER", entityId: "self", ruleConfidence: "none",
    constraints: { salaryUnit: "万元/年", required: true, value: "SENTINEL_CONSTRAINT_VALUE" }, options: [] };
  const payload = buildPairingPayload("configured-model", [{ ...field, value: "" }], { facts: [], memories: [] }, "zh");
  const encoded = JSON.stringify(payload);
  assert.deepEqual(JSON.parse(payload.input[1].content).fields[0].constraints, { required: true, salaryUnit: "万元/年" });
  assert.equal(encoded.includes("SENTINEL_PAGE_VALUE"), false);
  assert.equal(encoded.includes("SENTINEL_ANSWER"), false);
  assert.equal(encoded.includes("SENTINEL_CONSTRAINT_VALUE"), false);
});

test("a canonical expected-salary fact cannot answer another person's, historical or conditional question", () => {
  for (const label of ["父亲薪资", "当前薪资", "上一份薪资", "过往年薪", "是否接受待遇", "是否接受月薪一万元",
    "Current salary", "Previous salary", "Would you accept this salary?", "Expected salary (after probation)"]) {
    rejectsAnswer({ source: "fact", label, value: "面议" }, "a valid salary value cannot repair a different question meaning");
  }
  const own = proposal({ source: "fact", label: "Expected salary (HKD per month)", language: "en", value: "HKD30000 per month" });
  assert.equal(own.accepted.find((item) => item.answer)?.answer, "HKD30000 per month");
});

test("AI cannot discard source-only salary units when returning a text memory", () => {
  rejectsAnswer({ source: "memory", label: "期望薪资", question: "期望薪资（万元/年）", value: "30" });
  rejectsAnswer({ source: "memory", label: "期望月薪", question: "期望月薪（元）", value: "20000" });
  const complete = proposal({ source: "memory", label: "期望薪资", question: "期望薪资（万元/年）", value: "30万元/年" });
  assert.equal(complete.accepted.find((item) => item.answer)?.answer, "30万元/年");
  const pageHasUnits = proposal({ source: "memory", label: "期望薪资", question: "期望薪资（万元/年）", value: "30", constraints: { salaryUnit: "万元/年" } });
  assert.equal(pageHasUnits.accepted.find((item) => item.answer)?.answer, "30");
});

test("AI cannot strip tax qualifications into a numeric answer when the page leaves tax unspecified", () => {
  for (const source of ["fact", "memory"]) {
    rejectsAnswer({ source, label: "期望年薪", type: "number", constraints: { salaryUnit: "万元/年" },
      question: "期望年薪（税前，万元）", value: "税前年薪30万元" });
  }
  rejectsAnswer({ source: "memory", label: "期望年薪", type: "number", constraints: { salaryUnit: "万元/年" },
    question: "期望年薪（税前，万元）", value: "30" });
});

test("AI may use an exact negotiable choice but cannot guess a synonym or ambiguous choice", () => {
  for (const source of ["fact", "memory"]) {
    const exact = { source, value: "面议", kind: "select", options: [{ text: "面议" }, { text: "10-20万/年" }] };
    const result = proposal(exact);
    assert.equal(result.accepted.find((item) => item.answer)?.answer, "面议");
    assert.equal(result.accepted.find((item) => item.answer)?.status, "review");
    rejectsAnswer({ ...exact, options: [{ text: "Negotiable" }] });
    rejectsAnswer({ ...exact, options: [{ text: "面议" }, { text: "面议" }] });
  }
});

test("AI can reuse same-period expected starting salary without treating it as a minimum", () => {
  const input = { source: "fact", label: "期望起薪（月薪）", value: "月薪20000元" };
  assert.equal(proposal(input).accepted.find((item) => item.answer)?.answer, "月薪20000元");
  rejectsAnswer({ ...input, label: "最低期望起薪（月薪）" });
  rejectsAnswer({ ...input, label: "Previous starting salary" });
});
