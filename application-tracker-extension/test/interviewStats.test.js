import assert from "node:assert/strict";
import test from "node:test";
import { countdownText, overviewStats, upcomingInWindow } from "../src/interviews/stats.js";

function meeting(id, fields = {}) {
  return {
    id, round: "first", status: "scheduled", outcome: "pending", date: null, time: null,
    timezone: "Asia/Hong_Kong", updatedAt: "2027-04-09T03:00:00Z", ...fields
  };
}

test("概览将待定面试置顶，按实际时刻排序并使用 14 天滚动窗口", () => {
  const now = Date.parse("2027-04-10T02:00:00Z");
  const result = overviewStats([
    meeting("inclusive-limit", { date: "2027-04-24", time: "10:00" }),
    meeting("partial", { date: "2027-06-04" }),
    meeting("japan", { date: "2027-04-10", time: "11:25", timezone: "Asia/Tokyo" }),
    meeting("no-date", { status: "unscheduled" }),
    meeting("outside-limit", { date: "2027-04-24", time: "10:01" }),
    meeting("kathmandu", { date: "2027-04-10", time: "08:15", timezone: "Asia/Kathmandu" }),
    meeting("past", { date: "2027-04-10", time: "09:59" }),
    meeting("los-angeles", { date: "2027-04-09", time: "19:15", timezone: "America/Los_Angeles" }),
    meeting("cancelled", { status: "cancelled", date: "2027-04-10", time: "10:30" }),
    meeting("now", { date: "2027-04-10", time: "10:00", timezone: "Asia/Shanghai" })
  ], { now });
  assert.deepEqual(result.timePending.map(({ item }) => item.id), ["no-date", "partial"]);
  assert.deepEqual(result.upcoming.map(({ item }) => item.id), ["now", "los-angeles", "japan", "kathmandu", "inclusive-limit"]);
  assert.deepEqual(result.upcoming.map(({ startsAt }) => new Date(startsAt).toISOString()), [
    "2027-04-10T02:00:00.000Z", "2027-04-10T02:15:00.000Z", "2027-04-10T02:25:00.000Z",
    "2027-04-10T02:30:00.000Z", "2027-04-24T02:00:00.000Z"
  ]);
  const afterOneMinute = upcomingInWindow(result.scheduled, now + 60_000);
  assert.deepEqual(afterOneMinute.map(({ item }) => item.id), [
    "los-angeles", "japan", "kathmandu", "inclusive-limit", "outside-limit"
  ]);
});

test("夏令时跳过的时刻进入时间待核对，重复时刻选实际最早的一次", () => {
  const spring = overviewStats([
    meeting("gap", { date: "2027-03-14", time: "02:15", timezone: "America/New_York" }),
    meeting("valid", { date: "2027-03-14", time: "03:15", timezone: "America/New_York" })
  ], { now: Date.parse("2027-03-13T00:00:00Z") });
  assert.deepEqual(spring.timePending.map(({ item, invalidLocalTime }) => [item.id, invalidLocalTime]), [["gap", true]]);
  assert.equal(spring.upcoming[0].startsAt, Date.parse("2027-03-14T07:15:00Z"));

  const autumn = overviewStats([
    meeting("overlap", { date: "2027-11-07", time: "01:30", timezone: "America/New_York" })
  ], { now: Date.parse("2027-11-06T00:00:00Z") });
  assert.equal(autumn.upcoming[0].startsAt, Date.parse("2027-11-07T05:30:00Z"));
});

test("待复盘仅包括已完成且无复盘内容的面试，轮次结果统计包括所有场次", () => {
  const result = overviewStats([
    meeting("done-without-date", { status: "done", outcome: "unknown" }),
    meeting("cancelled", { status: "cancelled", outcome: "withdrawn" }),
    meeting("reviewed", { status: "done", outcome: "passed", date: "2027-04-07" }),
    meeting("done-with-date", { status: "done", outcome: "rejected", date: "2027-04-08", round: "third" }),
    meeting("unfinished")
  ], { reviewedIds: new Set(["reviewed"]) });
  assert.deepEqual(result.pendingReview.map(item => item.id), ["done-with-date", "done-without-date"]);
  assert.deepEqual(result.timePending.map(({ item }) => item.id), ["unfinished"]);
  assert.deepEqual(result.rounds, [
    { round: "first", total: 4, outcomes: { pending: 1, passed: 1, rejected: 0, withdrawn: 1, unknown: 1 } },
    { round: "third", total: 1, outcomes: { pending: 0, passed: 0, rejected: 1, withdrawn: 0, unknown: 0 } }
  ]);
});

test("倒计时切换分钟、小时与天，开始后继续显示当前状态", () => {
  const now = Date.parse("2027-04-10T02:00:00Z");
  for (const [minutes, label] of [
    [-1, "已到开始时间"], [0, "即将开始"], [0.5, "即将开始"], [18, "还有 18 分钟"],
    [60, "还有 1 小时"], [95, "还有 1 小时 35 分钟"],
    [1440, "还有 1 天"], [1560, "还有 1 天 2 小时"]
  ]) {
    assert.equal(countdownText(now + minutes * 60_000, now), label);
  }
});
