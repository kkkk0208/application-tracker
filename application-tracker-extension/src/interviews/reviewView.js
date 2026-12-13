import { requestInterviewReview, reviewEndpointPermission, REVIEW_JD_LIMIT } from "./reviewService.js";
import { getInterviewTranscript } from "./transcriptStorage.js";
import {
  applyReview, finishReview, getReviewContext, getReviewSettings, getReviewUndoInfo, previewReviewSend,
  saveReviewSettings, startReview, undoReview
} from "./reviewClient.js";

const categories = {
  self_intro: "自我介绍", motivation: "求职动机", resume: "简历经历", behavioral: "行为题",
  technical: "专业题", case: "案例题", english: "英语题", reverse: "反问", other: "其他"
};
const ratings = { "": "不评", strong: "亮 · 表现突出", solid: "稳 · 回答扎实", improve: "改 · 可以改进", missed: "漏 · 未答到点" };
const overallLabels = { strengths: "亮点", improvements: "待改进", nextSteps: "下一步" };

function node(tag, text, className) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text != null) result.textContent = text;
  return result;
}
function button(text, action, tone = "") {
  const result = node("button", text, `ie-button ${tone}`.trim());
  result.type = "button";
  result.addEventListener("click", action);
  return result;
}
function field(parent, title, value, { type = "text", options, wide = false, placeholder } = {}) {
  const label = node("label", null, wide ? "ie-field review-wide" : "ie-field");
  const input = node(options ? "select" : type === "textarea" ? "textarea" : "input");
  if (options) {
    for (const [key, text] of Object.entries(options)) input.add(new Option(text, key));
  } else if (input.tagName === "TEXTAREA") input.rows = 3;
  else input.type = type;
  if (placeholder) input.placeholder = placeholder;
  input.value = value ?? "";
  label.append(node("span", title, "ie-label"), input);
  parent.append(label);
  return input;
}
function checkbox(parent, title) {
  const label = node("label", null, "review-check");
  const input = node("input");
  input.type = "checkbox";
  label.append(input, node("span", title));
  parent.append(label);
  return input;
}
function feedback(parent, status = false) {
  const area = node("p", null, status ? "ie-muted" : "ie-error");
  area.hidden = true;
  area.setAttribute("role", status ? "status" : "alert");
  parent.append(area);
  return message => { area.textContent = message || ""; area.hidden = !message; };
}
function modal(root, title) {
  const dialog = node("dialog", null, "ie-dialog review-dialog");
  const heading = node("h2", title, "ie-section-title");
  heading.id = "review-dialog-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  const content = node("div", null, "review-content");
  dialog.append(heading, content);
  root.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  return { dialog, heading, content };
}
const row = () => node("div", null, "ie-actions review-actions");
const lineItems = value => value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);

function settingsDialog(root, refresh, alive) {
  const { dialog, content } = modal(root, "复盘 AI 设置");
  const loading = feedback(content, true);
  loading("正在读取设置…");
  dialog.showModal();
  void getReviewSettings().then(settings => {
    if (!alive() || !dialog.open) return;
    content.replaceChildren(node("p", "面试复盘使用这里单独保存的服务地址、模型和密钥。", "ie-muted"));
    const form = node("form", null, "review-form");
    const enabled = checkbox(form, "启用 AI 面试复盘");
    enabled.checked = settings.enabled;
    const fields = node("div", null, "review-settings-grid");
    form.append(fields);
    const address = field(fields, "Base URL", settings.baseUrl, { type: "url", placeholder: "https://api.example.com/v1", wide: true });
    const model = field(fields, "模型", settings.model, { placeholder: "服务提供的模型名称" });
    const key = field(fields, "API Key", settings.apiKey, { type: "password" });
    key.autocomplete = "new-password";
    key.spellcheck = false;
    const report = feedback(form);
    const actions = row();
    const save = node("button", "保存设置", "ie-button ie-primary");
    save.type = "submit";
    const cancel = button("取消", () => dialog.close());
    actions.append(cancel, save);
    form.append(actions);
    content.append(form);
    let saving = false;
    dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (saving) return;
      saving = true; save.disabled = cancel.disabled = true; report("");
      try {
        await saveReviewSettings({ enabled: enabled.checked, baseUrl: address.value.trim(), model: model.value.trim(), apiKey: key.value.trim() });
        if (alive()) { dialog.close(); void refresh(); }
      } catch (error) { if (alive() && dialog.open) report(error.message); }
      finally { saving = false; save.disabled = cancel.disabled = false; }
    });
  }).catch(error => {
    if (!alive() || !dialog.open) return;
    content.replaceChildren();
    feedback(content)(error.message);
    content.append(button("关闭", () => dialog.close()));
  });
}

