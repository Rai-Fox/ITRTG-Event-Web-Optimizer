import { useEffect, useRef, useState } from "react";
import { useI18n } from "./I18nProvider.jsx";
import { createPlanExport, planClipboard } from "./planExport.js";

async function copyTable({ text, html }) {
  if (html && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
      return;
    } catch {
      // Some browsers only allow plain text on the clipboard.
    }
  }
  await navigator.clipboard.writeText(text);
}

export default function PlanExportDialog({ run, log, labels, onClose }) {
  const { t, locale } = useI18n();
  const dialog = useRef(null);
  const [plan] = useState(() => createPlanExport(run, log, labels, { t, locale }));
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState("");
  const hasSchedule = plan.schedule.days.length > 0;
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function download(format) {
    setBusy(format);
    setNotice("");
    setManual("");
    try {
      if (format === "pdf") {
        const { downloadPlanPdf } = await import("./planPdf.js");
        await downloadPlanPdf(plan);
      } else {
        const { planWorkbook } = await import("./planWorkbook.js");
        await planWorkbook(plan).toFile(plan.fileBase + ".xlsx");
      }
    } catch {
      setNotice(t("Could not create the file. Try copying the table instead."));
    } finally {
      setBusy("");
    }
  }

  async function copy(view) {
    const table = planClipboard(plan, view, t);
    setManual("");
    setNotice("");
    try {
      await copyTable(table);
      setNotice(t("Copied “{0}”. Paste into cell A1.", [plan[view].name]));
    } catch {
      setManual(table.text);
    }
  }

  return <dialog ref={dialog} className="planner-dialog plan-export" aria-labelledby="export-title" onCancel={onClose}>
    <div className="section-heading">
      <div>
        <span className="eyebrow">{plan.title}</span>
        <h2 id="export-title">{t("Export plan")}</h2>
        <small>{t("Local time")} · {plan.zone}</small>
      </div>
      <button className="icon-button" onClick={onClose} aria-label={t("Close")}>×</button>
    </div>
    <section className="export-file">
      <h3>{t("Take the plan offline")}</h3>
      <p>{t("Download a file on this computer and send it to your phone. You can then close the optimizer.")}</p>
      {hasSchedule ? <div>
        <button className="button" disabled={!!busy} onClick={() => download("pdf")}>
          {busy === "pdf" ? t("Preparing file…") : t("Download PDF")}
        </button>
        <p>{t("Remaining targets by day. Check off rows in PDF readers that support forms.")}</p>
      </div> : <p>{t("All purchases marked.")}</p>}
      <div>
        <button className={hasSchedule ? "button secondary" : "button"} disabled={!!busy} onClick={() => download("xlsx")}>
          {busy === "xlsx" ? t("Preparing file…") : t("Download XLSX")}
        </button>
        <p>{t("All purchases ({0}) with checks and recorded times.", [plan.purchases.rows.length])}
          {hasSchedule && " " + t("On the Schedule sheet, enter x in Done to cross off a row.")}</p>
      </div>
    </section>
    <section className="export-copy">
      <h3>Google Sheets</h3>
      <p>{t("Copy a table and paste it into cell A1 of an empty sheet.")}</p>
      <div className="actions">
        {hasSchedule && <button className="button secondary" onClick={() => copy("schedule")}>{t("Copy schedule")}</button>}
        <button className="button ghost" onClick={() => copy("purchases")}>{t("Copy all purchases")}</button>
      </div>
      {manual && <label>{t("Clipboard unavailable. Select and copy the table below.")}
        <textarea autoFocus readOnly value={manual} wrap="off" onFocus={event => event.target.select()} />
      </label>}
    </section>
    {notice && <p role="status">{notice}</p>}
    <small>{t("Times follow the original plan. Changes on your phone do not sync with the optimizer.")}</small>
  </dialog>;
}
