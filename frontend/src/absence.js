// Calendar rules use local wall time. Concrete instants are frozen for each run.
const HOUR = 3600000;
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const pad = number => String(number).padStart(2, "0");

export function localDate(value) {
  const d = new Date(value);
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
}

export function localTime(value, seconds = false) {
  const d = new Date(value);
  return [pad(d.getHours()), pad(d.getMinutes()), ...(seconds ? [pad(d.getSeconds())] : [])].join(":");
}

export function localDateTime(value) {
  return localDate(value) + "T" + localTime(value, true);
}

function atTime(day, time, offset = 0) {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, hours, minutes).getTime();
}

export function validRule(rule) {
  const validTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!validTime(rule.start) || !validTime(rule.end) || rule.start === rule.end) return false;
  if (rule.date != null) {
    return /^\d{4}-\d{2}-\d{2}$/.test(rule.date) && localDate(rule.date + "T12:00") === rule.date && !rule.days?.length;
  }
  return Boolean(rule.days?.length) && rule.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6);
}

export function scheduleValid(input) {
  return (input.calendar?.rules || []).every(validRule)
    && (input.busy_times || []).every(period => period.start_hour >= 0 && period.end_hour > period.start_hour);
}

export function mergeIntervals(intervals) {
  const result = [];
  for (const { start_hour, end_hour } of [...intervals].sort((a, b) => a.start_hour - b.start_hour)) {
    if (end_hour <= start_hour) continue;
    const previous = result.at(-1);
    if (previous && start_hour <= previous.end_hour) previous.end_hour = Math.max(end_hour, previous.end_hour);
    else result.push({ start_hour, end_hour });
  }
  return result;
}

export function calendarIntervals(rules, startMs, durationSeconds) {
  if (!rules?.length || durationSeconds <= 0) return [];
  const endMs = startMs + durationSeconds * 1000;
  const intervals = [];
  const valid = rules.filter(validRule);
  const day = new Date(startMs);
  // A night beginning yesterday may cover the first minutes of the run.
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  while (day.getTime() < endMs) {
    for (const rule of valid) {
      if (rule.date ? rule.date !== localDate(day) : !rule.days.includes(day.getDay())) continue;
      const from = Math.max(startMs, atTime(day, rule.start));
      const to = Math.min(endMs, atTime(day, rule.end, rule.end < rule.start ? 1 : 0));
      if (from < to) intervals.push({ start_hour: (from - startMs) / HOUR, end_hour: (to - startMs) / HOUR });
    }
    // Calendar arithmetic keeps a 07:00 wake-up at 07:00 on clock-change days.
    day.setDate(day.getDate() + 1);
  }
  return mergeIntervals(intervals);
}

export function scheduledInput(input, startMs, legacy = false) {
  if (!input.calendar?.rules?.length) return input;
  const rules = input.calendar.rules;
  const intervals = calendarIntervals(rules, startMs, input.duration_seconds);
  if (legacy) {
    return { ...input, busy_times: mergeIntervals([...input.busy_times, ...intervals]) };
  }
  return { ...input, calendar: { time_zone: localZone(), rules, intervals } };
}

export function draftInput(input) {
  if (!input.calendar) return input;
  return { ...input, calendar: { time_zone: localZone(), rules: input.calendar.rules, intervals: [] } };
}

export function calendarDays(input, now) {
  const intervals = mergeIntervals([
    ...input.busy_times,
    ...calendarIntervals(input.calendar?.rules, now, input.duration_seconds),
  ]);
  const finish = now + input.duration_seconds * 1000;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const days = [];
  while (day.getTime() < finish) {
    const start = day.getTime();
    day.setDate(day.getDate() + 1);
    const end = day.getTime();
    const slices = [];
    for (const item of intervals) {
      const from = Math.max(start, now + Math.round(item.start_hour * HOUR));
      const to = Math.min(end, finish, now + Math.round(item.end_hour * HOUR));
      if (from >= to) continue;
      slices.push({
        start: localTime(from), end: to === end ? "24:00" : localTime(to),
        left: (from - start) / (end - start), width: (to - from) / (end - start),
      });
    }
    days.push({ start, date: localDate(start), slices });
  }
  return days;
}
