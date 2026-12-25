import { buildUpgradePlan } from "./upgradePlan.js";
import { localDate } from "./absence.js";
import { playerStats } from "./event.js";

export function changeChecks(purchases, times, selection, checked, now) {
  // A level can only be reached by buying the lower levels of that same stat.
  const targets = new Map();
  for (const purchase of selection) {
    const { upgrade_type: type, level_after: level } = purchase;
    const previous = targets.get(type) ?? level;
    targets.set(type, checked ? Math.max(level, previous) : Math.min(level, previous));
  }
  const next = { ...times };
  for (const purchase of purchases) {
    const target = targets.get(purchase.upgrade_type);
    if (target === undefined) continue;
    if (checked && purchase.level_after <= target && !Object.hasOwn(next, purchase.index)) {
      next[purchase.index] = now;
    }
    if (!checked && purchase.level_after >= target) delete next[purchase.index];
  }
  return next;
}

export function prepareChecklist(purchases, levels, saved) {
  // Fill gaps in index-only checklists left by earlier releases.
  const selected = purchases.filter(item => Object.hasOwn(saved, item.index));
  const times = changeChecks(purchases, Object.fromEntries(selected.map(p => [p.index, saved[p.index]])), selected, true, null);
  const completedLevels = [...levels];
  const pending = [];
  for (const purchase of purchases) {
    const { index, upgrade_type: type, level_after: level } = purchase;
    if (Object.hasOwn(times, index)) completedLevels[type] = Math.max(completedLevels[type], level);
    else pending.push(purchase);
  }
  const plan = buildUpgradePlan(pending, completedLevels, { limit: 6 });
  const upcoming = [plan.now, ...plan.next].filter(Boolean).slice(0, 6);
  return { times, pending, completedLevels, completed: purchases.length - pending.length, upcoming };
}

export function planTime(start, purchase) {
  return start + Math.ceil(purchase.elapsed_seconds) * 1000;
}

export function groupByLocalDay(purchases, start) {
  const groups = new Map();
  for (const purchase of purchases) {
    const at = planTime(start, purchase);
    const key = localDate(at);
    if (!groups.has(key)) groups.set(key, { key, at, purchases: [] });
    groups.get(key).purchases.push(purchase);
  }
  return [...groups.values()];
}

export function timeBounds(purchases, times, item, start, now) {
  let min = start;
  let max = now;
  for (const other of purchases) {
    if (other.upgrade_type !== item.upgrade_type || times[other.index] == null) continue;
    if (other.level_after < item.level_after) min = Math.max(min, times[other.index]);
    if (other.level_after > item.level_after) max = Math.min(max, times[other.index]);
  }
  return { min, max };
}

export function progressPayload(start, now, times, currentInput) {
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  return {
    elapsed_seconds: elapsed,
    ...(currentInput && { player_stats: playerStats(currentInput) }),
    completed: Object.entries(times).map(([index, time]) => ({
      index: Number(index),
      elapsed_seconds: time == null ? null : Math.max(0, Math.min(elapsed, Math.floor((time - start) / 1000))),
    })),
  };
}
