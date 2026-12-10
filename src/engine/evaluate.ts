/**
 * Evaluating a compiled condition (RL section 1.4).
 *
 * Every condition is exactly true or false. There is no third value and
 * nothing here ever raises an error.
 *
 * The rule that catches everyone: for every operator except `is_missing`, the
 * leaf is false when the fact is missing, null, or of a type the operator or
 * the value does not accept. That includes `neq` and `not_in` - a missing fact
 * is not "not equal to" anything.
 */

import type { Condition, FactValue, LeafCondition, Operator } from "../types";

/**
 * The facts a rule reads, as a plain map. A fact that is absent from the map
 * is missing.
 */
export type FactMap = Record<string, FactValue | undefined>;

/**
 * Evaluate a condition against the facts.
 *
 * `facts` holds only the facts the live ruleset reads; anything else is
 * missing, exactly as the keyword table says (RL section 1.5).
 */
export function evaluate(condition: Condition, facts: FactMap): boolean {
  if ("all" in condition) {
    // An empty all-group is true: there is nothing that fails it.
    return condition.all.every((child) => evaluate(child, facts));
  }

  if ("any" in condition) {
    // An empty any-group is false: there is nothing that satisfies it.
    return condition.any.some((child) => evaluate(child, facts));
  }

  if ("not" in condition) {
    return !evaluate(condition.not, facts);
  }

  return evaluateLeaf(condition, facts);
}

/** Evaluate one leaf. */
function evaluateLeaf(leaf: LeafCondition, facts: FactMap): boolean {
  const fact = facts[leaf.fact];

  if (leaf.op === "is_missing") {
    return fact === undefined || fact === null;
  }

  // "For every operator except is_missing, the leaf is false if the fact is
  // missing, null, or of a type the operator or the value does not accept."
  if (fact === undefined || fact === null) {
    return false;
  }

  switch (leaf.op) {
    case "eq":
      return sameType(fact, leaf.value) && fact === leaf.value;

    case "neq":
      return sameType(fact, leaf.value) && fact !== leaf.value;

    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return compareNumbers(fact, leaf.value, leaf.op);

    case "in":
      // "An empty array: in is false, not_in is true."
      if (!Array.isArray(leaf.value) || leaf.value.length === 0) {
        return false;
      }
      return acceptsType(fact, leaf.value) && inList(fact, leaf.value);

    case "not_in":
      if (!Array.isArray(leaf.value)) {
        return false;
      }
      if (leaf.value.length === 0) {
        return true;
      }
      return acceptsType(fact, leaf.value) && !inList(fact, leaf.value);

    case "contains_any":
      return containsAny(fact, leaf.value);

    default:
      return false;
  }
}

/**
 * Does the array accept the fact's type?
 *
 * "In in and not_in, an element of a different type never equals the fact."
 * A list of numbers says nothing about a boolean fact, so the leaf is false
 * for both `in` and `not_in`.
 */
function acceptsType(fact: FactValue, elements: FactValue[]): boolean {
  return elements.some((element) => sameType(fact, element));
}

/** Is the fact equal to one of the elements of the list? */
function inList(fact: FactValue, elements: FactValue[]): boolean {
  return elements.some((element) => sameType(fact, element) && fact === element);
}

/**
 * Do the fact and the value have the same JSON type?
 *
 * "Types are strict. JSON has strings, numbers and booleans, and booleans are
 * not numbers."
 */
function sameType(fact: FactValue, value: FactValue): boolean {
  if (typeof fact === "boolean" || typeof value === "boolean") {
    return typeof fact === "boolean" && typeof value === "boolean";
  }

  if (typeof fact === "number" || typeof value === "number") {
    return typeof fact === "number" && typeof value === "number";
  }

  if (typeof fact === "string" || typeof value === "string") {
    return typeof fact === "string" && typeof value === "string";
  }

  if (fact === null || value === null) {
    return fact === null && value === null;
  }

  // Arrays and objects only equal themselves by reference, and no rule value
  // is ever one, so they never match.
  return false;
}

/** A numeric comparison. The fact must be a number and the value too. */
function compareNumbers(fact: FactValue, value: FactValue, op: Operator): boolean {
  if (typeof fact !== "number" || typeof value !== "number") {
    return false;
  }

  switch (op) {
    case "gt":
      return fact > value;
    case "gte":
      return fact >= value;
    case "lt":
      return fact < value;
    case "lte":
      return fact <= value;
    default:
      return false;
  }
}

/**
 * Does the fact contain at least one of the elements as a substring?
 *
 * "After Unicode NFC normalization and lower-casing of both sides, the fact
 * contains at least one element as a substring. An empty array is false."
 */
function containsAny(fact: FactValue, value: FactValue): boolean {
  if (typeof fact !== "string" || !Array.isArray(value)) {
    return false;
  }

  const haystack = normalize(fact);

  for (const element of value) {
    if (typeof element !== "string") {
      continue;
    }
    if (haystack.includes(normalize(element))) {
      return true;
    }
  }

  return false;
}

/** Unicode NFC normalization, then lower-casing. */
function normalize(value: string): string {
  return value.normalize("NFC").toLowerCase();
}
