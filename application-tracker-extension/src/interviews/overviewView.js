import { outcomeLabels, roundLabels, roundTitle } from "./labels.js";
import { meetingHref } from "./listView.js";
import { countdownText, overviewStats, upcomingInWindow } from "./stats.js";

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function card(title, id, className) {
  const section = node("section", null, "overview-card " + className);
  const header = node("header", null, "overview-heading");
  const heading = node("h2", title);
  heading.id = id;
  section.setAttribute("aria-labelledby", id);
  header.append(heading);
  section.append(header);
  return section;
}

function route(item, label, { edit = false, anchor = "" } = {}) {
  const link = node("a", label);
  link.href = meetingHref(item.id, edit) + anchor;
  link.dataset.route = "";
  return link;
}

function rowFor(item, record) {
  const row = node("li", null, "overview-meeting");
  row.dataset.interviewId = item.id;
  const identity = node("div", null, "overview-identity");
  identity.append(node("strong", record?.company || "未关联投递"));
  if (record?.role) identity.append(node("span", record.role, "secondary-line"));
  identity.append(route(item, roundTitle(item)));
  row.append(identity);
  return row;
}

function scheduleText(item) {
  if (!item.date) return "";
  const localTime = [item.date, item.time].filter(Boolean).join(" ");
  return [localTime, item.timezone].filter(Boolean).join(" · ");
}

function upcomingCard({ timePending, upcoming }, records, readOnly, now, countdowns) {
  const section = card("接下来", "overviewUpcomingTitle", "overview-upcoming");
  section.firstElementChild.append(node("p", "未来 14 天", "muted"));
  const list = node("ul", null, "overview-meetings");
  for (const { item, invalidLocalTime, startsAt } of [...timePending, ...upcoming]) {
    const row = rowFor(item, records.get(item.recordId));
    const timing = node("div", null, "overview-timing");
    if (startsAt == null) {
      const badge = node("span", invalidLocalTime ? "请核对时区或当地时间" : "时间待定", "status-badge");
      badge.dataset.status = "unscheduled";
      timing.append(badge);
      if (item.date) timing.append(node("span", scheduleText(item), "secondary-line"));
      if (!readOnly) timing.append(route(item, "填时间", { edit: true }));
    } else {
      const time = node("time", scheduleText(item), "overview-date");
      time.dateTime = new Date(startsAt).toISOString();
      const countdown = node("span", countdownText(startsAt, now), "overview-countdown");
      timing.append(time, countdown);
      countdowns.set(countdown, startsAt);
    }
    row.append(timing);
    list.append(row);
  }
  if (list.children.length) section.append(list);
  if (!upcoming.length) section.append(node("p", "未来 14 天暂无已安排面试。", "overview-empty muted"));
  return section;
}

function pendingCard(pendingReview, records, readOnly) {
  const section = card("待复盘", "overviewReviewTitle", "overview-review");
  if (!pendingReview.length) {
    section.append(node("p", "暂无待复盘的面试。", "overview-empty muted"));
    return section;
  }
  const list = node("ul", null, "overview-meetings");
  for (const item of pendingReview) {
    const row = rowFor(item, records.get(item.recordId));
    const timing = node("div", null, "overview-timing");
    timing.append(node("span", scheduleText(item) || "未记录日期", "muted overview-date"));
    const actions = node("div", null, "overview-row-actions");
    actions.append(route(item, "转写", { anchor: "#transcript" }),
      route(item, readOnly ? "查看复盘" : "去复盘", { anchor: "#review" }));
    timing.append(actions);
    row.append(timing);
    list.append(row);
  }
  section.append(list);
  return section;
}

function roundCard(rounds) {
  const section = card("轮次统计", "overviewRoundsTitle", "overview-rounds");
  if (!rounds.length) {
    section.append(node("p", "暂无面试记录。", "overview-empty muted"));
    return section;
  }
  const table = node("table", null, "overview-table");
  table.setAttribute("aria-labelledby", "overviewRoundsTitle");
  const head = table.createTHead().insertRow();
  for (const label of ["轮次", "总场数", ...Object.values(outcomeLabels)]) {
    const cell = node("th", label);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const { round, total, outcomes } of rounds) {
    const row = body.insertRow();
    const cell = node("th", roundLabels[round]);
    cell.scope = "row";
    row.append(cell);
    for (const value of [total, ...Object.keys(outcomeLabels).map(key => outcomes[key])]) {
      row.append(node("td", String(value)));
    }
  }
  section.append(table);
  return section;
}

export function renderOverview(container, { items, recordsById, reviewedIds, readOnly }) {
  const now = Date.now();
  const stats = overviewStats(items, { reviewedIds, now });
  const countdowns = new Map();
  const grid = node("div", null, "overview-grid");
  let displayed = stats.upcoming;
  let upcomingSection = upcomingCard(stats, recordsById, readOnly, now, countdowns);
  grid.append(upcomingSection, pendingCard(stats.pendingReview, recordsById, readOnly), roundCard(stats.rounds));
  container.replaceChildren(grid);
  return () => {
    const now = Date.now();
    const upcoming = upcomingInWindow(stats.scheduled, now);
    const changed = displayed.length !== upcoming.length || displayed.some((entry, index) => entry !== upcoming[index]);
    if (changed && !upcomingSection.contains(document.activeElement)) {
      countdowns.clear();
      const updated = upcomingCard({ timePending: stats.timePending, upcoming }, recordsById, readOnly, now, countdowns);
      upcomingSection.replaceWith(updated);
      upcomingSection = updated;
      displayed = upcoming;
    }
    for (const [label, startsAt] of countdowns) {
      const text = countdownText(startsAt, now);
      if (label.textContent !== text) label.textContent = text;
    }
  };
}
