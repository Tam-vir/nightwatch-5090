import { Hono } from "hono";
import { decide } from "./engine";
import { parseBody, validateEvent } from "./validate";
import { ERROR_STATUS, type ErrorCode } from "./types";

export const app = new Hono();

app.get("/health", (context) => {
  return context.json({ status: "ok" });
});

/**
 * The one endpoint.
 *
 * The order of the checks is the order of PS section 8.4:
 *   1. MALFORMED_JSON - the body is not valid JSON, or not a JSON object.
 *   2. The event's own fields: MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE.
 *   3. The night's state: UNKNOWN_SESSION, UNKNOWN_ACCOUNT, PAYLOAD_MISMATCH,
 *      STALE_SEQ.
 *   4. COMPILATION_FAILED.
 *
 * The first three happen in `validate.ts` and the fourth in `engine.ts`.
 */
app.post("/decide", async (context) => {
  let raw: string;

  try {
    raw = await context.req.text();
  } catch {
    return errorBody(context, "MALFORMED_JSON");
  }

  const parsed = parseBody(raw);
  if (!parsed.ok) {
    return errorBody(context, parsed.error);
  }

  const validated = validateEvent(parsed.value);
  if (!validated.ok) {
    return errorBody(context, validated.error);
  }

  const result = await decide(validated.value);
  return context.json(result.body as Record<string, unknown>, result.status as 400);
});

/** An error response: the status and the body of PS section 8.4. */
function errorBody(context: { json: (body: unknown, status?: number) => Response }, code: ErrorCode) {
  return context.json({ error: code }, ERROR_STATUS[code]);
}