function evidenceDetails(range, locator, load) {
  const details = node("details", null, "review-evidence");
  details.append(node("summary", "查看" + locator));
  details.addEventListener("toggle", async () => {
    if (!details.open || details.children.length > 1) return;
    const text = node("p", "正在读取原文…", "review-evidence-text");
    details.append(text);
    try {
      const lines = await load();
      if (!lines) { text.textContent = "原转写已变化。"; return; }
      const end = Math.min(range[1], range[0] + 11);
      text.textContent = lines.slice(range[0] - 1, end).map(line =>
        `【${line.n}】${line.speaker ? line.speaker + " · " : ""}${line.text}`).join("\n");
      if (end < range[1]) text.append("\n其余段落可在完整转写中查看。");
    } catch (error) { text.textContent = error.message; }
  });
  return details;
}

function questionEditor(container, item, index, onSelection, loadEvidence) {
  const card = node("section", null, "review-item");
  card.dataset.reviewCandidate = String(index);
  const chosen = checkbox(card, `写入问题 ${index + 1}`);
  chosen.addEventListener("change", onSelection);
  const range = item.lineRange;
  const locator = range[0] === range[1] ? `转写第 ${range[0]} 段` : `转写第 ${range[0]}–${range[1]} 段`;
  const reference = node("p", locator, "review-citation");
  if (item.uncertain) reference.append(" · ", node("span", "待核对", "review-uncertain"));
  card.append(reference, evidenceDetails(range, locator, loadEvidence));
  const fields = node("div", null, "review-item-fields");
  const question = field(fields, "问题", item.question, { type: "textarea", wide: true });
  const category = field(fields, "题型", item.category, { options: categories });
  const rating = field(fields, "回答评级", item.rating, { options: ratings });
  const categoryLabel = field(fields, "自定义题型", "", { wide: true });
  const toggleCategory = () => { categoryLabel.parentElement.hidden = category.value !== "other"; };
  category.addEventListener("change", toggleCategory);
  toggleCategory();
  const answer = field(fields, "我的回答要点", item.answerSummary, { type: "textarea", wide: true });
  const reason = field(fields, "评级理由", item.reason, { type: "textarea" });
  const better = field(fields, "改进要点（每行一条）", item.betterPoints.join("\n"), { type: "textarea" });
  card.append(fields);
  container.append(card);
  return {
    chosen,
    decision() {
      const changes = { question: question.value.trim(), category: category.value, rating: rating.value || null,
        answerSummary: answer.value.trim(), reason: reason.value.trim(), betterPoints: lineItems(better.value) };
      if (!changes.question) throw new Error(`请填写第 ${index + 1} 道所选问题的原文。`);
      if (category.value === "other" && categoryLabel.value.trim()) changes.categoryLabel = categoryLabel.value.trim();
      return { index, changes };
    }
  };
}

function resultPreview(view, ctx, run, stale) {
  const { dialog, heading, content } = view;
  const { meeting, alive, onSaved, readOnly } = ctx;
  heading.textContent = "复盘预览";
  content.replaceChildren();
  const applied = run.acceptedIds?.length > 0;
  let canApply = !readOnly && !stale && !applied;
  const explanation = applied ? "这次结果已经处理过。"
    : stale ? "发送后面试或问题已变化。可以查看这次结果，重新生成后可写入。"
    : "勾选要写入的问题或小结。已有的手动记录和你改过的内容会保留。";
  const explanationLine = node("p", explanation, "ie-muted");
  content.append(explanationLine);
  const choices = node("fieldset", null, "review-result");
  choices.disabled = !canApply;
  content.append(choices);
  let evidence;
  const loadEvidence = () => evidence ??= getInterviewTranscript(meeting.id).then(({ transcript }) =>
    transcript?.id === run.transcriptId ? transcript.lines : null);
  const forms = run.output.questions.map((item, index) => questionEditor(choices, item, index, update, loadEvidence));
  if (!forms.length) choices.append(node("p", "这次复盘未提取到问题。", "ie-muted"));
  const overall = node("section", null, "review-item");
  const takeOverall = checkbox(overall, "写入复盘小结");
  const overallContent = node("dl");
  for (const [key, label] of Object.entries(overallLabels)) {
    overallContent.append(node("dt", label), node("dd", run.output.overall[key].join("\n") || "—"));
  }
  overall.append(overallContent);
  choices.append(overall);
  takeOverall.addEventListener("change", update);
  const report = feedback(content);
  const actions = row();
  const close = button("关闭预览", () => dialog.close());
  const apply = button("写入所选内容", write, "ie-primary");
  if (canApply) actions.append(close, apply);
  else actions.append(close);
  content.append(actions);
  let writing = false;
  dialog.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
  update();
  dialog.scrollTop = 0;
  heading.tabIndex = -1;
  if (dialog.open) heading.focus({ preventScroll: true });

  function update() { apply.disabled = writing || !canApply || !(takeOverall.checked || forms.some(item => item.chosen.checked)); }
  async function write() {
    if (apply.disabled) return;
    writing = true; close.disabled = true; update(); report("");
    let requested = false;
    try {
      const questions = forms.filter(item => item.chosen.checked).map(item => item.decision());
      requested = true;
      const result = await applyReview({ interviewId: meeting.id, runId: run.id, questions, overall: takeOverall.checked });
      if (!alive() || !dialog.open) return;
      if (result.added || result.updated || result.overallApplied) {
        const saved = [result.added && `新增 ${result.added} 道问题`, result.updated && `更新 ${result.updated} 道问题`,
          result.overallApplied && "写入小结", result.skipped && `跳过 ${result.skipped} 道问题`].filter(Boolean).join("，");
        dialog.close(); onSaved(meeting, saved + "。");
      } else report("所选内容已存在或没有可写入的改动。");
    } catch (error) {
      if (!alive() || !dialog.open) return;
      report(error.message);
      if (requested) {
        const current = await getReviewContext(meeting.id).catch(() => null);
        if (alive() && dialog.open && current && (current.readOnly || current.stale || current.latestRun?.id !== run.id)) {
          canApply = false;
          choices.disabled = true;
          explanationLine.textContent = "面试或复盘记录已变化。可以核对本次草稿，重新生成后可写入。";
        }
      }
    }
    finally { writing = false; close.disabled = false; update(); }
  }
}

