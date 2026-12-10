import { Hono } from "hono";

export const app = new Hono();

app.get("/health", (context) => {
  return context.json({ status: "ok" });
});

app.post("/decide", async (context) => {
  let body: unknown;

  try {
    body = await context.req.json();
  } catch {
    return context.json({ error: "MALFORMED_JSON" }, 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return context.json({ error: "MALFORMED_JSON" }, 400);
  }

  return context.json({
    decision: "ACK",
    reason_codes: ["NONE"],
    matched_rules: [],
    actions: [],
  });
});
