import test from "node:test";
import assert from "node:assert/strict";
import { cleanQuestion, pageFacts, factsFromProfile, preparePlan, parsePeriod, MEMORY_SCOPE_VERSION } from "../src/assistant/planner.js";
import { buildCatalog } from "../src/assistant/aiPairing.js";
import { buildDraftBatch } from "../src/assistant/ai.js";
import { optionMatch } from "../src/assistant/optionMatch.js";

// Fictional data only.
const profile = { fullNameZh: "林一", fullName: "Yi Lin", englishName: "Evan", email: "a@example.com", phone: "13800000000",
  masterUniversityZh: "示例港岛大学", masterUniversity: "Example Island University", masterDegreeZh: "硕士", masterMajorZh: "会计学", masterStartDate: "2026-08", masterGraduationDate: "2027-07",
  bachelorUniversityZh: "示例伦敦学院", bachelorUniversity: "Example London College", bachelorDegreeZh: "本科", bachelorMajorZh: "会计与金融", bachelorStartDate: "2023-09", bachelorGraduationDate: "2026-07",
  internships: [{ companyZh: "示例运动科技", company: "Example Sports Tech", roleZh: "财务实习生", period: "2025.06-2025.08", descriptionZh: "负责税务申报。" }, { companyZh: "示例咨询", roleZh: "ESG 实习生", period: "2024.07-2024.09" }],
  commonAnswers: { expectedSalary: { zh: "面议" }, currentLocation: { zh: "深圳" }, selfIntroduction: { zh: "这是自我介绍" } } };
const zh = pageFacts(profile, "zh");
const url = "https://bank.example/campus/apply?jobId=2027";
const field = (label, extra = {}) => ({ fieldId: `${extra.groupId || "page"}:${label}:${extra.n || 0}`, groupId: "page", label, kind: "text", type: "text", supported: true, value: "", options: [], constraints: {}, section: "基本信息", group: "", ...extra });
const plan = (fields, facts = zh, memories = [], language = "zh", bindings = {}) => preparePlan({ fields, url, title: "示例银行" }, facts, memories, language, bindings);
const block = (groupId, section, labels, extra = {}) => labels.map((label, n) => field(label, { groupId, section, n, ...extra }));
const answers = (items) => items.map((item) => item.answer);

test("question numbers and notes that do not change the fact are ignored", () => {
  assert.equal(cleanQuestion("2. 自我评价"), "自我评价");
  assert.equal(cleanQuestion("期望薪资（税前年薪）"), "期望薪资(税前年薪)", "salary qualifications change the requested fact");
  assert.equal(cleanQuestion("3、请描述（500字以内）"), "请描述");
  assert.equal(cleanQuestion("电话（家庭）"), "电话(家庭)", "a family note changes whose phone is asked");
  assert.deepEqual(answers(plan([field("常用邮箱"), field("现居住城市"), field("期望薪资"), field("2. 自我评价", { kind: "textarea" }), field("电话（家庭）")])), ["a@example.com", "深圳", "面议", "这是自我介绍", ""]);
});

test("unresolved education blocks follow page order from the highest degree and can be re-pointed", () => {
  const fields = [...block("edu1", "教育经历", ["学历", "毕业院校", "所学专业"]), ...block("edu2", "教育经历", ["学历", "毕业院校", "所学专业"])];
  const items = plan(fields);
  assert.deepEqual(answers(items), ["硕士", "示例港岛大学", "会计学", "本科", "示例伦敦学院", "会计与金融"]);
  assert.ok(items.every((item) => item.bindingAuto && /按页面顺序/.test(item.reason)));
  const swapped = plan(fields, zh, [], "zh", { [items[0].bindingKey]: "education.bachelor" });
  assert.deepEqual(answers(swapped).slice(1, 2).concat(answers(swapped).slice(4, 5)), ["示例伦敦学院", "示例港岛大学"], "the other block takes the remaining degree");
  const empty = plan(fields, zh, [], "zh", { [items[0].bindingKey]: "education.unknown" });
  assert.deepEqual(answers(empty).slice(0, 3), ["", "", ""]); assert.equal(empty[4].answer, "示例伦敦学院", "an explicit unknown leaves the first slot empty instead of shifting the second");
  const chronological = plan(block("a", "教育经历（请从本科开始填写）", ["学校名称"]).concat(block("b", "教育经历（请从本科开始填写）", ["学校名称"])));
  assert.deepEqual(answers(chronological), ["示例伦敦学院", "示例港岛大学"], "a degree word in a shared heading is not one block's level");
  assert.deepEqual(answers(plan(block("only", "本科教育", ["学校名称"]))), ["示例伦敦学院"], "a heading over a single block still names its level");
});

