import { APPLICATION_TYPES, STORAGE_KEY } from "../constants.js";
import { getRecords } from "../storage.js";
import { listInterviewIndex, listInterviewOverview, listInterviews, listQuestions } from "./storage.js";
import { roundLabels, statusLabels, outcomeLabels, roundTitle } from "./labels.js";
import { visibleMeetings, meetingHref, meetingRow } from "./listView.js";
import { setupHistoryImport } from "./historyImport.js";
import { mountInterviewEditor } from "./editor.js";
import { REVIEW_SETTINGS_KEY } from "./reviewService.js";
import { renderOverview } from "./overviewView.js";
import { mountQuestionBank } from "./questionBank.js";

const el = id => document.getElementById(id);
const listHref = "interviews.html?view=list";
const bank = mountQuestionBank(el("bankView"));
let items = [], recordsById = new Map(), readOnly = true, loaded = false;
let status = "", generation = 0, timer, refreshAfterDialog = false;
let countdownTimer;
let questionView = { interviewId: null, filter: "", expanded: new Set() };
const tabs = new Map();
const advancedIds = ["applicationType", "roundFilter", "outcomeFilter", "dateFrom", "dateTo"];
const viewLinks = document.querySelectorAll(".view-nav [data-view]");
const sharedStorageKeys = [STORAGE_KEY, "interviews", "interviewsSchemaVersion"];
const detailStorageKeys = ["interviewQuestions", "interviewTranscripts", "interviewReviewRuns", REVIEW_SETTINGS_KEY];
const editingActions = ["new", "edit"];

function activeView(params) {
  const view = params.get("view");
  return view === "list" || view === "bank" ? view : "overview";
}

function tell(message = "", error = false) {
  const notice = el("notice");
  notice.textContent = message; notice.hidden = !message; notice.dataset.error = error;
}
function renderList() {
  const filters = { status, query: el("search").value, type: el("applicationType").value, round: el("roundFilter").value,
    outcome: el("outcomeFilter").value, from: el("dateFrom").value, to: el("dateTo").value };
  const filterCount = advancedIds.filter(id => el(id).value !== "").length;
  const filtered = Boolean(status || filters.query.trim() || filterCount);
  const invalidDates = filters.from && filters.to && filters.from > filters.to;
  const visible = invalidDates ? [] : visibleMeetings(items, recordsById, filters);
  for (const [key, button] of tabs) button.setAttribute("aria-pressed", String(status === key));
  el("filtersToggle").textContent = filterCount ? `筛选（${filterCount}）` : "筛选";
  el("clearFilters").hidden = !filtered;
  el("summary").textContent = filtered ? `显示 ${visible.length} 场，共 ${items.length} 场面试` : `共 ${items.length} 场面试`;
  const rows = document.createDocumentFragment();
  for (const item of visible) rows.append(meetingRow(item, recordsById.get(item.recordId), readOnly));
  el("meetingRows").replaceChildren(rows);
  el("listTable").hidden = !visible.length; el("empty").hidden = Boolean(visible.length);
  if (!visible.length) {
    el("emptyTitle").textContent = invalidDates ? "请核对日期范围" : filtered ? "没有符合条件的面试" : "还没有面试";
    el("emptyHelp").textContent = invalidDates ? "结束日期应等于或晚于开始日期。" : filtered ? "可以清除筛选，或更换搜索词。" :
      readOnly ? "当前面试数据为只读。" : "新建一场面试，或从已有投递中选择历史轮次。";
  }
  el("results").setAttribute("aria-busy", "false");
}

function go(href, replace = false) {
  const url = new URL(href, location.href);
  const state = { parent: replace ? history.state?.parent : location.search };
  if (replace) history.replaceState(state, "", url); else history.pushState(state, "", url);
  void showRoute({ focusSection: true }); window.scrollTo(0, 0);
}
function goNew({ recordId = null, round = null } = {}) {
  const params = new URLSearchParams({ action: "new" });
  if (recordId) params.set("recordId", recordId);
  if (round) params.set("round", round);
  go("interviews.html?" + params);
}
function back(fallback) {
  if (history.state?.parent !== undefined) history.back();
  else go(fallback || listHref, true);
}
function missingMeeting() {
  const text = document.createElement("p"); text.textContent = "这场面试已删除或不存在。";
  const link = document.createElement("a"); link.href = listHref; link.textContent = "返回面试列表"; link.dataset.route = "";
  el("editorView").replaceChildren(text, link);
}
function focusDetailSection() {
  const name = location.hash.slice(1);
  if (name !== "transcript" && name !== "review") return;
  const section = el(name);
  const heading = section?.querySelector("h2");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  section.scrollIntoView();
}

