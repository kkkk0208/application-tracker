import test from "node:test";
import assert from "node:assert/strict";
import { groupBank, indexBank } from "../src/interviews/questionBank.js";

const records = new Map([
  ["alpha", { company: "Alpha", role: "Audit analyst" }],
  ["alpha-2", { company: "ＡＬＰＨＡ", role: "Senior auditor" }],
  ["beta", { company: "Beta", role: "Tax analyst" }]
]);
const meetings = new Map([["interview-one", { round: "first", date: "2026-12-10" }]]);
const makeQuestion = (id, recordId, text, fields) => ({
  id, recordId, text, interviewId: "interview-one", category: "technical", answerSummary: "", rating: null, ...fields
});

test("an exact normalized question shares its employers while preserving each answer", () => {
  const first = makeQuestion("q1", "alpha", "What is VAT?", { answerSummary: "Input VAT", rating: "solid" });
  const second = makeQuestion("q2", "beta", " WHAT   IS VAT？ ", { answerSummary: "Output VAT", rating: "strong" });
  const third = makeQuestion("q3", "alpha-2", "What is VAT。", { answerSummary: "Registration", rating: "improve" });
  const index = indexBank([first, second, third], records, meetings);
  const complete = groupBank(index);
  assert.equal(complete.occurrences, 3);
  assert.equal(complete.groups.length, 1);
  assert.equal(complete.groups[0].questions.length, 1);
  const [question] = complete.groups[0].questions;
  assert.deepEqual(question.companies, ["Alpha", "Beta"]);
  assert.deepEqual(question.entries.map(entry => entry.item.answerSummary), ["Input VAT", "Output VAT", "Registration"]);
  assert.equal(question.entries[0].meeting.round, "first");

  const filtered = groupBank(index, { query: "ＯＵＴＰＵＴ", category: "technical", rating: "strong", company: "company:beta" });
  assert.equal(filtered.occurrences, 1);
  assert.deepEqual(filtered.groups[0].questions[0].companies, ["Alpha", "Beta"]);
  assert.deepEqual(filtered.groups[0].questions[0].entries.map(entry => entry.item.id), ["q2"]);
  assert.equal(groupBank(index, { query: "Registration", company: "company:alpha" }).occurrences, 1);
});

test("cross-category duplicates retain a shared employer list and independent category filters", () => {
  const first = makeQuestion("q1", "alpha", "Describe an audit example.", { category: "resume" });
  const second = makeQuestion("q2", "beta", "Describe an audit example.", { category: "other", categoryLabel: "审计经历" });
  const index = indexBank([first, second], records, meetings);
  const { groups, occurrences } = groupBank(index, { category: "other", rating: "unrated" });
  assert.equal(occurrences, 1);
  assert.equal(groups[0].title, "审计经历");
  assert.deepEqual(groups[0].questions[0].companies, ["Alpha", "Beta"]);
  assert.deepEqual(groups[0].questions[0].entries.map(entry => entry.item.id), ["q2"]);
});

test("standalone or detached questions remain searchable with no invented employer", () => {
  const first = makeQuestion("q1", null, "独立面试问题");
  const second = makeQuestion("q2", "missing-record", "已删除投递的问题");
  const index = indexBank([first, second], records, meetings);
  const { occurrences, groups } = groupBank(index, { query: "未关联投递", company: "unlinked" });
  assert.equal(occurrences, 2);
  assert.deepEqual([...index.companies.entries()], [["unlinked", "未关联投递"]]);
  assert.ok(groups[0].questions.every(question => question.companies.length === 0));
});
