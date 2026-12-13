import { outcomeLabels, roundLabels } from "./labels.js";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const outcomes = Object.keys(outcomeLabels);

function wallClockAt(format, instant) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
  const date = new Date(0);
  date.setUTCFullYear(parts.era === "BC" ? 1 - Number(parts.year) : Number(parts.year), parts.month - 1, Number(parts.day));
  date.setUTCHours(Number(parts.hour), Number(parts.minute), Number(parts.second), 0);
  return date.getTime();
}

function scheduledStart(formatters, timezone, wallTime) {
  if (!formatters.has(timezone)) {
    let format = null;
    if (timezone) {
      try {
        format = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone, era: "short", year: "numeric", month: "2-digit", day: "2-digit",
          hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
        });
      } catch {
        // An unrecognized timezone can occur when viewing data from a newer schema.
      }
    }
    formatters.set(timezone, format);
  }
  const format = formatters.get(timezone);
  if (!format || !Number.isFinite(wallTime)) return null;

  // Sample the offsets on both sides of a possible local clock change. Keep only
  // instants that round-trip to the stored time, using the earlier one in a repeated hour.
  const samples = [wallTime - day, wallTime, wallTime + day];
  const offsets = new Set(samples.map(sample => wallClockAt(format, sample) - sample));
  const matches = [...offsets].map(offset => wallTime - offset)
    .filter(candidate => wallClockAt(format, candidate) === wallTime);
  return matches.length ? Math.min(...matches) : null;
}

const newer = (a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) || String(a.id).localeCompare(String(b.id));

export function upcomingInWindow(scheduled, now) {
  const limit = now + 14 * day;
  return scheduled.filter(({ startsAt }) => startsAt >= now && startsAt <= limit);
}

export function overviewStats(items, { reviewedIds = new Set(), now = Date.now() } = {}) {
  const timePending = [], scheduled = [], pendingReview = [];
  const counts = new Map(), formatters = new Map();
  for (const item of items) {
    const round = Object.hasOwn(roundLabels, item.round) ? item.round : "other";
    const outcome = Object.hasOwn(outcomeLabels, item.outcome) ? item.outcome : "unknown";
    if (!counts.has(round)) counts.set(round, { round, total: 0, outcomes: Object.fromEntries(outcomes.map(key => [key, 0])) });
    const row = counts.get(round);
    row.total += 1;
    row.outcomes[outcome] += 1;

    if (item.status === "done" && !reviewedIds.has(item.id)) pendingReview.push(item);
    if (!["unscheduled", "scheduled"].includes(item.status)) continue;
    if (!item.date || !item.time) {
      timePending.push({ item });
      continue;
    }

    const wallTime = Date.parse(item.date + "T" + item.time + ":00Z");
    const startsAt = scheduledStart(formatters, item.timezone, wallTime);
    if (startsAt === null) timePending.push({ item, invalidLocalTime: true });
    else scheduled.push({ item, startsAt });
  }
  timePending.sort((a, b) => (a.item.date || "").localeCompare(b.item.date || "") || newer(a.item, b.item));
  scheduled.sort((a, b) => a.startsAt - b.startsAt || newer(a.item, b.item));
  pendingReview.sort((a, b) => (b.date || "").localeCompare(a.date || "") || newer(a, b));
  const rounds = Object.keys(roundLabels).filter(round => counts.has(round)).map(round => counts.get(round));
  return { timePending, scheduled, upcoming: upcomingInWindow(scheduled, now), pendingReview, rounds };
}

export function countdownText(startsAt, now) {
  const left = startsAt - now;
  if (left < 0) return "已到开始时间";
  if (left < minute) return "即将开始";
  const days = Math.floor(left / day);
  const hours = Math.floor(left % day / hour);
  const minutes = Math.floor(left % hour / minute);
  if (days) return "还有 " + days + " 天" + (hours ? " " + hours + " 小时" : "");
  if (hours) return "还有 " + hours + " 小时" + (minutes ? " " + minutes + " 分钟" : "");
  return "还有 " + minutes + " 分钟";
}
