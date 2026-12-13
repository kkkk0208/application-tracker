import assert from "node:assert/strict";
import test from "node:test";
import { cleanCaptionText, parseCaptionText } from "../src/interviews/captions.js";

const row = (n, text, speaker = null, startMs = null, endMs = null) => ({ n, speaker, startMs, endMs, text });

test("pasted transcript removes invisible characters and recognizes only explicit participant labels", () => {
  const text = "\uFEFF 面试官：可以举个例子吗？\r\n\r\n我：先划分任\u200B务\u200C\u200D。\r\n主题：协作\u2060\n普通文字。";
  assert.deepEqual(parseCaptionText("paste", "paste", text), {
    lines: [row(1, "可以举个例子吗？", "面试官"), row(2, "先划分任务。", "我"), row(3, "主题：协作"), row(4, "普通文字。")],
    guide: null,
    suggestions: {}
  });
});

test("caption cleanup normalizes CRLF and CR without trimming internal whitespace", () => {
  assert.equal(cleanCaptionText("\uFEFF  示例 \r\n\t二行\r末行\u200b"), "  示例 \n\t二行\n末行");
});

test("CapsWriter TXT retains exported lines and without explicit labels leaves speaker and times empty", () => {
  assert.deepEqual(parseCaptionText("capswriter", "txt", "  首行不拆分。还有一句。\n\n  二行  原空格\n").lines,
    [row(1, "首行不拆分。还有一句。"), row(2, "二行  原空格")]);
});

test("SRT preserves multiline cues, cue timing and the explicit speaker label", () => {
  const text = "\uFEFF1\r\n00:00:01,002 --> 00:00:03,009\r\n面试官: 说说处理流程？\r\n包含先后顺序。\r\n  \r\n7\r\n00:10:15,042 --> 00:11:54,991\r\n完成核验\u200B。";
  assert.deepEqual(parseCaptionText("capswriter", "srt", text), {
    lines: [row(1, "说说处理流程？\n包含先后顺序。", "面试官", 1002, 3009),
      row(2, "完成核验。", null, 615042, 714991)],
    guide: null,
    suggestions: { durationMin: 12 }
  });
});

test("SRT containing multiple explicitly labeled participants in one cue retains text without assigning one speaker", () => {
  const text = "00:00:00.000 --> 00:00:02.999\nInterviewer: What changed?\nMe: The schedule.";
  assert.deepEqual(parseCaptionText("capswriter", "srt", text).lines,
    [row(1, "Interviewer: What changed?\nMe: The schedule.", null, 0, 2999)]);
});

test("SRT rejects broken timing, missing text and missing cue delimiters", () => {
  const invalid = [
    "1\n00:00:04,000 --> 00:00:03,000\n示例",
    "1\n00:00:02,000 --> 00:63:03,000\n示例",
    "1\n00:00:02,000 --> 00:00:03,000\n\u200B",
    "1\n00:00:02,000 --> 00:00:03,000\n示例\n2\n00:00:04,000 --> 00:00:05,000\n再一行"
  ];
  for (const text of invalid) assert.throws(() => parseCaptionText("capswriter", "srt", text), /SRT/);
});

test("official CapsWriter token JSON uses seconds and preserves each written sentence start", () => {
  const text = JSON.stringify({
    tokens: ["例", "如", "。", " ", "pro@@", "ject", "?", "\n", "再", "\u200B来", "一段"],
    timestamps: [0.123, 0.2, 0.2, 0.2, 0.6, 1, 1.2, 1.2, 2, 2.2, 125.23]
  });
  assert.deepEqual(parseCaptionText("capswriter", "json", text), {
    lines: [row(1, "例如。", null, 123), row(2, "project?", null, 600), row(3, "再来一段", null, 2000)],
    guide: null,
    suggestions: { durationMin: 2 }
  });
});

test("unpunctuated token JSON is preserved as one line and leaves the ending instant unset", () => {
  const text = JSON.stringify({ tokens: ["初始", " ", "内容"], timestamps: [0, 0, 1.5] });
  assert.deepEqual(parseCaptionText("capswriter", "json", text).lines, [row(1, "初始 内容", null, 0)]);
});

test("caption import rejects empty files, unrelated JSON and invalid token data", () => {
  assert.throws(() => parseCaptionText("capswriter", "txt", "\uFEFF \n\u200B"), /没有可导入/);
  assert.throws(() => parseCaptionText("capswriter", "docx", ""), /请选择/);
  assert.throws(() => parseCaptionText("capswriter", "json", "}{"), /无法读取/);
  for (const raw of [[], { segments: [{ text: "示例" }] }, { tokens: ["a"], timestamps: [] }]) {
    assert.throws(() => parseCaptionText("capswriter", "json", JSON.stringify(raw)), /tokens/);
  }
  for (const invalid of [-1, "1", null, 1e30, {}]) {
    assert.throws(() => parseCaptionText("capswriter", "json", JSON.stringify({ tokens: ["示例"], timestamps: [invalid] })), /时间戳/);
  }
  assert.throws(() => parseCaptionText("capswriter", "json", '{"tokens":[1],"timestamps":[0]}'), /词元/);
  assert.throws(() => parseCaptionText("capswriter", "json", '{"tokens":["\\u200B"],"timestamps":[0]}'), /没有可导入/);
});
