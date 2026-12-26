import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument, PDFName } from "pdf-lib";
import { findElement, getChildElements, getMarkupInsideElement } from "write-excel-file/utility";
import { localZone } from "../src/absence.js";
import { prepareChecklist } from "../src/checklist.js";
import { labelsForRun } from "../src/event.js";
import { translate } from "../src/i18n.js";
import { createPlanExport, planClipboard } from "../src/planExport.js";
import { planPdf } from "../src/planPdf.js";
import { planWorkbook } from "../src/planWorkbook.js";
import { gameInput, purchase, savedRun } from "./fixtures.js";

const start = new Date("2026-12-25T23:59:59.875").getTime();
const items = [
  purchase(1, 0, 2), purchase(0, 0, 1), purchase(13, 0, 1), purchase(1, 0, 3),
  purchase(3, 0.25, 1), purchase(5, 0.25, 1), purchase(1, 86401, 4),
].map((item, index) => ({ ...item, index }));
const en = (key, values) => translate(key, "en", values);
const ru = (key, values) => translate(key, "ru", values);

function snapshot({ purchases = items, times = {}, version = "0.4.0", t = en } = {}) {
  const run = savedRun({ input: gameInput({ duration_seconds: 90000 }), engine_version: version });
  const log = { start, purchases, ...prepareChecklist(purchases, run.input.current_levels, times) };
  return createPlanExport(run, log, labelsForRun(run), { t, locale: t === ru ? "ru-RU" : "en-US" });
}

async function workbookParts(plan) {
  const file = await planWorkbook(plan).toArrayBuffer();
  const parts = unzipSync(new Uint8Array(file));
  return name => strFromU8(parts[name]);
}

