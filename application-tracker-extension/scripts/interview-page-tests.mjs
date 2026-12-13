import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { tingwuFixtureDocx } from "../test/fixtures/tingwuFixtures.js";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); }
catch { playwright = require(path.join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
const root = path.resolve(import.meta.dirname, "..");
const artifacts = process.env.INTERVIEW_TEST_ARTIFACTS || await mkdtemp(path.join(tmpdir(), "application-interview-screenshots-"));
const temp = await mkdtemp(path.join(tmpdir(), "application-interview-ui-"));
const extension = path.join(temp, "extension");
let context;
let reviewServer;
let passed = 0;

async function check(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

function checkLink(link, pathname, expectedQuery = {}) {
  assert.ok(link.endsWith(pathname) || link.includes(pathname + "?"), link);
  const url = new URL(link, "https://extension.example");
  for (const [key, value] of Object.entries(expectedQuery)) assert.equal(url.searchParams.get(key), value);
}

async function followLink(page, link) {
  const href = new URL(await link.getAttribute("href"), page.url()).href;
  if (await link.getAttribute("target") === "_blank") {
    const opening = page.context().waitForEvent("page");
    await link.click();
    const opened = await opening;
    await opened.waitForURL(href);
    return opened;
  }
  await link.click();
  await page.waitForURL(href);
  return page;
}

const readData = page => page.evaluate(async () => {
  const { getRecords } = await import(chrome.runtime.getURL("src/storage.js"));
  const data = await chrome.storage.local.get(["interviews", "interviewQuestions", "interviewSyncLog"]);
  return { records: await getRecords(), meetings: data.interviews || [], questions: data.interviewQuestions || [], log: data.interviewSyncLog || {} };
});

const mutate = (page, operation, payload) => page.evaluate(async ({ operation, payload }) => {
  const { requestStorageMutation } = await import(chrome.runtime.getURL("src/storageClient.js"));
  return requestStorageMutation({ operation, ...payload });
}, { operation, payload });

async function takeScreenshot(page, fileName) {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, fileName), animations: "disabled", fullPage: true });
}

async function assertNoHorizontalOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "Page content overflows the viewport");
}

