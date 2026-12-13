import { parseTingwuDocx, MAX_TINGWU_DOCX_BYTES } from "./tingwu.js";
import { parseCaptionText } from "./captions.js";
import { countTranscriptCharacters, getTranscriptCandidates } from "./transcriptQuestions.js";
import { deleteInterviewTranscript, getInterviewTranscript, importInterviewTranscript, updateTranscriptSpeakers } from "./transcriptStorage.js";

const roles = { me: "我", interviewer: "面试官", other: "其他人" };
const sourceLabels = { tingwu: "听悟", capswriter: "CapsWriter", paste: "粘贴文本", other: "转写" };
const fileFormats = new Set(["docx", "txt", "srt", "json"]);
const textLimit = 10 * 1024 * 1024;
const previewLimit = 20;
const detailPageSize = 40;
const replacementNote = "已保存的问题会保留。旧转写的原文定位及基于它的复盘记录会清除。";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, tone = "") {
  const node = element("button", `ie-button ${tone}`.trim(), text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function field(text, input) {
  const label = element("label", "ie-field");
  input.setAttribute("aria-label", text);
  label.append(element("span", "ie-label", text), input);
  return label;
}

function feedback(parent, type = "alert") {
  const node = element("p", type === "alert" ? "ie-error" : "ie-muted");
  node.hidden = true;
  node.setAttribute("role", type);
  parent.append(node);
  return message => { node.textContent = message || ""; node.hidden = !message; };
}

function checkOption(parent, title, onChange) {
  const box = element("input");
  box.type = "checkbox";
  if (onChange) box.addEventListener("change", onChange);
  const label = element("label", "transcript-check");
  label.append(box, element("span", "", title));
  parent.append(label);
  return box;
}

function sectionTitle(parent, title) {
  parent.append(element("h3", "transcript-subtitle", title));
}

function inputFile(id, accept) {
  const input = element("input");
  input.type = "file";
  input.id = id;
  input.accept = accept;
  return input;
}

function timecode(ms) {
  if (ms == null) return "";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const pad = value => String(value).padStart(2, "0");
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${pad(minutes)}:${pad(seconds % 60)}`;
}

function speakerLengths(lines) {
  const lengths = new Map();
  for (const line of lines) if (line.speaker) {
    lengths.set(line.speaker, (lengths.get(line.speaker) || 0) + line.text.length);
  }
  return lengths;
}

function suggestedSpeakerMap(lengths) {
  const suggestions = new Map();
  let largest = "", amount = -1;
  for (const [speaker, length] of lengths) {
    if (/^(?:我|应聘者|候选人|me|candidate)$/i.test(speaker)) suggestions.set(speaker, "me");
    if (/^(?:面试官|interviewer)$/i.test(speaker)) suggestions.set(speaker, "interviewer");
    if (!suggestions.has(speaker) && length > amount) {
      largest = speaker;
      amount = length;
    }
  }
  if (largest && !Array.from(suggestions.values()).includes("me")) suggestions.set(largest, "me");
  return Object.fromEntries(suggestions);
}

function speakerTitle(name, map) {
  if (!name) return "未标注说话人";
  const role = Object.hasOwn(map, name) ? roles[map[name]] : "";
  return role && role !== name ? `${role} · ${name}` : name;
}

function speakerFields(parent, lengths, initial, onChange) {
  const selects = new Map();
  if (!lengths.size) {
    parent.append(element("p", "ie-muted", "文件里未标注说话人。粘贴文本时可用「我：」「面试官：」开头标明身份。"));
  }
  for (const [speaker] of lengths) {
    const select = element("select");
    select.add(new Option("未确认", ""));
    for (const [value, label] of Object.entries(roles)) select.add(new Option(label, value));
    select.value = Object.hasOwn(initial, speaker) ? initial[speaker] : "";
    if (onChange) select.addEventListener("change", onChange);
    selects.set(speaker, select);
    parent.append(field(speaker, select));
  }
  return () => Object.fromEntries([...selects].filter(([, select]) => select.value)
    .map(([speaker, select]) => [speaker, select.value]));
}

function lineList(lines, speakerMap, limit, pageable = false) {
  const root = element("div", "transcript-lines");
  const list = element("ol");
  root.append(list);
  let shown = 0;
  function append(count) {
    const next = lines.slice(shown, shown + count);
    for (const line of next) {
      const item = element("li");
      item.value = line.n;
      const code = timecode(line.startMs);
      const title = [code, speakerTitle(line.speaker, speakerMap)].filter(Boolean).join(" · ");
      item.append(element("b", "transcript-speaker", title), element("p", "transcript-text", line.text));
      list.append(item);
    }
    shown += next.length;
  }
  append(limit);
  if (lines.length > shown && pageable) {
    const more = button("显示更多原文", () => {
      const oldLength = shown;
      append(detailPageSize);
      if (shown === lines.length) more.remove();
      const firstNew = list.children[oldLength];
      firstNew.tabIndex = -1;
      firstNew.focus();
    });
    root.append(more);
  }
  return root;
}

function overview(transcript, speakerCount) {
  const charCount = transcript.charCount ?? countTranscriptCharacters(transcript.lines);
  return [sourceLabels[transcript.source] || sourceLabels.other, transcript.fileName,
    `${transcript.lines.length} 段`, `${speakerCount} 位已标注说话人`, `${charCount} 字`].filter(Boolean).join(" · ");
}

function appendGuide(parent, guide) {
  if (!guide) return;
  const details = element("details", "transcript-guide");
  details.append(element("summary", "", "查看听悟导读"));
  if (guide.keywords.length) details.append(element("p", "ie-muted", guide.keywords.join(" · ")));
  if (guide.fullSummary) {
    sectionTitle(details, "全文摘要");
    details.append(element("p", "transcript-text", guide.fullSummary));
  }
  for (const [title, items, describe] of [
    ["章节速览", guide.chapters, row => [`${timecode(row.startMs)} · ${row.title}`, row.summary]],
    ["发言总结", guide.speakerSummaries, row => [row.speaker, row.summary]],
    ["问答回顾", guide.qaReview, row => [row.question, row.answer]]
  ]) {
    if (!items.length) continue;
    sectionTitle(details, title);
    const list = element("ul", "transcript-guide-list");
    for (const item of items) {
      const [heading, text] = describe(item);
      const line = element("li");
      line.append(element("b", "", heading), element("p", "transcript-text", text));
      list.append(line);
    }
    details.append(list);
  }
  parent.append(details);
}

function modal(root, title) {
  const dialog = element("dialog", "ie-dialog transcript-dialog");
  const heading = element("h2", "ie-section-title", title);
  heading.id = "transcript-dialog-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.append(heading);
  root.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  return dialog;
}

function busyControls(dialog) {
  let busy = false;
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  return async action => {
    if (busy) return;
    busy = true;
    const fieldsets = [...dialog.querySelectorAll("fieldset")];
    for (const fields of fieldsets) fields.disabled = true;
    dialog.setAttribute("aria-busy", "true");
    try { await action(); }
    finally {
      busy = false;
      for (const fields of fieldsets) fields.disabled = false;
      dialog.removeAttribute("aria-busy");
    }
  };
}

function scheduleOptions(parent, suggestions, existing) {
  const members = suggestions || {};
  const hasValues = Boolean(members.date || members.time && existing.date || members.durationMin != null);
  if (!hasValues) return () => ({});
  const section = element("section", "transcript-flow");
  sectionTitle(section, "从转写补填面试安排");
  const controls = {};
  if (members.date || members.time && existing.date) {
    const dateAndTime = [members.date, members.time].filter(Boolean).join(" ");
    controls.schedule = checkOption(section, `使用建议日期与时间 ${dateAndTime}`);
    if (existing.date) section.append(element("p", "ie-muted", "当前安排 " + [existing.date, existing.time].filter(Boolean).join(" ")));
  }
  if (members.durationMin != null) {
    controls.duration = checkOption(section, `使用建议时长约 ${members.durationMin} 分钟`);
  }
  parent.append(section);
  return () => {
    const patch = {};
    if (controls.schedule?.checked) {
      if (members.date) patch.date = members.date;
      if (members.time) patch.time = members.time;
    }
    if (controls.duration?.checked) patch.durationMin = members.durationMin;
    return patch;
  };
}

function candidateOptions(parent) {
  const root = element("section", "transcript-flow");
  const title = element("h3", "transcript-subtitle", "候选问题");
  const list = element("div", "transcript-candidates");
  const extra = element("div");
  root.append(title, list, extra);
  parent.append(root);
  let selected = new Set();
  function refresh(transcript) {
    const candidates = getTranscriptCandidates(transcript);
    const prior = selected;
    selected = new Set();
    for (const candidate of candidates) if (prior.has(candidate.id)) selected.add(candidate.id);
    list.replaceChildren();
    extra.replaceChildren();
    title.textContent = `候选问题（${candidates.length}）`;
    if (!candidates.length) {
      list.append(element("p", "ie-muted", "标注面试官后，带问号的句子会出现在这里。"));
      return;
    }
    if (candidates.some(candidate => candidate.source === "guide")) {
      list.append(element("p", "ie-muted", "导读里的问题可对照原文后勾选。"));
    }
    let shown = 0;
    const more = button("显示更多候选问题", () => { append(20); if (shown >= candidates.length) more.remove(); });
    function append(count) {
      for (const candidate of candidates.slice(shown, shown + count)) {
        const where = candidate.source === "guide" ? "听悟导读" : "原文第 " + candidate.lineRange[0] + " 段";
        const choice = checkOption(list, `${candidate.text} · ${where}`, () => {
          if (choice.checked) selected.add(candidate.id);
          else selected.delete(candidate.id);
        });
        choice.checked = selected.has(candidate.id);
        shown++;
      }
    }
    append(20);
    if (shown < candidates.length) extra.append(more);
  }
  return { refresh, selected: () => [...selected] };
}

function importDialog(root, options, current) {
  const { meeting, alive, onSaved } = options;
  const dialog = modal(root, current.transcript ? "重新导入转写" : "导入转写");
  const form = element("fieldset", "transcript-flow");
  dialog.append(form);
  const result = busyControls(dialog);
  const source = element("select");
  source.add(new Option("选择文件", "file"));
  source.add(new Option("粘贴文本", "paste"));
  const file = inputFile("transcriptMainFile", ".docx,.txt,.srt,.json");
  const guide = inputFile("transcriptGuideFile", ".docx");
  const guideField = field("听悟导读（可选）", guide);
  const fileFields = element("div", "transcript-flow");
  fileFields.append(field("转写文件", file), element("p", "ie-muted", "听悟导入 DOCX 原文，CapsWriter 导入 TXT、SRT 或 JSON。"), guideField);
  const pasted = element("textarea");
  pasted.rows = 7;
  pasted.placeholder = "可以用「我：」「面试官：」开头标明身份";
  const pasteField = field("粘贴转写文本", pasted);
  form.append(field("导入方式", source), fileFields, pasteField);
  const report = feedback(form);
  const preview = element("div", "transcript-flow");
  form.append(preview);
  const actions = element("div", "ie-actions transcript-actions");
  const save = button("保存转写", saveTranscript, "ie-primary");
  form.append(actions);
  let draft, getSpeakers, getSchedule, candidates, replaceAllowed;

  function formatOf(input) { return input.files[0]?.name.split(".").at(-1)?.toLowerCase(); }
  function clearPreview() {
    draft = null; replaceAllowed = null; preview.replaceChildren(); save.hidden = true; parse.hidden = false; report("");
  }
  function updateInputs() {
    pasteField.hidden = source.value !== "paste";
    fileFields.hidden = source.value === "paste";
    if (formatOf(file) !== "docx") guide.value = "";
    guideField.hidden = formatOf(file) !== "docx";
    clearPreview();
  }
  source.addEventListener("change", updateInputs);
  file.addEventListener("change", updateInputs);
  guide.addEventListener("change", clearPreview);
  pasted.addEventListener("input", clearPreview);
  const parse = button("预览转写", () => void result(async () => {
    clearPreview();
    try {
      let transcript;
      if (source.value === "paste") {
        if (new Blob([pasted.value]).size > textLimit) throw new Error("粘贴文本超过 10 MB，请选择所需的范围再粘贴");
        transcript = { ...parseCaptionText("paste", "paste", pasted.value), source: "paste", fileName: "", fileFormat: "paste" };
      } else {
        const original = file.files[0];
        const format = formatOf(file);
        if (!original || !fileFormats.has(format)) throw new Error("请选择 DOCX、TXT、SRT 或 JSON 转写文件");
        const guideFile = guide.files[0];
        if (format === "docx") {
          if ([original, guideFile].some(item => item?.size > MAX_TINGWU_DOCX_BYTES)) throw new Error("每份听悟 DOCX 文件不能超过 10 MB");
          if (guideFile && formatOf(guide) !== "docx") throw new Error("听悟导读须为 DOCX 文件");
          const [originalBytes, guideBytes] = await Promise.all([original.arrayBuffer(), guideFile?.arrayBuffer()]);
          transcript = { ...await parseTingwuDocx(originalBytes, guideBytes), source: "tingwu", fileName: original.name, fileFormat: format };
        } else {
          if (original.size > textLimit) throw new Error("每份文本转写文件不能超过 10 MB");
          transcript = { ...parseCaptionText("capswriter", format, await original.text()), source: "capswriter", fileName: original.name, fileFormat: format };
        }
      }
      if (alive() && dialog.open) renderPreview(transcript);
    } catch (error) { if (alive() && dialog.open) report(error.message); }
  }), "ie-primary");
  actions.append(button("取消", () => dialog.close()), parse, save);
  updateInputs();
  dialog.showModal();

  function renderPreview(transcript) {
    if (!transcript.lines.length) throw new Error("没有找到可导入的转写内容");
    const lengths = speakerLengths(transcript.lines);
    const lines = element("div");
    const speakerSection = element("section", "transcript-flow");
    const previewHeading = element("h3", "transcript-subtitle", "预览原文");
    previewHeading.tabIndex = -1;
    preview.append(previewHeading);
    preview.append(element("p", "ie-muted", overview(transcript, lengths.size)), lines);
    sectionTitle(speakerSection, "确认说话人");
    if (lengths.size) speakerSection.append(element("p", "ie-muted", "保存前请核对「我」和「面试官」的标注。"));
    preview.append(speakerSection);
    getSpeakers = speakerFields(speakerSection, lengths, suggestedSpeakerMap(lengths), refresh);
    getSchedule = scheduleOptions(preview, transcript.suggestions, meeting);
    appendGuide(preview, transcript.guide);
    candidates = candidateOptions(preview);
    if (current.transcript) {
      const confirmation = element("div", "transcript-flow");
      confirmation.append(element("p", "ie-muted", replacementNote));
      replaceAllowed = checkOption(confirmation, "确认替换已保存的转写", () => { save.disabled = !replaceAllowed.checked; });
      preview.append(confirmation);
    }
    draft = transcript;
    parse.hidden = true;
    save.hidden = false;
    save.disabled = Boolean(replaceAllowed && !replaceAllowed.checked);
    refresh();
    previewHeading.focus();
    function refresh() {
      const speakerMap = getSpeakers();
      lines.replaceChildren(lineList(transcript.lines, speakerMap, previewLimit));
      if (transcript.lines.length > previewLimit) {
        lines.append(element("p", "ie-muted", "预览显示前 20 段，保存后可查看完整原文。"));
      }
      candidates.refresh({ ...transcript, speakerMap });
    }
  }

  function saveTranscript() {
    if (!draft || replaceAllowed && !replaceAllowed.checked) return;
    return result(async () => {
      report("");
      try {
        const { source, fileName, fileFormat, lines, guide } = draft;
        const saved = await importInterviewTranscript({
          interviewId: meeting.id, baseVersion: meeting.version, expectedTranscriptVersion: current.transcriptVersion,
          transcript: { source, fileName, fileFormat, lines, guide, speakerMap: getSpeakers() },
          schedule: getSchedule(), questionIds: candidates.selected()
        });
        if (!alive()) return;
        dialog.close();
        onSaved(saved.interview, saved.questionsAdded ? `已保存转写和 ${saved.questionsAdded} 道问题。` : "已保存转写。");
      } catch (error) {
        report(error.message);
        form.querySelector(".ie-error")?.scrollIntoView({ block: "nearest" });
      }
    });
  }
}

function editSpeakers(root, { meeting, alive, onSaved }, current) {
  const dialog = modal(root, "编辑说话人");
  const fields = element("fieldset", "transcript-flow");
  dialog.append(fields);
  const result = busyControls(dialog);
  const original = current.transcript;
  const choices = speakerFields(fields, speakerLengths(original.lines), original.speakerMap);
  const report = feedback(fields);
  const actions = element("div", "ie-actions");
  actions.append(button("取消", () => dialog.close()), button("保存说话人", () => void result(async () => {
    try {
      const saved = await updateTranscriptSpeakers({ interviewId: meeting.id, baseVersion: meeting.version,
        expectedTranscriptVersion: current.transcriptVersion, speakerMap: choices() });
      if (!alive()) return;
      dialog.close();
      onSaved(saved.interview, "已保存说话人。");
    } catch (error) { report(error.message); }
  }), "ie-primary"));
  fields.append(actions);
  dialog.showModal();
}

export async function mountTranscriptView(root, options) {
  const { meeting, readOnly, alive, onSaved } = options;
  const card = element("section", "ie-card transcript-card");
  card.id = "transcript";
  const header = element("div", "ie-head");
  header.append(element("h2", "ie-section-title", "转写"));
  card.append(header);
  const report = feedback(card);
  const content = element("div", "transcript-flow");
  content.append(element("p", "ie-muted", "正在读取转写…"));
  card.append(content);
  root.append(card);
  try {
    const current = await getInterviewTranscript(meeting.id);
    if (!alive()) return;
    content.replaceChildren();
    if (current.warning) content.append(element("p", "ie-muted", current.warning));
    const transcript = current.transcript;
    if (!readOnly && !current.readOnly) {
      header.append(button(transcript ? "重新导入转写" : "导入转写", () => importDialog(root, options, current), "ie-primary"));
    }
    if (!transcript) {
      if (!current.warning) content.append(element("p", "ie-muted", "尚无转写。"));
      return;
    }
    const lengths = speakerLengths(transcript.lines);
    content.append(element("p", "ie-muted", overview(transcript, lengths.size)));
    if (!readOnly && !current.readOnly) {
      const actions = element("div", "ie-actions");
      if (lengths.size) actions.append(button("编辑说话人", () => editSpeakers(root, options, current)));
      const remove = button("删除转写", async () => {
        if (!window.confirm("删除已保存的转写？" + replacementNote)) return;
        remove.disabled = true;
        try {
          const saved = await deleteInterviewTranscript({ interviewId: meeting.id, baseVersion: meeting.version,
            expectedTranscriptVersion: current.transcriptVersion });
          if (alive()) onSaved(saved.interview, "已删除转写。");
        } catch (error) { report(error.message); }
        finally { remove.disabled = false; }
      }, "ie-danger");
      actions.append(remove);
      content.append(actions);
    }
    const original = element("details", "transcript-guide");
    original.append(element("summary", "", "查看转写原文"), lineList(transcript.lines, transcript.speakerMap, previewLimit, true));
    content.append(original);
    appendGuide(content, transcript.guide);
  } catch (error) {
    if (!alive()) return;
    content.replaceChildren();
    report(error.message);
  }
}
