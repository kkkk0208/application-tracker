import { STATUSES } from "../constants.js";
import { getRecords, saveExistingRecord } from "../storage.js";
import { requestStorageMutation } from "../storageClient.js";
import { listQuestions } from "./storage.js";
import { mountTranscriptView } from "./transcriptView.js";
import { mountReviewView } from "./reviewView.js";
import { formatLabels, languageLabels, outcomeLabels, roundLabels, roundTitle, statusLabels } from "./labels.js";

const categories = { self_intro: "自我介绍", motivation: "求职动机", resume: "简历经历", behavioral: "行为题", technical: "专业题", case: "案例题", english: "英语题", reverse: "反问", other: "其他" };
const ratings = { strong: "亮 · 表现突出", solid: "稳 · 回答扎实", improve: "改 · 可以改进", missed: "漏 · 未答到点" };
const progress = { first: "first_interview", second: "second_interview", final: "final_interview" };
const noteFields = { strengths: "亮点", improvements: "待改进", nextSteps: "下一步" };
const asLines = value => Array.isArray(value) ? value.join("\n") : "";
const readLines = value => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const changesSince = (before, after) => Object.fromEntries(Object.entries(after).filter(([name, value]) =>
  JSON.stringify(before[name]) !== JSON.stringify(value)));

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(label, click, tone = "") {
  const node = element("button", "ie-button " + tone, label);
  node.type = "button";
  node.addEventListener("click", click);
  return node;
}
function section(parent, title) {
  const node = element("section", "ie-card");
  node.append(element("h2", "ie-section-title", title));
  parent.append(node);
  return node;
}
function grid(parent) {
  const node = element("div", "ie-fields");
  parent.append(node);
  return node;
}
function field(parent, label, name, value, options = {}) {
  const wrap = element("label", "ie-field" + (options.wide ? " ie-wide" : ""));
  const caption = element("span", "ie-label", label);
  caption.id = "ie-label-" + name;
  wrap.append(caption);
  let input;
  if (options.choices) {
    input = element("select");
    for (const [key, title] of Object.entries(options.choices)) input.add(new Option(title, key));
  } else if (options.type === "textarea") {
    input = element("textarea");
    input.rows = options.rows || 3;
  } else {
    input = element("input");
    input.type = options.type || "text";
  }
  input.name = name;
  input.setAttribute("aria-labelledby", caption.id);
  input.value = value ?? "";
  input.required = !!options.required;
  if (options.min != null) input.min = options.min;
  if (options.placeholder) input.placeholder = options.placeholder;
  wrap.append(input);
  parent.append(wrap);
  return input;
}
function actions(parent) {
  const row = element("div", "ie-actions");
  parent.append(row);
  return row;
}
function alertLine(parent) {
  const line = element("p", "ie-error");
  line.setAttribute("role", "alert");
  line.hidden = true;
  parent.append(line);
  return message => { line.textContent = message; line.hidden = !message; };
}
function submitBar(form, label, onCancel, onSubmit, safeToEdit) {
  const report = alertLine(form);
  const row = actions(form);
  const save = element("button", "ie-button ie-primary", label);
  save.type = "submit";
  const cancel = button("取消", onCancel);
  row.append(save, cancel);
  let busy = false;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !safeToEdit()) return;
    busy = true;
    cancel.disabled = save.disabled = true;
    report("");
    try { await onSubmit(); }
    catch (error) { report(error.message || "保存失败，请重新核对。"); }
    finally { busy = false; cancel.disabled = save.disabled = false; }
  });
}

function chooseApplication(parent, records, selected) {
  const search = field(parent, "搜索投递记录", "recordSearch", "", { type: "search", placeholder: "按公司或岗位搜索" });
  const select = field(parent, "关联投递", "recordId", "", { choices: {}, wide: true });
  function options(id) {
    const term = search.value.trim().toLocaleLowerCase();
    const items = records.filter(record => record.id === id || [record.company, record.role]
      .some(value => String(value ?? "").toLocaleLowerCase().includes(term)));
    select.replaceChildren(new Option("未关联投递", ""));
    if (id && !records.some(record => record.id === id)) select.add(new Option("原投递已删除", id));
    for (const record of items) select.add(new Option(record.company + " · " + record.role, record.id));
    select.value = id || "";
  }
  options(selected);
  search.addEventListener("input", () => options(select.value));
}

