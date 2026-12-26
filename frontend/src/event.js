import event from "../../backend/itrtg_web/event.json" with { type: "json" };

export const eventId = event.id;
export const eventName = event.name;
export const resourceLabels = event.resources.map(item => item.label);
export const weightLabels = Object.fromEntries(event.resources.map(item => [item.key, item.label]));
export const initialGenerator = event.resources.find(item => item.initial_level);
export const eventCurrency = event.resources.find(item => item.key === "event_currency");
export function matchingPath(labels, preset = event) {
  const names = preset.starting_path_resources ?? [];
  const path = preset.starting_path ?? [];
  const size = labels?.length;
  if (size !== 12 || names.length !== size || new Set(names).size !== size
      || new Set(labels).size !== size || names.some(name => !labels.includes(name))) return [];
  if (path.at(-1) !== size * 2 || path.slice(0, -1).some(step =>
    !Number.isInteger(step) || step < 0 || step >= size * 2)) return [];
  const positions = names.map(name => labels.indexOf(name));
  return path.map(step => step === 2 * size ? step : positions[step % size] + Math.floor(step / size) * size);
}

export const defaultStartingPath = matchingPath(resourceLabels);

export function usesDefaultPath(path) {
  return !path?.length || [defaultStartingPath, event.starting_path].some(preset =>
    preset?.length === path.length && path.every((step, index) => step === preset[index]));
}

export const defaultInput = {
  duration_seconds: event.duration_days * 86400,
  current_levels: [...event.resources.map(item => item.initial_level ?? 0), ...Array(13).fill(0)],
  resource_counts: event.resources.map(item => item.initial_count ?? 0),
  unlocked_pets: 1,
  dungeon_levels: 1,
  adventure_level: 1,
  weights: {
    event_currency: 0.001,
    free_exp: 0.00006,
    pet_stones: 0.000035,
    research_points: 0.00002,
    growth: 0.00008,
  },
  busy_times: [],
  starting_path: [...defaultStartingPath],
};

export const rewardIndexes = Object.keys(defaultInput.weights)
  .map(key => event.resources.findIndex(item => item.key === key)).filter(index => index >= 0);
export function playerValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : 1;
}

export function playerStats(input) {
  return {
    unlocked_pets: playerValue(input.unlocked_pets),
    dungeon_levels: playerValue(input.dungeon_levels),
    adventure_level: playerValue(input.adventure_level),
  };
}

export function normalizePlayerSettings(input) {
  return { ...input, ...playerStats(input) };
}

// Older plans store numeric resource IDs, including in their forecast snapshots.
export function isPreviousEvent(record) {
  return record?.engine_id === "cpp-local-search" && Object.hasOwn(event.archived_events ?? {}, record.engine_version);
}

export function labelsForRun(run) {
  return isPreviousEvent(run) ? event.archived_events[run.engine_version].labels : resourceLabels;
}

export function eventNameForRun(run) {
  return isPreviousEvent(run) ? event.archived_events[run.engine_version].name : eventName;
}

export function withPlayerSettings(current, previous) {
  const { unlocked_pets, dungeon_levels, adventure_level, weights } = previous;
  return normalizePlayerSettings({
    ...current,
    unlocked_pets: unlocked_pets ?? current.unlocked_pets,
    dungeon_levels: dungeon_levels ?? current.dungeon_levels,
    adventure_level: adventure_level ?? current.adventure_level,
    weights: { ...current.weights, ...weights },
  });
}