test("page order never maps headless, other-level, surplus or ambiguous blocks", () => {
  assert.deepEqual(answers(plan([...block("a", "附加信息", ["学校名称"]), ...block("b", "附加信息", ["学校名称"])])), ["", ""], "no education heading");
  assert.deepEqual(answers(plan([...block("hs", "高中教育经历", ["学校名称"]), ...block("u", "教育经历", ["学校名称"])])), ["", "示例港岛大学"]);
  const three = plan([1, 2, 3].flatMap((n) => block(`x${n}`, "实习经历", ["实习单位"])));
  assert.deepEqual(answers(three), ["示例运动科技", "示例咨询", ""]);
  assert.deepEqual(answers(plan(block("merged", "实习经历", ["公司", "公司"]))), ["", ""], "two company questions in one block are two internships");
});

test("a value the website already shows pins its block before page order", () => {
  const fields = [...block("e1", "教育经历", ["学校名称", "专业"]), ...block("e2", "教育经历", ["学校名称", "专业"])];
  fields[0].value = "示例伦敦学院";
  assert.deepEqual(answers(plan(fields)), ["", "会计与金融", "示例港岛大学", "会计学"]);
});

test("internship synonyms, split periods and date ranges fill from the existing profile", () => {
  const items = plan(block("job1", "实习经历", ["实习单位", "职务", "开始时间", "结束时间", "工作描述"], {}).map((item, n) => n === 4 ? { ...item, kind: "textarea" } : item));
  assert.deepEqual(answers(items), ["示例运动科技", "财务实习生", "2025-06", "2025-08", "负责税务申报。"]);
  const [, range] = plan([field("实习单位", { groupId: "job1", section: "实习经历" }), field("实习时间", { groupId: "job1", section: "实习经历", kind: "date", type: "text", dateRange: true, dateFormat: "YYYY-MM" })]);
  assert.equal(range.answer, JSON.stringify(["2025-06", "2025-08"]));
  assert.deepEqual(parsePeriod("2024.09-至今"), { start: "2024-09", end: "" });
  assert.equal(parsePeriod("暑假"), null);
});

test("Working Experience dates use their own employer block with distinct or numbered shared groups", () => {
  const en = pageFacts({ internships: [
    { company: "Example Sports Tech", period: "2025-06-02 – 2025-08-29" },
    { company: "Example Consulting", period: "2024-07-08 – 2024-09-20" }
  ] }, "en");
  for (const groups of [
    [["job1", "Working Experience"], ["job2", "Working Experience"]],
    [["page", "Working Experience 1"], ["page", "Working Experience 2"]],
    [["job1", "Work Experience"], ["job2", "Work Experience"]]
  ]) {
    const fields = groups.flatMap(([groupId, section], index) => [
      field("Company Name", { groupId, section, n: index }),
      ...["From", "To"].map((label) => field(`${label} (DD/MM/YYYY)`, {
        groupId, section, n: index, kind: "date", dateFormat: "DD/MM/YYYY"
      }))
    ]);
    const items = plan(fields, en, [], "en");
    assert.deepEqual(answers(items), [
      "Example Sports Tech", "02/06/2025", "29/08/2025", "Example Consulting", "08/07/2024", "20/09/2024"
    ], JSON.stringify(groups));
    assert.notEqual(items[0].bindingKey, items[3].bindingKey);
    assert.ok(items.every((item) => item.selected && !item.experienceGroupingConflict));
  }
});

