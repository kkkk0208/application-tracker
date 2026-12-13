export const roundLabels = Object.freeze({
  ai_interview: "AI 面", phone_screen: "电话初筛", first: "一面", second: "二面",
  third: "三面", final: "终面／HR 面", hr: "HR 面", superday: "Superday",
  assessment_centre: "评估中心", group: "群面", other: "其他"
});
export const statusLabels = Object.freeze({ unscheduled: "待安排", scheduled: "待进行", done: "已完成", cancelled: "已取消" });
export const outcomeLabels = Object.freeze({ pending: "待定", passed: "通过", rejected: "未通过", withdrawn: "主动放弃", unknown: "不清楚" });
export const formatLabels = Object.freeze({ video: "视频", phone: "电话", onsite: "现场", one_way_video: "单向视频", ai: "AI 面试", other: "其他" });
export const languageLabels = Object.freeze({ zh: "中文", en: "英文", mixed: "中英双语" });

export function roundTitle(interview) {
  const label = interview.round === "other" && interview.roundLabel
    ? interview.roundLabel : roundLabels[interview.round] || interview.round || "其他";
  return interview.roundSeq > 1 ? `${label}（第 ${interview.roundSeq} 次）` : label;
}
