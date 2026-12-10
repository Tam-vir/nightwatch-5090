/**
 * Time helpers. Every timestamp the grader sends is Bangladesh Standard Time
 * (UTC+06:00), whole seconds, formatted `YYYY-MM-DDTHH:MM:SS+06:00` (PS 7.2).
 *
 * All "Dhaka clock" readings - `txn.hour`, the hold-capacity buckets, and
 * `counterparty.first_seen_days` - must use Dhaka local time, not the server's
 * local time and not UTC. A night runs 22:30 -> 04:00, so it crosses midnight
 * and the two calendars disagree.
 */

/** Fixed offset for Bangladesh Standard Time. */
export const DHAKA_OFFSET_MINUTES = 6 * 60;
export const MS_PER_MINUTE = 60_000;
export const MS_PER_DAY = 86_400_000;

/**
 * Parse a `YYYY-MM-DDTHH:MM:SS+06:00` timestamp into epoch milliseconds.
 * Returns null when the value is absent or not a well-formed timestamp.
 */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.exec(
      value,
    );

  if (!match) {
    return null;
  }

  const [, year, month, day, hour, minute, second, offset] = match;

  const utcMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );

  if (Number.isNaN(utcMs)) {
    return null;
  }

  let offsetMinutes = 0;
  if (offset !== undefined && offset !== "Z") {
    const sign = offset.startsWith("-") ? -1 : 1;
    const digits = offset.slice(1).replace(":", "");
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  }

  return utcMs - offsetMinutes * MS_PER_MINUTE;
}

/** Shift epoch milliseconds into Dhaka local time, as a UTC-shifted timestamp. */
function toDhakaParts(ms: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const shifted = new Date(ms + DHAKA_OFFSET_MINUTES * MS_PER_MINUTE);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

/**
 * The hour a clock in Dhaka showed when the event happened, 0-23.
 * RL section 2: `txn.hour`.
 */
export function dhakaHour(ms: number): number {
  return toDhakaParts(ms).hour;
}

/**
 * The Dhaka calendar date of an instant, as `YYYY-MM-DD`.
 * Used by `counterparty.first_seen_days`, which counts calendar days in Dhaka.
 */
export function dhakaDate(ms: number): string {
  const { year, month, day } = toDhakaParts(ms);
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * How many days ago a `YYYY-MM-DD` date was, counted on the Dhaka calendar.
 * `null` when the date is absent or unparseable.
 */
export function daysSinceOnDhakaCalendar(firstSeen: string | null | undefined, nowMs: number): number | null {
  if (typeof firstSeen !== "string" || firstSeen.length === 0) {
    return null;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(firstSeen);
  if (!match) {
    return null;
  }

  const [, year, month, day] = match;
  const seenMs = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (Number.isNaN(seenMs)) {
    return null;
  }

  const nowDate = dhakaDate(nowMs);
  const nowMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(nowDate);
  if (!nowMatch) {
    return null;
  }

  const [, ny, nm, nd] = nowMatch;
  const todayMs = Date.UTC(Number(ny), Number(nm) - 1, Number(nd));

  return Math.floor((todayMs - seenMs) / MS_PER_DAY);
}

/**
 * Whole minutes between two instants, rounded down.
 * RL section 1.6 rule 4: "Minutes are whole minutes, rounded down."
 */
export function minutesBetween(fromMs: number, toMs: number): number {
  return Math.floor((toMs - fromMs) / MS_PER_MINUTE);
}

/**
 * Whether `candidateMs` lies in the window `[nowMs - windowMinutes, nowMs]`.
 * RL section 1.6 rule 4: both ends of the window are included.
 */
export function withinWindow(candidateMs: number, nowMs: number, windowMinutes: number): boolean {
  const delta = nowMs - candidateMs;
  return delta >= 0 && delta <= windowMinutes * MS_PER_MINUTE;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}
