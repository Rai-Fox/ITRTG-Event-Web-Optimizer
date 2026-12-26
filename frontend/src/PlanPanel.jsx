import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "./I18nProvider.jsx";
import PlanExportDialog from "./PlanExportDialog.jsx";
import { groupByLocalDay, planTime, progressPayload, timeBounds } from "./checklist.js";
import { localDateTime, localTime, localZone } from "./absence.js";
import { formatTime } from "./runPresentation.js";
import { ACTIVE_STATUSES } from "./workspace.js";

function Change({ kind, from, to }) {
  return <span className="stat-change">
    <span>{kind}</span> <span className="stat-before">{from}</span> <span className="stat-arrow">→</span> <b>{to}</b>
  </span>;
}

function UpgradeBatch({ batch, labels, onCheck }) {
  const { t } = useI18n();
  return <div className="upgrade-targets">
    {batch.upgrades.map(upgrade => {
      const label = labels[upgrade.resourceIndex];
      const contents = <>
        <strong>{label}</strong>
        {upgrade.fromLevel !== upgrade.level && <Change kind="Level" from={upgrade.fromLevel} to={upgrade.level} />}
        {upgrade.fromSpeed !== upgrade.speed && <Change kind="Speed" from={upgrade.fromSpeed} to={upgrade.speed} />}
      </>;
      if (!onCheck) return <div className="upgrade-target" key={label}>{contents}</div>;
      return <button key={label} className="upgrade-target actionable" title={t("Mark these upgrades as bought")}
        onClick={() => onCheck(batch.purchases.filter(p => p.upgrade_type % labels.length === upgrade.resourceIndex))}>
        <span className="mark-icon" aria-hidden="true">✓</span>{contents}
      </button>;
    })}
  </div>;
}

function Timing({ at, purchase, live = false }) {
  const { t, language, locale } = useI18n();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, at]);
  const delta = Math.round((at - now) / 1000);
  return <div className="purchase-timing">
    <time dateTime={new Date(at).toISOString()}>
      {new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" })} · {localTime(at, true)}
    </time>
    {live && <span className={delta < -60 ? "due-past" : "due-next"}>
      {delta > 0 ? t("In {0}", [formatTime(delta, language)])
        : delta < -60 ? t("Planned {0} ago", [formatTime(-delta, language)]) : t("Due now")}
    </span>}
    {!live && <span>{t("After {0} from plan start", [formatTime(purchase.elapsed_seconds, language)])}</span>}
  </div>;
}

function Readiness({ log, run, currentInput, request }) {
  const { t, language, locale } = useI18n();
  const [forecast, setForecast] = useState(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      const progress = progressPayload(log.start, Date.now(), log.times, currentInput);
      if (progress.elapsed_seconds >= run.input.duration_seconds) {
        setForecast({ marks: log.times, ended: true });
        return;
      }
      try {
        const state = await request("/api/runs/" + run.id + "/progress", {
          method: "POST", body: JSON.stringify(progress),
        });
        if (active) setForecast({ marks: log.times, state });
      } catch {
        if (active) setForecast(null);
      }
    }
    const debounce = setTimeout(refresh, 150);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearTimeout(debounce);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [log.times, log.start, run.id, run.input.duration_seconds, currentInput, request]);
  if (forecast?.marks !== log.times) return null;
  const state = forecast.state;
  if (forecast.ended || now >= log.start + run.input.duration_seconds * 1000) {
    return <small>{t("The plan has already ended.")}</small>;
  }
  if (state.uncertain_resources.length) return <small>{t("Review missing resource counts to estimate the next purchase.")}</small>;
  if (state.next_group_at == null) return <small>{t("Review the plan before the next purchase.")}</small>;
  const at = planTime(log.start, { elapsed_seconds: state.next_group_at });
  const delta = Math.ceil((at - now) / 1000);
  const day = new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" });
  return <div className="readiness-estimate">
    <strong>{delta > 0 ? t("Ready in about {0}", [formatTime(delta, language)]) : t("Estimated ready now")}</strong>
    <span>{t("Based on your checks · {0}", [day + " · " + localTime(at, true)])}</span>
  </div>;
}

