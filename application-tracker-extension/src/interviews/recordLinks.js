import { roundTitle } from "./labels.js";
import { listInterviewIndex } from "./storage.js";

function latestByRecord(items) {
  const latest = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.recordId || !item.id) continue;
    const previous = latest.get(item.recordId);
    // Entries are appended in creation order; the last entry wins identical timestamps.
    if (!previous || item.createdAt >= previous.createdAt) {
      const { id, round, roundLabel, roundSeq, date, createdAt } = item;
      latest.set(item.recordId, { id, round, roundLabel, roundSeq, date, createdAt });
    }
  }
  return latest;
}

export function watchInterviewLinks(onChange, read = listInterviewIndex) {
  let changed = false;
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes.interviews) return;
    changed = true;
    onChange(latestByRecord(changes.interviews.newValue));
  });
  // A storage event received during the initial read is the newer snapshot.
  read().then(({ items }) => {
    if (!changed) onChange(latestByRecord(items));
  }).catch(() => { /* The record page and its new-interview link still work. */ });
}

const escapeText = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function interviewLinks(recordId, latest) {
  if (!recordId) return "";
  const url = "../interviews/interviews.html?";
  const add = `<a data-interview-new href="${url}recordId=${encodeURIComponent(recordId)}&amp;action=new" target="_blank" rel="noopener">+ 面试</a>`;
  const recent = latest ? `<a data-interview-latest href="${url}interviewId=${encodeURIComponent(latest.id)}" target="_blank" rel="noopener">${escapeText(recentLabel(latest))}</a>` : "";
  return `<span class="record-interview-links" data-interview-record="${encodeURIComponent(recordId)}">${[add, recent].filter(Boolean).join(" ")}</span>`;
}

function recentLabel(latest) {
  const date = typeof latest.date === "string" && latest.date.slice(5).replace("-", "/");
  return `${roundTitle(latest)} · ${date || "时间待定"}`;
}

// Updating interview notes in another tab must not replace an open status selector or an edit form.
export function refreshInterviewLinks(container, latest) {
  for (const group of container.querySelectorAll("[data-interview-record]")) {
    const item = latest.get(decodeURIComponent(group.dataset.interviewRecord));
    let link = group.querySelector("[data-interview-latest]");
    if (!item) { link?.remove(); continue; }
    const href = "../interviews/interviews.html?interviewId=" + encodeURIComponent(item.id);
    const label = recentLabel(item);
    if (!link) {
      link = document.createElement("a");
      link.dataset.interviewLatest = "";
      link.target = "_blank";
      link.rel = "noopener";
      group.append(" ", link);
    }
    if (link.getAttribute("href") !== href) link.href = href;
    if (link.textContent !== label) link.textContent = label;
  }
}