test("merged Working Experience employers cannot share answers or an explicit binding even without date anchors", () => {
  const en = pageFacts(profile, "en");
  const fields = [
    ...block("same", "Working Experience", ["Company Name", "Job Title", "Reason(s) for leaving", "Employer", "Job Description"]),
    field("Email Address", { groupId: "same", section: "Personal Details" })
  ];
  fields[0].value = "Example Sports Tech";
  const memories = [{
    id: "leaving", question: "Reason(s) for leaving", answer: "Personal reasons", language: "en", entityId: "self", scope: "global", confirmed: true
  }];
  assert.equal(plan([field(memories[0].question)], en, memories, "en")[0].answer, "Personal reasons");
  for (const bindings of [{}, { "same#experience": "experience.internship.0" }, { same: "experience.internship.0" }]) {
    const items = plan(fields, en, memories, "en", bindings);
    const [first] = items;
    const conflicted = items.slice(0, -1);
    assert.equal(first.value, "Example Sports Tech");
    assert.equal(first.status, "filled");
    assert.deepEqual(answers(conflicted), ["", "", "", "", ""]);
    assert.ok(conflicted.every((item) => item.experienceGroupingConflict === true && !item.supported && !item.selected));
    assert.ok(conflicted.every((item) => !item.bindingExplicit && !item.bindingAuto));
    assert.equal(items.at(-1).answer, "a@example.com");
  }
});

test("Working Experience rejects repeated full dates but accepts parts of a single date", () => {
  const en = pageFacts({ internships: [{ company: "Example Sports Tech", period: "2025-06-02 – 2025-08-29" }] }, "en");
  const context = { groupId: "same", section: "Working Experience", labelSource: "label" };
  const company = field("Company Name", context);
  const bindings = { "same#experience": "experience.internship.0" };
  for (const label of ["From", "To"]) {
    const dates = [1, 2].map((n) => field(`${label} (DD/MM/YYYY)`, { ...context, n, kind: "date", dateFormat: "DD/MM/YYYY" }));
    const items = plan([company, ...dates], en, [], "en", bindings);
    assert.deepEqual(answers(items), ["", "", ""], label);
    assert.ok(items.every((item) => item.experienceGroupingConflict === true && !item.supported && !item.selected), label);
  }

  const parts = ["year", "month", "day"].map((datePart, n) => field("From", { ...context, n, datePart }));
  const items = plan([company, ...parts], en, [], "en", bindings);
  assert.deepEqual(answers(items), ["Example Sports Tech", "2025", "6", "2"]);
  assert.ok(items.every((item) => item.supported && item.selected && !item.experienceGroupingConflict));
});

test("Working Experience in a question or descriptive heading does not bind an applicant's answer to an internship", () => {
  const en = pageFacts(profile, "en");
  const fields = [
    field("Years of Working Experience", { group: "Years of Working Experience", section: "Application Questions" }),
    field("Working Experience", { group: "Working Experience", section: "Application Questions" }),
    field("Email Address", { section: "Years of Working Experience" })
  ];
  const items = plan(fields, en, [], "en", { page: "experience.internship.0" });
  assert.ok(items.every((item) => item.entityId === "self" && !item.experienceGroupingConflict));
  assert.equal(items[2].answer, "a@example.com");
});

test("choosing an experience on a page-level group never rebinds the applicant's own fields", () => {
  const fields = [field("Email Address"), field("Company", { section: "Work Experience 1" }), field("Job Title", { section: "Work Experience 1" })];
  const bound = plan(fields, pageFacts(profile, "en"), [], "en", { page: "experience.internship.1" });
  assert.equal(bound[0].answer, "a@example.com"); assert.equal(bound[0].entityId, "self");
  assert.equal(bound[1].entityId, "experience.internship.1");
});

test("a fieldset legend that is the question itself is not block context", () => {
  const [visa] = plan([field("Will you require sponsorship for an employment visa?", { group: "Will you require sponsorship for an employment visa?", section: "Application Questions" })], pageFacts(profile, "en"), [], "en");
  assert.equal(visa.entityId, "self");
});

test("explicit English name questions on a Chinese form never receive the Chinese name", () => {
  const items = plan([field("姓名"), field("英文姓名"), field("姓名（拼音）"), field("英文名"), field("姓"), field("名")]);
  assert.deepEqual(answers(items), ["林一", "Yi Lin", "Yi Lin", "Evan", "林", "一"]);
  assert.deepEqual(items.map((item) => item.status), ["ready", "review", "review", "review", "review", "review"]);
  const [chinese] = plan([field("Chinese name")], pageFacts(profile, "en"), [], "en");
  assert.equal(chinese.answer, "林一"); assert.equal(chinese.status, "review");
});

