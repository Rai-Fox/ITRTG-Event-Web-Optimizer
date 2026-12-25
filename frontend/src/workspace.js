import { normalizeSearchLimits } from "./searchProgress.js";
import { defaultStartingPath, eventId, normalizePlayerSettings, usesDefaultPath, withPlayerSettings } from "./event.js";
import { draftInput } from "./absence.js";

export const WORKSPACE_KEY = `itrtg:${eventId}:workspace:v1`;
const PREVIOUS_WORKSPACE_KEY = "itrtg:halloween2026:workspace:v1";
export const DEFAULT_LIMITS = { time_limit_seconds: 30, max_iterations: null, seed: null };
export const ACTIVE_STATUSES = new Set(["queued", "running"]);

function checklistKey(instanceId, runId) {
  return `itrtg:checklist:${instanceId}:${runId}`;
}

export function readChecklist(storage, instanceId, runId) {
  return Object.keys(readPurchaseTimes(storage, instanceId, runId)).map(Number);
}

export function readPurchaseTimes(storage, instanceId, runId) {
  try {
    const value = JSON.parse(storage.getItem(checklistKey(instanceId, runId)));
    if (Array.isArray(value)) {
      return Object.fromEntries(value.filter(index => Number.isSafeInteger(index) && index >= 0)
        .map(index => [index, null]));
    }
    if (value?.version !== 2 || !value.times) return {};
    return Object.fromEntries(Object.entries(value.times).filter(([index, time]) =>
      /^(0|[1-9]\d*)$/.test(index) && (time === null || (Number.isSafeInteger(time) && time >= 0))));
  } catch {
    return {};
  }
}

export function writePurchaseTimes(storage, instanceId, runId, times) {
  storage.setItem(checklistKey(instanceId, runId), JSON.stringify({ version: 2, times }));
}

export function writeChecklist(storage, instanceId, runId, checked) {
  storage.setItem(checklistKey(instanceId, runId), JSON.stringify(checked));
}

export function readWorkspace(storage, defaultInput) {
  const fallback = { input: structuredClone(defaultInput), limits: { ...DEFAULT_LIMITS }, recordedAt: Date.now() };
  try {
    const saved = JSON.parse(storage.getItem(WORKSPACE_KEY));
    if (!saved) {
      const previous = JSON.parse(storage.getItem(PREVIOUS_WORKSPACE_KEY));
      if (previous?.version === 1 && previous.input) {
        fallback.input = withPlayerSettings(fallback.input, previous.input);
        fallback.limits = normalizeSearchLimits({ ...DEFAULT_LIMITS, ...previous.limits });
      }
      return fallback;
    }
    if (saved?.version !== 1 || saved.input?.current_levels?.length !== 25 || saved.input?.resource_counts?.length !== 12) return fallback;
    const input = { ...fallback.input, ...saved.input };
    if (usesDefaultPath(input.starting_path)) input.starting_path = fallback.input.starting_path;
    return { ...saved, input: draftInput(normalizePlayerSettings(input)), limits: normalizeSearchLimits({ ...DEFAULT_LIMITS, ...saved.limits }) };
  } catch {
    return fallback;
  }
}

export function writeWorkspace(storage, workspace) {
  storage.setItem(WORKSPACE_KEY, JSON.stringify({ ...workspace, version: 1 }));
}

export function reconcileWorkspace(workspace, instanceId) {
  if (instanceId && workspace.instanceId === instanceId) return workspace;
  const boundSource = ["profile", "run", "forecast", "checks"].includes(workspace.sourceInfo?.kind);
  return {
    ...workspace,
    instanceId,
    profileId: null,
    selectedRunId: null,
    preview: false,
    timelineSeconds: 0,
    sourceInfo: boundSource ? { kind: "manual" } : workspace.sourceInfo,
    undo: null,
  };
}

export function inputAtTimeline(input, timeline, current = input) {
  const elapsedHours = timeline.elapsed_seconds / 3600;
  // Advance the clock from the saved plan while keeping the player's edits.
  const draft = draftInput(normalizePlayerSettings(structuredClone(current)));
  const keepManualHours = JSON.stringify(current.busy_times) !== JSON.stringify(input.busy_times);
  return {
    ...draft,
    duration_seconds: Math.max(1, Math.round(input.duration_seconds - timeline.elapsed_seconds)),
    current_levels: timeline.levels.map(Number),
    resource_counts: timeline.resources.map((value) => Math.max(0, Number(value))),
    starting_path: [...defaultStartingPath],
    busy_times: keepManualHours ? draft.busy_times : input.busy_times
      .filter((busy) => busy.end_hour > elapsedHours)
      .map((busy) => ({ start_hour: Math.max(0, busy.start_hour - elapsedHours), end_hour: busy.end_hour - elapsedHours })),
  };
}