function sendDialog(root, ctx) {
  const view = modal(root, "生成 AI 复盘");
  const { dialog, content } = view;
  const { meeting, record, alive, refresh } = ctx;
  const choices = node("div", null, "review-form");
  const mask = checkbox(choices, "将说话人姓名替换为通用身份");
  mask.checked = true;
  const jd = checkbox(choices, "附上 JD 摘要");
  const summary = field(choices, "发送的 JD 摘要", typeof record?.jdText === "string" ? record.jdText.slice(0, 2000) : "", { type: "textarea" });
  summary.maxLength = REVIEW_JD_LIMIT;
  summary.parentElement.hidden = true;
  content.append(choices);
  const body = node("section", null, "review-preview");
  body.hidden = true;
  const report = feedback(content), status = feedback(content, true);
  content.append(body);
  const actions = row();
  const close = button("取消", () => dialog.close());
  const preview = button("预览发送内容", prepare);
  const send = button("确认发送", sendConfirmed, "ie-primary");
  const stop = button("停止生成", () => { controller?.abort(); stop.disabled = true; status("正在停止…"); });
  send.hidden = stop.hidden = true;
  actions.append(close, preview, send, stop);
  content.append(actions);
  let prepared = null, previewing = false, controller = null, revision = 0;
  const editable = () => dialog.open && alive();
  dialog.addEventListener("cancel", event => {
    if (controller) { event.preventDefault(); if (!stop.disabled) stop.click(); }
  });
  dialog.addEventListener("close", () => { controller?.abort(); if (alive()) void refresh(); });
  const abortOnLeave = () => controller?.abort();
  const onEditorClose = () => {
    abortOnLeave();
    removeLeaveListeners();
  };
  function removeLeaveListeners() {
    window.removeEventListener("pagehide", abortOnLeave);
    root.removeEventListener("interviewviewclose", onEditorClose);
  }
  window.addEventListener("pagehide", abortOnLeave, { once: true });
  root.addEventListener("interviewviewclose", onEditorClose, { once: true });
  dialog.addEventListener("close", removeLeaveListeners, { once: true });
  for (const input of [mask, jd, summary]) input.addEventListener("input", invalidate);
  dialog.showModal();
  function options() {
    return { interviewId: meeting.id, includeJd: jd.checked, jdSummary: jd.checked ? summary.value.trim() : "", maskNames: mask.checked };
  }
  function invalidate() {
    revision++;
    prepared = null;
    body.hidden = send.hidden = true;
    summary.parentElement.hidden = !jd.checked;
    report(""); status("");
  }
  async function prepare() {
    if (previewing || controller) return;
    invalidate();
    const stamp = revision;
    const input = options();
    previewing = true;
    preview.disabled = true;
    status("正在准备预览…");
    try {
      const value = await previewReviewSend(input);
      if (!editable() || stamp !== revision) return;
      prepared = { ...value, input };
      body.replaceChildren(node("h3", "发送内容预览"),
        node("p", `目标服务 ${value.endpoint}`, "ie-muted"),
        node("p", `模型 ${value.model} · 转写 ${value.charCount} 字`, "ie-muted"),
        node("pre", value.preview));
      const system = value.messages?.find(message => message.role === "system");
      if (system) {
        const details = node("details");
        details.append(node("summary", "查看随请求发送的系统提示"), node("pre", system.content));
        body.append(details);
      }
      body.hidden = send.hidden = false;
    } catch (error) { if (editable() && stamp === revision) report(error.message); }
    finally {
      preview.disabled = false;
      previewing = false;
      if (editable() && stamp === revision) status("");
    }
  }
  async function sendConfirmed() {
    if (controller || !prepared) return;
    const reviewed = prepared;
    const active = new AbortController();
    controller = active;
    try {
      // Permission requests must be made in the user's Confirm Send gesture.
      const origin = reviewEndpointPermission({ baseUrl: reviewed.endpoint });
      const permission = chrome.permissions.request({ origins: [origin] });
      mask.disabled = jd.disabled = summary.disabled = true;
      close.disabled = preview.disabled = send.disabled = true;
      stop.hidden = stop.disabled = false;
      report(""); status("正在请求发送权限…");
      if (!await permission) throw new Error("未授予此 AI 服务的访问权限。");
      if (active.signal.aborted || !editable()) return;

      const { run, settings, payload } = await startReview({ ...reviewed.input, previewToken: reviewed.previewToken });
      if (!editable()) active.abort();
      let output, failure;
      if (!active.signal.aborted) {
        status("AI 正在生成复盘…");
        try { output = await requestInterviewReview(settings, payload, { signal: active.signal }); }
        catch (error) { failure = error; }
      }
      stop.hidden = stop.disabled = true;
      const state = active.signal.aborted ? "cancelled" : failure ? "failed" : "succeeded";
      const result = await finishReview({ interviewId: meeting.id, runId: run.id, status: state,
        ...(state === "succeeded" ? { output } : {}) });
      if (!editable()) return;
      if (result.discarded) throw new Error("面试、转写或复盘运行已变化，已丢弃本次结果。");
      if (state === "cancelled") { status("已停止生成。"); return; }
      if (state === "failed" || !result.run?.output) throw failure || new Error("复盘结果未通过校验，请重新生成。");
      resultPreview(view, ctx, result.run, result.stale);
    } catch (error) { if (editable() && !active.signal.aborted) { report(error.message); status(""); } }
    finally {
      controller = null;
      if (editable() && active.signal.aborted) status("已停止生成。");
      mask.disabled = jd.disabled = summary.disabled = false;
      close.disabled = preview.disabled = send.disabled = false;
      stop.hidden = true;
    }
  }
}