test("other-language and derived facts stay out of AI catalogs and draft payloads", () => {
  assert.deepEqual(buildCatalog(zh, [], url, "zh").facts, buildCatalog(factsFromProfile(profile, "zh"), [], url, "zh").facts);
  assert.ok(!zh.some((fact) => fact.derived), "derived facts exist only inside local matching");
  const [intro] = plan([field("自我介绍", { kind: "textarea" })]);
  assert.deepEqual(buildDraftBatch(intro, zh, { title: "t" }, "zh"), buildDraftBatch(intro, factsFromProfile(profile, "zh"), { title: "t" }, "zh"));
});

test("memories match reworded or numbered questions, and other job links are only offered", () => {
  const memory = (extra) => ({ id: "m", question: "政治面貌", answer: "共青团员", language: "zh", entityId: "self", scope: "global", scopeVersion: MEMORY_SCOPE_VERSION, confirmed: true, updatedAt: "2026-10-01T00:00:00Z", ...extra });
  assert.equal(plan([field("3、政治面貌")], zh, [memory()])[0].answer, "共青团员");
  assert.equal(plan([field("期望城市")], zh, [memory({ question: "期望工作城市", answer: "深圳" })])[0].answer, "深圳");
  const [offered] = plan([field("政治面貌")], zh, [memory({ scope: "https://other.example/apply?jobId=1" })]);
  assert.equal(offered.answer, ""); assert.equal(offered.selected, false);
  assert.deepEqual(offered.memorySuggestion, { memoryId: "m", memoryVersion: "2026-10-01T00:00:00Z", answer: "共青团员" });
  const elsewhere = { scope: "https://other.example/apply?jobId=1" };
  assert.equal(plan([field("为什么选择我行", { kind: "textarea" })], zh, [memory({ ...elsewhere, question: "为什么选择我行", answer: "因为另一家银行……" })])[0].memorySuggestion, undefined, "long answers usually name another company");
  assert.equal(plan([field("政治面貌")], zh, [memory(elsewhere), memory({ ...elsewhere, id: "n", answer: "群众" })])[0].memorySuggestion, undefined, "conflicting answers are not offered");
});

test("degree options accept the common English wording", () => {
  const options = [{ id: "b", text: "Bachelor's Degree" }, { id: "m", text: "Master's Degree" }];
  assert.equal(optionMatch(options, "Master")?.id, "m"); assert.equal(optionMatch(options, "Bachelor")?.id, "b");
  assert.equal(optionMatch([{ id: "x", text: "硕士研究生" }, { id: "y", text: "博士研究生" }], "Master")?.id, "x");
});

test("mixed notes never discard a different subject or an unknown qualification", () => {
  const labels = ["邮箱（推荐人，必填）", "电话（公司，必填）", "姓名（推荐人，选填）", "现居住城市（毕业后可接受的城市，选填）"];
  const items = plan(labels.map((label) => field(label)));
  assert.deepEqual(answers(items), ["", "", "", ""]);
  assert.ok(items.every((item) => !item.selected));
  for (const label of labels) assert.ok(cleanQuestion(label).includes("("));
  assert.equal(cleanQuestion("邮箱（必填，500字以内）"), "邮箱");
  assert.equal(plan([field("邮箱（必填，500字以内）")])[0].answer, "a@example.com");
  assert.equal(plan([field("姓名（英文，必填）")])[0].answer, "Yi Lin");
});

test("education blocks split by headings count as separate effective blocks", () => {
  const fields = [...block("page", "教育经历 1", ["学校名称", "专业"]), ...block("page", "教育经历 2", ["学校名称", "专业"])];
  const items = plan(fields);
  assert.deepEqual(answers(items), ["示例港岛大学", "会计学", "示例伦敦学院", "会计与金融"]);
  assert.notEqual(items[0].bindingKey, items[2].bindingKey);
  assert.ok(items.every((item) => item.bindingAuto));
});

