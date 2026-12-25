import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  WEEKDAYS, calendarDays, calendarIntervals, draftInput, localDate, localTime,
  mergeIntervals, scheduleValid, scheduledInput, validRule,
} from "../src/absence.js";
import { buildRunRequest, settingsMatch } from "../src/runContinuation.js";
import { defaultInput } from "../src/event.js";
import { inputAtTimeline, readWorkspace, writeWorkspace } from "../src/workspace.js";
import { memoryStorage } from "./fixtures.js";

const hour = 3600;
const at = value => new Date(value).getTime();
const sleep = { days: WEEKDAYS, date: null, start: "23:00", end: "07:00" };
const input = { ...defaultInput, calendar: { rules: [sleep], time_zone: "UTC", intervals: [] } };
const relative = (start_hour, end_hour) => ({ start_hour, end_hour });

describe("Absences follow the browser clock", () => {
  test("carries Friday night into Saturday and does not add another Saturday night", () => {
    const friday = { ...sleep, days: [5] };
    const plan = calendarIntervals([friday], at("2026-12-26T02:00:00"), 30 * hour);
    assert.deepEqual(plan, [relative(0, 5)]);
  });

  test("clips both ends of a run and supports minute precision", () => {
    const first = at("2026-12-25T06:45:00");
    assert.deepEqual(calendarIntervals([sleep], first, 18 * hour), [
      relative(0, 0.25), relative(16.25, 18),
    ]);
    const late = [{ ...sleep, start: "23:17", end: "07:11" }];
    assert.deepEqual(calendarIntervals(late, at("2026-12-25T23:16:30"), hour), [relative(1 / 120, 1)]);
  });

  test("a dated absence only occurs once and merges with touching or overlapping rules", () => {
    const onDate = { ...sleep, days: [], date: "2026-12-25", start: "21:45", end: "23:55" };
    const windows = calendarIntervals([sleep, onDate], at("2026-12-25T20:00:00"), 35 * hour);
    assert.deepEqual(windows, [relative(1.75, 11), relative(27, 35)]);
    assert.deepEqual(mergeIntervals([relative(3, 5), relative(1, 3), relative(2, 4)]), [relative(1, 5)]);
  });

  test("dates and weekdays must be valid and intervals cannot be empty", () => {
    for (const rule of [
      { ...sleep, start: "" }, { ...sleep, end: "23:00" }, { ...sleep, days: [] },
      { ...sleep, days: [8] }, { ...sleep, days: [], date: "2026-02-29" },
    ]) assert.equal(validRule(rule), false);
    assert.equal(scheduleValid({ ...input, busy_times: [relative(2, 1)] }), false);
  });

  test("a saved plan freezes intervals but the draft and new search use the new start", () => {
    const start = at("2026-12-25T22:00:00");
    const prepared = buildRunRequest({ input, engineId: "cpp-local-search" }, undefined, start).input;
    assert.deepEqual(prepared.calendar.intervals[0], relative(1, 9));
    assert.equal(prepared.calendar.intervals.length, 14);
    assert.equal(settingsMatch(input, prepared), true);
    assert.equal(settingsMatch(input, defaultInput), false);
    const current = scheduledInput(draftInput(prepared), start + 3 * hour * 1000);
    assert.deepEqual(current.calendar.intervals[0], relative(0, 6));
    assert.deepEqual(prepared.calendar.intervals[0], relative(1, 9));
    assert.deepEqual(input.calendar.intervals, []);
    const state = inputAtTimeline(prepared, {
      elapsed_seconds: 3600, levels: input.current_levels, resources: input.resource_counts,
    });
    assert.deepEqual(state.calendar.intervals, []);
    assert.deepEqual(state.calendar.rules, [sleep]);
    const storage = memoryStorage();
    writeWorkspace(storage, { input: prepared });
    assert.deepEqual(readWorkspace(storage, defaultInput).input.calendar.intervals, []);
  });

  test("preview splits a night at midnight and includes manual periods", () => {
    const days = calendarDays({ ...input, busy_times: [relative(0, 0.5)], duration_seconds: 10 * hour },
      at("2026-12-25T22:00:00"));
    assert.deepEqual(days.map(d => d.date), ["2026-12-25", "2026-12-26"]);
    assert.deepEqual(days.flatMap(d => d.slices.map(s => [s.start, s.end])), [
      ["22:00", "22:30"], ["23:00", "24:00"], ["00:00", "07:00"],
    ]);
  });

  test("legacy backend receives merged relative hours without mutating the calendar", () => {
    const manual = { ...input, busy_times: [relative(0, 1)] };
    const legacy = scheduledInput(manual, at("2026-12-25T22:00:00"), true);
    assert.deepEqual(legacy.busy_times[0], relative(0, 9));
    assert.deepEqual(manual.busy_times, [relative(0, 1)]);
  });

  test("spring and autumn clock changes preserve wall times and real absence lengths", () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const spring = at("2026-03-07T22:00:00");
      const autumn = at("2026-10-31T22:00:00");
      assert.deepEqual(calendarIntervals([sleep], spring, 15 * hour), [relative(1, 8)]);
      assert.deepEqual(calendarIntervals([sleep], autumn, 15 * hour), [relative(1, 10)]);
      assert.equal(localTime(spring + 8 * hour * 1000), "07:00");
      assert.equal(localDate(autumn + 10 * hour * 1000), "2026-11-01");
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});