export async function mountReviewView(root, options) {
  const { meeting, alive, readOnly, onSaved } = options;
  const card = node("section", null, "ie-card review-card");
  card.id = "review";
  const header = node("header", null, "ie-head");
  header.append(node("h2", "AI 面试复盘", "ie-section-title"));
  const status = node("p", "正在读取复盘…", "ie-muted");
  const actions = node("div", null, "ie-actions");
  card.append(header, status, actions);
  const report = feedback(card);
  root.append(card);
  let refreshVersion = 0;
  let undoing = false;
  const refresh = async () => {
    const revision = ++refreshVersion;
    try {
      const current = await getReviewContext(meeting.id);
      const readonlyContext = readOnly || current.readOnly;
      const undo = readonlyContext ? null : await getReviewUndoInfo(meeting.id);
      if (!alive() || revision !== refreshVersion) return;
      actions.replaceChildren();
      report(current.warning || "");
      const run = current.latestRun;
      const prior = { running: "正在生成复盘", succeeded: "可以查看最近一次复盘", cancelled: "上一次复盘已停止", failed: "上一次复盘未完成" };
      status.textContent = !current.enabled ? "复盘 AI 未启用。" : !current.hasTranscript ? "导入转写后即可生成复盘。"
        : [prior[run?.status], "可以生成 AI 复盘。"].find(Boolean);
      const ctx = { ...options, refresh, readOnly: readonlyContext };
      if (!readonlyContext) {
        actions.append(button("复盘 AI 设置", () => settingsDialog(root, refresh, alive)));
        const generate = button("生成 AI 复盘", () => sendDialog(root, ctx), "ie-primary");
        generate.disabled = !current.enabled || !current.hasTranscript;
        actions.append(generate);
      }
      if (run?.output) actions.append(button("查看最近复盘", () => {
        const view = modal(root, "复盘预览");
        resultPreview(view, ctx, run, current.stale);
        view.dialog.showModal();
      }));
      if (undo?.runId) actions.append(button("撤销上次复盘写入", async () => {
        if (undoing || !window.confirm("撤销这次复盘写入的问题与小结？")) return;
        undoing = true;
        try {
          await undoReview({ interviewId: meeting.id, runId: undo.runId });
          if (alive()) onSaved(meeting, "已撤销上次复盘写入。");
        } catch (error) { if (alive()) report(error.message); }
        finally { undoing = false; }
      }));
    } catch (error) {
      if (alive() && revision === refreshVersion) { status.textContent = "复盘设置读取失败。"; report(error.message); }
    }
  };
  await refresh();
}
