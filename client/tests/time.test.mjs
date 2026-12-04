// Day labels and dates (logic.js), checked in a time zone with daylight
// saving so the days the clocks change are covered.
process.env.TZ = "America/New_York";
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dayLabel, dayKey, sameDay, daySpan, dayStart, timeLabel } from "../logic.js";

const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

test("today and yesterday", () => {
  const now = at(2026, 6, 15, 9);
  assert.equal(dayLabel(at(2026, 6, 15, 0, 1), now), "Today");
  assert.equal(dayLabel(at(2026, 6, 14, 23, 59), now), "Yesterday");
  assert.equal(dayLabel(at(2026, 6, 14, 0, 0), now), "Yesterday");
  assert.notEqual(dayLabel(at(2026, 6, 13, 23, 59), now), "Yesterday");
});

test("yesterday is the calendar day before, also after the clocks change", () => {
  // Clocks went forward at 2:00 on 2026-03-08 in New York: that day had 23
  // hours. At 23:30 on the 9th, "24 hours ago" is 22:30 on the 8th (fine),
  // but at 00:30 on the 9th it's 23:30 on the 7th: the old code called the
  // 8th a date instead of "Yesterday".
  const now = at(2026, 3, 9, 0, 30);
  assert.equal(dayLabel(at(2026, 3, 8, 23, 0), now), "Yesterday");
  assert.equal(dayLabel(at(2026, 3, 8, 0, 30), now), "Yesterday");
  assert.notEqual(dayLabel(at(2026, 3, 7, 23, 50), now), "Yesterday");
  // Clocks went back on 2026-11-01 (a 25-hour day).
  const now2 = at(2026, 11, 2, 23, 30);
  assert.equal(dayLabel(at(2026, 11, 1, 0, 10), now2), "Yesterday");
  assert.notEqual(dayLabel(at(2026, 10, 31, 23, 50), now2), "Yesterday");
});

test("older days show a date, with the year only when it's another year", () => {
  const now = at(2026, 6, 15);
  const sameYear = dayLabel(at(2026, 1, 3), now);
  const lastYear = dayLabel(at(2025, 1, 3), now);
  assert.ok(!/2026/.test(sameYear), sameYear);
  assert.ok(/2025/.test(lastYear), lastYear);
});

test("new year's day: yesterday is in the year before", () => {
  assert.equal(dayLabel(at(2025, 12, 31, 22), at(2026, 1, 1, 1)), "Yesterday");
});

test("dayKey and sameDay", () => {
  assert.equal(dayKey(at(2026, 5, 1, 0, 0)), dayKey(at(2026, 5, 1, 23, 59)));
  assert.notEqual(dayKey(at(2026, 5, 1, 23, 59)), dayKey(at(2026, 5, 2, 0, 0)));
  assert.ok(sameDay(new Date(at(2026, 3, 8, 1)), new Date(at(2026, 3, 8, 23))));
});

test("daySpan counts calendar days, across clock changes", () => {
  assert.equal(daySpan(at(2026, 5, 1, 23), at(2026, 5, 1, 23, 30)), 1);
  assert.equal(daySpan(at(2026, 5, 1, 23), at(2026, 5, 2, 0, 30)), 2);
  assert.equal(daySpan(at(2026, 3, 7, 12), at(2026, 3, 10, 12)), 4);
  assert.equal(daySpan(at(2026, 10, 31, 12), at(2026, 11, 2, 12)), 3);
  assert.equal(daySpan(at(2026, 5, 2), at(2026, 5, 1)), 1); // out of order: never less than 1
});

test("dayStart reads YYYY-MM-DD as local midnight", () => {
  assert.equal(dayStart("2026-03-08"), at(2026, 3, 8, 0, 0));
  assert.equal(dayStart("2026-03-08", true), at(2026, 3, 9, 0, 0));
  assert.equal(dayStart("2026-12-31", true), at(2027, 1, 1, 0, 0));
  for (const bad of ["", "2026", "2026-03", "x-y-z", "2026-00-10", "2026-03-00", null]) assert.equal(dayStart(bad), 0, String(bad));
});

test("timeLabel gives hours and minutes", () => {
  const s = timeLabel(at(2026, 6, 15, 14, 5));
  assert.ok(/05/.test(s), s);
});