describe("Taking the plan to a phone", () => {
  test("copies numeric values for both stats and names the upgrade even in plain text", () => {
    const plan = snapshot({ times: { 0: null, 5: start + 5000 } });
    const zone = localZone();
    assert.equal(plan.fileBase, "itrtg-2026-12-25-run-7");
    const { text, html } = planClipboard(plan, "schedule", en);
    assert.equal(text, [
      "Date\tTime\tGenerator\tLevel\tSpeed\tDone\tUpgrade\tTime zone",
      "2026-12-25\t23:59:59\tGlove\t1\t0\t\tLevel\t" + zone,
      "2026-12-25\t23:59:59\tSock\t3\t1\t\tLevel + Speed\t" + zone,
      "2026-12-26\t00:00:00\tMantle\t1\t0\t\tLevel\t" + zone,
      "2026-12-27\t00:00:00\tSock\t4\t1\t\tLevel\t" + zone,
    ].join("\n"));
    assert.ok(html.includes('<td style="color:#106B46;font-weight:bold">1</td><td style="color:#62696C;font-weight:normal">0</td>'));
    assert.ok(html.includes('<td style="color:#106B46;font-weight:bold">3</td><td style="color:#106B46;font-weight:bold">1</td>'));
  });

  test("carries each generator's values across days and starts from checks made out of order", () => {
    const partial = snapshot({ times: { 3: start }, t: ru });
    assert.deepEqual(partial.schedule.days[0].rows[1], {
      at: start, generator: "Sock", level: 3, speed: 1, levelChanged: false, speedChanged: true,
    });
    assert.deepEqual(partial.schedule.days[2].rows[0], {
      at: start + 86401000, generator: "Sock", level: 4, speed: 1, levelChanged: true, speedChanged: false,
    });
    const { text, html } = planClipboard(partial, "schedule", ru);
    assert.equal(text.split("\n")[0], "Дата\tВремя\tГенератор\tLevel\tSpeed\tГотово\tУлучшение\tЧасовой пояс");
    assert.match(text, /Sock\t3\t1\t\tSpeed\t/);
    assert.ok(html.includes('<td style="color:#62696C;font-weight:normal">3</td><td style="color:#106B46;font-weight:bold">1</td>'));
    const early = snapshot({ times: { 6: start } });
    assert.equal(early.schedule.days[0].rows[1].level, 4);
    assert.equal(early.schedule.days[0].rows[1].levelChanged, false);
  });

  test("keeps the starting Speed until its own upgrade and then carries the new Level", () => {
    const run = savedRun();
    run.input.current_levels[1] = 8;
    run.input.current_levels[13] = 8;
    const purchases = [
      { ...purchase(1, 0, 9), index: 0 },
      { ...purchase(13, 30, 9), index: 1 },
    ];
    const log = { start, purchases, ...prepareChecklist(purchases, run.input.current_levels, {}) };
    const plan = createPlanExport(run, log, labelsForRun(run), { t: en, locale: "en-US" });
    assert.deepEqual(plan.schedule.days.flatMap(day => day.rows), [
      { at: start, generator: "Sock", level: 9, speed: 8, levelChanged: true, speedChanged: false },
      { at: start + 30000, generator: "Sock", level: 9, speed: 9, levelChanged: false, speedChanged: true },
    ]);
  });

  test("retains the entire schedule beyond the six groups shown on screen", () => {
    const purchases = Array.from({ length: 400 }, (_, index) => ({
      index, ...purchase(1, index * 10, index + 2),
    }));
    const plan = snapshot({ purchases });
    const rows = plan.schedule.days.flatMap(day => day.rows);
    assert.equal(rows.length, 400);
    assert.equal(rows.at(-1).level, 401);
    assert.equal(plan.purchases.rows.at(-1).number, 400);
  });

  test("includes the original sequence, local times, multi-day timers and checks without timestamps", () => {
    const plan = snapshot({ t: ru, times: { 0: null, 5: start + 5000 } });
    const lines = planClipboard(plan, "purchases", ru).text.split("\n");
    assert.equal(lines.length, 8);
    assert.equal(lines[0], "#\tПо плану\tГенератор\tУлучшение\tБыло\tСтало\tКуплено\tВремя покупки\tСо старта\tДо конца\tЧасовой пояс");
    assert.equal(lines[1], "1\t2026-12-25 23:59:59\tSock\tLevel\t1\t2\tДа\t\t0:00:00\t25:00:00\t" + plan.zone);
    assert.equal(lines[3], "3\t2026-12-25 23:59:59\tSock\tSpeed\t0\t1\tНет\t\t0:00:00\t25:00:00\t" + plan.zone);
    assert.equal(lines[6], "6\t2026-12-26 00:00:00\tSphere\tLevel\t0\t1\tДа\t2026-12-26 00:00:04\t0:00:01\t24:59:59\t" + plan.zone);
    assert.equal(lines[7], "7\t2026-12-27 00:00:00\tSock\tLevel\t3\t4\tНет\t\t24:00:01\t0:59:59\t" + plan.zone);
  });

  test("uses the saved event's generator names and keeps clipboard values in literal cells", () => {
    const plan = snapshot({ version: "0.3.0" });
    assert.equal(plan.title, "Halloween 2026 · Run #7");
    assert.equal(plan.schedule.days[0].rows[0].generator, "Spider Web");
    assert.equal(plan.purchases.rows[1].generator, "Grave Stone");
    plan.schedule.days[0].rows[0].generator = "=test\tnew\nrow <b>&";
    const { text, html } = planClipboard(plan, "schedule", en);
    const row = text.split("\n")[1].split("\t");
    assert.equal(row.length, 8);
    assert.equal(row[2], "'=test new row <b>&");
    assert.ok(html.includes("<td>'=test new row &lt;b&gt;&amp;</td>"));
  });

  test("opens offline PDF pages with independent checks and keeps simultaneous targets together", async () => {
    const purchases = [
      purchase(1, 0, 2),
      ...Array.from({ length: 16 }, (_, i) => purchase(1, i + 1, i + 3)),
      purchase(3, 17, 1), purchase(5, 17, 1), purchase(17, 17, 1),
    ].map((item, index) => ({ ...item, index }));
    const plan = snapshot({ purchases, t: ru });
    const font = weight => readFileSync(new URL(import.meta.resolve(
      `roboto-fontface/fonts/roboto/Roboto-${weight}.woff`)));
    const file = await planPdf(plan, font("Regular"), font("Bold"));
    const pdf = await PDFDocument.load(file);
    assert.equal(pdf.getTitle(), "Christmas 2026 · Расчёт #7");
    // One row before midnight. The last two targets don't fit together on page 2.
    assert.deepEqual(pdf.getPages().map(page => page.node.Annots().size()), [1, 16, 2]);
    const outline = pdf.catalog.lookup(PDFName.of("Outlines"));
    assert.equal(outline.lookup(PDFName.of("Count")).asNumber(), 2);
    const last = outline.lookup(PDFName.of("Last"));
    assert.equal(last.lookup(PDFName.of("Title")).decodeText(), plan.schedule.days[1].label);
    assert.equal(last.lookup(PDFName.of("Dest")).get(0), pdf.getPage(1).ref);
    assert.equal(pdf.getForm().getFields().length, 19);
    pdf.getForm().getCheckBox("step-18").check();
    const saved = await PDFDocument.load(await pdf.save());
    assert.equal(saved.getForm().getCheckBox("step-18").isChecked(), true);
    assert.equal(saved.getForm().getCheckBox("step-19").isChecked(), false);
  });

  test("writes a daily checklist and filterable purchase history with sortable local dates in XLSX", async () => {
    const plan = snapshot({ times: { 0: null, 5: start + 5000 } });
    const xml = await workbookParts(plan);
    assert.match(xml("xl/workbook.xml"), /name="Schedule".*name="All purchases"/);
    const schedule = xml("xl/worksheets/sheet1.xml");
    assert.match(schedule, /state="frozen"/);
    assert.match(schedule, /<conditionalFormatting sqref="A6:D11">/);
    assert.match(schedule, /<c r="D6"[^>]*><v>0<\/v>/);
    assert.match(schedule, /<c r="C7"[^>]*><v>3<\/v>/);
    assert.match(schedule, /<c r="D7"[^>]*><v>1<\/v>/);
    assert.match(schedule, /<c r="D11"[^>]*><v>1<\/v>/);
    assert.match(xml("xl/styles.xml"), /rgb="FF106B46"/);
    assert.match(xml("xl/styles.xml"), /rgb="FF62696C"/);
    const history = xml("xl/worksheets/sheet2.xml");
    assert.match(history, /<autoFilter ref="A3:J10"/);
    // The fractional wait is rounded up to midnight, regardless of the host time zone.
    assert.match(history, /<c r="B8"[^>]*><v>46382<\/v>/);
    assert.match(history, /<c r="H4"[^>]*\/>/);
    assert.match(history, /<c r="H9"[^>]*><v>46382\.000046/);
    assert.match(xml("xl/styles.xml"), /numFmtId="46"|formatCode="\[h\]:mm:ss"/); // elapsed hours past 24
  });

  test("only schedule targets get native unchecked Excel checkboxes, including after day breaks", async () => {
    const xml = await workbookParts(snapshot({ t: ru, times: { 0: null, 5: start } }));
    const part = "featurePropertyBag/featurePropertyBag.xml";
    assert.ok(xml("[Content_Types].xml").includes(`PartName="/xl/${part}"`));
    assert.ok(xml("xl/_rels/workbook.xml.rels").includes(`Target="${part}"`));
    assert.match(xml("xl/" + part), /<bag type="Checkbox"\/>/);
    const styles = xml("xl/styles.xml");
    const formats = getChildElements(styles, findElement(styles, "cellXfs"));
    const isCheckbox = id => getMarkupInsideElement(styles, formats[id]).includes('<xfpb:xfComplement i="0"/>');
    const schedule = xml("xl/worksheets/sheet1.xml");
    for (const [sheet, expected] of [[schedule, ["E6", "E7", "E9", "E11"]], [xml("xl/worksheets/sheet2.xml"), []]]) {
      const rows = getChildElements(sheet, findElement(sheet, "sheetData"));
      const cells = rows.flatMap(row => getChildElements(sheet, row));
      const boxes = cells.filter(cell => isCheckbox(cell.openingTagAttributes.s));
      assert.deepEqual(boxes.map(cell => cell.openingTagAttributes.r), expected);
      for (const cell of boxes) {
        assert.equal(cell.openingTagAttributes.t, "b");
        assert.equal(getMarkupInsideElement(sheet, cell), "<v>0</v>");
      }
    }
    assert.ok(schedule.includes('<formula>OR($E6=TRUE,$E6="x")</formula>'));
  });

  test("a finished checklist opens on history without an empty schedule", async () => {
    const plan = snapshot({ times: Object.fromEntries(items.map(p => [p.index, null])), t: ru });
    assert.deepEqual(plan.schedule.days, []);
    const xml = await workbookParts(plan);
    assert.match(xml("xl/workbook.xml"), /name="Все покупки"/);
    assert.doesNotMatch(xml("xl/workbook.xml"), /Расписание/);
    assert.match(xml("xl/worksheets/sheet1.xml"), /<autoFilter ref="A3:J10"/);
    assert.doesNotMatch(xml("xl/styles.xml"), /xfComplement/);
    assert.doesNotMatch(xml("xl/_rels/workbook.xml.rels"), /FeaturePropertyBag/);
  });
});