async function offerProgress(meeting, alive) {
  const target = progress[meeting.round];
  if (!target || !meeting.recordId) return "";
  const record = (await getRecords()).find(item => item.id === meeting.recordId);
  if (!alive() || !record || record.status === target) return "";
  const previous = STATUSES.find(status => status.key === record.status)?.label || record.status;
  const prompt = "面试已保存。将「" + record.company + " · " + record.role + "」的投递进度从「" + previous
    + "」同步为「" + roundLabels[meeting.round] + "」？";
  if (window.confirm(prompt)) await saveExistingRecord(record.id, { status: target }, { status: record.status });
  return "";
}

function meetingForm(root, context, alive) {
  const { meeting, recordId, records, round, onBack, onSaved } = context;
  const m = meeting || {};
  const form = element("form", "ie-form");
  form.id = "meetingForm";
  root.append(element("h1", "ie-title", meeting ? "编辑面试" : "新建面试"), form);
  const base = grid(section(form, "投递与轮次"));
  chooseApplication(base, records, meeting ? m.recordId : recordId);
  field(base, "轮次", "round", m.round || round || "first", { choices: roundLabels, required: true });
  field(base, "轮次备注", "roundLabel", m.roundLabel, { placeholder: "如换组复面" });
  if (meeting) field(base, "同轮场次", "roundSeq", m.roundSeq, { type: "number", min: 1, required: true });

  const schedule = grid(section(form, "安排与结果"));
  const date = field(schedule, "日期", "date", m.date, { type: "date" });
  const time = field(schedule, "时间", "time", m.time, { type: "time" });
  const timezone = field(schedule, "时区", "timezone", m.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    { required: true, placeholder: "Asia/Shanghai" });
  field(schedule, "时长（分钟）", "durationMin", m.durationMin, { type: "number", min: 0 });
  field(schedule, "形式", "format", m.format, { choices: { "": "未指定", ...formatLabels } });
  field(schedule, "语言", "language", m.language, { choices: { "": "未指定", ...languageLabels } });
  const status = field(schedule, "面试状态", "status", m.status || "unscheduled", { choices: statusLabels });
  field(schedule, "面试结果", "outcome", m.outcome || "pending", { choices: outcomeLabels });
  let statusEdited = false;
  status.addEventListener("change", () => { statusEdited = true; });
  date.addEventListener("input", () => {
    if (!statusEdited && ["unscheduled", "scheduled"].includes(status.value)) status.value = date.value ? "scheduled" : "unscheduled";
    time.setCustomValidity("");
  });
  time.addEventListener("input", () => time.setCustomValidity(""));
  timezone.addEventListener("input", () => timezone.setCustomValidity(""));
  const notes = grid(section(form, "面试小结"));
  field(notes, "自评", "selfRating", m.selfRating, { choices: { "": "未评分", 1: "1 分", 2: "2 分", 3: "3 分", 4: "4 分", 5: "5 分" } });
  field(notes, "总结", "summary", m.summary, { type: "textarea", wide: true });
  for (const [key, title] of Object.entries(noteFields)) {
    field(notes, title, key, asLines(m[key]), { type: "textarea", placeholder: "每行一条" });
  }
  function values() {
    const data = new FormData(form);
    const draft = {};
    for (const key of ["recordId", "format", "language", "date", "time"]) draft[key] = data.get(key) || null;
    for (const key of ["round", "roundLabel", "timezone", "status", "outcome", "summary"]) draft[key] = data.get(key).trim();
    for (const key of ["selfRating", "durationMin"]) draft[key] = data.get(key) ? Number(data.get(key)) : null;
    for (const key of Object.keys(noteFields)) draft[key] = readLines(data.get(key));
    if (meeting) draft.roundSeq = Number(data.get("roundSeq"));
    return draft;
  }
  const initial = values();
  let submitted = false;
  submitBar(form, "保存面试", onBack, async () => {
    const draft = values();
    if (draft.time && !draft.date) {
      time.setCustomValidity("填写时间前请先选择日期");
      time.reportValidity();
      return;
    }
    const changes = changesSince(initial, draft);
    const saved = meeting ? (Object.keys(changes).length
      ? await requestStorageMutation({ operation: "interview.patch", id: meeting.id, baseVersion: meeting.version, changes }) : meeting)
      : await requestStorageMutation({ operation: "interview.create", draft });
    submitted = true;
    if (!alive()) return;
    let notice = "面试已保存。";
    if (!meeting) {
      try { await offerProgress(saved, alive); }
      catch (error) { notice = "面试已保存。投递进度更新未完成：" + error.message; }
    }
    if (alive()) onSaved(saved, notice);
  }, () => alive() && !submitted);
}

