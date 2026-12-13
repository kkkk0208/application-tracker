import { requestStorageMutation } from "../storageClient.js";
import { categoryLabels, ratingLabels, roundTitle } from "./labels.js";
import { meetingHref } from "./listView.js";
import { transcriptQuestionKey } from "./transcriptQuestions.js";

const unlinked = "未关联投递";
const compare = new Intl.Collator("zh-CN", { numeric: true }).compare;
const normalize = text => String(text ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

export function indexBank(items, recordsById, meetingsById) {
  const companies = new Map();
  const employersByQuestion = new Map();
  const entries = [];
  for (const item of items) {
    if (typeof item?.text !== "string" || !item.text.trim() || typeof item.id !== "string" ||
      !item.id || typeof item.interviewId !== "string" || !item.interviewId) continue;
    const record = recordsById.get(item.recordId);
    const meeting = meetingsById.get(item.interviewId);
    const company = typeof record?.company === "string" ? record.company.trim() : "";
    const companyKey = company ? "company:" + normalize(company) : "unlinked";
    const key = transcriptQuestionKey(item.text) || normalize(item.text);
    const category = Object.hasOwn(categoryLabels, item.category) ? item.category : "other";
    const rating = Object.hasOwn(ratingLabels, item.rating) && item.rating ? item.rating : "unrated";
    const customCategory = category === "other" && typeof item.categoryLabel === "string" ? item.categoryLabel.trim() : "";
    if (!companies.has(companyKey)) companies.set(companyKey, company || unlinked);
    if (company) {
      if (!employersByQuestion.has(key)) employersByQuestion.set(key, new Map());
      employersByQuestion.get(key).set(companyKey, companies.get(companyKey));
    }
    const search = [item.text, item.answerSummary, company || unlinked, record?.role,
      ...(Array.isArray(item.tags) ? item.tags : [])].map(normalize);
    entries.push({ item, record, meeting, company, companyKey, key, category, customCategory, rating, search });
  }
  return { entries, companies, employersByQuestion };
}

export function groupBank(index, { query = "", category = "", rating = "", company = "" } = {}) {
  const term = normalize(query);
  const categories = new Map();
  let occurrences = 0;
  for (const entry of index.entries) {
    if (category && category !== entry.category || rating && rating !== entry.rating || company && company !== entry.companyKey ||
      term && !entry.search.some(text => text.includes(term))) continue;
    const categoryKey = JSON.stringify([entry.category, normalize(entry.customCategory)]);
    if (!categories.has(categoryKey)) categories.set(categoryKey, {
      category: entry.category, title: entry.customCategory || categoryLabels[entry.category], questions: new Map()
    });
    const questions = categories.get(categoryKey).questions;
    if (!questions.has(entry.key)) {
      const employers = index.employersByQuestion.get(entry.key);
      questions.set(entry.key, { text: entry.item.text, companies: employers ? [...employers.values()].sort(compare) : [], entries: [] });
    }
    questions.get(entry.key).entries.push(entry);
    occurrences += 1;
  }
  const order = Object.keys(categoryLabels);
  const groups = [...categories.values()].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || compare(a.title, b.title))
    .map(group => ({ ...group, questions: [...group.questions.values()].sort((a, b) => compare(a.text, b.text)) }));
  return { occurrences, groups };
}

function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text != null) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function field(parent, caption, input) {
  const label = node("label");
  label.append(node("span", caption), input);
  parent.append(label);
}

function select(label, options) {
  const control = node("select");
  control.add(new Option(label, ""));
  for (const [value, text] of options) control.add(new Option(text, value));
  return control;
}

function button(text, click, className) {
  const control = node("button", text, className);
  control.type = "button";
  control.addEventListener("click", click);
  return control;
}

function sourceTitle(entry) {
  return [entry.company || unlinked, entry.record?.role].filter(Boolean).join(" · ");
}

function sourceRow(entry, allowEdits, edit) {
  const row = node("li", null, "qb-source");
  const header = node("div", null, "qb-source-head");
  header.append(node("strong", sourceTitle(entry)), node("span", ratingLabels[entry.rating] || "未评级", "qb-rating"));
  row.append(header);
  if (entry.meeting) {
    row.append(node("p", [roundTitle(entry.meeting), entry.meeting.date].filter(Boolean).join(" · "), "qb-context muted"));
  }
  row.append(node("p", entry.item.answerSummary || "尚未填写回答要点", "qb-answer" + (entry.item.answerSummary ? "" : " muted")));
  const actions = node("div", null, "qb-actions");
  const link = node("a", "查看原面试");
  link.href = meetingHref(entry.item.interviewId);
  link.dataset.route = "";
  actions.append(link);
  if (allowEdits && Number.isSafeInteger(entry.item.version)) {
    const control = button("编辑回答要点", () => edit(entry, control));
    control.dataset.questionId = entry.item.id;
    actions.append(control);
  }
  row.append(actions);
  return row;
}

