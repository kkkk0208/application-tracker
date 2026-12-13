import test from "node:test";
import assert from "node:assert/strict";
import { createInterview, validateReviewOutput } from "../src/interviews/model.js";
import {
  REVIEW_CHAR_LIMIT, REVIEW_JD_LIMIT, REVIEW_SETTINGS_KEY, normalizeReviewSettings, prepareReviewPayload,
  requestInterviewReview, reviewEndpoint, reviewEndpointPermission
} from "../src/interviews/reviewService.js";

const key = "fixture-credential-only-for-review";
const settings = { enabled: true, baseUrl: "https://review.example.test/v1/", model: "review-fixture", apiKey: key };
const interview = createInterview({ language: "en", round: "first", summary: "private-existing-review" });
const record = {
  company: "示例公司", role: "示例分析师", notes: "private-application-note",
  jdText: "private-full-posting", portalLink: "https://portal.example.test/?secret=private-portal-value"
};
const transcript = {
  fileName: "private-original.docx", guide: { fullSummary: "private-guide" },
  speakerMap: { "面试官 (甲)": "interviewer", "Anna": "me" },
  lines: [
    { n: 1, speaker: "面试官 (甲)", text: "面试官 (甲)你好。Can you introduce yourself？", startMs: 400 },
    { n: 2, speaker: "Anna", text: "ANNA：我在示例团队工作。\u200b\n这是第二行。", startMs: 5300 }
  ]
};
const payload = prepareReviewPayload({ interview, transcript, record });
const answer = {
  order: 1, question: "Can you introduce yourself?", category: "self_intro", answerSummary: "说明了工作情况",
  rating: "solid", reason: "和原文一致", betterPoints: ["补充一个实例"], lineRange: [1, 2], uncertain: false
};
const output = { questions: [answer], overall: { strengths: ["结构清楚"], improvements: [], nextSteps: [] } };
const json = (choice, finishReason = "stop") => new Response(JSON.stringify({ choices: [{ message: { content: choice }, finish_reason: finishReason }] }));

test("复盘设置默认关闭，允许分步配置并独立保存白名单字段", () => {
  assert.equal(REVIEW_SETTINGS_KEY, "applicationTracker.interviews.aiSettings");
  assert.deepEqual(normalizeReviewSettings(), { enabled: false, baseUrl: "", model: "", apiKey: "" });
  assert.deepEqual(normalizeReviewSettings({ ...settings, source: "网申" }), { ...settings, baseUrl: "https://review.example.test/v1" });
  assert.equal(normalizeReviewSettings({ enabled: false, model: " draft " }).model, "draft");
  assert.throws(() => normalizeReviewSettings({ enabled: "false" }), /开关/);
  assert.throws(() => normalizeReviewSettings({ ...settings, apiKey: "" }), /API Key/);
  assert.throws(() => normalizeReviewSettings({ ...settings, apiKey: key + "\nInjected: true" }), /API Key/);
  assert.throws(() => normalizeReviewSettings({ ...settings, model: "broken\u0000model" }), /模型名/);
});

test("复盘端点保留配置路径和端口，拒绝夹带凭据、参数及非本机 HTTP", () => {
  assert.equal(reviewEndpoint(settings), "https://review.example.test/v1/chat/completions");
  assert.equal(reviewEndpoint({ baseUrl: "https://review.example.test/custom/chat/completions/" }), "https://review.example.test/custom/chat/completions");
  assert.equal(reviewEndpoint({ baseUrl: "https://review.example.test" }), "https://review.example.test/chat/completions");
  const local = normalizeReviewSettings({ ...settings, baseUrl: "http://127.0.0.1:8989/v1", apiKey: "" });
  assert.equal(reviewEndpoint(local), "http://127.0.0.1:8989/v1/chat/completions");
  assert.equal(reviewEndpointPermission(local), "http://127.0.0.1/*");
  for (const value of [
    "http://review.example.test", "http://localhost.example.test/v1", "file:///temp",
    "https://user:password@review.example.test/v1",
    "https://review.example.test/v1?api_key=abc", "https://review.example.test/v1?",
    "https://review.example.test/v1#"
  ]) assert.throws(() => reviewEndpoint({ baseUrl: value }));
});

test("发送预览只含允许的当前资料、匿名原文与用户选择的 JD 摘要", () => {
  assert.equal(payload.preview, payload.messages[1].content);
  assert.match(payload.preview, /公司：示例公司\n岗位：示例分析师\n轮次：一面\n面试语言：英文/u);
  assert.match(payload.preview, /【1】面试官: 面试官你好。Can you introduce yourself？/u);
  assert.match(payload.preview, /【2】我: 我：我在示例团队工作。\n    这是第二行。/u);
  assert.equal(payload.lineCount, 2);
  for (const unwanted of ["private-", "面试官 (甲)", "Anna", "ANNA", "\u200b", "005300"]) assert.equal(payload.preview.includes(unwanted), false);
  const withJd = prepareReviewPayload({ interview, transcript, record, includeJd: true, jdSummary: "选中的 JD 概述", maskNames: false });
  assert.ok(withJd.preview.includes("选中的 JD 概述"));
  assert.ok(withJd.preview.includes("面试官 (甲)"));
  assert.equal(withJd.preview.includes("private-full-posting"), false);
  const noJd = prepareReviewPayload({ interview, transcript, record, includeJd: "false", jdSummary: "不发送的JD" });
  assert.equal(noJd.preview.includes("不发送的JD"), false);
});

