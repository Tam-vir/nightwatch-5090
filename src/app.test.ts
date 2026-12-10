import { describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession } from "./session";

/** A valid SESSION_START, with a config the spec accepts. */
function sessionStart(overrides: Record<string, unknown> = {}) {
  return {
    session_id: "S-001",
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
    ...overrides,
  };
}

async function post(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("Night Watch API", () => {
  test("reports service health", async () => {
    const response = await app.request("/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("accepts a valid session start", async () => {
    dropSession("S-001");

    const result = await post(sessionStart());

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    });
  });

  test("rejects a session start without a config", async () => {
    // PS section 7.3: the config is required.
    dropSession("S-002");

    const result = await post({
      session_id: "S-002",
      seq: 1,
      type: "SESSION_START",
      ts: "2026-12-10T22:30:00+06:00",
      received_at: "2026-12-10T22:30:00+06:00",
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MISSING_FIELD" });
  });

  test("rejects malformed JSON", async () => {
    const result = await post("{");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("rejects a body that is not a JSON object", async () => {
    const result = await post("[1,2,3]");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("rejects an unknown session", async () => {
    const result = await post({
      session_id: "S-NEVER-STARTED",
      seq: 1,
      type: "LOGIN",
      ts: "2026-12-10T22:40:00+06:00",
      received_at: "2026-12-10T22:40:00+06:00",
      customer: {
        id: "C-113",
        segment: "SALARIED",
        age_band: "26-35",
        account_age_days: 1460,
        last_active_days: 1,
        avg_monthly_out: 30000,
        home_geo: "Rajshahi",
      },
      device_id: "D-1",
      geo: "Dhaka",
      success: false,
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_SESSION" });
  });
});
