/**
 * The write-behind.
 *
 * The service must be right whether or not MongoDB is there:
 *   - With Mongo disabled, nothing is queued and nothing changes.
 *   - With Mongo unreachable, the write is dropped and the night carries on.
 *   - The queue is capped, so a dead database cannot grow memory without
 *     bound.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { app } from "./app";
import { closeDatabase } from "./database";
import {
  clearQueue,
  droppedCount,
  failedCount,
  flush,
  queueLength,
  queueSnapshot,
  resetCounters,
  snapshotOf,
} from "./persist";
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

describe("the write-behind", () => {
  // The suite must not touch a real database. Bun loads .env, and that points
  // at a live cluster, so the URI is cleared for the whole file and every test
  // sets the one it needs. Restoring the ambient URI would reconnect to it.
  const originalUri = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;

  beforeEach(() => {
    resetCounters();
    dropSession("S-W");
    // Other test files may have queued writes; start from an empty queue.
    clearQueue();
    resetCounters();
  });

  afterEach(async () => {
    // Drop the client built for the test's URI, so the next test does not
    // inherit it.
    await closeDatabase();

    if (originalUri === undefined) {
      delete process.env.MONGODB_URI;
    } else {
      process.env.MONGODB_URI = originalUri;
    }
  });

  test("with Mongo disabled nothing is queued", async () => {
    delete process.env.MONGODB_URI;

    await post(start("S-W"));
    await post(transfer(2, "S-W", 1000));

    expect(queueLength()).toBe(0);
  });

  test("the service is right with Mongo disabled", async () => {
    delete process.env.MONGODB_URI;

    await post(start("S-W"));
    const result = await post(transfer(2, "S-W", 1000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["balance_after"]).toBe(79000);
  });

  test("the service is right with Mongo unreachable", async () => {
    // A URI that cannot connect.
    process.env.MONGODB_URI = "mongodb://127.0.0.1:1/night-watch";

    await post(start("S-W"));
    const result = await post(transfer(2, "S-W", 1000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["balance_after"]).toBe(79000);
    expect(getSession("S-W")!.accounts.get("A-113")?.balance).toBe(79000);
  });

  test("a write to an unreachable database is dropped, not thrown", async () => {
    process.env.MONGODB_URI = "mongodb://127.0.0.1:1/night-watch";

    await post(start("S-W"));
    await post(transfer(2, "S-W", 1000));

    // The drain happens in the background; flushing it must not throw.
    await flush().catch(() => undefined);

    // The night is right whatever the database did.
    expect(getSession("S-W")!.accounts.get("A-113")?.balance).toBe(79000);

    // And the failure was counted: the write was dropped, not silently lost.
    expect(failedCount()).toBeGreaterThan(0);
  });

  test("the queue is capped so a dead database cannot grow without bound", async () => {
    process.env.MONGODB_URI = "mongodb://127.0.0.1:1/night-watch";

    const state = getSession("S-W");
    expect(state).toBeUndefined();

    await post(start("S-W"));
    const night = getSession("S-W")!;

    // Queue far more than the cap.
    for (let index = 0; index < 600; index += 1) {
      queueSnapshot(night);
    }

    expect(queueLength()).toBeLessThanOrEqual(500);
    expect(droppedCount()).toBeGreaterThan(0);
  });

  test("the snapshot holds the money and the answers of the night", async () => {
    await post(start("S-W"));
    await post(transfer(2, "S-W", 1000));

    const snapshot = snapshotOf(getSession("S-W")!);

    expect(snapshot.session_id).toBe("S-W");
    expect(snapshot.accounts).toEqual([
      { account_id: "A-113", customer_id: "C-113", balance: 79000, frozen: false },
    ]);
    expect(snapshot.processed_seqs).toEqual([1, 2]);
    expect(Object.keys(snapshot.responses)).toEqual(["1", "2"]);
    expect(snapshot.ruleset_version).toBe("R-1");
  });

  test("the snapshot is a copy, not the live state", async () => {
    await post(start("S-W"));

    const night = getSession("S-W")!;
    const snapshot = snapshotOf(night);

    await post(transfer(2, "S-W", 1000));

    // The snapshot taken before the transfer does not see it.
    expect(snapshot.accounts[0]?.balance).toBe(80000);
    expect(night.accounts.get("A-113")?.balance).toBe(79000);
  });
});
