/**
 * Concurrency and timing (PS section 12).
 *
 *   - "Several of your nights run at the same time."
 *   - "Load: bursts of up to about 30 requests."
 *   - "Per-request timeout: each /decide call is answered within 8s."
 *   - "Uptime: your service stays up for the whole 48-hour evaluation window."
 *
 * The dangerous case is many money-outs on one account at once: the money must
 * never be spent twice. The decide path has no await between reading a
 * balance and changing it, so Bun's single thread makes that impossible by
 * construction - these tests check that it stays that way.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession, getSession } from "./session";

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

async function post(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function start(sessionId: string, balance = 80000) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:30:00+06:00",
    received_at: "2026-12-10T22:30:00+06:00",
    config: {
      night_start: "2026-12-10T22:30:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: 100,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance }],
      rules: {
        version: "R-1",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [],
      },
    },
  };
}

function transfer(seq: number, sessionId: string, amount: number) {
  return {
    session_id: sessionId,
    seq,
    type: "TRANSFER",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:00+06:00",
    customer: CUSTOMER,
    account_id: "A-113",
    rail: "NPSB",
    device_id: "D-ff02",
    geo: "Dhaka",
    counterparty: { account_id: "X-771", first_seen: null },
    amount,
  };
}

describe("several nights at once", () => {
  beforeEach(() => {
    for (const id of ["S-C1", "S-C2", "S-C3", "S-C4", "S-C5"]) {
      dropSession(id);
    }
  });

  test("five nights run at the same time without mixing up", async () => {
    const sessions = ["S-C1", "S-C2", "S-C3", "S-C4", "S-C5"];

    // Every night starts at the same time.
    await Promise.all(sessions.map((id) => post(start(id))));

    // Every night sends its own events.
    const results = await Promise.all(
      sessions.map((id) => post(transfer(2, id, 20000))),
    );

    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body["decision"]).toBe("APPROVE");
      expect(result.body["balance_after"]).toBe(60000);
    }

    // Every night has its own money.
    for (const id of sessions) {
      expect(getSession(id)!.accounts.get("A-113")?.balance).toBe(60000);
    }
  });
});

describe("a burst of requests", () => {
  beforeEach(() => {
    dropSession("S-C1");
  });

  test("thirty concurrent money-outs never overdraw the account", async () => {
    // The account has 80000 and every transfer asks for 10000, so exactly
    // eight of them can be approved.
    await post(start("S-C1"));

    const transfers = [];
    for (let seq = 2; seq <= 31; seq += 1) {
      transfers.push(transfer(seq, "S-C1", 10000));
    }

    const results = await Promise.all(transfers.map((event) => post(event)));

    const approved = results.filter((result) => result.body["decision"] === "APPROVE");
    const declined = results.filter((result) => result.body["decision"] === "DECLINE");

    // Eight fit, twenty-two do not.
    expect(approved.length).toBe(8);
    expect(declined.length).toBe(22);

    // The balance never goes below zero.
    const balance = getSession("S-C1")!.accounts.get("A-113")!.balance;
    expect(balance).toBe(0);
    expect(balance).toBeGreaterThanOrEqual(0);

    // Every decline says why.
    for (const result of declined) {
      expect(result.body["reason_codes"]).toEqual(["INSUFFICIENT_FUNDS"]);
    }
  });

  test("every request of a burst is answered", async () => {
    await post(start("S-C1"));

    const events = [];
    for (let seq = 2; seq <= 31; seq += 1) {
      events.push(transfer(seq, "S-C1", 1000));
    }

    const results = await Promise.all(events.map((event) => post(event)));

    expect(results.length).toBe(30);
    for (const result of results) {
      expect(result.status).toBe(200);
    }
  });

  test("the same event delivered thirty times at once is answered once and replayed", async () => {
    await post(start("S-C1"));

    const event = transfer(2, "S-C1", 5000);
    const results = await Promise.all(Array.from({ length: 30 }, () => post(event)));

    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body["balance_after"]).toBe(75000);
    }

    // The money moved once.
    expect(getSession("S-C1")!.accounts.get("A-113")?.balance).toBe(75000);
  });
});

describe("the timing", () => {
  beforeEach(() => {
    dropSession("S-C1");
  });

  test("an event in its turn is answered quickly", async () => {
    await post(start("S-C1"));

    const started = Date.now();
    await post(transfer(2, "S-C1", 1000));
    const took = Date.now() - started;

    expect(took).toBeLessThan(1000);
  });

  test("a held event is answered inside the 8 second limit", async () => {
    await post(start("S-C1"));

    // Seq 4 arrives before seq 3 and seq 3 is lost: the night waits for the
    // gap timeout.
    const started = Date.now();
    const result = await post(transfer(4, "S-C1", 1000));
    const took = Date.now() - started;

    expect(result.status).toBe(200);
    expect(took).toBeLessThan(8000);
  });

  test("a burst of held events is answered inside the 8 second limit", async () => {
    await post(start("S-C1"));

    // Ten events arrive with a gap in front of them.
    const held = [];
    for (let seq = 5; seq <= 14; seq += 1) {
      held.push(post(transfer(seq, "S-C1", 1000)));
    }

    const started = Date.now();
    const results = await Promise.all(held);
    const took = Date.now() - started;

    for (const result of results) {
      expect(result.status).toBe(200);
    }
    expect(took).toBeLessThan(8000);
  });
});
