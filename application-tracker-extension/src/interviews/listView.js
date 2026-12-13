import { formatLabels, outcomeLabels, roundTitle, statusLabels } from "./labels.js";

const order = { unscheduled: 0, scheduled: 1, done: 2, cancelled: 3 };
function compareMeetings(a, b) {
  const group = (order[a.status] ?? 4) - (order[b.status] ?? 4);
  if (group) return group;
  const left = [a.date || "", a.time || ""].join(" ");
  const right = [b.date || "", b.time || ""].join(" ");
  const dateOrder = left.localeCompare(right);
  if (dateOrder) return a.status === "done" || a.status === "cancelled" ? -dateOrder : dateOrder;
  return String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) || a.id.localeCompare(b.id);
}

export function visibleMeetings(items, recordsById, filters) {
  const query = filters.query.trim().toLocaleLowerCase();
  return items.filter(item => {
    const record = recordsById.get(item.recordId);
    if (query && ![record?.company || "未关联投递", record?.role || ""]
      .some(text => String(text).toLocaleLowerCase().includes(query))) return false;
    if (filters.type && record?.applicationType !== filters.type) return false;
    if (filters.round && item.round !== filters.round || filters.status && item.status !== filters.status ||
      filters.outcome && item.outcome !== filters.outcome) return false;
    if (filters.from && (!item.date || item.date < filters.from)) return false;
    if (filters.to && (!item.date || item.date > filters.to)) return false;
    return true;
  }).sort(compareMeetings);
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
export function meetingHref(meetingId, editing = false) {
  const params = new URLSearchParams({ interviewId: meetingId });
  if (editing) params.set("action", "edit");
  return "interviews.html?" + params;
}
function routeLink(item, editing) {
  const link = node("a", editing ? "填时间" : roundTitle(item));
  link.href = meetingHref(item.id, editing);
  link.dataset.route = "";
  return link;
}
export function meetingRow(item, record, readOnly) {
  const tr = node("tr");
  const company = node("td");
  company.append(node("strong", record?.company || "未关联投递"));
  if (record?.role) company.append(node("span", record.role, "secondary-line"));
  const round = node("td");
  round.append(routeLink(item, false));
  const notes = [item.round !== "other" && item.roundLabel, formatLabels[item.format]].filter(Boolean);
  if (notes.length) round.append(node("span", notes.join(" · "), "secondary-line"));
  const date = node("td", item.date || "时间待定");
  if (item.date) date.append(node("span", item.time ? [item.time, item.timezone].filter(Boolean).join(" · ") : "时刻待定", "secondary-line"));
  const state = node("td");
  const badge = node("span", statusLabels[item.status] || item.status || "未知", "status-badge");
  badge.dataset.status = item.status; state.append(badge);
  const action = node("td");
  if (!readOnly && (!item.date || !item.time) && ["scheduled", "unscheduled"].includes(item.status)) action.append(routeLink(item, true));
  tr.append(company, round, date, state, node("td", outcomeLabels[item.outcome] || item.outcome || "未知"), action);
  return tr;
}
