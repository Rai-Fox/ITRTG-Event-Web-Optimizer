import writeExcelFile from "write-excel-file/browser";
import { localDateTime } from "./absence.js";
import { excelCheckboxes } from "./excelCheckboxes.js";
import { UPGRADE_COLOR, UNCHANGED_COLOR } from "./planExport.js";

// Excel stores wall time without a zone. Preserve the exact local second shown
// in the planner, including across daylight saving changes and midnight.
function dateCell(at, format = "yyyy-mm-dd hh:mm:ss") {
  if (at == null) return { value: null };
  return { value: new Date(localDateTime(at) + "Z"), format };
}

function heading(plan, table) {
  const columnSpan = table.headers.length;
  return [
    [{ value: plan.title, columnSpan, height: 24, fontSize: 14, fontWeight: "bold", textColor: "#184535" }],
    [{ value: plan.zone, columnSpan, height: 18, fontStyle: "italic", textColor: "#465E53" }],
    ...(table.hint ? [[{ value: table.hint, columnSpan, height: 18, textColor: "#465E53" }]] : []),
    table.headers.map(value => ({
      value, height: 21, align: "center", alignVertical: "center",
      fontWeight: "bold", textColor: "#FFFFFF", backgroundColor: "#184535",
    })),
  ];
}

function stripe(cells, index) {
  return cells.map(cell => ({
    height: 20, alignVertical: "center", textColor: "#17221F",
    backgroundColor: index % 2 ? "#F1F6F3" : "#FFFFFF", ...cell,
  }));
}

function statCell(value, changed) {
  return {
    value, align: "center",
    textColor: changed ? UPGRADE_COLOR : UNCHANGED_COLOR,
    fontWeight: changed ? "bold" : undefined,
  };
}

function scheduleSheet(plan) {
  const { schedule } = plan;
  const data = heading(plan, schedule);
  const stickyRowsCount = data.length;
  for (const day of schedule.days) {
    data.push([{
      value: day.label, columnSpan: schedule.headers.length,
      height: 22, align: "left", alignVertical: "center", fontWeight: "bold",
      backgroundColor: "#D3ECDF", textColor: "#184535",
    }]);
    for (const row of day.rows) {
      data.push(stripe([
        { ...dateCell(row.at, "hh:mm:ss"), align: "center" },
        { value: row.generator },
        statCell(row.level, row.levelChanged),
        statCell(row.speed, row.speedChanged),
        { value: false, align: "center", textColor: UPGRADE_COLOR, fontSize: 12,
          backgroundColor: "#FFF4DB", bottomBorderColor: "#EADDBE", bottomBorderStyle: "thin" },
      ], data.length));
    }
  }
  const first = stickyRowsCount + 2; // The first day heading precedes the targets.
  return {
    sheet: schedule.name, data, stickyRowsCount, showGridLines: false,
    columns: [11, 17, 7, 7, 8].map(width => ({ width })),
    conditionalFormatting: [{
      cellRange: { from: { row: first, column: 1 }, to: { row: data.length, column: 4 } },
      // Older viewers expose the underlying boolean and still allow an x.
      condition: { formula: `OR($E${first}=TRUE,$E${first}="x")` },
      style: { textColor: "#66746E", textDecoration: { strikethrough: true } },
    }],
  };
}

function purchasesSheet(plan) {
  const { purchases } = plan;
  const data = heading(plan, purchases);
  const stickyRowsCount = data.length;
  for (const row of purchases.rows) {
    data.push(stripe([
      { value: row.number }, { ...dateCell(row.at), align: "center" }, { value: row.generator }, { value: row.stat },
      { value: row.before }, { value: row.after }, { value: row.bought, align: "center" },
      dateCell(row.boughtAt),
      { value: row.elapsed / 86400, format: "[h]:mm:ss" },
      { value: row.remaining / 86400, format: "[h]:mm:ss" },
    ], data.length));
  }
  return {
    sheet: purchases.name, data, stickyRowsCount, showGridLines: false, orientation: "landscape",
    columns: [8, 24, 19, 16, 11, 11, 13, 24, 15, 15].map(width => ({ width })),
    autoFilter: {
      from: { row: stickyRowsCount, column: 1 },
      to: { row: data.length, column: purchases.headers.length },
    },
  };
}

export function planWorkbook(plan) {
  const sheets = [];
  const features = [];
  if (plan.schedule.days.length) {
    sheets.push(scheduleSheet(plan));
    features.push(excelCheckboxes(plan.schedule.name, 4));
  }
  sheets.push(purchasesSheet(plan));
  return writeExcelFile(sheets, { fontFamily: "Helvetica Neue", fontSize: 10, worker: false, features });
}