async function showRoute({ focusSection = false } = {}) {
  const turn = ++generation;
  clearTimeout(timer);
  clearInterval(countdownTimer);
  refreshAfterDialog = false;
  const params = new URLSearchParams(location.search);
  const id = params.get("interviewId"), action = params.get("action");
  if (questionView.interviewId !== id) questionView = { interviewId: id, filter: "", expanded: new Set() };
  const detail = Boolean(id || action === "new");
  const view = activeView(params);
  const showBank = !detail && view === "bank";
  if (!showBank && !el("bankView").hidden) bank.close();
  el("workspaceView").hidden = detail;
  el("editorView").hidden = !detail;
  el("overviewView").hidden = detail || view !== "overview";
  el("listView").hidden = detail || view !== "list";
  el("bankView").hidden = !showBank;
  el("summary").hidden = view !== "list";
  el("meetingActions").hidden = showBank;
  for (const link of viewLinks) {
    if (view === link.dataset.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  // Detach the previous editor before asynchronous reads so stale callbacks cannot navigate.
  el("editorView").firstElementChild?.dispatchEvent(new Event("interviewviewclose"));
  el("editorView").replaceChildren();
  try {
    const [records, result, questions] = await Promise.all([
      getRecords(),
      id ? listInterviews({ id }) : !detail && view === "overview" ? listInterviewOverview() : listInterviewIndex(),
      showBank ? listQuestions() : null
    ]);
    if (turn !== generation) return;
    recordsById = new Map(records.map(record => [record.id, record]));
    readOnly = result.readOnly || Boolean(questions?.readOnly); loaded = true;
    const warning = result.warning || questions?.warning || "";
    el("schemaWarning").hidden = !warning; el("schemaWarning").textContent = warning;
    el("newMeeting").disabled = el("importMeetings").disabled = readOnly;
    if (!detail) {
      if (showBank) {
        document.title = "题库 · 面试";
        bank.render({ items: questions.items, recordsById, readOnly,
          meetingsById: new Map(result.items.map(item => [item.id, item])) });
      } else if (view === "list") {
        document.title = "面试列表 · Application Tracker";
        items = result.items; renderList();
      } else {
        document.title = "面试 · Application Tracker";
        const updateCountdowns = renderOverview(el("overviewView"), {
          items: result.items, recordsById, readOnly, reviewedIds: new Set(result.reviewedIds)
        });
        countdownTimer = setInterval(updateCountdowns, 60_000);
      }
      return;
    }
    const meeting = id ? result.items.find(item => item.id === id) : null;
    if (id && !meeting) { missingMeeting(); return; }
    const mode = id ? action === "edit" ? "edit" : "detail" : "new";
    const recordId = meeting?.recordId ?? params.get("recordId");
    if (mode === "new" && recordId && !recordsById.has(recordId)) tell("原投递已删除，请重新选择关联投递。", true);
    document.title = `${meeting ? roundTitle(meeting) : "新建面试"} · 面试`;
    mountInterviewEditor(el("editorView"), {
      meeting, recordId: recordsById.has(recordId) ? recordId : null, records, readOnly, mode, questionView,
      round: Object.hasOwn(roundLabels, params.get("round")) ? params.get("round") : "first",
      onNew: goNew, onEdit: item => go(meetingHref(item.id, true)),
      onBack: () => back(mode === "edit" && id ? meetingHref(id) : listHref),
      onSaved: (item, message) => {
        tell(message || (item ? "面试已保存。" : "面试已删除。"));
        // Saving an edit from its detail page should return to that existing entry.
        const parent = history.state?.parent;
        if (item && parent && new URLSearchParams(parent).get("interviewId") === item.id && mode === "edit") history.back();
        else go(item ? meetingHref(item.id) : listHref, true);
      }
    });
    if (focusSection) focusDetailSection();
  } catch (error) {
    if (turn !== generation) return;
    loaded = false; el("results").setAttribute("aria-busy", "false"); tell(error.message, true);
    el("importMeetings").disabled = el("newMeeting").disabled = true;
    if (detail) {
      const link = document.createElement("a"); link.href = listHref; link.textContent = "返回面试列表";
      el("editorView").replaceChildren(link);
    } else if (showBank) bank.setError("题库读取失败");
    else if (view === "list") el("summary").textContent = "面试列表读取失败";
    else el("overviewView").textContent = "面试概览读取失败";
  }
}

for (const [key, label] of Object.entries({ "": "全部", ...statusLabels })) {
  const button = document.createElement("button"); button.type = "button"; button.textContent = label;
  button.addEventListener("click", () => { status = key; if (loaded) renderList(); });
  tabs.set(key, button); el("statusTabs").append(button);
}
function fillSelect(id, all, entries) {
  const select = el(id); select.add(new Option(all, ""));
  for (const [value, label] of entries) select.add(new Option(label, value));
}
fillSelect("applicationType", "全部类型", APPLICATION_TYPES.map(type => [type, type]));
fillSelect("roundFilter", "全部轮次", Object.entries(roundLabels));
fillSelect("outcomeFilter", "全部结果", Object.entries(outcomeLabels));
el("filtersToggle").onclick = () => {
  el("filters").hidden = !el("filters").hidden;
  el("filtersToggle").setAttribute("aria-expanded", String(!el("filters").hidden));
};
for (const id of advancedIds) el(id).addEventListener("change", () => { if (loaded) renderList(); });
el("search").addEventListener("input", () => { if (loaded) renderList(); });
el("clearFilters").onclick = () => {
  for (const id of [...advancedIds, "search"]) el(id).value = "";
  status = ""; renderList();
};
el("newMeeting").onclick = () => { tell(); goNew(); };
el("importMeetings").onclick = setupHistoryImport(message => { tell(message); void showRoute(); });
document.addEventListener("click", event => {
  const link = event.target instanceof Element && event.target.closest("a[data-route]");
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault(); tell(); go(link.href);
});
window.addEventListener("popstate", () => { void showRoute({ focusSection: true }); });
function scheduleRefresh() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (el("editorView").querySelector("dialog[open]")) refreshAfterDialog = true;
    else void showRoute();
  }, 80);
}
el("editorView").addEventListener("close", () => {
  if (refreshAfterDialog) scheduleRefresh();
}, true);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const params = new URLSearchParams(location.search);
  if (editingActions.includes(params.get("action"))) return;
  const sharedChanged = sharedStorageKeys.some(key => key in changes);
  if (params.has("interviewId")) {
    if (el("editorView").querySelector("dialog[open]")) {
      refreshAfterDialog ||= sharedChanged;
      return;
    }
    if (sharedChanged || detailStorageKeys.some(key => key in changes)) scheduleRefresh();
    return;
  }
  if (sharedChanged || activeView(params) !== "list" && "interviewQuestions" in changes) scheduleRefresh();
});
void showRoute({ focusSection: true });