function PurchaseTimeEditor({ item, log, onClose }) {
  const { t, locale } = useI18n();
  const dialog = useRef(null);
  const old = log.times[item.index];
  const [now] = useState(Date.now);
  const [wholeGroup, setWholeGroup] = useState(true);
  const together = old == null ? [item] : log.purchases.filter(p => log.times[p.index] === old);
  const targets = wholeGroup ? together : [item];
  const others = { ...log.times };
  targets.forEach(p => delete others[p.index]);
  const bounds = targets.map(p => timeBounds(log.purchases, others, p, log.start, now));
  const min = Math.max(...bounds.map(bound => bound.min));
  const max = Math.min(...bounds.map(bound => bound.max));
  const [value, setValue] = useState(() => localDateTime(old ?? Math.min(max, Math.max(min, planTime(log.start, item)))));
  const timestamp = new Date(value).getTime();
  const valid = Number.isFinite(timestamp) && timestamp >= Math.floor(min / 1000) * 1000 && timestamp <= max;
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className="planner-dialog edit-time" aria-labelledby="edit-time-title" onCancel={onClose}>
    <h3 id="edit-time-title">{t("When did you buy it?")}</h3>
    <p>{item.upgrade_name} · {item.level_after - 1} → {item.level_after}</p>
    <label>{t("Purchase time")} · {localZone()}
      <input type="datetime-local" step="1" value={value}
        min={localDateTime(min)} max={localDateTime(max)} onChange={event => setValue(event.target.value)} />
    </label>
    {together.length > 1 && <label className="check-option">
      <input type="checkbox" checked={wholeGroup} onChange={event => setWholeGroup(event.target.checked)} />
      {t("Apply to all {0} purchases marked together", [together.length])}
    </label>}
    {!valid && <small className="field-error" role="alert">{t("Select a time between {0} and {1}.",
      [new Date(min).toLocaleString(locale), new Date(max).toLocaleString(locale)])}</small>}
    <div className="actions">
      <button className="button ghost" onClick={onClose}>{t("Cancel")}</button>
      <button className="button" disabled={!valid} onClick={() => {
        log.changeTime(targets, timestamp);
        onClose();
      }}>{t("Save time")}</button>
    </div>
  </dialog>;
}

function ActualTime({ mark, planned, onClick, disabled }) {
  const { t, language, locale } = useI18n();
  const difference = Math.round((mark - planned) / 1000);
  const day = mark == null ? "" : new Date(mark).toLocaleDateString(locale, { day: "numeric", month: "short" });
  return <button className="actual-time" disabled={disabled} onClick={onClick} title={t("Edit purchase time")}>
    {mark == null ? t("Set purchase time") : <>
      <span>{t("Bought {0}", [day + " · " + localTime(mark, true)])}</span>
      <small>{!difference ? t("On time") : difference > 0
        ? t("{0} late", [formatTime(difference, language)]) : t("{0} early", [formatTime(-difference, language)])}</small>
    </>}
  </button>;
}

function FullPlan({ log, labels, editable, startingLevels }) {
  const { t, language, locale } = useI18n();
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState({});
  const [editing, setEditing] = useState(null);
  const [initiallyOpen] = useState(() => window.matchMedia("(min-width: 2200px)").matches);
  const [jump, setJump] = useState(false);
  const nextRow = useRef(null);
  const groups = useMemo(() => groupByLocalDay(log.purchases, log.start), [log.purchases, log.start]);
  const next = log.pending[0];
  const nextDay = groups.find(group => group.purchases.includes(next))?.key;
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
  useEffect(() => {
    if (!jump) return;
    nextRow.current?.scrollIntoView({ block: "center" });
    nextRow.current?.focus({ preventScroll: true });
    setJump(false);
  }, [jump]);
  function goToNext() {
    if (filter === "done") setFilter("pending");
    setExpanded(current => ({ ...current, [nextDay]: true }));
    setJump(true);
  }
  return <details className="full-plan" open={initiallyOpen || undefined}>
    <summary>{t("Full plan ·")} {log.purchases.length} {t("purchases")} · {t("{0} done", [log.completed])}</summary>
    <div className="plan-toolbar">
      <div className="plan-filter" role="group" aria-label={t("Show purchases")}>
        {[[ "all", t("All") ], [ "pending", t("Remaining") ], [ "done", t("Bought") ]].map(([key, title]) =>
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{title}</button>)}
      </div>
      {next && <button className="button ghost compact-button" onClick={goToNext}>{t("First unchecked")}</button>}
      <small>{t("Local time")} · {localZone()}</small>
    </div>
    <p className="checklist-help">{editable
      ? t("Checking a target includes earlier levels of the same stat. Clear it to undo that level and higher ones. Click a purchase time to correct it.")
      : t("Checks are available when the search finishes.")}</p>
    <div className="plan-content">
    <div className="plan-scroll">
      {groups.map(group => {
        const done = group.purchases.filter(p => Object.hasOwn(log.times, p.index)).length;
        const visible = group.purchases.filter(p => filter === "all" || Object.hasOwn(log.times, p.index) === (filter === "done"));
        if (!visible.length) return null;
        const isOpen = expanded[group.key] ?? (group.key === nextDay || filter !== "all" || !next);
        return <section className="purchase-day" key={group.key}>
          <button className="day-toggle" aria-expanded={isOpen} onClick={() => setExpanded(current => ({ ...current, [group.key]: !isOpen }))}>
            <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
            <strong>{dayLabel.format(group.at)}</strong>
            <span>{t("{0} of {1} done", [done, group.purchases.length])}</span>
          </button>
          {isOpen && visible.map(purchase => {
            const checked = Object.hasOwn(log.times, purchase.index);
            const planned = planTime(log.start, purchase);
            const isNext = purchase.index === next?.index;
            return <div key={purchase.index} className={"purchase-row" + (checked ? " purchase-done" : isNext ? " purchase-next" : "")}>
              <label>
                <input type="checkbox" checked={checked} disabled={!editable} ref={isNext ? nextRow : null}
                  onChange={event => log.check([purchase], event.target.checked)} />
                <time dateTime={new Date(planned).toISOString()} title={t("After {0} from plan start", [formatTime(purchase.elapsed_seconds, language)])}>
                  {localTime(planned, true)}
                </time>
                <span className="purchase-target">
                  <strong>{labels[purchase.upgrade_type % labels.length]}</strong>
                  <Change kind={purchase.upgrade_type < labels.length ? "Level" : "Speed"} from={purchase.level_after - 1} to={purchase.level_after} />
                </span>
              </label>
              {checked && <ActualTime mark={log.times[purchase.index]} planned={planned} disabled={!editable} onClick={() => setEditing(purchase)} />}
              {isNext && <small className="next-marker">{t("Next purchase")}</small>}
            </div>;
          })}
        </section>;
      })}
      {(filter === "done" && !log.completed || filter === "pending" && !next) &&
        <p className="empty-state compact">{filter === "done" ? t("No purchases marked yet.") : t("All purchases marked.")}</p>}
    </div>
    {log.completed > 0 && <aside className="checked-summary">
      <h4>{t("Levels from checkmarks")}</h4>
      {labels.map((label, index) => {
        const speed = index + labels.length;
        const levelChanged = log.completedLevels[index] !== startingLevels[index];
        const speedChanged = log.completedLevels[speed] !== startingLevels[speed];
        if (!levelChanged && !speedChanged) return null;
        return <div key={label} className="purchase-target">
          <strong>{label}</strong>
          {levelChanged && <Change kind="Level" from={startingLevels[index]} to={log.completedLevels[index]} />}
          {speedChanged && <Change kind="Speed" from={startingLevels[speed]} to={log.completedLevels[speed]} />}
        </div>;
      })}
    </aside>}
    </div>
    {editing && <PurchaseTimeEditor item={editing} log={log} onClose={() => setEditing(null)} />}
  </details>;
}

