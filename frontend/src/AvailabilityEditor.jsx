import { useEffect, useMemo, useState } from "react";
import { useI18n } from "./I18nProvider.jsx";
import { WEEKDAYS, calendarDays, localDate, localZone, validRule } from "./absence.js";

function Weekdays({ days, choose }) {
  const { t, locale } = useI18n();
  const names = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const full = new Intl.DateTimeFormat(locale, { weekday: "long" });
  return <div className="calendar-weekdays">
    <div className="weekday-choices" role="group" aria-label={t("Days of the week")}>
      {WEEKDAYS.map(day => {
        const date = new Date(2026, 0, 4 + day);
        return <button key={day} type="button" aria-label={full.format(date)} aria-pressed={days.includes(day)}
          onClick={() => choose(days.includes(day) ? days.filter(value => value !== day) : [...days, day])}>
          {names.format(date)}
        </button>;
      })}
    </div>
    <div className="calendar-shortcuts">
      <button onClick={() => choose([...WEEKDAYS])}>{t("Every day")}</button>
      <button onClick={() => choose(WEEKDAYS.slice(0, 5))}>{t("Weekdays")}</button>
      <button onClick={() => choose(WEEKDAYS.slice(5))}>{t("Weekend")}</button>
    </div>
  </div>;
}

function AbsenceRule({ rule, index, change, remove }) {
  const { t } = useI18n();
  return <div className="absence-rule" role="group" aria-label={t("Absence {0}", [index + 1])}>
    <div className="absence-clock">
      <label>{t("From")}<input type="time" value={rule.start} onChange={event => change({ start: event.target.value })} /></label>
      <span aria-hidden="true">→</span>
      <label>{t("To")}<input type="time" value={rule.end} onChange={event => change({ end: event.target.value })} /></label>
      {rule.start && rule.end && rule.end < rule.start && <span className="overnight">{t("Next day")}</span>}
      <button className="icon-button" aria-label={t("Remove absence {0}", [index + 1])} onClick={remove}>×</button>
    </div>
    {rule.date != null
      ? <label>{t("Start date")}<input type="date" value={rule.date} onChange={event => change({ date: event.target.value })} /></label>
      : <Weekdays days={rule.days} choose={days => change({ days })} />}
    {!validRule(rule) && <small className="field-error" role="alert">{t("Choose weekdays or a date and two different times")}</small>}
  </div>;
}

export default function AvailabilityEditor({ input, setInput }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(Date.now);
  const [week, setWeek] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const rules = input.calendar?.rules || [];
  const days = useMemo(() => calendarDays(input, now), [input, now]);
  const weeks = Math.ceil(days.length / 7);
  const page = Math.max(0, Math.min(week, weeks - 1));
  const shown = days.slice(page * 7, page * 7 + 7);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const zone = localZone();
  const offset = new Intl.DateTimeFormat(locale, { timeZoneName: "shortOffset" }).formatToParts(now)
    .find(part => part.type === "timeZoneName")?.value;
  function setRules(next) {
    setInput(current => ({ ...current, calendar: next.length ? { time_zone: zone, rules: next, intervals: [] } : null }));
  }
  function addOnce(day) {
    setRules([...rules, { date: day, days: [], start: "12:00", end: "14:00" }]);
  }
  function setHours(busy_times) {
    setInput(current => ({ ...current, busy_times }));
  }
  return <section className="section-card settings-section availability" id="absence-calendar">
    <div className="section-heading">
      <div><h3>{t("Absence calendar")}</h3><small>{t("Local time")} · {zone} ({offset})</small></div>
      <div className="actions">
        <button className="button secondary" onClick={() => setRules([...rules, {
          days: [...WEEKDAYS], date: null, start: "23:00", end: "07:00",
        }])}>{t("Add sleep")}</button>
        <button className="button ghost" onClick={() => setRules([...rules, {
          days: WEEKDAYS.slice(0, 5), date: null, start: "09:00", end: "18:00",
        }])}>{t("Weekly")}</button>
        <button className="button ghost" onClick={() => addOnce(shown[0]?.date || localDate(now))}>{t("On a date")}</button>
      </div>
    </div>
    <p>{t("Select the days when an absence starts. Production continues until you return to make purchases.")}</p>
    {rules.length > 0 && <div className="absence-rules">{rules.map((rule, index) =>
      <AbsenceRule key={index} rule={rule} index={index}
        change={changes => setRules(rules.map((item, i) => i === index ? { ...item, ...changes } : item))}
        remove={() => setRules(rules.filter((_, i) => i !== index))} />)}</div>}
    {shown.length > 0 && <div className="absence-preview">
      <div className="section-heading">
        <div><strong>{date.format(shown[0].start)} – {date.format(shown.at(-1).start)}</strong>
          <small>{t("Select a day to add a one-time absence.")}</small></div>
        <div className="actions">
          <button className="icon-button" aria-label={t("Previous week")} disabled={page === 0} onClick={() => setWeek(page - 1)}>‹</button>
          <button className="icon-button" aria-label={t("Next week")} disabled={page + 1 >= weeks} onClick={() => setWeek(page + 1)}>›</button>
        </div>
      </div>
      <div className="absence-days">{shown.map(day =>
        <button className={day.date === localDate(now) ? "today" : ""} key={day.date} onClick={() => addOnce(day.date)}
          title={t("Add an absence on {0}", [day.date])}>
          <span className="day-title">{weekday.format(day.start)} <b>{date.format(day.start)}</b></span>
          <span className="day-track" aria-hidden="true">{day.slices.map((slice, i) =>
            <i key={i} style={{ left: (100 * slice.left) + "%", width: (100 * slice.width) + "%" }} />)}</span>
          <span className="day-hours">{day.slices.length ? day.slices.map((slice, i) =>
            <span key={i}>{slice.start}–{slice.end}</span>) : t("Free")}</span>
        </button>)}</div>
    </div>}
    <details className="relative-hours" open={input.busy_times.length > 0 ? true : undefined}>
      <summary>{t("Hours from the start of the simulation")} · {input.busy_times.length}</summary>
      {input.busy_times.map((busy, index) => <div className="busy-row" key={index}>
        {["start_hour", "end_hour"].map(key => <label key={key}>{key === "start_hour" ? t("From") : t("To")}
          <input type="number" step="any" min="0" value={busy[key]} onChange={event => setHours(input.busy_times.map((item, i) =>
            i === index ? { ...item, [key]: Number(event.target.value) } : item))} /></label>)}
        <button className="button danger subtle" onClick={() => setHours(input.busy_times.filter((_, i) => i !== index))}>{t("Delete")}</button>
        {busy.end_hour <= busy.start_hour && <small className="field-error">{t("A busy period must end after it starts")}</small>}
      </div>)}
      <button className="button ghost" onClick={() => setHours([...input.busy_times, { start_hour: 0, end_hour: 1 }])}>{t("Add")}</button>
    </details>
  </section>;
}
