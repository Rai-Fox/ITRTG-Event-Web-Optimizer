import { localDate, localTime, localZone } from "./absence.js";
import { groupByLocalDay, planTime } from "./checklist.js";
import { eventNameForRun } from "./event.js";
import { buildUpgradeBatches } from "./upgradePlan.js";

export const UPGRADE_COLOR = "#106B46";
export const UNCHANGED_COLOR = "#62696C";

// Use the saved run and this browser's checks, even when the draft has changed.
export function createPlanExport(run, log, labels, { t, locale }) {
  const batches = buildUpgradeBatches(log.pending, log.completedLevels);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
  const days = groupByLocalDay(batches, log.start).map(day => ({
    label: date.format(day.at),
    rows: day.purchases.flatMap(batch => batch.upgrades.map(upgrade => ({
      at: planTime(log.start, batch),
      generator: labels[upgrade.resourceIndex],
      level: upgrade.level,
      speed: upgrade.speed,
      levelChanged: upgrade.level !== upgrade.fromLevel,
      speedChanged: upgrade.speed !== upgrade.fromSpeed,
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
      hint: t("Bold green = target. Gray = unchanged."),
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

function clipboardCell(cell) {
  const text = String(cell?.value ?? cell ?? "").replace(/[\r\n\t]+/g, " ");
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}

function htmlCell(cell) {
  const text = clipboardCell(cell).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (cell?.changed === undefined) return `<td>${text}</td>`;
  const color = cell.changed ? UPGRADE_COLOR : UNCHANGED_COLOR;
  return `<td style="color:${color};font-weight:${cell.changed ? "bold" : "normal"}">${text}</td>`;
}

// Keep Level and Speed numeric even when the paste destination discards styles.
function scheduleCells(row) {
  const upgrade = row.levelChanged && row.speedChanged ? "Level + Speed" : row.levelChanged ? "Level" : "Speed";
  return [
    localDate(row.at), localTime(row.at, true), row.generator,
    { value: row.level, changed: row.levelChanged }, { value: row.speed, changed: row.speedChanged },
    "", upgrade,
  ];
}

export function planClipboard(plan, view, t) {
  const table = plan[view];
  const rows = view === "schedule"
    ? table.days.flatMap(day => day.rows.map(scheduleCells))
    : table.rows.map(row => [
      row.number, timestamp(row.at), row.generator, row.stat, row.before, row.after, row.bought,
      timestamp(row.boughtAt), duration(row.elapsed), duration(row.remaining),
    ]);
  const headers = view === "schedule" ? [t("Date"), ...table.headers, t("Upgrade")] : table.headers;
  const cells = [[...headers, t("Time zone")], ...rows.map(row => [...row, plan.zone])];
  const text = cells.map(row => row.map(clipboardCell).join("\t")).join("\n");
  if (view !== "schedule") return { text };
  const html = cells.map(row => `<tr>${row.map(htmlCell).join("")}</tr>`).join("");
  return { text, html: `<table>${html}</table>` };
}
