export interface SendSchedule {
  // IANA zone chosen on the Schedule tab. Days and hours are always read in this zone.
  timezone: string;
  // Weekday numbers with Sunday = 0 ... Saturday = 6 (the same numbering the Schedule tab saves).
  days: number[];
  start: string;
  end: string;
  // Optional per-weekday hours (keys "0"–"6"); days without an entry use start/end.
  hours?: Record<string, { start: string; end: string }>;
  // Dates (YYYY-MM-DD in the schedule's time zone) with no sending, such as public holidays.
  skipDates?: string[];
  // Optional names for those dates, keyed by date. Display only; the engine ignores them.
  skipNames?: Record<string, string>;
}

export const DEFAULT_SCHEDULE: SendSchedule = { timezone: "UTC", days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" };

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(tz, f);
  }
  return f;
}

export function localParts(date: Date, tz: string): { weekday: number; minutes: number } {
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  for (const p of formatter(tz).formatToParts(date)) {
    if (p.type === "weekday") weekday = WEEKDAYS[p.value] ?? 0;
    else if (p.type === "hour") hour = Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
  }
  return { weekday, minutes: hour * 60 + minute };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function dayHours(s: SendSchedule, weekday: number) {
  return s.hours?.[String(weekday)] ?? { start: s.start, end: s.end };
}

export function isInWindow(date: Date, s: SendSchedule): boolean {
  const { weekday, minutes } = localParts(date, s.timezone);
  if (!s.days.includes(weekday)) return false;
  if (s.skipDates?.length && s.skipDates.includes(localDayKey(date, s.timezone))) return false;
  const h = dayHours(s, weekday);
  return minutes >= toMinutes(h.start) && minutes < toMinutes(h.end);
}

const STEP_MS = 5 * 60 * 1000;

// Earliest instant at or after `from` that falls inside the window. Walks in 5-minute steps so DST shifts are handled by Intl.
export function nextWindowStart(from: Date, s: SendSchedule): Date | null {
  if (!s.days.some((d) => { const h = dayHours(s, d); return toMinutes(h.end) > toMinutes(h.start); })) return null;
  if (isInWindow(from, s)) return from;
  let t = Math.ceil(from.getTime() / STEP_MS) * STEP_MS;
  const limit = from.getTime() + (s.skipDates?.length ? 45 : 8) * 86400000;
  for (; t <= limit; t += STEP_MS) {
    if (isInWindow(new Date(t), s)) return new Date(t);
  }
  return null;
}

// The send time for something that becomes due at `due`: now/then if inside the window, otherwise the start of the next open window.
export function alignToWindow(due: Date, s: SendSchedule): Date {
  return nextWindowStart(due, s) ?? due;
}

// When the schedule changes, every email still waiting is placed again: from the moment it first became due (never earlier than now)
// to the start of the next open window of the new schedule.
export function recalculateDue(items: { dueAt: Date }[], s: SendSchedule, now: Date): Date[] {
  return items.map((i) => alignToWindow(new Date(Math.max(i.dueAt.getTime(), now.getTime())), s));
}

// Moves `from` forward by whole days, counting only days the schedule sends on (Thursday + 2 = Monday, Friday + 2 = Tuesday).
// The time of day is kept; the result is later placed in the sending window by alignToWindow.
export function addSendingDays(from: Date, days: number, s: SendSchedule): Date {
  if (days <= 0 || s.days.length === 0) return new Date(from.getTime() + Math.max(days, 0) * 86400000);
  let t = from.getTime();
  let left = days;
  for (let guard = 0; left > 0 && guard < 400; guard++) {
    t += 86400000;
    const d = new Date(t);
    if (s.days.includes(localParts(d, s.timezone).weekday) && !s.skipDates?.includes(localDayKey(d, s.timezone))) left--;
  }
  return new Date(t);
}

// The first sending time on a later day than `from`, in the schedule's time zone.
export function nextDayWindowStart(from: Date, s: SendSchedule): Date {
  const today = localDayKey(from, s.timezone);
  let t = Math.floor(from.getTime() / STEP_MS) * STEP_MS + STEP_MS;
  while (localDayKey(new Date(t), s.timezone) === today) t += STEP_MS;
  return alignToWindow(new Date(t), s);
}

// Daily counters reset at local midnight of the mailbox's time zone.
// One formatter per time zone: building it is slow, and the Emails page asks for the day key hundreds of thousands of times.
const dayFormatters = new Map<string, Intl.DateTimeFormat>();
export function localDayKey(date: Date, tz: string): string {
  let f = dayFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(tz, f);
  }
  return f.format(date);
}