export function mountQuestionBank(container) {
  const bank = node("section", null, "question-bank");
  bank.setAttribute("aria-label", "面试题库");
  const filters = node("div", null, "qb-filters");
  const search = node("input");
  search.type = "search";
  search.placeholder = "问题、回答要点、公司或岗位";
  const category = select("全部题型", Object.entries(categoryLabels));
  const rating = select("全部评级", [...Object.entries(ratingLabels).filter(([key]) => key), ["unrated", "未评级"]]);
  const company = select("全部公司", []);
  field(filters, "搜索问题或回答要点", search);
  field(filters, "题型", category);
  field(filters, "评级", rating);
  field(filters, "公司", company);
  const summary = node("p", "正在读取题库…", "qb-summary muted");
  summary.setAttribute("aria-live", "polite");
  const feedback = node("p", null, "qb-feedback");
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  const results = node("div", null, "qb-results");
  results.setAttribute("aria-busy", "true");
  bank.append(filters, summary, feedback, results);
  container.replaceChildren(bank);

  let index, active, readOnly = true, loadError = "";
  let data = { items: [], recordsById: new Map(), meetingsById: new Map(), readOnly };
  function report(message) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function draw() {
    for (const control of [search, category, rating, company]) control.disabled = !index || Boolean(loadError);
    if (!index || loadError) {
      results.replaceChildren();
      summary.textContent = loadError || "正在读取题库…";
      results.setAttribute("aria-busy", String(!loadError));
      return;
    }
    const { groups, occurrences } = groupBank(index, {
      query: search.value, category: category.value, rating: rating.value, company: company.value
    });
    const count = groups.reduce((total, group) => total + group.questions.length, 0);
    summary.textContent = `显示 ${count} 道题 · ${occurrences} 条问题记录`;
    const content = document.createDocumentFragment();
    for (const group of groups) {
      const categorySection = node("section", null, "qb-category");
      categorySection.append(node("h2", group.title));
      for (const question of group.questions) {
        const card = node("article", null, "qb-question");
        card.append(node("h3", question.text));
        if (question.companies.length) {
          const employers = node("p", null, "qb-employers muted");
          employers.append(node("strong", "问过的公司"), question.companies.join(" · "));
          card.append(employers);
        }
        const sources = node("ul", null, "qb-sources");
        for (const entry of question.entries) sources.append(sourceRow(entry, !readOnly, editAnswer));
        card.append(sources);
        categorySection.append(card);
      }
      content.append(categorySection);
    }
    if (!count) {
      const hasFilters = search.value.trim() || category.value || rating.value || company.value;
      const empty = node("div", null, "qb-empty");
      empty.append(node("h2", hasFilters ? "没有符合条件的问题" : "题库还没有问题"));
      if (hasFilters) {
        empty.append(button("清除筛选", () => {
          for (const control of [search, category, rating, company]) control.value = "";
          draw();
          search.focus();
        }));
      } else {
        empty.append(node("p", "在面试详情中记录问题后，就可以在这里查看。", "muted"));
      }
      content.append(empty);
    }
    results.replaceChildren(content);
    results.setAttribute("aria-busy", "false");
  }

  function render(next) {
    data = { ...next, meetingsById: next.meetingsById ?? new Map() };
    readOnly = next.readOnly;
    loadError = "";
    index = indexBank(data.items, data.recordsById, data.meetingsById);
    const selected = company.value;
    const previousLabel = company.selectedOptions[0]?.textContent;
    const companies = new Map(index.companies);
    if (selected && !companies.has(selected)) companies.set(selected, previousLabel);
    company.replaceChildren(new Option("全部公司", ""));
    for (const [value, label] of [...companies].sort((a, b) => compare(a[1], b[1]))) company.add(new Option(label, value));
    company.value = selected;
    active?.sync();
    draw();
  }

  function editAnswer(entry, trigger) {
    if (readOnly || loadError || active) return;
    const { item } = entry;
    const dialog = node("dialog", null, "qb-dialog");
    const form = node("form");
    const title = node("h2", "编辑回答要点");
    title.id = "qb-edit-title";
    dialog.setAttribute("aria-labelledby", title.id);
    const head = node("div", null, "dialog-head");
    head.append(title);
    const body = node("div", null, "qb-dialog-body");
    body.append(node("p", item.text, "qb-edit-question"), node("p", sourceTitle(entry), "muted"));
    const answer = node("textarea");
    answer.rows = 6;
    const initial = item.answerSummary ?? "";
    answer.value = initial;
    field(body, "我的回答要点", answer);
    const error = node("p", null, "qb-error");
    error.setAttribute("role", "alert");
    body.append(error);
    const foot = node("div", null, "dialog-foot");
    const cancel = button("取消", () => dialog.close());
    const save = node("button", "保存", "primary");
    save.type = "submit";
    foot.append(cancel, save);
    form.append(head, body, foot);
    dialog.append(form);
    let busy = false;
    function sync() {
      save.disabled = busy || readOnly || Boolean(loadError);
      cancel.disabled = busy;
      answer.readOnly = busy;
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (save.disabled) return;
      const answerSummary = answer.value.trim();
      if (answerSummary === String(initial).trim()) { dialog.close(); return; }
      busy = true;
      sync();
      error.textContent = "";
      try {
        const saved = await requestStorageMutation({
          operation: "question.patch", id: item.id, baseVersion: item.version, changes: { answerSummary }
        });
        if (!loadError && data.items.some(current => current.id === saved.id && current.version < saved.version)) {
          render({ ...data, items: data.items.map(current => current.id === saved.id ? saved : current) });
        }
        if (dialog.open) {
          dialog.close();
          report("回答要点已保存。");
        }
      } catch (failure) {
        error.textContent = failure.message || "保存失败，请稍后重试。";
      } finally {
        busy = false;
        sync();
      }
    });
    dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      dialog.remove();
      active = null;
      if (container.hidden) return;
      const replacement = [...results.querySelectorAll("[data-question-id]")].find(control => control.dataset.questionId === item.id);
      (trigger.isConnected ? trigger : replacement ?? search).focus();
    }, { once: true });
    active = { dialog, sync };
    bank.append(dialog);
    report("");
    dialog.showModal();
    answer.focus();
  }

  search.addEventListener("input", draw);
  for (const control of [category, rating, company]) control.addEventListener("change", draw);
  draw();
  return {
    render,
    close: () => active?.dialog.close(),
    setError(message) {
      loadError = message || "题库读取失败。";
      active?.sync();
      draw();
    }
  };
}
