import { describe, expect, test } from "bun:test";
import { app } from "./app";

describe("Night Watch API", () => {
  test("reports service health", async () => {
    const response = await app.request("/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("accepts a JSON event envelope", async () => {
    const response = await app.request("/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        session_id: "S-001",
        seq: 1,
        type: "SESSION_START",
        ts: "2026-12-10T22:30:00+06:00",
        received_at: "2026-12-10T22:30:00+06:00",
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    });
  });

  test("rejects malformed JSON", async () => {
    const response = await app.request("/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "MALFORMED_JSON" });
  });
});
