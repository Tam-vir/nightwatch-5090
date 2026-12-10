import { describe, expect, test } from "bun:test";
import {
  daysSinceOnDhakaCalendar,
  dhakaDate,
  dhakaHour,
  minutesBetween,
  parseTimestamp,
  withinWindow,
} from "./time";

describe("parseTimestamp", () => {
  test("parses a Bangladesh timestamp", () => {
    const ms = parseTimestamp("2026-12-10T23:20:00+06:00");
    expect(ms).toBe(Date.UTC(2026, 11, 10, 17, 20, 0));
  });

  test("parses a timestamp with a Z offset", () => {
    expect(parseTimestamp("2026-12-10T17:20:00Z")).toBe(Date.UTC(2026, 11, 10, 17, 20, 0));
  });

  test("parses a timestamp with a compact offset", () => {
    expect(parseTimestamp("2026-12-10T23:20:00+0600")).toBe(Date.UTC(2026, 11, 10, 17, 20, 0));
  });

  test("returns null for malformed values", () => {
    expect(parseTimestamp("not a timestamp")).toBeNull();
    expect(parseTimestamp("2026-12-10")).toBeNull();
    expect(parseTimestamp("")).toBeNull();
    expect(parseTimestamp(undefined)).toBeNull();
    expect(parseTimestamp(12345)).toBeNull();
  });
});

describe("dhakaHour", () => {
  test("reads the Dhaka clock hour, not UTC", () => {
    expect(dhakaHour(parseTimestamp("2026-12-10T23:20:00+06:00")!)).toBe(23);
    expect(dhakaHour(parseTimestamp("2026-12-10T17:20:00Z")!)).toBe(23);
  });

  test("rolls over past midnight", () => {
    expect(dhakaHour(parseTimestamp("2026-12-11T00:00:00+06:00")!)).toBe(0);
    expect(dhakaHour(parseTimestamp("2026-12-10T23:59:59+06:00")!)).toBe(23);
    expect(dhakaHour(parseTimestamp("2026-12-11T04:00:00+06:00")!)).toBe(4);
  });
});

describe("dhakaDate", () => {
  test("uses the Dhaka calendar date", () => {
    expect(dhakaDate(parseTimestamp("2026-12-11T00:30:00+06:00")!)).toBe("2026-12-11");
    expect(dhakaDate(parseTimestamp("2026-12-10T18:30:00Z")!)).toBe("2026-12-11");
  });
});

describe("daysSinceOnDhakaCalendar", () => {
  test("counts calendar days in Dhaka", () => {
    const now = parseTimestamp("2026-12-11T00:30:00+06:00")!;
    expect(daysSinceOnDhakaCalendar("2026-12-10", now)).toBe(1);
    expect(daysSinceOnDhakaCalendar("2026-12-11", now)).toBe(0);
    expect(daysSinceOnDhakaCalendar("2026-12-03", now)).toBe(8);
  });

  test("returns null when the date is absent", () => {
    const now = parseTimestamp("2026-12-11T00:30:00+06:00")!;
    expect(daysSinceOnDhakaCalendar(null, now)).toBeNull();
    expect(daysSinceOnDhakaCalendar(undefined, now)).toBeNull();
    expect(daysSinceOnDhakaCalendar("", now)).toBeNull();
  });
});

describe("minutesBetween", () => {
  test("rounds down to whole minutes", () => {
    const a = parseTimestamp("2026-12-10T23:05:00+06:00")!;
    const b = parseTimestamp("2026-12-10T23:20:00+06:00")!;
    expect(minutesBetween(a, b)).toBe(15);

    const c = parseTimestamp("2026-12-10T23:05:30+06:00")!;
    expect(minutesBetween(c, b)).toBe(14);
  });
});

describe("withinWindow", () => {
  const now = parseTimestamp("2026-12-10T23:20:00+06:00")!;

  test("includes both ends of the window", () => {
    const atStart = parseTimestamp("2026-12-10T23:10:00+06:00")!;
    const atEnd = parseTimestamp("2026-12-10T23:20:00+06:00")!;
    expect(withinWindow(atStart, now, 10)).toBe(true);
    expect(withinWindow(atEnd, now, 10)).toBe(true);
  });

  test("excludes events outside the window", () => {
    const before = parseTimestamp("2026-12-10T23:09:59+06:00")!;
    const after = parseTimestamp("2026-12-10T23:20:01+06:00")!;
    expect(withinWindow(before, now, 10)).toBe(false);
    expect(withinWindow(after, now, 10)).toBe(false);
  });
});