function questionDialog(root, meeting, question, order, refresh, alive) {
  const q = question || {};
  const dialog = element("dialog", "ie-dialog");
  const form = element("form", "ie-question-form");
  form.id = "questionForm";
  const heading = element("h2", "ie-section-title", question ? "编辑问题" : "添加问题");
  heading.id = "ie-question-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  form.append(heading);
  const fields = grid(form);
  field(fields, "问题原文", "text", q.text, { type: "textarea", required: true, wide: true });
  const category = field(fields, "题型", "category", q.category || "other", { choices: categories });
  const custom = field(fields, "自定义题型", "categoryLabel", q.categoryLabel);
  function toggleCustom() { custom.disabled = category.value !== "other"; custom.parentElement.hidden = custom.disabled; }
  toggleCustom();
  category.addEventListener("change", toggleCustom);
  field(fields, "序号", "order", q.order ?? order, { type: "number", required: true });
  field(fields, "回答评级", "rating", q.rating, { choices: { "": "不评", ...ratings } });
  field(fields, "我的回答要点", "answerSummary", q.answerSummary, { type: "textarea", wide: true });
  field(fields, "评级理由", "reason", q.reason, { type: "textarea" });
  field(fields, "改进要点", "betterPoints", asLines(q.betterPoints), { type: "textarea", placeholder: "每行一条" });
  field(fields, "标签", "tags", asLines(q.tags), { type: "textarea", rows: 2, placeholder: "每行一个标签", wide: true });
  function values() {
    const d = new FormData(form);
    return { text: d.get("text").trim(), category: category.value, categoryLabel: custom.disabled ? "" : custom.value.trim(),
      order: Number(d.get("order")), rating: d.get("rating") || null, answerSummary: d.get("answerSummary").trim(),
      reason: d.get("reason").trim(), betterPoints: readLines(d.get("betterPoints")), tags: readLines(d.get("tags")) };
  }
  const initial = values();
  let saving = false;
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  submitBar(form, "保存问题", () => dialog.close(), async () => {
    saving = true;
    try {
      const draft = values();
      if (!draft.text) throw new Error("请填写问题原文。");
      if (question) {
        const changes = changesSince(initial, draft);
        if (Object.keys(changes).length) await requestStorageMutation({ operation: "question.patch", id: q.id, baseVersion: q.version, changes });
      } else {
        await requestStorageMutation({ operation: "question.create", draft: { ...draft, interviewId: meeting.id } });
      }
      if (alive()) dialog.close();
    } finally { saving = false; }
  }, alive);
  dialog.append(form);
  root.append(dialog);
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (alive()) void refresh();
  }, { once: true });
  dialog.showModal();
  form.elements.text.focus();
}

function addFact(list, label, value) {
  if (value == null || value === "") return;
  const row = element("div", "ie-fact");
  row.append(element("dt", "", label), element("dd", "", value));
  list.append(row);
}

