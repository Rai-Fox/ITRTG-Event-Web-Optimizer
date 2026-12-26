import { PDFDocument, PDFHexString, PDFName, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { localTime } from "./absence.js";
import { UPGRADE_COLOR, UNCHANGED_COLOR } from "./planExport.js";

const WIDTH = 320;
const HEADER = 96;
const ROW = 29;
const MAX_ROWS = 17;

function pdfColor(hex) {
  return rgb(...hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255));
}

// Keep simultaneous targets together and repeat the date on long days.
function schedulePages(days) {
  const pages = [];
  for (const day of days) {
    let start = 0;
    while (start < day.rows.length) {
      let end = Math.min(start + MAX_ROWS, day.rows.length);
      while (end > start && day.rows[end]?.at === day.rows[end - 1].at) end--;
      if (end === start) end += MAX_ROWS;
      pages.push({ label: day.label, rows: day.rows.slice(start, end) });
      start = end;
    }
  }
  return pages;
}

// PDF outlines form a linked list. Point each date at its first page.
function addDayBookmarks(pdf, days) {
  if (days.length < 2) return;
  const { context } = pdf;
  const root = context.nextRef();
  const refs = days.map(() => context.nextRef());
  days.forEach(({ label, page }, i) => {
    context.assign(refs[i], context.obj({
      Title: PDFHexString.fromText(label), Parent: root, Prev: refs[i - 1], Next: refs[i + 1],
      Dest: [page.ref, "FitH", page.getHeight()],
    }));
  });
  context.assign(root, context.obj({ Type: "Outlines", First: refs[0], Last: refs.at(-1), Count: refs.length }));
  pdf.catalog.set(PDFName.of("Outlines"), root);
}

export async function planPdf(plan, regularFont, boldFont) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(plan.title);
  pdf.setCreator("ITRTG Event Optimizer");
  const regular = await pdf.embedFont(regularFont, { subset: true });
  const bold = await pdf.embedFont(boldFont, { subset: true });
  const form = pdf.getForm();
  const pages = schedulePages(plan.schedule.days);
  const bookmarks = [];
  const white = rgb(1, 1, 1);
  const forest = rgb(0.07, 0.24, 0.18);
  const mint = rgb(0.84, 0.94, 0.88);
  const muted = rgb(0.29, 0.39, 0.35);
  const upgrade = pdfColor(UPGRADE_COLOR);
  const unchanged = pdfColor(UNCHANGED_COLOR);
  let step = 0;
  pages.forEach(({ label, rows }, index) => {
    const height = HEADER + ROW * rows.length + 26;
    const page = pdf.addPage([WIDTH, height]);
    if (pages[index - 1]?.label !== label) bookmarks.push({ label, page });
    function text(value, x, top, size, font, color, maxWidth) {
      if (value == null) return;
      const line = String(value);
      const width = font.widthOfTextAtSize(line, size);
      if (width > maxWidth) size *= maxWidth / width;
      page.drawText(line, { x, y: height - top, size, font, color });
    }
    function band(top, h, color) {
      page.drawRectangle({ x: 0, y: height - top - h, width: WIDTH, height: h, color });
    }
    band(0, 70, forest);
    text(plan.title, 12, 17, 10, bold, mint, 240);
    text(`${index + 1} / ${pages.length}`, 266, 17, 10, regular, mint, 44);
    text(label, 12, 40, 17, bold, white, 296);
    text(plan.zone, 12, 58, 10, regular, mint, 296);
    band(70, 26, mint);
    const [time, generator, level, speed] = plan.schedule.headers;
    text(time, 38, 87, 10, bold, forest, 58);
    text(generator, 102, 87, 10, bold, forest, 112);
    text(level, 225, 87, 10, bold, forest, 40);
    text(speed, 275, 87, 10, bold, forest, 40);
    rows.forEach((row, i) => {
      const top = HEADER + i * ROW;
      if (i % 2) band(top, ROW, rgb(0.95, 0.97, 0.96));
      form.createCheckBox("step-" + ++step).addToPage(page, {
        x: 10, y: height - top - 23, width: 18, height: 18, borderWidth: 1,
        borderColor: rgb(0.49, 0.63, 0.56), backgroundColor: white, textColor: forest,
      });
      text(localTime(row.at, true), 38, top + 19, 12, regular, muted, 58);
      text(row.generator, 102, top + 19, 12, regular, forest, 112);
      text(row.level, 231, top + 19, 13, row.levelChanged ? bold : regular, row.levelChanged ? upgrade : unchanged, 38);
      text(row.speed, 283, top + 19, 13, row.speedChanged ? bold : regular, row.speedChanged ? upgrade : unchanged, 32);
    });
    band(height - 26, 1, mint);
    text(plan.schedule.hint, 12, height - 9, 10, regular, muted, 296);
  });
  addDayBookmarks(pdf, bookmarks);
  return pdf.save();
}

export async function downloadPlanPdf(plan) {
  const [regular, bold] = await Promise.all([
    import("roboto-fontface/fonts/roboto/Roboto-Regular.woff?inline"),
    import("roboto-fontface/fonts/roboto/Roboto-Bold.woff?inline"),
  ]);
  const bytes = await planPdf(plan, regular.default, bold.default);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = plan.fileBase + ".pdf";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