test("an unrecognized existing identity blocks page-order and single-education fallbacks", () => {
  for (const [kind, anchor, secondary, unknown] of [["教育经历", "学校名称", "专业", "第三所大学"], ["实习经历", "公司", "职务", "第三家公司"]]) {
    const fields = block("one", kind, [anchor, secondary]);
    fields[0].value = unknown;
    const items = plan(fields);
    assert.equal(items[0].value, unknown);
    assert.equal(items[1].answer, "");
    assert.ok(items[1].entityId.endsWith(".unknown"));
    assert.equal(items[1].selected, false);
    const two = plan([...fields, ...block("two", kind, [anchor, secondary])]);
    assert.equal(two[1].answer, "");
    assert.ok(two[1].entityId.endsWith(".unknown"));
  }
  const known = block("one", "教育经历", ["学校名称", "专业"]);
  known[0].value = "示例伦敦学院";
  assert.equal(plan(known)[1].answer, "会计与金融", "a known bachelor's school pins a single otherwise-unnamed block");
});

test("conflicting, duplicate or degree-incompatible existing identities stay unresolved", () => {
  const education = block("one", "教育经历", ["学校名称", "专业", "毕业时间"]);
  education[0].value = "示例港岛大学"; education[1].value = "会计与金融";
  const internship = block("one", "实习经历", ["公司", "职务", "开始时间"]);
  internship[0].value = "示例运动科技"; internship[1].value = "ESG 实习生";
  for (const fields of [education, internship]) {
    const items = plan(fields);
    assert.equal(items[2].answer, "");
    assert.ok(items[2].entityId.endsWith(".unknown"));
  }
  const incompatible = block("one", "硕士教育", ["学校名称", "专业"]);
  incompatible[0].value = "示例伦敦学院";
  assert.equal(plan(incompatible)[1].answer, "");
  const duplicate = ["a", "b"].flatMap((id) => block(id, "教育经历", ["学校名称", "专业"]));
  duplicate[0].value = duplicate[2].value = "示例港岛大学";
  assert.deepEqual(answers(plan(duplicate)), ["", "", "", ""]);
});

test("memory equivalence preserves requested name language and salary qualifications", () => {
  const memory = (question, answer = "20000", extra = {}) => ({ id: "m", question, answer, language: "zh", entityId: "self", scope: "global", confirmed: true, ...extra });
  const pairs = [
    ["英文姓名", "中文姓名"], ["姓名（英文）", "姓名"],
    ["期望月薪", "期望年薪"], ["期望薪资", "期望年薪"],
    ["期望薪资（税前年薪，人民币元）", "期望薪资（税后年薪，人民币元）"],
    ["期望年薪（港币）", "期望年薪（人民币）"], ["期望年薪（万元）", "期望年薪（元）"]
  ];
  for (const [remembered, asked] of pairs) {
    for (const scope of ["global", "https://other.example/job"]) {
      const [item] = plan([field(asked)], [], [memory(remembered, "20000", { scope })]);
      assert.equal(item.answer, "", `${remembered} must not answer ${asked}`);
      assert.equal(item.memorySuggestion, undefined);
    }
  }
  assert.equal(plan([field("期望薪酬")], [], [memory("期望薪资", "面议")])[0].answer, "面议");
  assert.equal(plan([field("期望年薪（税前，人民币元）")], [], [memory("期望年薪（税前，人民币元）")])[0].answer, "20000");
  assert.equal(plan([field("姓名（中文，必填）")], [], [memory("中文姓名", "林一")])[0].answer, "林一");
});

test("a generic profile salary cannot invent an annual period or amount unit", () => {
  const source = pageFacts({ commonAnswers: { expectedSalary: { zh: "20000" } } }, "zh");
  assert.equal(plan([field("期望薪资")], source)[0].answer, "20000");
  for (const label of ["期望年薪", "期望月薪", "期望薪资（税前年薪，万元）"]) assert.equal(plan([field(label)], source)[0].answer, "");
  const qualified = pageFacts({ commonAnswers: { expectedSalary: { zh: "240000元/年" } } }, "zh");
  assert.equal(plan([field("期望年薪")], qualified)[0].answer, "240000元/年");
});

test("curly degree apostrophes normalize without resolving ambiguous options", () => {
  assert.equal(optionMatch([{ id: "m", text: "Master’s Degree" }], "Master")?.id, "m");
  assert.equal(optionMatch([{ id: "b", text: "Bachelorʼs Degree" }], "Bachelor")?.id, "b");
  assert.equal(optionMatch([{ text: "Master’s Degree" }, { text: "Master's Degree" }], "Master"), null);
});