export default function PlanPanel({ run, currentInput, labels, log, archived, onReview, reviewEnabled, stale, request }) {
  const { t, language } = useI18n();
  const [exportOpen, setExportOpen] = useState(false);
  const editable = !ACTIVE_STATUSES.has(run.status);
  const [first, ...later] = log.upcoming;
  const total = log.purchases.length;
  const at = first ? planTime(log.start, first) : null;
  if (!total) return <section className="section-card path-panel">
    <p className="empty-state compact">{run.result.search_stats?.stop_reason === "reward_caps"
      ? t("All rewards will reach their limits without further upgrades.") : t("No purchases in this plan.")}</p>
  </section>;
  return <section className="section-card path-panel" aria-label={t("Purchase plan")}>
    <div className="plan-progress">
      <h3>{t("Purchase plan")}</h3>
      <progress value={log.completed} max={total} aria-label={t("Purchases completed")} />
      <strong>{log.completed} / {total}</strong>
      {editable && log.canUndo && <button className="button ghost compact-button" onClick={log.undo}>{t("Undo last check change")}</button>}
      {!archived && editable && log.completed > 0 && <button className="button secondary compact-button" disabled={!reviewEnabled} onClick={onReview}>{t("Review progress")}</button>}
      {editable && <button className="button ghost compact-button export-plan-button" aria-haspopup="dialog"
        onClick={() => setExportOpen(true)}>{t("Export plan")}</button>}
    </div>
    {exportOpen && <PlanExportDialog run={run} log={log} labels={labels} onClose={() => setExportOpen(false)} />}
    {log.failed && <p className="field-error" role="alert">{t("Could not save checkmarks in this browser.")}</p>}
    <div className="plan-layout">
    <div className="plan-lead">
    {first ? <div className="plan-columns">
      <div className="focus-batch">
        <h4>{t("Next purchase")}</h4>
        <Timing at={at} purchase={first} live={!archived} />
        {reviewEnabled && log.completed > 0 && <Readiness log={log} run={run} currentInput={currentInput} request={request} />}
        <UpgradeBatch labels={labels} batch={first} onCheck={editable ? log.check : null} />
        {editable && <button className="button mark-group" onClick={() => log.check(first.purchases)}>
          {first.purchaseCount > 1 ? t("Mark group as bought ({0})", [first.purchaseCount]) : t("Mark as bought")}
        </button>}
      </div>
      {later.length > 0 && <div className="next-upgrades">
        <h4>{t("Next steps")}</h4>
        {later.map(batch => <div className="later-batch" key={batch.elapsed_seconds}>
          <Timing at={planTime(log.start, batch)} purchase={batch} />
          <UpgradeBatch labels={labels} batch={batch} onCheck={editable ? log.check : null} />
        </div>)}
      </div>}
    </div> : <p className="all-checked" role="status">{t("All purchases marked.")}</p>}
    <small className="plan-context">{t("Original schedule · {0} from start", [formatTime(run.input.duration_seconds, language)])}
      {editable ? " · " + t("Checks are saved in this browser for this plan.") : " · " + t("Checks are available when the search finishes.")}
      {stale && !archived && " " + t("This plan uses the previous game state.")}
    </small>
    </div>
    <FullPlan log={log} labels={labels} editable={editable} startingLevels={run.input.current_levels} />
    </div>
  </section>;
}
