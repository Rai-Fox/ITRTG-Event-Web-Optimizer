import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  changeChecks, groupByLocalDay, planTime, prepareChecklist, progressPayload, timeBounds,
} from "../src/checklist.js";
import {
  defaultInput, defaultStartingPath, matchingPath, resourceLabels,
} from "../src/event.js";
import { buildRunRequest } from "../src/runContinuation.js";
import { inputAtTimeline, readPurchaseTimes, writePurchaseTimes, readChecklist, writeChecklist } from "../src/workspace.js";
import { memoryStorage, purchase } from "./fixtures.js";

const items = [
  purchase(1, 0, 2), purchase(0, 0, 1), purchase(13, 0, 1), purchase(1, 0, 3),
  purchase(3, 450, 1), purchase(5, 450, 1), purchase(1, 572.4, 4), purchase(13, 650, 2),
].map((p, index) => ({ ...p, index }));
const start = new Date("2026-12-25T23:55:00").getTime();
const levels = defaultInput.current_levels;
const prepare = times => prepareChecklist(items, levels, times);

describe("An event-compatible first search", () => {
  test("accepts only a unique matching resource set and maps both upgrade banks by name", () => {
    assert.deepEqual(matchingPath(resourceLabels), defaultStartingPath);
    const reordered = [...resourceLabels];
    [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
    assert.deepEqual(matchingPath(reordered).slice(0, 6), [14, 0, 14, 14, 1, 2]);
    for (const labels of [resourceLabels.slice(1), [...resourceLabels.slice(0, 11), "Sock"],
      resourceLabels.map(name => name === "Present" ? "Witch Hat" : name)]) {
      assert.deepEqual(matchingPath(labels), []);
      assert.deepEqual(buildRunRequest({ input: defaultInput, engineLabels: labels }).input.starting_path, []);
      const manual = { ...defaultInput, starting_path: [1, 24] };
      assert.deepEqual(buildRunRequest({ input: manual, engineLabels: labels }).input.starting_path, [1, 24]);
    }
  });
});

describe("Following a plan over time", () => {
  test("review and recalculation retain corrected player stats while advancing the saved game", () => {
    const stats = { unlocked_pets: 102, dungeon_levels: 7800, adventure_level: 361 };
    const original = { ...structuredClone(defaultInput), busy_times: [{ start_hour: 2, end_hour: 4 }] };
    const current = {
      ...structuredClone(original), ...stats,
      weights: { ...original.weights, growth: 0.00015 },
      calendar: { time_zone: "UTC", rules: [{ days: [1, 5], start: "23:00", end: "07:00" }], intervals: [] },
    };
    const before = structuredClone({ original, current });
    const body = progressPayload(start, start + 3600000, { 0: start + 2000 }, current);
    assert.deepEqual(body.player_stats, stats);
    const state = {
      elapsed_seconds: body.elapsed_seconds, levels: [...original.current_levels],
      resources: [...original.resource_counts],
    };
    state.levels[1] = 2;
    state.resources[1] = 480000;
    const updated = inputAtTimeline(original, state, current);
    const request = buildRunRequest({
      input: updated, engineId: "cpp-local-search", engineVersion: "0.4.0", runStatus: "completed",
      run: { id: 8, engine_id: "cpp-local-search", engine_version: "0.4.0", input: original },
      bestPath: [1, 13, 0, 24],
    }, undefined, start + 3600000);
    assert.equal(request.parent_run_id, 8);
    assert.deepEqual(request.input.starting_path, [13, 0, 24]);
    for (const input of [updated, request.input]) {
      for (const [key, value] of Object.entries(stats)) assert.equal(input[key], value);
      assert.deepEqual(input.weights, current.weights);
      assert.deepEqual(input.calendar.rules, current.calendar.rules);
      assert.deepEqual(input.busy_times, [{ start_hour: 1, end_hour: 3 }]);
      assert.deepEqual(input.current_levels, state.levels);
      assert.deepEqual(input.resource_counts, state.resources);
      assert.equal(input.duration_seconds, original.duration_seconds - 3600);
    }
    assert.deepEqual({ original, current }, before);
  });

  test("applying checks keeps newly entered absence hours relative to the next start", () => {
    const saved = { ...defaultInput, busy_times: [{ start_hour: 1, end_hour: 4 }] };
    const edited = { ...defaultInput, busy_times: [{ start_hour: 0.5, end_hour: 2 }] };
    const state = { elapsed_seconds: 3600, levels, resources: defaultInput.resource_counts };
    const applied = inputAtTimeline(saved, state, edited);
    assert.deepEqual(applied.busy_times, edited.busy_times);
    assert.notEqual(applied.busy_times, edited.busy_times);
    assert.deepEqual(inputAtTimeline(saved, state).busy_times, [{ start_hour: 0, end_hour: 3 }]);
  });

  test("early completion of a later upgrade never hides a skipped target", () => {
    const partial = changeChecks(items, {}, [items[5]], true, start + 300000);
    const state = prepare(partial);
    assert.deepEqual(Object.keys(partial), ["5"]);
    assert.equal(state.completedLevels[5], 1);
    assert.equal(state.completedLevels[3], 0);
    assert.deepEqual(state.upcoming[1].purchases, [items[4]]);
    assert.equal(state.pending[0].index, 0);
  });

  test("checking and unchecking a higher level respects the stat and keeps previous timestamps", () => {
    const first = changeChecks(items, {}, [items[0], items[2]], true, start);
    const next = changeChecks(items, first, [items[6]], true, start + 900000);
    assert.equal(next[0], start);
    assert.equal(next[3], start + 900000);
    assert.equal(next[6], start + 900000);
    assert.equal(prepare(next).completedLevels[1], 4);
    assert.equal(prepare(next).completedLevels[13], 1);
    assert.deepEqual(changeChecks(items, next, [items[3]], false, start), first);
    assert.deepEqual(first, { 0: start, 2: start });
    assert.deepEqual(timeBounds(items, next, items[3], start, start + 1200000), { min: start, max: start + 900000 });
  });

  test("the first pending batch updates target deltas and advances after one click", () => {
    const first = prepare({ 0: start });
    assert.equal(first.upcoming[0].upgrades.find(upgrade => upgrade.resourceIndex === 1).fromLevel, 2);
    const done = changeChecks(items, first.times, first.upcoming[0].purchases, true, start + 1000);
    assert.equal(prepare(done).completed, 4);
    assert.deepEqual(prepare(done).upcoming[0].purchases, items.slice(4, 6));
    assert.deepEqual(prepare(changeChecks(items, done, items, true, start + 900000)).upcoming, []);
  });

  test("calendar day boundaries use local time and display the first affordable second", () => {
    assert.equal(planTime(start, items[6]), start + 573000);
    const days = groupByLocalDay(items, start);
    assert.deepEqual(days.map(group => [group.key, group.purchases.length]), [["2026-12-25", 4], ["2026-12-26", 4]]);
  });

  test("legacy checks survive an upgrade and new times stay isolated by plan and database", () => {
    const storage = memoryStorage();
    writeChecklist(storage, "db", 1, [1, 3, 9999]);
    const old = prepare(readPurchaseTimes(storage, "db", 1));
    assert.deepEqual(old.times, { 0: null, 1: null, 3: null });
    writePurchaseTimes(storage, "db", 1, { ...old.times, 5: start + 800000 });
    assert.deepEqual(readChecklist(storage, "db", 1), [0, 1, 3, 5]);
    assert.deepEqual(readPurchaseTimes(storage, "db", 2), {});
    assert.deepEqual(readPurchaseTimes(storage, "other", 1), {});
    assert.deepEqual(progressPayload(start, start + 901999, readPurchaseTimes(storage, "db", 1)), {
      elapsed_seconds: 901, completed: [
        { index: 0, elapsed_seconds: null }, { index: 1, elapsed_seconds: null },
        { index: 3, elapsed_seconds: null }, { index: 5, elapsed_seconds: 800 },
      ],
    });
  });
});
