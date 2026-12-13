import { listInterviewImportCandidates, importInterviewsFromRecords } from "./sync.js";
import { roundTitle } from "./labels.js";
import { getRecords } from "../storage.js";

const decisions = { happened: "举行了", not_yet: "还没举行", cancelled: "取消了", skip: "跳过" };
function addChoices(select, placeholder) {
  select.add(new Option(placeholder, ""));
  for (const [key, label] of Object.entries(decisions)) select.add(new Option(label, key));
}

export function setupHistoryImport(onComplete) {
  const dialog = document.getElementById("historyDialog");
  const el = id => dialog.querySelector("#" + id);
  const all = el("allCandidates"), bulk = el("bulkHeld"), confirm = el("confirmHistory");
  const feedback = el("historyFeedback"), options = el("candidates"), info = el("selectionInfo");
  let rows = [], revision = 0, saving = false;
  addChoices(bulk, "为选中项设置…");

  function update() {
    const selected = rows.filter(row => row.check.checked);
    all.checked = rows.length > 0 && selected.length === rows.length;
    all.indeterminate = selected.length > 0 && selected.length < rows.length;
    all.disabled = saving;
    bulk.disabled = saving || !selected.length;
    for (const row of rows) {
      row.check.disabled = saving;
      row.choice.disabled = saving || !row.check.checked;
    }
    const pending = selected.filter(row => !row.choice.value).length;
    info.textContent = rows.length ? `已选 ${selected.length} / ${rows.length}${pending ? " · " + pending + " 场待确认" : ""}` : "";
    confirm.disabled = saving || !selected.length || pending > 0;
    el("closeHistory").disabled = el("cancelHistory").disabled = saving;
  }

  all.addEventListener("change", () => { for (const row of rows) row.check.checked = all.checked; update(); });
  bulk.addEventListener("change", () => {
    if (bulk.value) for (const row of rows) if (row.check.checked) row.choice.value = bulk.value;
    bulk.value = ""; update();
  });
  el("closeHistory").onclick = el("cancelHistory").onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => { revision++; });
  confirm.addEventListener("click", async () => {
    if (confirm.disabled) return;
    const chosen = rows.filter(row => row.check.checked).map(({ candidate, choice }) => ({ ...candidate, held: choice.value }));
    saving = true; feedback.textContent = "正在保存…"; update();
    try {
      const { created, skipped } = await importInterviewsFromRecords(chosen);
      dialog.close();
      onComplete(`已导入 ${created} 场面试。${skipped ? "另有 " + skipped + " 场已跳过或已处理。" : ""}`);
    } catch (error) { feedback.textContent = error.message; }
    finally { saving = false; update(); }
  });

  return async function openHistoryImport() {
    if (dialog.open) return;
    const current = ++revision;
    rows = []; options.replaceChildren(); bulk.value = "";
    feedback.textContent = "正在读取历史投递…"; el("bulkChoices").hidden = true; update();
    dialog.showModal();
    try {
      const [preview, records] = await Promise.all([listInterviewImportCandidates(), getRecords()]);
      if (revision !== current || !dialog.open) return;
      const byId = new Map(records.map(record => [record.id, record]));
      feedback.textContent = preview.warning || (preview.items.length ? "" : "没有可导入的历史轮次。");
      if (preview.readOnly) return;
      const fragment = document.createDocumentFragment();
      rows = preview.items.map(candidate => {
        const record = byId.get(candidate.recordId);
        const row = document.createElement("div"); row.className = "candidate-row";
        const label = document.createElement("label"); label.className = "check";
        const check = document.createElement("input"); check.type = "checkbox";
        const title = document.createElement("span");
        const name = [record?.company || "未关联投递", record?.role, roundTitle(candidate)].filter(Boolean).join(" · ");
        title.textContent = name;
        label.append(check, title);
        const choice = document.createElement("select"); choice.setAttribute("aria-label", name + " 是否举行");
        addChoices(choice, "请选择"); check.onchange = choice.onchange = update;
        row.append(label, choice); fragment.append(row);
        return { check, choice, candidate };
      });
      options.replaceChildren(fragment); el("bulkChoices").hidden = !rows.length; update();
    } catch (error) { if (current === revision) feedback.textContent = error.message; }
  };
}