function questionsSection(root, meeting, readOnly, alive) {
  const card = section(root, "面试问题");
  const list = element("div", "ie-questions");
  const report = alertLine(card);
  const toolbar = actions(card);
  card.append(list);
  let items = [], questionReadOnly = readOnly;
  const add = button("添加问题", () => {
    if (questionReadOnly) return;
    const next = items.reduce((largest, item) => Math.max(largest, item.order), 0) + 1;
    questionDialog(root, meeting, null, next, refresh, alive);
  });
  async function refresh() {
    try {
      const result = await listQuestions({ interviewId: meeting.id });
      if (!alive()) return;
      questionReadOnly = readOnly || result.readOnly;
      toolbar.replaceChildren();
      if (!questionReadOnly) toolbar.append(add);
      report(result.warning || "");
      items = [...result.items].sort((a, b) => a.order - b.order || String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
      list.replaceChildren();
      if (!items.length) list.append(element("p", "ie-muted", "还没有记录问题。"));
      for (const item of items) {
        const entry = element("article", "ie-question");
        const labels = [categories[item.category] || item.category, item.categoryLabel, ratings[item.rating]].filter(Boolean);
        entry.append(element("small", "ie-muted", labels.join(" · ")), element("h3", "", item.text));
        const facts = element("dl", "ie-q-facts");
        addFact(facts, "我的回答要点", item.answerSummary);
        addFact(facts, "评级理由", item.reason);
        addFact(facts, "改进要点", asLines(item.betterPoints));
        addFact(facts, "标签", Array.isArray(item.tags) ? item.tags.join(" · ") : "");
        if (facts.children.length) entry.append(facts);
        if (!questionReadOnly) {
          const row = actions(entry);
          const remove = button("删除问题", async () => {
            if (!window.confirm("删除这道面试问题及其回答记录？")) return;
            remove.disabled = true;
            try { await requestStorageMutation({ operation: "question.delete", id: item.id, baseVersion: item.version }); await refresh(); }
            catch (error) { report(error.message); }
            finally { remove.disabled = false; }
          }, "ie-danger");
          row.append(button("编辑问题", () => questionDialog(root, meeting, item, item.order, refresh, alive)), remove);
        }
        list.append(entry);
      }
    } catch (error) { if (alive()) report(error.message); }
  }
  refresh();
}

function meetingDetail(root, context, alive) {
  const { meeting: m, records, onEdit, onNew, onSaved, readOnly } = context;
  const record = records.find(item => item.id === m.recordId);
  const header = element("header", "ie-head");
  const top = element("div", "ie-heading");
  top.append(element("p", "ie-muted", record ? record.company + " · " + record.role : "未关联投递"),
    element("h1", "ie-title", roundTitle(m)));
  header.append(top);
  if (record) {
    const link = element("a", "ie-record-link", "查看投递记录");
    link.href = "../records/records.html?recordId=" + encodeURIComponent(record.id);
    header.append(link);
  }
  root.append(header);
  const report = alertLine(root);
  const bar = actions(root);
  if (!readOnly) {
    const remove = button("删除面试", async () => {
      if (!window.confirm("删除这场面试以及所属问题、转写和复盘记录？")) return;
      remove.disabled = true;
      try { await requestStorageMutation({ operation: "interview.delete", id: m.id, baseVersion: m.version }); if (alive()) onSaved(null, "面试已删除。"); }
      catch (error) { if (alive()) report(error.message); }
      finally { remove.disabled = false; }
    }, "ie-danger");
    bar.append(button("编辑面试", () => onEdit(m), "ie-primary"),
      button("再加一场", () => onNew({ recordId: record?.id ?? null, round: m.round })), remove);
  }
  const basic = section(root, "安排与结果");
  const facts = element("dl", "ie-facts");
  addFact(facts, "日期与时间", m.date ? [m.date, m.time].filter(Boolean).join(" ") : "时间待定");
  addFact(facts, "时区", m.timezone);
  addFact(facts, "面试状态", statusLabels[m.status] || m.status);
  addFact(facts, "面试结果", outcomeLabels[m.outcome] || m.outcome);
  if (m.round !== "other") addFact(facts, "轮次备注", m.roundLabel);
  if (m.format) addFact(facts, "形式", formatLabels[m.format] || m.format);
  if (m.language) addFact(facts, "语言", languageLabels[m.language] || m.language);
  if (m.durationMin != null) addFact(facts, "时长", m.durationMin + " 分钟");
  basic.append(facts);
  const notes = section(root, "面试小结");
  const review = element("dl", "ie-q-facts");
  if (m.selfRating != null) addFact(review, "自评", m.selfRating + " / 5");
  addFact(review, "总结", m.summary);
  for (const [key, title] of Object.entries(noteFields)) addFact(review, title, asLines(m[key]));
  notes.append(review.children.length ? review : element("p", "ie-muted", "尚未填写小结。"));
  questionsSection(root, m, readOnly, alive);
  void mountTranscriptView(root, { meeting: m, readOnly, alive, onSaved });
  void mountReviewView(root, { meeting: m, record, readOnly, alive, onSaved });
}

export function mountInterviewEditor(container, options) {
  const context = { records: [], readOnly: false, ...options };
  const root = element("div", "interview-editor");
  container.replaceChildren(root);
  const alive = () => container.firstElementChild === root && root.isConnected;
  root.append(button("返回", context.onBack, "ie-back"));
  if (context.meeting && (context.mode !== "edit" || context.readOnly)) meetingDetail(root, context, alive);
  else if (context.readOnly) root.append(element("p", "ie-muted", "面试数据为只读，请升级扩展后再新建。"));
  else meetingForm(root, context, alive);
}
