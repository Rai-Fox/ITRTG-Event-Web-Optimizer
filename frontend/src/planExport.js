import { localDate, localTime, localZone } from "./absence.js";
import { groupByLocalDay, planTime } from "./checklist.js";
import { eventNameForRun } from "./event.js";
import { buildUpgradeBatches } from "./upgradePlan.js";

// Use the saved run and this browser's checks, even when the draft has changed.
export function createPlanExport(run, log, labels, { t, locale }) {
  const batches = buildUpgradeBatches(log.pending, log.completedLevels);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const days = groupByLocalDay(batches, log.start).map(day => ({
    label: date.format(day.at),
    rows: day.purchases.flatMap(batch => batch.upgrades.map(upgrade => ({
      at: planTime(log.start, batch),
      generator: labels[upgrade.resourceIndex],
      level: upgrade.level !== upgrade.fromLevel ? upgrade.level : null,
      speed: upgrade.speed !== upgrade.fromSpeed ? upgrade.speed : null,
    }))),
  }));
  const purchases = log.purchases.map(purchase => {
    const at = planTime(log.start, purchase);
    const elapsed = (at - log.start) / 1000;
    return {
      number: purchase.index + 1,
      at,
      generator: labels[purchase.upgrade_type % labels.length],
      stat: purchase.upgrade_type < labels.length ? "Level" : "Speed",
      before: purchase.level_after - 1,
      after: purchase.level_after,
      bought: Object.hasOwn(log.times, purchase.index) ? t("Yes") : t("No"),
      boughtAt: log.times[purchase.index] ?? null,
      elapsed,
      remaining: Math.max(0, run.input.duration_seconds - elapsed),
    };
  });
  return {
    title: eventNameForRun(run) + " · " + t("Run #{0}", [run.id]),
    fileBase: `itrtg-${localDate(log.start)}-run-${run.id}`,
    zone: localZone(),
    schedule: {
      name: t("Schedule"),
      headers: [t("Time"), t("Generator"), "Level", "Speed", t("Done")],
      days,
      hint: t("Level and Speed are targets. A blank means no change."),
    },
    purchases: {
      name: t("All purchases"),
      headers: ["#", t("Planned"), t("Generator"), t("Upgrade"), t("Before"), t("After"),
        t("Bought"), t("Bought at"), t("From start"), t("Time left")],
      rows: purchases,
    },
  };
}

function duration(seconds) {
  const pad = value => String(value).padStart(2, "0");
  return [Math.floor(seconds / 3600), pad(Math.floor(seconds / 60) % 60), pad(seconds % 60)].join(":");
}

function timestamp(at) {
  return at == null ? "" : localDate(at) + " " + localTime(at, true);
}

function clipboardCell(value) {
  const text = String(value ?? "").replace(/[\r\n\t]+/g, " ");
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}

// A flat, tab-separated table pastes into separate cells regardless of decimal separator.
export function planTableText(plan, view, t) {
  const table = plan[view];
  const rows = view === "schedule"
    ? table.days.flatMap(day => day.rows.map(row =>
      [localDate(row.at), localTime(row.at, true), row.generator, row.level, row.speed, ""]))
    : table.rows.map(row => [
      row.number, timestamp(row.at), row.generator, row.stat, row.before, row.after, row.bought,
      timestamp(row.boughtAt), duration(row.elapsed), duration(row.remaining),
    ]);
  const headers = view === "schedule" ? [t("Date"), ...table.headers] : table.headers;
  return [[...headers, t("Time zone")], ...rows.map(row => [...row, plan.zone])]
    .map(row => row.map(clipboardCell).join("\t")).join("\n");
}