test("无正文、超过转写上限或 JD 上限时在网络请求前提示", () => {
  assert.throws(() => prepareReviewPayload({ interview }), /导入/);
  const withText = text => ({ interview, transcript: { lines: [{ n: 1, speaker: null, text }] } });
  assert.throws(() => prepareReviewPayload(withText("  \u200b\n ")), /没有可用/);
  assert.throws(() => prepareReviewPayload(withText("文".repeat(REVIEW_CHAR_LIMIT + 1))), /25000/);
  assert.equal(prepareReviewPayload(withText("文".repeat(REVIEW_CHAR_LIMIT))).charCount, REVIEW_CHAR_LIMIT);
  assert.throws(() => prepareReviewPayload({ interview, transcript, includeJd: true, jdSummary: "文".repeat(REVIEW_JD_LIMIT + 1) }), /3000/);
});

test("复盘校验拒绝重复序号、非正整数序号、未知字段与转写外的证据行", () => {
  for (const questions of [
    [{ ...answer, order: 0 }], [answer, answer], [{ ...answer, private: "unwanted" }],
    [{ ...answer, lineRange: [1, 3] }], [{ ...answer, lineRange: [2, 1] }],
    [{ ...answer, category: "bad" }], [{ ...answer, rating: "bad" }]
  ]) assert.throws(() => validateReviewOutput({ ...output, questions }, { lineCount: 2 }));
  const validated = validateReviewOutput(output, { lineCount: 2 });
  assert.deepEqual(validated, output);
  assert.notEqual(validated, output);
});

test("兼容请求只发送确认的消息，凭据仅在 Authorization 头，禁用跳转和 cookie", async () => {
  const fetched = await requestInterviewReview(settings, payload, { fetchImpl(url, options) {
    assert.equal(url, "https://review.example.test/v1/chat/completions");
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.body.includes(key), false);
    assert.deepEqual(JSON.parse(options.body), { model: settings.model, messages: payload.messages, stream: false });
    return json(JSON.stringify(output));
  } });
  assert.deepEqual(fetched, output);
  await assert.rejects(requestInterviewReview({ ...settings, enabled: false }, payload), /开启/);
  await assert.rejects(requestInterviewReview(settings, { messages: [{ role: "user", content: key }] }, {
    fetchImpl: () => assert.fail("凭据出现在正文时不能发送")
  }), /包含复盘 API Key/);
});

test("无效、截断、超长或回显凭据的响应均拒绝，错误不带模型的原始返回", async () => {
  const responses = [
    () => json("```json\n" + JSON.stringify(output) + "\n```"),
    () => json("{漏字段: true}"),
    () => json(JSON.stringify({ ...output, questions: [{ ...answer, lineRange: [1, 99] }] })),
    () => json(JSON.stringify({ ...output, questions: [{ ...answer, reason: key }] })),
    () => json(JSON.stringify(output), "length"),
    () => json(JSON.stringify(output), "content_filter"),
    () => new Response("x".repeat(2 * 1024 * 1024 + 1)),
    () => new Response("{broken")
  ];
  for (const fetchImpl of responses) await assert.rejects(requestInterviewReview(settings, payload, { fetchImpl }), error => {
    assert.match(error.message, /完整、符合要求的 JSON/);
    assert.equal(error.message.includes(key), false);
    return true;
  });
  await assert.rejects(requestInterviewReview(settings, payload, { fetchImpl: () => new Response(key, { status: 401 }) }), error => {
    assert.match(error.message, /HTTP 401/);
    assert.equal(error.message.includes(key), false);
    return true;
  });
});

test("取消、超时和网络失败只返回适用错误，不暴露底层异常", async () => {
  const controller = new AbortController();
  await assert.rejects(requestInterviewReview(settings, payload, { signal: controller.signal, fetchImpl: () => {
    controller.abort();
    throw new Error(key);
  } }), { message: "已取消 AI 复盘。" });
  await assert.rejects(requestInterviewReview(settings, payload, { timeoutMs: 2, async fetchImpl() {
    await new Promise(resolve => setTimeout(resolve, 16));
    return json(JSON.stringify(output));
  } }), /未及时响应/);
  await assert.rejects(requestInterviewReview(settings, payload, { fetchImpl: () => { throw new Error(key); } }), error => {
    assert.match(error.message, /无法连接/);
    assert.equal(error.message.includes(key), false);
    return true;
  });
});
