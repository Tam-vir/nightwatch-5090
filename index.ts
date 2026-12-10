/**
 * The service.
 *
 * PS section 12:
 *   - "GET /health returns 200 within 90 s of the grader's first call."
 *   - "Each /decide call is answered within 8 s."
 *   - "Your service stays up for the whole 48-hour evaluation window."
 *
 * So the service logs and carries on when something goes wrong, and it flushes
 * what it has when it is asked to stop.
 */

import { app } from "./src/app";
import { closeDatabase } from "./src/database";
import { flush } from "./src/persist";

const port = Number(process.env.PORT ?? 3000);

// A crash in one request must not take the whole service down: the grader is
// running for 48 hours and every night it loses is a night it cannot score.
process.on("uncaughtException", (error) => {
  console.error("[night-watch] uncaught exception:", error);
});

process.on("unhandledRejection", (reason) => {
  console.error("[night-watch] unhandled rejection:", reason);
});

// On a stop, write what is waiting and close the database.
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) {
      return;
    }
    stopping = true;
    console.log(`[night-watch] ${signal} received, flushing`);
    void flush()
      .catch((error) => {
        console.error("[night-watch] could not flush:", error);
      })
      .finally(() => {
        void closeDatabase().finally(() => {
          process.exit(0);
        });
      });
  });
}

export default {
  port,
  fetch: app.fetch,
};
