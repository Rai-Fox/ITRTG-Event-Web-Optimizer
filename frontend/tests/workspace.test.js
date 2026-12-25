import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  defaultInput, eventName, labelsForRun, normalizePlayerSettings, playerValue,
  resourceLabels, weightLabels, withPlayerSettings,
} from "../src/event.js";
import {
  WORKSPACE_KEY,
  inputAtTimeline,
  readChecklist,
  readWorkspace,
  reconcileWorkspace,
  writeWorkspace,
  writeChecklist,
} from "../src/workspace.js";
import { gameInput, memoryStorage, upgrade } from "./fixtures.js";

describe("Keeping the working state", () => {
  test("the player minimum only applies to the three game settings", () => {
    const keys = ["unlocked_pets", "dungeon_levels", "adventure_level"];
    assert.deepEqual(keys.map(key => defaultInput[key]), [1, 1, 1]);
    assert.deepEqual(["", 0, "0", -1, null, 2.7, 102, 7800, 361].map(playerValue), [1, 1, 1, 1, 1, 2, 102, 7800, 361]);
    const real = gameInput({ unlocked_pets: 102, dungeon_levels: 7800, adventure_level: 361 });
    assert.deepEqual(normalizePlayerSettings(real), real);
    const old = gameInput({ unlocked_pets: 0, dungeon_levels: 0, adventure_level: 0 });
    const storage = memoryStorage();
    writeWorkspace(storage, { input: old, selectedRunId: 7 });
    const draft = readWorkspace(storage, defaultInput);
    assert.deepEqual(keys.map(key => draft.input[key]), [1, 1, 1]);
    assert.equal(draft.selectedRunId, 7);
    assert.deepEqual(draft.input.current_levels, old.current_levels);
    assert.deepEqual(draft.input.resource_counts, old.resource_counts);
    const timeline = { elapsed_seconds: 900, levels: old.current_levels, resources: old.resource_counts };
    const adopted = inputAtTimeline(old, timeline);
    assert.deepEqual(keys.map(key => adopted[key]), [1, 1, 1]);
    assert.deepEqual(keys.map(key => old[key]), [0, 0, 0]);
  });

  test("opens Christmas with the game grid and a fresh Sock stockpile", () => {
    assert.equal(eventName, "Christmas 2026");
    assert.deepEqual(resourceLabels, [
      "Glove", "Sock", "Hat", "Mantle", "Flower", "Sphere", "Free Exp", "Dress",
      "Pet Stones", "Research Points", "Present", "Growth",
    ]);
    assert.equal(weightLabels.event_currency, "Present");
    assert.equal(defaultInput.duration_seconds, 14 * 86400);
    assert.deepEqual(defaultInput.current_levels, [0, 1, ...Array(23).fill(0)]);
    assert.deepEqual(defaultInput.resource_counts, [0, 500000, ...Array(10).fill(0)]);
    assert.equal(defaultInput.starting_path.length, 418);
    assert.deepEqual(defaultInput.starting_path.slice(0, 18), [13, 0, 13, 13, 2, 1, 13, 13, 4, 1, 1, 13, 13, 13, 1, 1, 1, 1]);
    assert.deepEqual(defaultInput.starting_path.slice(-5), [5, 10, 10, 10, 24]);
  });

  test("fills an empty CSV in an existing Christmas draft without replacing a custom path", () => {
    const storage = memoryStorage();
    const input = gameInput({ duration_seconds: 1209546 });
    input.resource_counts[1] = 500053;
    writeWorkspace(storage, { input });
    const draft = readWorkspace(storage, defaultInput);
    assert.deepEqual(draft.input, { ...input, starting_path: defaultInput.starting_path });
    assert.notEqual(draft.input.starting_path, defaultInput.starting_path);
    input.starting_path = [13, 1, 24];
    writeWorkspace(storage, { input });
    assert.deepEqual(readWorkspace(storage, defaultInput).input, input);
  });

  test("only player preferences carry over from Halloween, leaving the old draft intact", () => {
    const previousKey = "itrtg:halloween2026:workspace:v1";
    const previous = JSON.stringify({
      version: 1,
      selectedRunId: 5, profileId: 3, preview: true,
      input: gameInput({
        unlocked_pets: 80, dungeon_levels: 1000, adventure_level: 27,
        weights: { event_currency: 0.003 },
        current_levels: Array(25).fill(4), resource_counts: Array(12).fill(55),
        busy_times: [{ start_hour: 1, end_hour: 8 }], starting_path: [1, 24],
      }),
      limits: { time_limit_seconds: 45, max_iterations: 10 },
    });
    const storage = memoryStorage({ [previousKey]: previous });
    const draft = readWorkspace(storage, defaultInput);
    assert.equal(WORKSPACE_KEY, "itrtg:christmas2026:workspace:v1");
    assert.equal(draft.selectedRunId, undefined);
    assert.equal(draft.profileId, undefined);
    assert.equal(draft.preview, undefined);
    assert.deepEqual(draft.input, {
      ...defaultInput,
      unlocked_pets: 80, dungeon_levels: 1000, adventure_level: 27,
      weights: { ...defaultInput.weights, event_currency: 0.003 },
    });
    assert.equal(draft.limits.time_limit_seconds, 45);
    assert.equal(draft.limits.max_iterations, null);
    draft.input.resource_counts[1] = 500053;
    writeWorkspace(storage, draft);
    assert.deepEqual(readWorkspace(storage, defaultInput).input, draft.input);
    assert.equal(storage.getItem(previousKey), previous);
    assert.equal(defaultInput.resource_counts[1], 500000);
  });

  test("keeps historical labels with the old plan and current progress when copying preferences", () => {
    const old = { engine_id: "cpp-local-search", engine_version: "0.3.0" };
    assert.equal(labelsForRun(old)[10], "Witch Hat");
    assert.equal(labelsForRun({ ...old, engine_version: "0.4.0" })[10], "Present");
    const current = gameInput({ duration_seconds: 1209546, resource_counts: [0, 500053, ...Array(10).fill(0)] });
    const previous = gameInput({ unlocked_pets: 37, starting_path: [3, 5, 24] });
    assert.deepEqual(withPlayerSettings(current, previous), { ...current, unlocked_pets: 37 });
  });

  test("keeps checked purchases for each saved plan and database independently", () => {
    const storage = memoryStorage();
    writeChecklist(storage, "windows", 18, [0, 3]);
    writeChecklist(storage, "windows", 19, [1]);
    writeChecklist(storage, "docker", 18, [2]);

    assert.deepEqual(readChecklist(storage, "windows", 18), [0, 3]);
    assert.deepEqual(readChecklist(storage, "windows", 19), [1]);
    assert.deepEqual(readChecklist(storage, "docker", 18), [2]);
    writeChecklist(storage, "windows", 18, [3]);
    assert.deepEqual(readChecklist(storage, "windows", 18), [3]);
    assert.deepEqual(readChecklist(storage, "windows", 20), []);
  });

  test("restores the draft and forecast in the same database without an old iteration cap", () => {
    const storage = memoryStorage();
    const workspace = {
      input: gameInput(),
      limits: { time_limit_seconds: 120, max_iterations: 50000, seed: 7 },
      instanceId: "windows-database",
      profileId: 3,
      selectedRunId: 18,
      preview: true,
      timelineSeconds: 30,
    };

    writeWorkspace(storage, workspace);
    const restored = reconcileWorkspace(
      readWorkspace(storage, gameInput()),
      "windows-database",
    );

    assert.deepEqual(restored.input, workspace.input);
    assert.deepEqual(restored.limits, {
      time_limit_seconds: 120,
      max_iterations: null,
      seed: 7,
    });
    assert.equal(restored.instanceId, "windows-database");
    assert.equal(restored.profileId, 3);
    assert.equal(restored.selectedRunId, 18);
    assert.equal(restored.preview, true);
    assert.equal(restored.timelineSeconds, 30);
  });

  test("drops database references from another or unidentified database while keeping the draft", () => {
    const examples = [
      {
        name: "another database's profile",
        instanceId: "windows-database",
        sourceInfo: { kind: "profile", name: "Evening plan" },
      },
      {
        name: "legacy saved result without database identity",
        sourceInfo: { kind: "run", id: 18 },
      },
      {
        name: "another database's forecast",
        instanceId: "windows-database",
        sourceInfo: { kind: "forecast", id: 18 },
      },
    ];
    for (const example of examples) {
      const workspace = {
        input: gameInput({ duration_seconds: 3000, resource_counts: Array(12).fill(25) }),
        limits: { time_limit_seconds: 120, max_iterations: null, seed: 7 },
        engineId: "cpp-local-search",
        instanceId: example.instanceId,
        profileId: 3,
        profileName: "Evening plan",
        selectedRunId: 18,
        preview: true,
        timelineSeconds: 30,
        sourceInfo: example.sourceInfo,
        undo: { input: gameInput() },
        view: "settings",
      };
      const original = structuredClone(workspace);

      const reconciled = reconcileWorkspace(workspace, "docker-database");

      assert.deepEqual(reconciled, {
        ...workspace,
        instanceId: "docker-database",
        profileId: null,
        selectedRunId: null,
        preview: false,
        timelineSeconds: 0,
        sourceInfo: { kind: "manual" },
        undo: null,
      }, example.name);
      assert.deepEqual(workspace, original, example.name);
    }
  });

  test("remembers the new database while retaining imported values and search settings", () => {
    const storage = memoryStorage();
    const imported = {
      input: gameInput({ duration_seconds: 3000, starting_path: [upgrade.hat, upgrade.finish] }),
      limits: { time_limit_seconds: 90, max_iterations: null, seed: 17 },
      instanceId: "windows-database",
      sourceInfo: { kind: "ocr", at: 1700000000000 },
    };
    writeWorkspace(storage, imported);

    const moved = reconcileWorkspace(readWorkspace(storage, gameInput()), "docker-database");
    writeWorkspace(storage, moved);
    const restored = readWorkspace(storage, gameInput());

    assert.equal(restored.instanceId, "docker-database");
    assert.deepEqual(restored.input, imported.input);
    assert.deepEqual(restored.limits, imported.limits);
    assert.deepEqual(restored.sourceInfo, imported.sourceInfo);
  });

  test("starts with an independent default draft when saved data cannot be read", () => {
    const defaults = gameInput();
    const restored = readWorkspace({ getItem: () => "broken json" }, defaults);

    assert.deepEqual(restored.input, defaults);
    restored.input.current_levels[upgrade.glove] = 10;
    assert.equal(defaults.current_levels[upgrade.glove], 0);
  });

  test("adopting a forecast advances the state and shifts only remaining busy periods", () => {
    const input = gameInput({
      duration_seconds: 24 * 3600,
      starting_path: [upgrade.glove, upgrade.finish],
      busy_times: [
        { start_hour: 1, end_hour: 2 },
        { start_hour: 6, end_hour: 10 },
        { start_hour: 10, end_hour: 12 },
      ],
    });
    const before = structuredClone(input);
    const forecast = {
      elapsed_seconds: 8 * 3600,
      levels: Array(25).fill(2),
      resources: Array(12).fill(50),
    };

    const adopted = inputAtTimeline(input, forecast);

    assert.equal(adopted.duration_seconds, 16 * 3600);
    assert.deepEqual(adopted.current_levels, forecast.levels);
    assert.deepEqual(adopted.resource_counts, forecast.resources);
    assert.deepEqual(adopted.busy_times, [
      { start_hour: 0, end_hour: 2 },
      { start_hour: 2, end_hour: 4 },
    ]);
    assert.deepEqual(adopted.starting_path, defaultInput.starting_path);
    assert.deepEqual(input, before);
  });
});
