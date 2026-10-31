import { validateValue } from "./planner.js";
import { isFillable, previewStats } from "./preview.js";

export function groupOf(item, latestResult, facts = []) {
  if (item.value) return "filled";
  if (!item.supported) return "web";
  if (latestResult && latestResult.status !== "verified" && !latestResult.undone) return "attention";
  const answer = typeof item.answer === "string" && item.answer.trim();
  const unknown = (item.entityId || "").includes("unknown");
  if (answer && (item.status === "review" || ["placeholder", "none"].includes(item.labelSource)
    || validateValue(item, item.answer) || unknown)) return "attention";
  if (isFillable(item) && item.status === "ready") return "ready";
  // Every unanswered question waits in one place ("没资料"), required ones
  // first; "看一眼" holds only answers that need a glance before filling.
  return "optional";
}

export function buildPanelView(plan = [], results = [], facts = []) {
  const latest = new Map(results.map(result => [result.fieldId, result]));
  const groups = { attention: [], ready: [], web: [], optional: [], filled: [] };
  for (const item of plan) groups[groupOf(item, latest.get(item.fieldId), facts)].push(item);
  const sections = new Map();
  for (const item of groups.ready) {
    const name = item.section || "当前页面";
    sections.set(name, (sections.get(name) || 0) + 1);
  }
  groups.optional.sort((a, b) => Number(Boolean(b.constraints?.required)) - Number(Boolean(a.constraints?.required)));
  return { groups, counts: { fill: previewStats(plan).selected, attention: groups.attention.length, missing: groups.optional.length,
    skip: groups.web.length + (results.length ? 0 : groups.filled.length) },
    readySections: [...sections].map(([name, count]) => ({ name, count })), readyLabels: groups.ready.map((item) => item.label) };
}

export function detectPageLanguage(snapshot = {}) {
  const text = [snapshot.title, ...(snapshot.fields || []).map(field => field.label)].join(" ");
  const han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (text.match(/[a-z]/gi) || []).length;
  return !han && !latin || han / (han + latin) >= 0.3 ? "zh" : "en";
}
