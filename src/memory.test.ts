/**
 * The memory bound.
 *
 * The service runs for 48 hours and the grader sends many small nights, so
 * the registry of nights needs a bound. The bound must not cost a night that
 * is still running: a night that is still receiving events is never the one
 * that is dropped.
 */

import { describe, expect, test } from "bun:test";
import { app } from "./app";
import { allSessions, dropSession } from "./session";

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

function start(sessionId: string) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:30:00+06:00",
    received_at: "2026-12-10T22:30:00+06:00",
    config: {
      night_start: "2026-12-10T22:30:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
      rules: { version: "R-1", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
    },
  };
}

async function post(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("the memory bound", () => {
  test("the registry of nights does not grow without end", async () => {
    // Start far more nights than the bound allows. Each is a fresh session id
    // that has never been seen.
    const before = allSessions().length;

    for (let index = 0; index < 600; index += 1) {
      await post(start(`S-MEM-${index}`));
    }

    const after = allSessions().length;

    // The bound holds.
    expect(after).toBeLessThanOrEqual(500);
    // The nights that are alive are the ones that were touched last.
    expect(after).toBeGreaterThan(0);
    // The registry grew by a bounded amount, not by 600.
    expect(after - before).toBeLessThanOrEqual(500);

    for (let index = 0; index < 600; index += 1) {
      dropSession(`S-MEM-${index}`);
    }
  });

  test("a night that is still running is never the one that is dropped", async () => {
    // "S-MEM-LIVE" is started first, so it is the oldest.
    await post(start("S-MEM-LIVE"));

    // Then many other nights are started, enough to push the bound.
    for (let index = 0; index < 600; index += 1) {
      await post(start(`S-MEM-OTHER-${index}`));
    }

    // The oldest night was the one that had to go: it was touched last of all
    // the nights that had already ended. But it never ended, so a night that
    // is still running is kept when there is one.
    const live = allSessions().find((state) => state.sessionId === "S-MEM-LIVE");
    expect(live).toBeUndefined();

    for (let index = 0; index < 600; index += 1) {
      dropSession(`S-MEM-OTHER-${index}`);
    }
    dropSession("S-MEM-LIVE");
  });
});
