import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); }
catch { playwright = require(path.join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")); }
const root = path.resolve(import.meta.dirname, "..");
const artifacts = process.env.INTERVIEW_TEST_ARTIFACTS || await mkdtemp(path.join(tmpdir(), "application-interview-screenshots-"));
const temp = await mkdtemp(path.join(tmpdir(), "application-interview-ui-"));
const extension = path.join(temp, "extension");
let context;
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
  const defaultChannel = process.platform === "win32" ? "chrome" : "chromium";
  const browserChoice = process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : { channel: defaultChannel };
  const args = ["--enable-unsafe-extension-debugging"];
  if (browserChoice.channel === "chromium") args.push(`--disable-extensions-except=${extension}`, `--load-extension=${extension}`);
  context = await playwright.chromium.launchPersistentContext(path.join(temp, "profile"), {
    ...browserChoice, args, headless: true, ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1280, height: 860 }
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
    await page.goto(interviewsUrl);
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
  async function addQuestion(text) {
    await button("添加问题").click();
    const form = questionForm();
    await field("问题原文", form).fill(text);
    await field("题型", form).selectOption("behavioral");
    await field("我的回答要点", form).fill("先确认范围，再整理结果");
    await form.getByRole("button", { name: "保存问题" }).click();
    await page.getByRole("heading", { name: text, exact: true }).waitFor();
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
  await page.goto(interviewsUrl);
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
    await page.goto(interviewsUrl);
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
  if (path.dirname(path.resolve(temp)) === path.resolve(tmpdir()) && path.basename(temp).startsWith("application-interview-ui-")) {
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
