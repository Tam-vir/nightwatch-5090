/**
 * The golden replay of Night 0 (problem_set/Night_Watch_Night_0.json).
 *
 * This is the acceptance gate: every delivery of the practice night must get
 * exactly the status and body the grader expects.
 *
 * The night has one out-of-order wave: `{"kind":"ooo","order":[4,3]}` means
 * seq 4 is delivered before seq 3. The service must hold seq 4 until seq 3
 * arrives, then answer both, in seq order.
 */

import { describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession } from "./session";

interface NightFile {
  night: string;
  waves: Array<{ kind: string; order: number[] }>;
  deliveries: Array<{
    event: Record<string, unknown>;
    wave: string;
    block?: number;
    status: number;
    body: Record<string, unknown>;
  }>;
}

const night = (await Bun.file(
  new URL("../problem_set/Night_Watch_Night_0.json", import.meta.url),
).json()) as NightFile;

/** Send one event and get the status and the body back. */
async function send(event: Record<string, unknown>) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(event),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("Night 0 golden replay", () => {
  test("every delivery gets exactly the expected status and body", async () => {
    const sessionId = String(night.deliveries[0]?.event["session_id"] ?? "S-014");
    dropSession(sessionId);

    const bySeq = new Map<number, (typeof night.deliveries)[number]>();
    for (const delivery of night.deliveries) {
      bySeq.set(Number(delivery.event["seq"]), delivery);
    }

    // The seqs of the out-of-order wave.
    const oooSeqs = new Set(night.waves.flatMap((wave) => wave.order));

    /**
     * The deliveries of the "seq" wave, split around the out-of-order wave:
     * the seqs in front of it come first, then the wave, then the seqs behind
     * it. The split is by position in the delivery list, because the file
     * lists the deliveries in the order they are sent.
     */
    const firstOoo = night.deliveries.findIndex((delivery) => oooSeqs.has(Number(delivery.event["seq"])));
    const lastOoo = night.deliveries.reduce(
      (last, delivery, index) => (oooSeqs.has(Number(delivery.event["seq"])) ? index : last),
      -1,
    );

    const before = night.deliveries.slice(0, firstOoo);
    const after = night.deliveries.slice(lastOoo + 1);

    // The seqs before the wave go one at a time, in seq order.
    for (const delivery of before) {
      const result = await send(delivery.event);
      expect({ seq: delivery.event["seq"], ...result }).toEqual({
        seq: delivery.event["seq"],
        status: delivery.status,
        body: delivery.body,
      });
    }

    // The out-of-order wave: the seqs go in the order the wave names, so seq 4
    // is sent before seq 3. The first one must wait for the second.
    for (const wave of night.waves) {
      const pending = wave.order
        .map((seq) => bySeq.get(seq))
        .filter((delivery): delivery is (typeof night.deliveries)[number] => delivery !== undefined);

      const results = await Promise.all(pending.map((delivery) => send(delivery.event)));

      for (let index = 0; index < pending.length; index += 1) {
        const delivery = pending[index]!;
        const result = results[index]!;
        expect({ seq: delivery.event["seq"], ...result }).toEqual({
          seq: delivery.event["seq"],
          status: delivery.status,
          body: delivery.body,
        });
      }
    }

    // The seqs after the wave go one at a time, in seq order.
    for (const delivery of after) {
      const result = await send(delivery.event);
      expect({ seq: delivery.event["seq"], ...result }).toEqual({
        seq: delivery.event["seq"],
        status: delivery.status,
        body: delivery.body,
      });
    }
  });

  test("the wave order is the one the file names", () => {
    // A guard on the test above: if the file's waves changed, the replay must
    // still send them in the order the file gives.
    expect(night.waves).toEqual([{ kind: "ooo", order: [4, 3] }]);
  });
});
