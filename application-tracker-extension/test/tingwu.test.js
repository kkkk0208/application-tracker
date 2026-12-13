import test from "node:test";
import assert from "node:assert/strict";
import { MAX_TINGWU_DOCX_BYTES, parseTingwuGuide, parseTingwuOriginal, readDocumentXml } from "../src/interviews/tingwu.js";
import { fixtureZip, tingwuFixtureDocx, tingwuOriginalDocx } from "./fixtures/tingwuFixtures.js";

test("听悟原文保留连续同一说话人的分段和跨小时的发言位置", () => {
  const { lines, suggestions } = parseTingwuOriginal([
    "模拟标题", "2028年2月29日 9:05", "发言人1   00:14", "请介绍一个虚构的案例？", "",
    "发言人2   59:59", "两人合作\u200b。  ", "发言人2\t1:00:14", "后续对话继续。\n在此结束。"
  ]);
  assert.deepEqual(lines, [
    { n: 1, speaker: "发言人1", startMs: 14000, endMs: null, text: "请介绍一个虚构的案例？" },
    { n: 2, speaker: "发言人2", startMs: 3599000, endMs: null, text: "两人合作。" },
    { n: 3, speaker: "发言人2", startMs: 3614000, endMs: null, text: "后续对话继续。\n在此结束。" }
  ]);
  assert.deepEqual(suggestions, { date: "2028-02-29", time: "09:05", durationMin: 60 });
});

test("听悟原文识别同行正文及空发言段，只从开头读取日期", () => {
  const result = parseTingwuOriginal([
    "2027年2月29日 25:05", "发言人1 00:10", "", "发言人2 00:13 模拟正文。",
    "2028年2月29日 09:05", "发言人2 00:34 第二段", "后续。"
  ]);
  assert.equal(result.lines.length, 2);
  assert.equal(result.lines[0].text, "模拟正文。\n2028年2月29日 09:05");
  assert.deepEqual(result.suggestions, { date: null, time: null, durationMin: 1 });
});

test("听悟原文拒绝普通文档、无正文和无效时间戳", () => {
  assert.throws(() => parseTingwuOriginal(["只有标题和普通段落"]), /原文段落/);
  assert.throws(() => parseTingwuOriginal(["发言人1 01:00"]), /原文段落/);
  assert.throws(() => parseTingwuOriginal(["发言人1 01:79", "示例。"]), /发言时间/);
});

test("听悟导读按文本识别五个小节，问答保留多位说话人", () => {
  const { guide, suggestions } = parseTingwuGuide([
    "导读", "2026年3月2日 10:55", "关键词：虚构, 示例，团队", "全文摘要", "模拟内容。",
    "章节速览", "02:12 开始协作", "第一段。", "第二段。", "01:10:13 模拟回顾", "暂歇。",
    "发言总结", "发言人1", "介绍模拟问题。", "发言人2", "介绍模拟回答。",
    "问答回顾", "发言人1、发言人3 问：请介绍案例？", "补充问句。", "发言人2，发言人1 答: 示例答案。",
    "发言人3 问：最后一个问题？"
  ]);
  assert.deepEqual(suggestions, { date: "2026-03-02", time: "10:55", durationMin: null });
  assert.deepEqual(guide, {
    keywords: ["虚构", "示例", "团队"], fullSummary: "模拟内容。",
    chapters: [
      { startMs: 132000, title: "开始协作", summary: "第一段。\n第二段。" },
      { startMs: 4213000, title: "模拟回顾", summary: "暂歇。" }
    ],
    speakerSummaries: [{ speaker: "发言人1", summary: "介绍模拟问题。" }, { speaker: "发言人2", summary: "介绍模拟回答。" }],
    qaReview: [
      { askSpeakers: ["发言人1", "发言人3"], question: "请介绍案例？\n补充问句。", answerSpeakers: ["发言人2", "发言人1"], answer: "示例答案。" },
      { askSpeakers: ["发言人3"], question: "最后一个问题？", answerSpeakers: [], answer: "" }
    ]
  });
  assert.throws(() => parseTingwuGuide(["发言人1 01:20", "普通原文。"]), /导读小节/);
});

test("DOCX 正文提取支持压缩和存储，忽略 docProps 及其他 ZIP 文档", async () => {
  const deflated = await readDocumentXml(tingwuOriginalDocx());
  assert.match(deflated, /虚构面试原文/);
  assert.doesNotMatch(deflated, /FIXTURE_METADATA/);
  const stored = await readDocumentXml(tingwuFixtureDocx(["虚构 A&B 中的 <标签>"], { compressed: false }));
  assert.match(stored, /虚构 A&amp;B 中的 &lt;标签&gt;/);
  await assert.rejects(readDocumentXml(fixtureZip([{ name: "docProps/custom.xml", text: "示例" }])), /主文档/);
});

test("DOCX 正文提取拒绝截断、重复和损坏的 ZIP 正文", async () => {
  const doc = tingwuFixtureDocx(["模拟正文"], { compressed: false });
  const damaged = doc.slice();
  new Uint8Array(damaged)[48] ^= 1;
  const duplicated = fixtureZip(Array.from({ length: 2 }, () => ({ name: "word/document.xml", text: "虚构" })));
  for (const input of [doc.slice(0, -1), damaged, duplicated]) await assert.rejects(readDocumentXml(input), /无法读取 DOCX/);
});

test("DOCX 正文提取限制文件大小、声明大小和真实解压大小", async () => {
  await assert.rejects(readDocumentXml(new ArrayBuffer(MAX_TINGWU_DOCX_BYTES + 1)), /超过 10/);
  await assert.rejects(readDocumentXml(fixtureZip([
    { name: "word/document.xml", text: "示例", advertisedSize: 22 * 1024 * 1024 }
  ])), /正文过大/);
  await assert.rejects(readDocumentXml(fixtureZip([
    { name: "word/document.xml", text: "a".repeat(8192), advertisedSize: 1 }
  ])), /无法读取 DOCX/);
});