try {
  await mkdir(extension);
  for (const name of ["src", "manifest.json", "vendor"]) {
    await cp(path.join(root, name), path.join(extension, name), { recursive: true });
  }
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions.push("http://127.0.0.1/*");
  await writeFile(manifestPath, JSON.stringify(manifest));
  const defaultChannel = process.platform === "win32" ? "chrome" : "chromium";
  const browserChoice = process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: defaultChannel };
  const args = ["--enable-unsafe-extension-debugging"];
  if (browserChoice.channel === "chromium") args.push(`--disable-extensions-except=${extension}`, `--load-extension=${extension}`);
  context = await playwright.chromium.launchPersistentContext(path.join(temp, "profile"), {
    ...browserChoice, args, headless: true, ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1280, height: 860 }, timezoneId: "Asia/Hong_Kong"
  });
  context.setDefaultTimeout(10000);
  const errors = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  let extensionId = context.serviceWorkers().map(worker => new URL(worker.url())).find(url => url.protocol === "chrome-extension:")?.host;
  if (!extensionId) {
    const cdp = await context.browser().newBrowserCDPSession();
    try { extensionId = (await cdp.send("Extensions.loadUnpacked", { path: extension })).id; }
    finally { await cdp.detach(); }
  }
  const base = `chrome-extension://${extensionId}/src`;
  const interviewsUrl = base + "/interviews/interviews.html";
  const interviewsListUrl = interviewsUrl + "?view=list";
  const recordsUrl = base + "/records/records.html";
  const recordsPage = await context.newPage();
  await recordsPage.goto(recordsUrl);
  const [application, past, skipped, race] = await recordsPage.evaluate(async () => {
    const { createRecord } = await import(chrome.runtime.getURL("src/model.js"));
    const { replaceAllRecords } = await import(chrome.runtime.getURL("src/storage.js"));
    const entries = [
      ["星河示例", "applied"], ["山岚示例", "first_interview"],
      ["云杉示例", "second_interview"], ["远帆示例", "final_interview"]
    ].map(([company, status]) => createRecord({ company, status, role: "分析师", applicationType: "秋招",
      portalLink: "https://example.com/jobs/analyst", source: "company_portal", appliedDate: "2026-12-01" }));
    // A pre-existing timeline can include a withdrawn record whose meeting did not take place.
    entries[1].statusHistory.push({ status: "withdrawn", date: "2026-12-04T00:00:00Z" });
    entries[1].status = "withdrawn";
    await replaceAllRecords(entries);
    return entries;
  });
  const recordsRow = (page, name) => page.getByRole("row").filter({ hasText: name });
  let page, meeting, question;
  await check("records table opens the new-interview form for the selected application", async () => {
    const row = recordsRow(recordsPage, application.company);
    const link = row.locator("a[data-interview-new]");
    checkLink(await link.getAttribute("href"), "interviews.html", { action: "new", recordId: application.id });
    page = await followLink(recordsPage, link);
    await page.locator("#editorView").waitFor();
    assert.equal((await readData(page)).meetings.length, 0);
  });

  const button = name => page.getByRole("button", { name, exact: true });
  const field = (name, scope = page.locator("#meetingForm")) =>
    scope.locator("label").filter({ has: page.getByText(name, { exact: true }) }).locator("input, select, textarea");
  async function clickWithDecision(control, expected, accept) {
    const response = page.waitForEvent("dialog").then(async dialog => {
      const message = dialog.message();
      if (accept) await dialog.accept(); else await dialog.dismiss();
      assert.match(message, expected);
    });
    await Promise.all([response, control.click()]);
  }
  await check("saving a meeting keeps dates optional and lets the user decline application progress sync", async () => {
    assert.equal(await field("关联投递").inputValue(), application.id);
    await field("轮次").selectOption("first");
    await field("形式").selectOption("video");
    await field("总结").fill("初步准备材料");
    await clickWithDecision(button("保存面试"), /投递进度.*同步/, false);
    await button("编辑面试").waitFor();
    const data = await readData(page);
    [meeting] = data.meetings;
    assert.equal(data.meetings.length, 1);
    assert.deepEqual([meeting.recordId, meeting.date, meeting.time, meeting.status, meeting.roundSeq],
      [application.id, null, null, "unscheduled", 1]);
    assert.equal(data.records.find(item => item.id === application.id).status, "applied");
    checkLink(await page.getByRole("link", { name: "查看投递记录" }).getAttribute("href"), "records.html", { recordId: application.id });
  });
  await check("fill time opens the selected meeting and saves date, time, time zone and notes", async () => {
    await page.goto(interviewsListUrl);
    const row = page.locator("#meetingRows tr").filter({ hasText: application.company });
    await row.getByRole("link", { name: "填时间" }).click();
    await field("日期").fill("2027-01-19");
    await field("时间").fill("10:30");
    await field("时区").fill("Asia/Hong_Kong");
    await field("语言").selectOption("mixed");
    await field("时长（分钟）").fill("45");
    await field("亮点").fill("案例清晰\n逻辑完整");
    await button("保存面试").click();
    await button("编辑面试").waitFor();
    meeting = (await readData(page)).meetings.find(item => item.id === meeting.id);
    assert.deepEqual([meeting.date, meeting.time, meeting.timezone, meeting.durationMin, meeting.language, meeting.status],
      ["2027-01-19", "10:30", "Asia/Hong_Kong", 45, "mixed", "scheduled"]);
    assert.deepEqual(meeting.strengths, ["案例清晰", "逻辑完整"]);
    await page.getByText("2027-01-19 10:30", { exact: true }).waitFor();
  });
  await check("concurrent edits display a version conflict while preserving the unsaved draft", async () => {
    await button("编辑面试").click();
    await field("总结").fill("本页未提交的总结");
    await mutate(recordsPage, "interview.patch", { id: meeting.id, baseVersion: meeting.version, changes: { summary: "其他页面的修改" } });
    await button("保存面试").click();
    await page.getByRole("alert").filter({ hasText: "版本冲突" }).waitFor();
    assert.equal(await field("总结").inputValue(), "本页未提交的总结");
    meeting = (await readData(page)).meetings.find(item => item.id === meeting.id);
    assert.equal(meeting.summary, "其他页面的修改");
    await button("取消").click();
    await page.getByText("其他页面的修改", { exact: true }).waitFor();
  });
  const questionForm = () => page.getByRole("dialog").locator("#questionForm");
  const questionsCard = () => page.getByRole("region", { name: "面试问题", exact: true });
  const questionRow = text => questionsCard().locator(".ie-question").filter({ hasText: text });
  const questionToggle = text => questionRow(text).locator(".ie-question-toggle");
  async function waitQuestionExpanded(text, expanded) {
    const row = questionRow(text);
    await row.locator('.ie-question-toggle[aria-expanded="' + expanded + '"]').waitFor();
    await row.locator(".ie-question-details").waitFor({ state: expanded ? "visible" : "hidden" });
  }
  async function addQuestion(text, type = "behavioral") {
    await button("添加问题").click();
    const form = questionForm();
    await field("问题原文", form).fill(text);
    await field("题型", form).selectOption(type);
    await field("我的回答要点", form).fill("先确认范围，再整理结果");
    await form.getByRole("button", { name: "保存问题" }).click();
    await waitQuestionExpanded(text, true);
  }
  await check("interview questions retain the answer, order, rating and edited category", async () => {
    await addQuestion("怎么安排并行任务？");
    const entry = page.locator("article").filter({ hasText: "怎么安排并行任务？" });
    await entry.getByRole("button", { name: "编辑问题" }).click();
    const form = questionForm();
    await field("题型", form).selectOption("other");
    await field("自定义题型", form).fill("协调");
    await field("回答评级", form).selectOption("solid");
    await field("标签", form).fill("时间管理\n团队");
    await form.getByRole("button", { name: "保存问题" }).click();
    await page.getByText("时间管理 · 团队", { exact: true }).waitFor();
    [question] = (await readData(page)).questions;
    assert.deepEqual([question.interviewId, question.recordId, question.order, question.rating, question.categoryLabel,
      question.answerSummary, question.tags], [meeting.id, application.id, 1, "solid", "协调", "先确认范围，再整理结果", ["时间管理", "团队"]]);
    await takeScreenshot(page, "detail-desktop.png");
  });
  await check("cancel and confirm question deletion affect only the selected question", async () => {
    const text = "待删除的示例问题";
    await addQuestion(text);
    const entry = page.locator("article").filter({ hasText: text });
    const remove = entry.getByRole("button", { name: "删除问题" });
    await clickWithDecision(remove, /删除这道面试问题/, false);
    assert.equal((await readData(page)).questions.length, 2);
    await clickWithDecision(remove, /删除这道面试问题/, true);
    await entry.waitFor({ state: "detached" });
    assert.deepEqual((await readData(page)).questions.map(item => item.id), [question.id]);
  });
  await check("adding another meeting increments its sequence and an accepted progress sync does not duplicate it", async () => {
    await button("再加一场").click();
    assert.equal(await field("关联投递").inputValue(), application.id);
    assert.equal(await field("轮次").inputValue(), meeting.round);
    await clickWithDecision(button("保存面试"), /投递进度.*同步/, true);
    await page.getByRole("heading", { name: "一面（第 2 次）" }).waitFor();
    const data = await readData(page);
    assert.equal(data.meetings.filter(item => item.recordId === application.id).length, 2);
    assert.equal(data.records.find(item => item.id === application.id).status, "first_interview");
  });
  await check("cancelling and confirming deletion from the second meeting keeps the first meeting and its questions intact", async () => {
    await addQuestion("只属于同轮第二场的问题");
    const before = await readData(page);
    const target = before.meetings.find(item => item.id === new URL(page.url()).searchParams.get("interviewId"));
    assert.deepEqual([target.recordId, target.round, target.roundSeq], [application.id, meeting.round, 2]);
    assert.deepEqual(before.questions.map(item => item.interviewId).sort(), [meeting.id, target.id].sort());
    const remove = button("删除面试");
    await clickWithDecision(remove, /删除这场面试/, false);
    await page.getByRole("heading", { name: "一面（第 2 次）" }).waitFor();
    assert.deepEqual(await readData(page), before);
    await clickWithDecision(remove, /删除这场面试/, true);
    await page.locator("#meetingRows").getByText(application.company, { exact: true }).waitFor();
    assert.deepEqual(await readData(page), {
      ...before,
      meetings: before.meetings.filter(item => item.id !== target.id),
      questions: before.questions.filter(item => item.interviewId !== target.id)
    });
  });
  await page.goto(interviewsListUrl);
  const rows = page.locator("#meetingRows");
  await check("company search, filters and detail navigation reflect the linked record", async () => {
    await rows.getByText(application.company, { exact: true }).waitFor();
    const search = page.getByRole("searchbox", { name: "搜索公司或岗位" });
    await search.fill("没有这家示例公司");
    await page.locator("#empty").waitFor();
    await search.fill(application.company);
    await page.locator("#filtersToggle").click();
    await page.locator("#roundFilter").selectOption("second");
    await page.locator("#empty").waitFor();
    await page.locator("#roundFilter").selectOption(meeting.round);
    const row = rows.getByRole("row").filter({ hasText: application.company });
    await row.waitFor();
    const detail = row.locator('a[href*="interviewId="]').first();
    await detail.click();
    await page.waitForURL(url => url.searchParams.get("interviewId") === meeting.id);
    await page.goBack();
    await rows.getByText(application.company, { exact: true }).waitFor();
  });

  const history = page.locator("#historyDialog");
  const candidate = company => history.locator(".candidate-row").filter({ hasText: company });
  await check("history preview starts unselected and requires a decision for every selected round", async () => {
    await page.locator("#importMeetings").click();
    await candidate(past.company).waitFor();
    assert.equal(await history.locator(".candidate-row input:checked").count(), 0);
    assert.equal(await history.locator(".candidate-row select").evaluateAll(selects => selects.every(select => !select.value)), true);
    const oldRow = candidate(past.company);
    await oldRow.getByRole("checkbox").check();
    assert.equal(await history.locator("#confirmHistory").isDisabled(), true);
    await oldRow.getByRole("combobox").selectOption("happened");
    await candidate(skipped.company).getByRole("checkbox").check();
    assert.equal(await history.locator("#confirmHistory").isDisabled(), true);
    await candidate(skipped.company).getByRole("combobox").selectOption("skip");
    await candidate(race.company).getByRole("checkbox").check();
    await candidate(race.company).getByRole("combobox").selectOption("cancelled");
    assert.equal(await history.locator("#confirmHistory").isEnabled(), true);
    await takeScreenshot(page, "import-preview.png");
  });
  await check("confirmed history uses the held decision; skip and a concurrent manual meeting cannot create duplicates", async () => {
    const manual = await mutate(recordsPage, "interview.create", { draft: { recordId: race.id, round: "final" } });
    await history.locator("#confirmHistory").click();
    await history.waitFor({ state: "hidden" });
    const data = await readData(page);
    const [oldMeeting] = data.meetings.filter(item => item.recordId === past.id);
    assert.deepEqual([oldMeeting.status, oldMeeting.outcome, oldMeeting.date, oldMeeting.source], ["done", "unknown", null, "import"]);
    assert.deepEqual(data.meetings.filter(item => item.recordId === race.id), [manual]);
    assert.equal(data.log[past.id + ":first"].reason, "import");
    assert.equal(data.log[skipped.id + ":second"], undefined);
    assert.equal(data.meetings.some(item => item.recordId === skipped.id), false);
    await page.locator("#importMeetings").click();
    await candidate(skipped.company).waitFor();
    assert.equal(await candidate(past.company).count(), 0);
    assert.equal(await candidate(race.company).count(), 0);
    await history.getByRole("button", { name: "取消", exact: true }).click();
  });
  await check("list and history preview fit a narrow screen and remain usable by keyboard", async () => {
    await page.goto(interviewsListUrl);
    await rows.getByText(application.company, { exact: true }).waitFor();
    await takeScreenshot(page, "list-desktop.png");
    await page.setViewportSize({ width: 375, height: 760 });
    await assertNoHorizontalOverflow(page);
    await takeScreenshot(page, "list-mobile.png");
    await page.locator("#importMeetings").focus();
    await page.keyboard.press("Enter");
    await candidate(skipped.company).waitFor();
    await assertNoHorizontalOverflow(page);
    const fits = await history.evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1);
    assert.ok(fits);
    await page.keyboard.press("Escape");
    await history.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 860 });
  });
  await check("table, board and record detail expose the same application and latest interview", async () => {
    const inspect = async container => {
      const newLink = container.locator("a[data-interview-new]");
      const recentLink = container.locator("a[data-interview-latest]");
      await recentLink.waitFor();
      checkLink(await newLink.getAttribute("href"), "interviews.html", { action: "new", recordId: application.id });
      checkLink(await recentLink.getAttribute("href"), "interviews.html", { interviewId: meeting.id });
    };
    await recordsPage.goto(base + "/board/board.html");
    await inspect(recordsPage.locator(".board-card").filter({ hasText: application.company }));
    await recordsPage.goto(recordsUrl + "?recordId=" + application.id);
    const dialog = recordsPage.locator("#recordDialog");
    await dialog.waitFor();
    await inspect(dialog);
    await dialog.locator("#cancelEditButton").click();
    await inspect(recordsRow(recordsPage, application.company));
  });
  await check("deletion can be cancelled; keeping an interview detaches its questions in the same operation", async () => {
    const row = recordsRow(recordsPage, application.company);
    const del = row.locator('[data-action="delete"]');
    const decision = recordsPage.locator("#deleteRecordDialog");
    await del.click();
    await decision.locator("#cancelRecordDelete").click();
    const kept = await readData(recordsPage);
    assert.ok(kept.records.some(item => item.id === application.id));
    assert.equal(kept.meetings.find(item => item.id === meeting.id).recordId, application.id);
    await del.click();
    await decision.locator("#detachAndDelete").click();
    await row.waitFor({ state: "detached" });
    const data = await readData(recordsPage);
    assert.equal(data.records.some(item => item.id === application.id), false);
    assert.equal(data.meetings.find(item => item.id === meeting.id).recordId, null);
    assert.equal(data.questions.find(item => item.id === question.id).recordId, null);
  });
  await check("deleting an application and its interviews cascades without touching an unrelated detached interview", async () => {
    const data = await readData(recordsPage);
    const old = data.meetings.find(item => item.recordId === past.id);
    const child = await mutate(recordsPage, "question.create", { draft: { interviewId: old.id, text: "虚构的关联问题" } });
    const row = recordsRow(recordsPage, past.company);
    await row.locator('[data-action="delete"]').click();
    await recordsPage.locator("#deleteRecordDialog #cascadeAndDelete").click();
    await row.waitFor({ state: "detached" });
    const current = await readData(recordsPage);
    assert.equal(current.meetings.some(item => item.id === old.id), false);
    assert.equal(current.questions.some(item => item.id === child.id), false);
    assert.equal(current.log[past.id + ":first"].interviewId, old.id);
    assert.ok(current.meetings.some(item => item.id === meeting.id && item.recordId === null));
  });

  const outbound = [];
  context.on("request", request => {
    if (/^https?:/.test(request.url())) outbound.push(new URL(request.url()).origin);
  });
  const transcriptMeeting = await mutate(recordsPage, "interview.create", { draft: { round: "other", roundLabel: "转写验收" } });
  await page.goto(interviewsUrl + "?interviewId=" + transcriptMeeting.id);
  const getTranscript = () => mutate(page, "transcript.get", { interviewId: transcriptMeeting.id });
  const openImport = async name => {
    await page.getByRole("button", { name, exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    return dialog;
  };
  const docxInput = (name, paragraphs) => ({
    name, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(tingwuFixtureDocx(paragraphs))
  });
  let transcriptDialog;
  await check("Tingwu original and guide preview locally with speaker roles and unselected suggestions", async () => {
    transcriptDialog = await openImport("导入转写");
    await transcriptDialog.locator("#transcriptMainFile").setInputFiles(docxInput("fixture-original.docx", [
      "虚构面试文字记录", "2027年02月15日 09:10", "发言人1   00:00", "你会怎么整理？请给出一个例子。",
      "发言人2   00:55", "我会先核对目标，再梳理两种方案。", "发言人1   23:44", "谢谢。"
    ]));
    await transcriptDialog.locator("#transcriptGuideFile").setInputFiles(docxInput("fixture-guide.docx", [
      "虚构面试导读", "2027年02月16日 11:30", "关键词", "核对, 记录", "全文摘要", "这是虚构面试的导读。",
      "章节速览", "00:00 分析", "调研过程", "发言总结", "发言人1", "询问计划", "问答回顾",
      "发言人1 问：请描述你的复盘", "发言人2 答：面试后整理要点"
    ]));
    await transcriptDialog.getByRole("button", { name: "预览转写", exact: true }).click();
    await transcriptDialog.getByText("你会怎么整理？请给出一个例子。", { exact: true }).waitFor();
    assert.equal(await transcriptDialog.getByRole("checkbox", { name: /使用建议日期与时间/ }).isChecked(), false);
    assert.equal(await transcriptDialog.getByRole("checkbox", { name: /使用建议时长/ }).isChecked(), false);
    assert.equal((await getTranscript()).transcript, null);
  });
  await check("confirming Tingwu speakers writes only selected questions and schedule suggestions", async () => {
    await transcriptDialog.getByLabel("发言人1", { exact: true }).selectOption("interviewer");
    await transcriptDialog.getByLabel("发言人2", { exact: true }).selectOption("me");
    await transcriptDialog.getByRole("checkbox", { name: /使用建议日期与时间/ }).check();
    await transcriptDialog.getByRole("checkbox", { name: /使用建议时长/ }).check();
    await transcriptDialog.getByRole("checkbox", { name: /你会怎么整理？/ }).check();
    await takeScreenshot(page, "transcript-preview.png");
    await transcriptDialog.getByRole("button", { name: "保存转写", exact: true }).click();
    await transcriptDialog.waitFor({ state: "hidden" });
    const { transcript } = await getTranscript();
    assert.deepEqual(transcript.speakerMap, { "发言人1": "interviewer", "发言人2": "me" });
    assert.equal(transcript.source, "tingwu");
    assert.equal(transcript.lines.length, 3);
    assert.equal(transcript.guide.qaReview[0].question, "请描述你的复盘");
    const data = await readData(page);
    const saved = data.meetings.find(item => item.id === transcriptMeeting.id);
    assert.deepEqual([saved.date, saved.time, saved.durationMin], ["2027-02-15", "09:10", 24]);
    assert.deepEqual(data.questions.filter(item => item.interviewId === saved.id).map(item => [item.text, item.lineRange]),
      [["你会怎么整理？", [1, 1]]]);
  });
  await check("CapsWriter file replacement requires confirmation and preserves prior question text", async () => {
    const prior = (await getTranscript()).transcript;
    transcriptDialog = await openImport("重新导入转写");
    await transcriptDialog.locator("#transcriptMainFile").setInputFiles({
      name: "capswriter-fixture.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ timestamps: [0.25, 0.45, 1.2], tokens: ["先", "梳理", "数据。"] }))
    });
    await transcriptDialog.getByRole("button", { name: "预览转写", exact: true }).click();
    await transcriptDialog.getByText("先梳理数据。", { exact: true }).waitFor();
    assert.equal(await transcriptDialog.getByRole("button", { name: "保存转写", exact: true }).isDisabled(), true);
    assert.deepEqual((await getTranscript()).transcript, prior);
    await transcriptDialog.getByRole("checkbox", { name: /确认替换已保存的转写/ }).check();
    await transcriptDialog.getByRole("button", { name: "保存转写", exact: true }).click();
    await transcriptDialog.waitFor({ state: "hidden" });
    const { transcript } = await getTranscript();
    assert.equal(transcript.source, "capswriter");
    assert.deepEqual(transcript.lines[0], { n: 1, speaker: null, startMs: 250, endMs: null, text: "先梳理数据。" });
    const saved = (await readData(page)).questions.find(item => item.interviewId === transcriptMeeting.id);
    assert.deepEqual([saved.text, saved.lineRange], ["你会怎么整理？", null]);
  });
  await check("pasted text stays local and the transcript can be deleted without deleting questions", async () => {
    transcriptDialog = await openImport("重新导入转写");
    await transcriptDialog.getByLabel("导入方式").selectOption("paste");
    await transcriptDialog.getByLabel("粘贴转写文本", { exact: true }).fill("这是粘贴的虚构转写\u200B。\n下一段。");
    await transcriptDialog.getByRole("button", { name: "预览转写", exact: true }).click();
    await transcriptDialog.getByText("这是粘贴的虚构转写。", { exact: true }).waitFor();
    await transcriptDialog.getByRole("checkbox", { name: /确认替换已保存的转写/ }).check();
    await transcriptDialog.getByRole("button", { name: "保存转写", exact: true }).click();
    await transcriptDialog.waitFor({ state: "hidden" });
    assert.equal((await getTranscript()).transcript.source, "paste");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "删除转写", exact: true }).click();
    await page.getByRole("button", { name: "导入转写", exact: true }).waitFor();
    assert.equal((await getTranscript()).transcript, null);
    assert.equal((await readData(page)).questions.filter(item => item.interviewId === transcriptMeeting.id).length, 1);
    assert.deepEqual(outbound, []);
  });

  const reviewOutput = {
    questions: [{ order: 1, question: "你会怎样核对报表？", category: "technical", answerSummary: "先核对数据来源。",
      rating: "solid", reason: "说明了步骤", betterPoints: ["补充验证方法"], lineRange: [1, 2], uncertain: false }],
    overall: { strengths: ["步骤清楚"], improvements: [], nextSteps: ["准备一个案例"] }
  };
  const requests = [];
  let responseMode = "valid";
  reviewServer = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    const complete = () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: responseMode === "invalid" ? "{ invalid" : JSON.stringify(reviewOutput) } }]
    }));
    requests.push({ payload, authorization: request.headers.authorization, complete });
    if (responseMode !== "hold") complete();
  });
  await new Promise((resolve, reject) => {
    reviewServer.once("error", reject);
    reviewServer.listen(0, "127.0.0.1", resolve);
  });
  const endpoint = `http://127.0.0.1:${reviewServer.address().port}/v1`;
  const reviewMeeting = await mutate(recordsPage, "interview.create", { draft: { recordId: race.id, round: "third", language: "zh" } });
  await mutate(recordsPage, "transcript.import", { interviewId: reviewMeeting.id, baseVersion: 1,
    expectedTranscriptVersion: null, questionIds: [], transcript: { source: "tingwu", fileName: "private-fixture.docx", fileFormat: "docx",
      speakerMap: { "测试考官姓名": "interviewer", "测试候选姓名": "me" },
      lines: [{ n: 1, speaker: "测试考官姓名", startMs: 0, endMs: 700, text: "你会怎样核对报表？" },
        { n: 2, speaker: "测试候选姓名", startMs: 900, endMs: 1000, text: "我会先核对数据来源。" }],
      guide: { keywords: [], fullSummary: "不应出现在发送内容里的导读", chapters: [], speakerSummaries: [], qaReview: [] } } });
  await page.goto(interviewsUrl + "?interviewId=" + reviewMeeting.id);
  const action = name => page.getByRole("button", { name, exact: true });
  const reviewDialog = page.getByRole("dialog");
  const reviewButton = name => reviewDialog.getByRole("button", { name, exact: true });
  const reviewContext = () => mutate(recordsPage, "review.getContext", { interviewId: reviewMeeting.id });
  const prepareReview = async ({ jd } = {}) => {
    await action("生成 AI 复盘").click();
    if (jd) {
      await reviewDialog.getByRole("checkbox", { name: "附上 JD 摘要" }).check();
      await reviewDialog.getByLabel("发送的 JD 摘要").fill(jd);
    }
    await reviewButton("预览发送内容").click();
    await reviewButton("确认发送").waitFor();
  };
  const waitForRequest = async count => {
    for (let attempt = 0; requests.length < count && attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(requests.length, count);
  };

  await check("review settings are independent and network starts only after exact send preview confirmation", async () => {
    await action("复盘 AI 设置").waitFor();
    assert.equal(await action("生成 AI 复盘").isDisabled(), true);
    await action("复盘 AI 设置").click();
    await reviewDialog.getByRole("checkbox", { name: "启用 AI 面试复盘" }).check();
    await reviewDialog.getByLabel("Base URL").fill(endpoint);
    await reviewDialog.getByLabel("模型").fill("synthetic-review");
    await reviewDialog.getByLabel("API Key").fill("fixture-local-key");
    await reviewButton("保存设置").click();
    await reviewDialog.waitFor({ state: "hidden" });
    await prepareReview({ jd: "本人确认的虚构 JD 摘要" });
    const preview = await reviewDialog.locator(".review-preview > pre").textContent();
    assert.equal(requests.length, 0);
    assert.match(preview, /【1】面试官: 你会怎样核对报表？/);
    assert.match(preview, /本人确认的虚构 JD 摘要/);
    for (const withheld of ["private-fixture", "测试考官姓名", "测试候选姓名", "不应出现在发送内容里的导读", "fixture-local-key"]) {
      assert.equal(preview.includes(withheld), false);
    }
    await reviewButton("确认发送").click();
    await reviewDialog.getByRole("heading", { name: "复盘预览", exact: true }).waitFor();
    assert.deepEqual(requests.map(item => [item.payload.messages[1].content, item.authorization]), [[preview, "Bearer fixture-local-key"]]);
    assert.equal((await readData(page)).questions.some(item => item.interviewId === reviewMeeting.id), false);
    assert.equal(await reviewDialog.getByRole("checkbox", { name: "写入问题 1" }).isChecked(), false);
    assert.equal(await reviewDialog.getByRole("checkbox", { name: "写入复盘小结" }).isChecked(), false);
    assert.equal(await reviewButton("写入所选内容").isDisabled(), true);
  });
  await check("edited selections and independently confirmed overall notes save together and undo safely", async () => {
    await reviewDialog.getByRole("checkbox", { name: "写入问题 1" }).check();
    await reviewDialog.getByLabel("我的回答要点").fill("本人修订的回答要点");
    await reviewDialog.getByRole("checkbox", { name: "写入复盘小结" }).check();
    await reviewDialog.screenshot({ path: path.join(artifacts, "ai-review-preview.png"), animations: "disabled" });
    await reviewButton("写入所选内容").click();
    await reviewDialog.waitFor({ state: "hidden" });
    const saved = await readData(page);
    const added = saved.questions.find(item => item.interviewId === reviewMeeting.id);
    assert.deepEqual([added.answerSummary, added.source, added.lineRange], ["本人修订的回答要点", "ai", [1, 2]]);
    assert.ok(added.editedFields.includes("answerSummary"));
    assert.deepEqual(saved.meetings.find(item => item.id === reviewMeeting.id).strengths, reviewOutput.overall.strengths);
    await action("撤销上次复盘写入").waitFor();
    const later = await mutate(recordsPage, "question.create", { draft: { interviewId: reviewMeeting.id, text: "之后补记的题" } });
    page.once("dialog", dialog => dialog.accept());
    await action("撤销上次复盘写入").click();
    await page.getByText("已撤销上次复盘写入。", { exact: true }).waitFor();
    const undone = await readData(page);
    assert.deepEqual(undone.questions.filter(item => item.interviewId === reviewMeeting.id).map(item => item.id), [later.id]);
    assert.deepEqual(undone.meetings.find(item => item.id === reviewMeeting.id).strengths, []);
  });
  await check("a late review remains visible without writing after a concurrent manual edit", async () => {
    responseMode = "hold";
    await prepareReview();
    await reviewButton("确认发送").click();
    await waitForRequest(2);
    const meetingState = (await readData(page)).meetings.find(item => item.id === reviewMeeting.id);
    await mutate(recordsPage, "interview.patch", { id: reviewMeeting.id, baseVersion: meetingState.version, changes: { summary: "另一页面的修改" } });
    requests[1].complete();
    await reviewDialog.getByRole("heading", { name: "复盘预览", exact: true }).waitFor();
    await reviewDialog.getByText(/发送后面试或问题已变化/).waitFor();
    assert.equal(await reviewButton("写入所选内容").count(), 0);
    assert.equal((await reviewContext()).stale, true);
    await reviewButton("关闭预览").click();
    await reviewDialog.waitFor({ state: "hidden" });
  });
  await check("stopping a review and malformed provider JSON cannot change the interview", async () => {
    await prepareReview();
    await reviewButton("确认发送").click();
    await waitForRequest(3);
    await reviewButton("停止生成").click();
    await reviewDialog.getByText("已停止生成。", { exact: true }).waitFor();
    assert.equal((await reviewContext()).latestRun.status, "cancelled");
    await reviewButton("取消").click();
    responseMode = "invalid";
    await prepareReview();
    await reviewButton("确认发送").click();
    await reviewDialog.getByRole("alert").filter({ hasText: /JSON/ }).waitFor();
    assert.equal((await reviewContext()).latestRun.status, "failed");
    assert.equal((await readData(page)).questions.filter(item => item.interviewId === reviewMeeting.id).length, 1);
    assert.ok(outbound.every(origin => origin === new URL(endpoint).origin));
  });
  await check("leaving a review through browser Back cancels the pending request", async () => {
    await reviewButton("取消").click();
    await page.goto(interviewsListUrl);
    await page.getByRole("link", { name: "三面", exact: true }).click();
    await page.waitForURL(url => url.searchParams.get("interviewId") === reviewMeeting.id);
    responseMode = "hold";
    await prepareReview();
    await reviewButton("确认发送").click();
    await waitForRequest(5);
    await page.goBack();
    await page.getByRole("heading", { name: "面试", exact: true }).waitFor();
    for (let attempt = 0; (await reviewContext()).latestRun.status === "running" && attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal((await reviewContext()).latestRun.status, "cancelled");
  });

  // Start the integrated overview/bank scenario with three unrelated synthetic
  // applications in this disposable profile. Keep the local mock AI settings.
  const [upcomingRecord, completedRecord, boundaryRecord] = await recordsPage.evaluate(async () => {
    const { createRecord } = await import(chrome.runtime.getURL("src/model.js"));
    const { replaceAllRecords } = await import(chrome.runtime.getURL("src/storage.js"));
    const { emptyInterviewState } = await import(chrome.runtime.getURL("src/interviews/state.js"));
    const { REVIEW_LOCAL_KEYS } = await import(chrome.runtime.getURL("src/interviews/reviewState.js"));
    const entries = [
      ["飞桥示例", "审计分析师"], ["北港示例", "财务分析师"], ["杉谷示例", "风险分析师"]
    ].map(([company, role]) => createRecord({ company, role, status: "applied", applicationType: "秋招",
      portalLink: "https://example.com/jobs/analyst", source: "company_portal", appliedDate: "2027-03-20" }));
    await replaceAllRecords(entries);
    await chrome.storage.local.remove(REVIEW_LOCAL_KEYS);
    await chrome.storage.local.set(emptyInterviewState());
    return entries;
  });
  await recordsPage.reload();
  const fixedTime = new Date("2027-04-10T02:00:00Z");
  await page.clock.setFixedTime(fixedTime);
  const overviewPage = await context.newPage();
  await overviewPage.clock.setFixedTime(fixedTime);
  const overviewSection = (name, onPage = overviewPage) => onPage.getByRole("region", { name, exact: true });
  const overviewMeeting = (section, record, onPage = overviewPage) =>
    overviewSection(section, onPage).getByRole("listitem").filter({ hasText: record.company });
  const scheduleRow = (record, onPage) => overviewMeeting("接下来", record, onPage);
  const waitingReview = overviewMeeting("待复盘", completedRecord);
  const navLink = name => page.getByRole("link", { name, exact: true });
  const getMeeting = async record => (await readData(recordsPage)).meetings.find(item => item.recordId === record.id);
  const patchMeeting = async (record, changes) => {
    const current = await getMeeting(record);
    return mutate(recordsPage, "interview.patch", { id: current.id, baseVersion: current.version, changes });
  };
  let completedMeeting;

  await check("overview opens by default and receives interviews created from three application progress updates", async () => {
    await overviewPage.goto(interviewsUrl);
    await overviewSection("接下来").waitFor();
    for (const [record, status] of [
      [upcomingRecord, "first_interview"], [completedRecord, "second_interview"], [boundaryRecord, "first_interview"]
    ]) {
      const row = recordsRow(recordsPage, record.company);
      await row.getByRole("combobox", { name: "修改 " + record.company + " 的状态" }).selectOption(status);
      await row.locator("a[data-interview-latest]").waitFor();
      await scheduleRow(record).getByText("时间待定", { exact: true }).waitFor();
      const autoMeeting = await getMeeting(record);
      assert.deepEqual([autoMeeting.source, autoMeeting.status, autoMeeting.date, autoMeeting.time],
        ["auto", "unscheduled", null, null]);
    }
    assert.equal((await readData(recordsPage)).meetings.length, 3);
  });

  await check("fill time moves an unscheduled interview below pending items and applies the upcoming window", async () => {
    await patchMeeting(boundaryRecord, { date: "2027-04-24", time: "10:01", timezone: "Asia/Hong_Kong", status: "scheduled" });
    await scheduleRow(boundaryRecord).waitFor({ state: "hidden" });
    await page.goto(interviewsUrl);
    const fillTime = scheduleRow(upcomingRecord, page).getByRole("link", { name: "填时间", exact: true });
    const upcomingMeeting = await getMeeting(upcomingRecord);
    checkLink(await fillTime.getAttribute("href"), "interviews.html", { interviewId: upcomingMeeting.id, action: "edit" });
    await fillTime.click();
    await field("日期").fill("2027-04-11");
    await field("时间").fill("10:30");
    await field("时区").fill("Asia/Hong_Kong");
    await button("保存面试").click();
    await button("编辑面试").waitFor();
    await scheduleRow(upcomingRecord).getByText(/还有/).waitFor();
    const firstUpcoming = await overviewSection("接下来").getByRole("listitem").first().textContent();
    assert.ok(firstUpcoming.includes(completedRecord.company));
    const filled = await getMeeting(upcomingRecord);
    assert.deepEqual([filled.status, filled.time], ["scheduled", "10:30"]);
    await patchMeeting(boundaryRecord, { time: "10:00" });
    await scheduleRow(boundaryRecord).getByText(/还有/).waitFor();
    await page.goBack();
    await overviewSection("接下来", page).waitFor();
  });

  await check("round counts include outcomes and the completed queue links directly to local transcript import", async () => {
    completedMeeting = await patchMeeting(completedRecord, {
      date: "2027-04-09", time: "14:00", timezone: "Asia/Hong_Kong", status: "done", outcome: "passed"
    });
    await waitingReview.waitFor();
    await scheduleRow(completedRecord).waitFor({ state: "hidden" });
    const stats = overviewSection("轮次统计").getByRole("table");
    await stats.getByRole("columnheader", { name: "通过", exact: true }).waitFor();
    const roundRow = name => stats.getByRole("row").filter({ has: overviewPage.getByRole("rowheader", { name, exact: true }) });
    const firstRound = roundRow("一面");
    const secondRound = roundRow("二面");
    assert.equal(Number((await firstRound.getByRole("cell").allTextContents())[0]), 2);
    const passedIndex = (await stats.getByRole("columnheader").allTextContents()).indexOf("通过") - 1;
    assert.ok(passedIndex >= 0);
    assert.equal(Number((await secondRound.getByRole("cell").allTextContents())[passedIndex]), 1);
    await takeScreenshot(overviewPage, "overview-desktop.png");
    await overviewPage.setViewportSize({ width: 375, height: 760 });
    await assertNoHorizontalOverflow(overviewPage);
    await takeScreenshot(overviewPage, "overview-mobile.png");
    await overviewPage.setViewportSize({ width: 1280, height: 860 });

    const localTranscript = overviewMeeting("待复盘", completedRecord, page).getByRole("link", { name: "转写", exact: true });
    await localTranscript.click();
    await page.waitForURL(url => url.searchParams.get("interviewId") === completedMeeting.id && url.hash === "#transcript");
    await page.waitForFunction(() => document.activeElement?.closest("#transcript"));
    const input = await openImport("导入转写");
    await input.getByLabel("导入方式").selectOption("paste");
    await input.getByLabel("粘贴转写文本", { exact: true }).fill("面试官：你会怎样核对报表？\n我：我会先核对数据来源。");
    await input.getByRole("button", { name: "预览转写", exact: true }).click();
    await input.getByText("我会先核对数据来源。", { exact: true }).waitFor();
    await input.getByRole("button", { name: "保存转写", exact: true }).click();
    await input.waitFor({ state: "hidden" });
    assert.ok((await mutate(page, "transcript.get", { interviewId: completedMeeting.id })).transcript);
    await waitingReview.waitFor();
    await page.goBack();
    await overviewSection("待复盘", page).waitFor();
  });

  await check("generating a review leaves the interview pending until explicitly saving its content", async () => {
    const reviewLink = overviewMeeting("待复盘", completedRecord, page).getByRole("link", { name: "去复盘", exact: true });
    await reviewLink.click();
    await page.waitForURL(url => url.searchParams.get("interviewId") === completedMeeting.id && url.hash === "#review");
    await page.waitForFunction(() => document.activeElement?.closest("#review"));
    responseMode = "valid";
    await prepareReview();
    await reviewButton("确认发送").click();
    await reviewDialog.getByRole("heading", { name: "复盘预览", exact: true }).waitFor();
    await waitingReview.waitFor();
    await reviewDialog.getByRole("checkbox", { name: "写入问题 1" }).check();
    await reviewDialog.getByRole("checkbox", { name: "写入复盘小结" }).check();
    await reviewButton("写入所选内容").click();
    await reviewDialog.waitFor({ state: "hidden" });
    await waitingReview.waitFor({ state: "hidden" });
    await overviewSection("待复盘").getByText("暂无待复盘的面试。", { exact: true }).waitFor();
  });

  const bank = page.getByRole("region", { name: "面试题库", exact: true });
  const bankSearch = bank.getByRole("searchbox", { name: "搜索问题或回答要点", exact: true });
  const bankCategory = bank.getByRole("combobox", { name: "题型", exact: true });
  const bankRating = bank.getByRole("combobox", { name: "评级", exact: true });
  const bankCompany = bank.getByRole("combobox", { name: "公司", exact: true });
  const commonPrompt = bank.getByRole("heading", { name: /^你会怎样核对报表[？?]$/ });
  const bankEdit = bank.getByRole("button", { name: "编辑回答要点", exact: true });
  const bankDialog = page.getByRole("dialog", { name: "编辑回答要点", exact: true });
  const editedAnswer = bankDialog.getByRole("textbox", { name: "我的回答要点", exact: true });
  let originalQuestion, aiQuestion;
  await check("the question bank groups repeated prompts across companies and filters the individual answers", async () => {
    const upcomingMeeting = await getMeeting(upcomingRecord);
    originalQuestion = await mutate(recordsPage, "question.create", {
      draft: { interviewId: upcomingMeeting.id, text: "你会怎样核对报表?", category: "technical",
        rating: "strong", answerSummary: "用抽样回查凭证。" }
    });
    await mutate(recordsPage, "question.create", {
      draft: { interviewId: (await getMeeting(boundaryRecord)).id, text: "如何处理组内分歧？", category: "behavioral" }
    });
    aiQuestion = (await readData(recordsPage)).questions.find(item => item.interviewId === completedMeeting.id);
    assert.equal(aiQuestion.source, "ai");
    await page.goBack();
    await navLink("题库").click();
    await page.waitForURL(url => url.searchParams.get("view") === "bank");
    await commonPrompt.waitFor();
    assert.equal(await commonPrompt.count(), 1);
    const employers = bank.locator(".qb-employers").filter({ hasText: upcomingRecord.company });
    assert.match(await employers.textContent(), new RegExp(completedRecord.company));
    await bank.getByRole("heading", { name: "如何处理组内分歧？", exact: true }).waitFor();
    await takeScreenshot(page, "question-bank-desktop.png");
    await page.setViewportSize({ width: 375, height: 760 });
    await assertNoHorizontalOverflow(page);
    await takeScreenshot(page, "question-bank-mobile.png");
    await page.setViewportSize({ width: 1280, height: 860 });
    await bankCategory.selectOption("technical");
    await bank.getByRole("heading", { name: "如何处理组内分歧？", exact: true }).waitFor({ state: "hidden" });
    await bankRating.selectOption("strong");
    assert.equal(await bankEdit.count(), 1);
    await bankCompany.selectOption({ label: completedRecord.company });
    await commonPrompt.waitFor({ state: "hidden" });
    await bankRating.selectOption("");
    await commonPrompt.waitFor();
    await bankSearch.fill("核对数据来源");
    await commonPrompt.waitFor();
    await bankSearch.fill("找不到的回答");
    await commonPrompt.waitFor({ state: "hidden" });
    await bankSearch.fill("核对报表");
    await commonPrompt.waitFor();
    await bankCompany.selectOption({ label: upcomingRecord.company });
  });

  await check("editing one bank answer updates its original interview and preserves a conflicting draft", async () => {
    await bankEdit.click();
    await editedAnswer.fill("补上回查范围和复核口径。");
    await bankDialog.getByRole("button", { name: "保存", exact: true }).click();
    await bankDialog.waitFor({ state: "hidden" });
    await bank.getByText("补上回查范围和复核口径。", { exact: true }).waitFor();
    const data = await readData(recordsPage);
    const patched = data.questions.find(item => item.id === originalQuestion.id);
    assert.equal(patched.answerSummary, "补上回查范围和复核口径。");
    assert.ok(patched.editedFields.includes("answerSummary"));
    assert.deepEqual(data.questions.find(item => item.id === aiQuestion.id), aiQuestion);
    await bankEdit.click();
    await editedAnswer.fill("保留未提交的草稿。");
    await mutate(recordsPage, "question.patch", {
      id: patched.id, baseVersion: patched.version, changes: { answerSummary: "其他页面的回答修订。" }
    });
    await bankDialog.getByRole("button", { name: "保存", exact: true }).click();
    await bankDialog.getByRole("alert").filter({ hasText: /版本冲突/ }).waitFor();
    assert.equal(await editedAnswer.inputValue(), "保留未提交的草稿。");
    await bankDialog.getByRole("button", { name: "取消", exact: true }).click();
    const origin = bank.getByRole("link", { name: "查看原面试", exact: true });
    checkLink(await origin.getAttribute("href"), "interviews.html", { interviewId: originalQuestion.interviewId });
    await origin.click();
    await questionToggle(originalQuestion.text).click();
    await page.locator("#editorView").getByText("其他页面的回答修订。", { exact: true }).waitFor();
    await page.goBack();
    await bank.waitFor();
    assert.equal(await bankSearch.inputValue(), "核对报表");
  });

  await check("undoing saved review content returns the completed interview to the overview queue and updates the bank", async () => {
    await bankCompany.selectOption({ label: completedRecord.company });
    const bankOrigin = bank.getByRole("link", { name: "查看原面试", exact: true });
    checkLink(await bankOrigin.getAttribute("href"), "interviews.html", { interviewId: completedMeeting.id });
    await bankOrigin.click();
    await clickWithDecision(action("撤销上次复盘写入"), /撤销/, true);
    await waitingReview.waitFor();
    await page.goBack();
    await bank.waitFor();
    await commonPrompt.waitFor({ state: "hidden" });
    assert.equal((await readData(recordsPage)).questions.some(item => item.id === aiQuestion.id), false);
    await navLink("面试列表").click();
    await page.waitForURL(interviewsListUrl);
    await rows.getByText(completedRecord.company, { exact: true }).waitFor();
    assert.ok(outbound.every(origin => origin === new URL(endpoint).origin));
  });

  const layoutRound = "问题区布局验收";
  const otherLayoutRound = "问题状态切换验收";
  const layoutMeeting = await mutate(recordsPage, "interview.create", { draft: { round: "other", roundLabel: layoutRound } });
  const otherLayoutMeeting = await mutate(recordsPage, "interview.create", { draft: { round: "other", roundLabel: otherLayoutRound } });
  const layoutPrompts = [
    { text: "请简要介绍一下你自己。", category: "self_intro", rating: "strong",
      answerSummary: "用审计实习中的项目经历说明岗位匹配度。", reason: "结构清楚，例子具体。",
      betterPoints: ["补充量化成果", "把结尾落到岗位要求"] },
    { text: "请举例说明你如何处理团队分歧。", category: "behavioral", rating: "solid" },
    { text: "多项工作同时到期时，你如何判断优先级？", category: "behavioral", rating: "improve" },
    { text: "你会用什么步骤核对一份财务报表？", category: "technical", rating: "missed" },
    { text: "你怎么看待审计行业的技术变化？", category: "other", categoryLabel: "行业判断" },
    { text: "你希望从这段实习中获得什么经验？", category: "other" }
  ];
  for (const [index, prompt] of layoutPrompts.entries()) {
    await mutate(recordsPage, "question.create", { draft: { ...prompt, interviewId: layoutMeeting.id, order: index + 1 } });
  }
  const otherPrompt = "描述一次你主动解决问题的经历。";
  await mutate(recordsPage, "question.create", { draft: { interviewId: otherLayoutMeeting.id, text: otherPrompt, category: "behavioral" } });
  const questionFilter = name => questionsCard().getByRole("group", { name: "按题型筛选", exact: true })
    .getByRole("button", { name, exact: true });
  const questionCount = () => questionsCard().locator(".ie-questions-count");
  const intro = layoutPrompts[0].text;
  const behavior = layoutPrompts[1].text;
  async function questionScreenshot(name) {
    await mkdir(artifacts, { recursive: true });
    await questionsCard().screenshot({ path: path.join(artifacts, "questions-" + name + ".png"), animations: "disabled" });
  }
  await check("question rows default collapsed, support mouse and keyboard, and expose details independently", async () => {
    await page.getByRole("link", { name: layoutRound, exact: true }).click();
    for (const { text } of layoutPrompts) await waitQuestionExpanded(text, false);
    assert.equal(await questionCount().textContent(), "6 题");
    assert.equal(await questionsCard().getByRole("button", { name: "编辑问题", exact: true }).count(), 0);
    assert.equal(await questionsCard().getByRole("button", { name: "删除问题", exact: true }).count(), 0);
    assert.equal(await questionsCard().getByText("我的回答要点", { exact: true }).isVisible(), false);
    assert.equal(await questionsCard().getByText("评级理由", { exact: true }).isVisible(), false);
    assert.equal(await questionsCard().getByText("改进要点", { exact: true }).isVisible(), false);
    assert.equal(await questionRow(intro).locator(".ie-question-type").textContent(), "自我介绍");
    const before = await readData(page);
    await questionScreenshot("collapsed");
    assert.equal(await questionToggle(intro).getAttribute("aria-controls"),
      await questionRow(intro).locator(".ie-question-details").getAttribute("id"));
    await questionToggle(intro).click();
    await waitQuestionExpanded(intro, true);
    assert.equal(await questionRow(intro).getByText("我的回答要点", { exact: true }).isVisible(), true);
    assert.equal(await questionRow(intro).getByText("评级理由", { exact: true }).isVisible(), true);
    assert.equal(await questionRow(intro).getByRole("listitem").count(), 2);
    await questionScreenshot("expanded");
    await questionToggle(behavior).focus();
    await page.keyboard.press("Enter");
    await waitQuestionExpanded(behavior, true);
    await waitQuestionExpanded(intro, true);
    await page.keyboard.press("Space");
    await waitQuestionExpanded(behavior, false);
    await waitQuestionExpanded(intro, true);
    await questionsCard().getByRole("button", { name: "全部展开", exact: true }).click();
    assert.equal(await questionsCard().locator(".ie-question-toggle[aria-expanded=true]").count(), layoutPrompts.length);
    await questionsCard().getByRole("button", { name: "全部收起", exact: true }).click();
    assert.equal(await questionsCard().locator(".ie-question-toggle[aria-expanded=true]").count(), 0);
    assert.deepEqual(await readData(page), before);
  });

  await check("question filters show present category counts, distinguish custom categories, and do not change storage", async () => {
    const before = await readData(page);
    assert.equal(await questionFilter("全部 6").getAttribute("aria-pressed"), "true");
    assert.equal(await questionFilter("案例题 0").count(), 0);
    await questionFilter("行为题 2").click();
    assert.equal(await questionFilter("行为题 2").getAttribute("aria-pressed"), "true");
    assert.equal(await questionCount().textContent(), "2 / 6");
    assert.equal(await questionsCard().locator(".ie-question:visible").count(), 2);
    await questionRow(behavior).waitFor();
    await questionScreenshot("filtered");
    await questionFilter("行业判断 1").click();
    assert.equal(await questionCount().textContent(), "1 / 6");
    await questionRow(layoutPrompts[4].text).waitFor();
    assert.equal(await questionRow(layoutPrompts[5].text).isVisible(), false);
    await questionFilter("其他 1").click();
    await questionRow(layoutPrompts[5].text).waitFor();
    assert.equal(await questionRow(layoutPrompts[4].text).isVisible(), false);
    await page.setViewportSize({ width: 375, height: 760 });
    await assertNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    assert.deepEqual(await readData(page), before);
  });

  await check("new questions open through filters, edits preserve expansion, and removing the last filtered row shows an empty state", async () => {
    const newPrompt = "如果关键资料缺失，你会如何推进工作？";
    await addQuestion(newPrompt, "case");
    assert.equal(await questionFilter("全部 7").getAttribute("aria-pressed"), "true");
    await questionRow(newPrompt).getByRole("button", { name: "编辑问题", exact: true }).click();
    const form = questionForm();
    assert.equal(await questionToggle(newPrompt).getAttribute("aria-expanded"), "true");
    await field("我的回答要点", form).fill("取消后不应保存的改动");
    await form.getByRole("button", { name: "取消", exact: true }).click();
    await waitQuestionExpanded(newPrompt, true);
    assert.equal(await questionRow(newPrompt).getByText("取消后不应保存的改动", { exact: true }).isVisible(), false);
    await questionFilter("案例题 1").click();
    await questionRow(newPrompt).getByRole("button", { name: "编辑问题", exact: true }).click();
    await field("题型", form).selectOption("resume");
    await field("我的回答要点", form).fill("先确认可取得的替代资料。");
    await form.getByRole("button", { name: "保存问题", exact: true }).click();
    await waitQuestionExpanded(newPrompt, true);
    await questionRow(newPrompt).getByText("先确认可取得的替代资料。", { exact: true }).waitFor();
    assert.equal(await questionFilter("全部 7").getAttribute("aria-pressed"), "true");
    await questionFilter("简历经历 1").click();
    await clickWithDecision(questionRow(newPrompt).getByRole("button", { name: "删除问题", exact: true }), /删除这道面试问题/, true);
    await questionsCard().getByText("这个题型下没有问题", { exact: true }).waitFor();
    assert.equal(await questionCount().textContent(), "0 / 6");
    assert.equal(await questionFilter("简历经历 1").count(), 0);
    await questionFilter("全部 6").click();
    assert.equal(await questionsCard().locator(".ie-question:visible").count(), 6);
  });

  await check("refreshing or switching interviews clears expanded rows and returns to the All filter", async () => {
    const before = await readData(page);
    await questionFilter("行为题 2").click();
    await questionToggle(behavior).click();
    await waitQuestionExpanded(behavior, true);
    await page.reload();
    await waitQuestionExpanded(behavior, false);
    assert.equal(await questionFilter("全部 6").getAttribute("aria-pressed"), "true");
    await questionFilter("行为题 2").click();
    await questionToggle(behavior).click();
    await waitQuestionExpanded(behavior, true);
    await button("返回").click();
    await page.getByRole("link", { name: otherLayoutRound, exact: true }).click();
    await waitQuestionExpanded(otherPrompt, false);
    assert.equal(await questionFilter("全部 1").getAttribute("aria-pressed"), "true");
    await button("返回").click();
    await page.getByRole("link", { name: layoutRound, exact: true }).click();
    await waitQuestionExpanded(behavior, false);
    assert.equal(await questionFilter("全部 6").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await readData(page), before);
  });

  assert.deepEqual(errors, []);
  console.log(`Interview page end-to-end cases passed: ${passed} (Chrome ${context.browser().version()}, disposable profile)`);
} catch (error) {
  if (context) {
    for (const [index, page] of context.pages().entries()) {
      if (!page.url().startsWith("chrome-extension:")) continue;
      console.error("Synthetic page at failure:", new URL(page.url()).pathname,
        await page.locator("body").innerText({ timeout: 2500 }).then(text => text.slice(-1800)).catch(() => ""));
      await takeScreenshot(page, `failure-${index}.png`).catch(() => {});
    }
  }
  throw error;
} finally {
  if (context) await context.close();
  if (reviewServer?.listening) {
    reviewServer.closeAllConnections();
    await new Promise(resolve => reviewServer.close(resolve));
  }
  if (path.dirname(path.resolve(temp)) === path.resolve(tmpdir()) && path.basename(temp).startsWith("application-interview-ui-")) {
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