test("two school anchors in one unsplit block never share the single-master fallback", () => {
  const merged = block("same", "教育经历", ["学校名称", "专业", "学校名称", "专业"]);
  const items = plan(merged);
  assert.deepEqual(answers(items), ["", "", "", ""]);
  assert.ok(items.every((item) => item.entityId === "education.unknown" && !item.selected));
});

test("an unknown identity pauses other positional blocks but preserves exact anchors and choices", () => {
  const fields = ["a", "b", "c"].flatMap((id) => block(id, "实习经历", ["公司", "职务"]));
  fields[0].value = "资料外的公司";
  assert.deepEqual(answers(plan(fields)), ["", "", "", "", "", ""]);
  fields[4].value = "示例咨询";
  const anchored = plan(fields);
  assert.equal(anchored[5].answer, "ESG 实习生");
  assert.equal(anchored[2].answer, "");
  const selected = plan(fields, zh, [], "zh", { "b#experience": "experience.internship.0" });
  assert.equal(selected[2].answer, "示例运动科技");
  assert.equal(selected[5].answer, "ESG 实习生");
  const education = ["a", "b"].flatMap((id) => block(id, "教育经历", ["学校名称", "专业"]));
  education[0].value = "资料外的学校";
  assert.deepEqual(answers(plan(education)), ["", "", "", ""]);
});

test("major and job title check conflicts but never pin another identity", () => {
  const education = ["a", "b"].flatMap((id) => block(id, "教育经历", ["学校名称", "专业"]));
  education[1].value = "会计与金融";
  assert.deepEqual(answers(plan(education)), ["", "", "", ""]);
  const jobs = ["a", "b"].flatMap((id) => block(id, "实习经历", ["公司", "职务"]));
  jobs[1].value = "ESG 实习生";
  assert.deepEqual(answers(plan(jobs)), ["", "", "", ""]);
  const degree = ["a", "b"].flatMap((id) => block(id, "教育经历", ["学校名称", "学历", "专业"]));
  degree[1].value = "本科";
  assert.equal(plan(degree)[0].answer, "示例伦敦学院", "an exact degree value can pin education identity");
  assert.equal(plan(degree)[3].answer, "示例港岛大学");
});

test("explicit unknowns leave stable slots and cannot expose an excess internship", () => {
  const fields = ["a", "b", "c"].flatMap((id) => block(id, "实习经历", ["公司", "职务"]));
  const initial = plan(fields);
  assert.deepEqual([initial[0].answer, initial[2].answer, initial[4].answer], ["示例运动科技", "示例咨询", ""]);
  const cleared = plan(fields, zh, [], "zh", { [initial[0].bindingKey]: "experience.unknown" });
  assert.deepEqual([cleared[0].answer, cleared[2].answer, cleared[4].answer], ["", "示例咨询", ""]);
  const both = plan(fields, zh, [], "zh", { [initial[0].bindingKey]: "experience.unknown", [initial[2].bindingKey]: "experience.unknown" });
  assert.deepEqual(answers(both), ["", "", "", "", "", ""]);
});

test("explicit reassignment swaps automatic slots but never moves another explicit block", () => {
  const fields = ["a", "b", "c"].flatMap((id) => block(id, "实习经历", ["公司", "职务"]));
  const initial = plan(fields);
  const key = initial[0].bindingKey;
  const swapped = plan(fields, zh, [], "zh", { [key]: "experience.internship.1" });
  assert.deepEqual([swapped[0].answer, swapped[2].answer, swapped[4].answer], ["示例咨询", "示例运动科技", ""]);
  const frozen = plan(fields, zh, [], "zh", { [key]: "experience.internship.1", [initial[2].bindingKey]: "experience.internship.1" });
  assert.deepEqual([frozen[0].entityId, frozen[2].entityId], ["experience.internship.1", "experience.internship.1"], "duplicate explicit choices stay visible for the user to resolve");
  const moved = plan(fields, zh, [], "zh", { [initial[4].bindingKey]: "experience.internship.0" });
  assert.deepEqual([moved[0].answer, moved[2].answer, moved[4].answer], ["", "示例咨询", "示例运动科技"]);
});
