/**
 * Computing the features (RL section 2).
 *
 * A feature looks back over the night's history and counts, sums, maximises or
 * remembers something about the events before the current one.
 *
 * The rules that are easy to get wrong, all from the keyword table:
 *   - A feature's window is `(now - window, now]`: both ends are included.
 *   - Some features count the current event too, and the table says which.
 *   - A count or a sum is 0 when there is nothing to count; a maximum, a
 *     latest value and a "minutes since" are MISSING.
 *   - An event that has no field the feature needs does not count at all -
 *     it is missing, not zero.
 *   - The history is kept in seq order; the windows are computed on ts.
 */

import {
  ALL_FEATURES,
  FEATURE_BY_KEYWORD,
  type FeatureSpec,
} from "../lexicon";
import { minutesBetween, withinWindow } from "../time";
import type { FactValue, NightEvent, ProcessedEvent } from "../types";

/**
 * Read a dotted path out of an event.
 *
 * Returns undefined when any step of the path is absent, so a missing field
 * and a null field are told apart: null is a value, undefined is not there.
 */
export function readPath(event: NightEvent, path: string): unknown {
  let cursor: unknown = event;

  for (const step of path.split(".")) {
    if (cursor === null || cursor === undefined || typeof cursor !== "object") {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[step];
  }

  return cursor;
}

/**
 * The key of an event: the thing another event must share with it for a
 * feature to count.
 *
 * For `payee_account_id` the key is the payee of a transfer, and the value
 * counted is the *sender's* account.
 */
function keyValue(event: NightEvent, key: FeatureSpec["key"]): unknown {
  switch (key) {
    case "account_id":
      return event.account_id;
    case "customer_id":
      return event.customer?.id;
    case "card_id":
      return event.card_id;
    case "device_id":
      return event.device_id;
    case "payee_account_id":
      return event.counterparty?.account_id;
    default:
      return undefined;
  }
}

/**
 * The value a distinct feature counts.
 *
 * `distinctField` names the field whose different values are counted. For the
 * senders family that field is `account_id` - the sender of a transfer - even
 * though the key of the feature is the payee.
 */
function distinctValue(event: NightEvent, spec: FeatureSpec): unknown {
  switch (spec.distinctField) {
    case "account_id":
      return event.account_id;
    case "customer_id":
      return event.customer?.id;
    case "device_id":
      return event.device_id;
    case "agent_id":
      return event.agent_id;
    case "card_id":
      return event.card_id;
    default:
      return undefined;
  }
}

/**
 * Does the event pass the feature's filter?
 *
 * An event with no value for the filtered field does not pass: the table
 * says "whose event.amount is at least 10000", and an event without an amount
 * is not an event whose amount is at least 10000.
 */
function passesFilter(event: NightEvent, spec: FeatureSpec): boolean {
  if (spec.filter) {
    const value = readPath(event, spec.filter.field);
    if (value === undefined || value === null) {
      return false;
    }
    switch (spec.filter.op) {
      case "gte":
        if (typeof value !== "number" || typeof spec.filter.value !== "number") {
          return false;
        }
        return value >= spec.filter.value;
      case "lte":
        if (typeof value !== "number" || typeof spec.filter.value !== "number") {
          return false;
        }
        return value <= spec.filter.value;
      case "eq":
        return value === spec.filter.value;
    }
  }

  if (spec.nestedFilter) {
    const value = readPath(event, spec.nestedFilter.path);
    const isMissing = value === undefined || value === null;
    if (spec.nestedFilter.op === "missing") {
      if (!isMissing) {
        return false;
      }
    } else if (isMissing) {
      return false;
    }
  }

  return true;
}

/** Does the event pass the feature's `sinceFilter`? */
function passesSinceFilter(event: NightEvent, spec: FeatureSpec): boolean {
  if (!spec.sinceFilter) {
    return true;
  }
  const value = readPath(event, spec.sinceFilter.field);
  if (value === undefined || value === null) {
    return false;
  }
  return value === spec.sinceFilter.value;
}

/**
 * The events a feature looks at: the right types, the same key, and (for a
 * feature with a window) inside the window.
 *
 * A feature whose table entry says "The current event also counts if it
 * qualifies" sees the current event too, so it is offered as a candidate.
 *
 * Returns null when the current event has no value at the feature's key:
 * "If the current event has no value there, the feature is missing."
 */
function candidates(
  spec: FeatureSpec,
  history: ProcessedEvent[],
  current: NightEvent,
  currentTsMs: number,
): ProcessedEvent[] | null {
  const key = keyValue(current, spec.key);
  if (key === undefined || key === null) {
    return null;
  }

  const matching = history.filter((entry) => {
    const event = entry.event;

    if (!spec.eventTypes.includes(event.type)) {
      return false;
    }

    const entryKey = keyValue(event, spec.key);
    if (entryKey === undefined || entryKey === null || entryKey !== key) {
      return false;
    }

    if (spec.windowMinutes !== undefined) {
      if (!withinWindow(entry.tsMs, currentTsMs, spec.windowMinutes)) {
        return false;
      }
    }

    return true;
  });

  if (spec.includeCurrent) {
    // The current event counts too, but only "if it qualifies": it must be of
    // the right type and share the key. It is the newest event, so it goes
    // last.
    if (spec.eventTypes.includes(current.type)) {
      const currentKey = keyValue(current, spec.key);
      if (currentKey !== undefined && currentKey !== null && currentKey === key) {
        const currentEntry: ProcessedEvent = {
          seq: Number.MAX_SAFE_INTEGER,
          event: current,
          tsMs: currentTsMs,
          hour: 0,
          decision: "ACK",
        };
        matching.push(currentEntry);
      }
    }
  }

  return matching;
}

/**
 * Compute one feature.
 *
 * Returns undefined when the feature is missing: a maximum with no events, a
 * latest value with no event (or an event without the field), and a "minutes
 * since" with no earlier event.
 */
export function computeFeature(
  spec: FeatureSpec,
  history: ProcessedEvent[],
  current: NightEvent,
  currentTsMs: number,
): FactValue | undefined {
  const found = candidates(spec, history, current, currentTsMs);
  if (found === null) {
    // "If the current event has no value there, the feature is missing."
    return undefined;
  }

  switch (spec.kind) {
    case "count": {
      const events = found.filter((entry) => passesFilter(entry.event, spec));
      return events.length;
    }

    case "sum": {
      const events = found.filter((entry) => passesFilter(entry.event, spec));
      let total = 0;
      for (const entry of events) {
        const value = readPath(entry.event, spec.field ?? "amount");
        if (typeof value === "number") {
          total += value;
        }
      }
      return total;
    }

    case "max": {
      const events = found.filter((entry) => passesFilter(entry.event, spec));
      let largest: number | undefined;
      for (const entry of events) {
        const value = readPath(entry.event, spec.field ?? "amount");
        if (typeof value !== "number") {
          continue;
        }
        if (largest === undefined || value > largest) {
          largest = value;
        }
      }
      return largest;
    }

    case "distinct": {
      const events = found.filter((entry) => passesFilter(entry.event, spec));
      const seen = new Set<string>();
      for (const entry of events) {
        const value = distinctValue(entry.event, spec);
        if (value === undefined || value === null) {
          continue;
        }
        // "values of different types differ": the type is part of the value.
        seen.add(`${typeof value}:${String(value)}`);
      }
      return seen.size;
    }

    case "latestValue": {
      const latest = latestOf(found);
      if (!latest) {
        return undefined;
      }
      const value = readPath(latest.event, spec.valueField ?? "");
      if (value === undefined || value === null) {
        return undefined;
      }
      return value as FactValue;
    }

    case "minsSince": {
      const events = found.filter((entry) => passesSinceFilter(entry.event, spec));
      const latest = latestOf(events);
      if (!latest) {
        return undefined;
      }
      return minutesBetween(latest.tsMs, currentTsMs);
    }

    default:
      return undefined;
  }
}

/**
 * The latest of a list of events.
 *
 * The history is kept in seq order, and the night's ts rises with seq, so the
 * last one is normally the latest. The windows are computed on ts, so the
 * latest is picked by ts too.
 */
function latestOf(events: ProcessedEvent[]): ProcessedEvent | undefined {
  let latest: ProcessedEvent | undefined;
  for (const entry of events) {
    if (!latest || entry.tsMs > latest.tsMs) {
      latest = entry;
    }
  }
  return latest;
}

/**
 * Compute every feature the live ruleset reads.
 *
 * Only the keywords in `wanted` are computed, so the work stays proportional
 * to what the rules actually use.
 */
export function computeFeatures(
  wanted: Iterable<string>,
  history: ProcessedEvent[],
  current: NightEvent,
  currentTsMs: number,
): Record<string, FactValue> {
  const facts: Record<string, FactValue> = {};

  for (const keyword of wanted) {
    const spec = FEATURE_BY_KEYWORD.get(keyword);
    if (!spec) {
      continue;
    }

    const value = computeFeature(spec, history, current, currentTsMs);
    if (value !== undefined) {
      facts[keyword] = value;
    }
  }

  return facts;
}

/** Every feature keyword, for the tests. */
export const ALL_FEATURE_KEYWORDS = ALL_FEATURES.map((spec) => spec.keyword);
