import { useEffect, useRef, useState } from "react";
import { useI18n } from "./I18nProvider.jsx";
import { progressPayload } from "./checklist.js";
import { formatTime } from "./runPresentation.js";
import { localTime } from "./absence.js";

export default function ProgressReview({ log, run, currentInput, labels, request, onCancel, onApply, onImport, canSearch }) {
  const { t, language } = useI18n();
  const dialog = useRef(null);
  const [snapshot, setSnapshot] = useState(null);
  const [edited, setEdited] = useState({});
  const [error, setError] = useState("");
  const [applying, setApplying] = useState(false);
  const [opened] = useState(Date.now);
  const duration = run.input.duration_seconds;
  const endpoint = "/api/runs/" + run.id + "/progress";

  function estimate(now) {
    const body = progressPayload(log.start, now, log.times, currentInput);
    if (body.elapsed_seconds >= duration) throw new Error("The plan has already ended.");
    return request(endpoint, { method: "POST", body: JSON.stringify(body) });
  }
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    let cancelled = false;
    async function load() {
      try {
        const state = await estimate(opened);
        if (!cancelled) setSnapshot(state);
      } catch (reason) {
        if (!cancelled) setError(reason.message);
      }
    }
    load();
    return () => { cancelled = true; element.close(); };
  }, []);

  function count(state, index) {
    if (Object.hasOwn(edited, index)) return edited[index];
    return state.uncertain_resources.includes(index) ? "" : state.resources[index];
  }
  const valid = snapshot && labels.every((_, index) => {
    const value = count(snapshot, index);
    return value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
  });
  async function apply(recalculate) {
    if (!valid || applying) return;
    setApplying(true);
    setError("");
    try {
      // Let production continue while the review is open. Manual counts take priority.
      const current = await estimate(Date.now());
      if (current.uncertain_resources.some(i => count(current, i) === "")) {
        setSnapshot(current);
        return;
      }
      await onApply({ ...current, resources: labels.map((_, i) => Number(count(current, i))) }, recalculate);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setApplying(false);
    }
  }

  return <dialog ref={dialog} className="planner-dialog progress-review" aria-labelledby="progress-title"
    onCancel={event => { if (applying) event.preventDefault(); else onCancel(); }}>
    <div className="section-heading">
      <div>
        <span className="eyebrow">{t("Run #{0}", [run.id])} · {t("{0} done", [log.completed])}</span>
        <h2 id="progress-title">{t("Review progress")}</h2>
      </div>
      <button className="icon-button" disabled={applying} onClick={onCancel} aria-label={t("Close")}>×</button>
    </div>
    {error && <p className="inline-message danger" role="alert">{t(error)}</p>}
    {!snapshot && !error && <p role="status">{t("Estimating resources…")}</p>}
    {snapshot && <>
      <p>{t("Estimated at {0} from your purchase times. {1} left in the event.",
        [localTime(opened, true), formatTime(duration - snapshot.elapsed_seconds, language)])}</p>
      <p>{t("Check the counts against the game. Edited counts take priority. Applying replaces the draft and keeps the original plan in History.")}</p>
      {snapshot.estimated_times > 0 && <p className="inline-warning">
        {t("Estimated purchase times for {0} old checks. Correct them in the full plan if needed.", [snapshot.estimated_times])}
      </p>}
      {snapshot.uncertain_resources.length > 0 && <p className="inline-warning" role="alert">
        {t("Some purchases were earlier than the estimated supply allowed. Enter the missing counts or import a screenshot.")}
      </p>}
      <div className="review-grid">
        {labels.map((label, index) => {
          const value = count(snapshot, index);
          const invalid = value === "" || Number(value) < 0;
          return <label key={label}>
            <strong>{label}</strong>
            <small>Level {snapshot.levels[index]} · Speed {snapshot.levels[index + labels.length]}</small>
            <input type="number" min="0" step="any" required aria-label={label + " Count"} aria-invalid={invalid}
              className={invalid ? "invalid" : ""} value={Object.hasOwn(edited, index) || value === "" ? value : Math.floor(value)}
              onChange={event => setEdited({ ...edited, [index]: event.target.value })} />
          </label>;
        })}
      </div>
    </>}
    <div className="actions">
      <button className="button ghost" disabled={applying} onClick={onCancel}>{t("Cancel")}</button>
      <button className="button ghost" disabled={applying} onClick={onImport}>{t("Import screenshot")}</button>
      {snapshot && <>
        <button className="button secondary" disabled={applying || !valid} onClick={() => apply(false)}>{t("Apply to planner")}</button>
        <button className="button" disabled={applying || !valid || !canSearch} onClick={() => apply(true)}>{t("Recalculate remaining plan")}</button>
      </>}
    </div>
  </dialog>;
}
