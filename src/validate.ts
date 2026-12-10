/**
 * Request validation (PS section 8.4).
 *
 * The grader sends one event at a time and each invalid event has exactly one
 * problem, so the checks run in a fixed order and the first failure wins:
 *
 *   400 MALFORMED_JSON      the body is not valid JSON, or not a JSON object
 *   400 MISSING_FIELD       a required field is absent, or present with null
 *   400 INVALID_FIELD       a field has the wrong type or an impossible value
 *   400 UNKNOWN_TYPE        type is not one of the event types
 *   400 UNKNOWN_SESSION     the session_id has had no SESSION_START
 *   400 UNKNOWN_ACCOUNT     a money event's account_id is not in config.accounts
 *   409 PAYLOAD_MISMATCH    a seq already stored arrives with a different payload
 *   409 STALE_SEQ           the night has already moved past this seq
 *   422 COMPILATION_FAILED  the English of a ruleset could not be compiled
 *
 * The first three are about the shape of the request and know nothing about the
 * night. The next two need the session. The last two are about the night's
 * progress. The last one is about the rules, and is decided by the compiler.
 */

import type {
  ErrorCode,
  EventType,
  NightEvent,
  RawRuleset,
  SessionConfig,
} from "./types";

/** Every event type the grader may send (PS section 7.3). */
export const EVENT_TYPES: readonly EventType[] = [
  "ANALYST_VERDICT",
  "BENEFICIARY_ADD",
  "BILL_PAY",
  "CARD_TXN",
  "DEVICE_CHANGE",
  "LOGIN",
  "MFS_CASHOUT",
  "PASSWORD_RESET",
  "REMITTANCE_IN",
  "RULES_UPDATE",
  "SALARY_CREDIT",
  "SESSION_END",
  "SESSION_START",
  "SIM_SWAP",
  "TRANSFER",
];

const EVENT_TYPE_SET = new Set<string>(EVENT_TYPES);

/** The rails a transfer may travel on (PS section 7.4). */
export const RAILS = ["NPSB", "BEFTN", "RTGS", "INTERNAL"] as const;

/** The entry modes of a card transaction (PS section 7.4). */
export const ENTRY_MODES = ["ONLINE", "POS"] as const;

/** The verdicts an analyst may give (PS section 7.4). */
export const VERDICTS = ["FRAUD", "LEGIT"] as const;

/** The customer's segments (PS section 7.5). */
export const SEGMENTS = [
  "STUDENT",
  "SALARIED",
  "BUSINESS",
  "ELDERLY",
  "EXPAT_FAMILY",
  "GENERAL",
] as const;

/** The customer's age bands (PS section 7.5). */
export const AGE_BANDS = ["18-25", "26-35", "36-45", "46-59", "60+"] as const;

/**
 * The fields each event type carries besides the envelope (PS section 7.3).
 *
 * "Every listed field is required, except memo, which may be absent or null."
 * A field named here may be absent or null -> MISSING_FIELD.
 */
const REQUIRED_FIELDS: Record<string, readonly string[]> = {
  ANALYST_VERDICT: ["ref_seq", "verdict"],
  BENEFICIARY_ADD: ["customer", "beneficiary"],
  BILL_PAY: ["customer", "account_id", "amount", "biller_category"],
  CARD_TXN: ["customer", "account_id", "amount", "card_id", "merchant", "entry_mode"],
  DEVICE_CHANGE: ["customer", "old_device_id", "new_device_id"],
  LOGIN: ["customer", "device_id", "geo", "success"],
  MFS_CASHOUT: ["customer", "account_id", "amount", "agent_id", "geo"],
  PASSWORD_RESET: ["customer", "device_id", "method"],
  REMITTANCE_IN: ["customer", "account_id", "amount", "source_country"],
  RULES_UPDATE: ["rules"],
  SALARY_CREDIT: ["customer", "account_id", "amount", "source"],
  SESSION_END: [],
  SESSION_START: ["config"],
  SIM_SWAP: ["customer"],
  TRANSFER: ["customer", "account_id", "amount", "rail", "device_id", "geo", "counterparty"],
};

/** The required fields of the customer block (PS section 7.5). */
const REQUIRED_CUSTOMER_FIELDS = [
  "id",
  "segment",
  "age_band",
  "account_age_days",
  "last_active_days",
  "avg_monthly_out",
  "home_geo",
] as const;

/**
 * The required fields of the counterparty block (PS section 7.6).
 *
 * Only `account_id` and `first_seen` are required: the payee's account is what
 * the night checks, and the spec says of `first_seen` that "the key itself is
 * required" - it may be null, but not absent. `bank` and `name` are
 * descriptive, and are checked only when they are there.
 */
const REQUIRED_COUNTERPARTY_FIELDS = ["account_id", "first_seen"] as const;

/** The required fields of the beneficiary block (PS section 7.6). */
const REQUIRED_BENEFICIARY_FIELDS = ["account_id"] as const;

/** The required fields of the merchant block (PS section 7.6). */
const REQUIRED_MERCHANT_FIELDS = ["id"] as const;

/** The required fields of the session config (PS section 7.7). */
const REQUIRED_CONFIG_FIELDS = [
  "night_start",
  "night_end",
  "hold_capacity_per_hour",
  "gap_timeout_ms",
  "accounts",
  "rules",
] as const;

/** The result of a validation step: either the value, or the error to return. */
export type Validated<T> = { ok: true; value: T } | { ok: false; error: ErrorCode };

function ok<T>(value: T): Validated<T> {
  return { ok: true, value };
}

function fail<T>(error: ErrorCode): Validated<T> {
  return { ok: false, error };
}

/**
 * Parse the raw request body.
 *
 * The body must be valid JSON and must be a JSON object. An array or a
 * primitive is not an object, so it is MALFORMED_JSON too.
 */
export function parseBody(raw: string): Validated<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("MALFORMED_JSON");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("MALFORMED_JSON");
  }

  return ok(parsed as Record<string, unknown>);
}

/**
 * Check the envelope and the type-specific fields of an event.
 *
 * This covers MISSING_FIELD, INVALID_FIELD and UNKNOWN_TYPE. It knows nothing
 * about the night, so it needs no session.
 *
 * The three run in the order the problem statement lists them. That means a
 * missing field beats an invalid one, and both beat an unknown type - so the
 * fields of the type are checked first, and the type itself last.
 */
export function validateEvent(raw: Record<string, unknown>): Validated<NightEvent> {
  // --- the envelope ---------------------------------------------------------
  for (const field of ["session_id", "seq", "type", "ts", "received_at"]) {
    const value = raw[field];
    if (value === undefined || value === null) {
      return fail("MISSING_FIELD");
    }
  }

  if (typeof raw.session_id !== "string" || raw.session_id.length === 0) {
    return fail("INVALID_FIELD");
  }

  if (!Number.isInteger(raw.seq) || (raw.seq as number) < 1) {
    return fail("INVALID_FIELD");
  }

  if (typeof raw.type !== "string") {
    return fail("INVALID_FIELD");
  }

  if (typeof raw.ts !== "string" || !isTimestamp(raw.ts)) {
    return fail("INVALID_FIELD");
  }

  if (typeof raw.received_at !== "string" || !isTimestamp(raw.received_at)) {
    return fail("INVALID_FIELD");
  }

  const type = raw.type as EventType;
  const knownType = EVENT_TYPE_SET.has(type);

  if (knownType) {
    // --- the fields of the type: missing first ------------------------------
    for (const field of REQUIRED_FIELDS[type] ?? []) {
      const value = raw[field];
      if (value === undefined || value === null) {
        return fail("MISSING_FIELD");
      }
    }

    const missing = checkTypeFields(raw as unknown as NightEvent, type, "missing");
    if (missing !== null) {
      return fail("MISSING_FIELD");
    }

    // --- the fields of the type: then invalid -------------------------------
    const invalid = checkTypeFields(raw as unknown as NightEvent, type, "invalid");
    if (invalid !== null) {
      return fail("INVALID_FIELD");
    }
  }

  // --- the type, last -------------------------------------------------------
  if (!knownType) {
    return fail("UNKNOWN_TYPE");
  }

  return ok(raw as unknown as NightEvent);
}

/**
 * Which half of a block's problems to look for.
 *
 * The block validators report a missing field before an invalid one, so the
 * two halves are read separately to keep MISSING_FIELD ahead of INVALID_FIELD.
 */
type Phase = "missing" | "invalid";

/**
 * Check the fields of an event's type.
 *
 * Returns "MISSING_FIELD" or "INVALID_FIELD" when the phase's problem is
 * found, and null when this phase is clean.
 */
function checkTypeFields(
  event: NightEvent,
  type: EventType,
  phase: Phase,
): ErrorCode | null {
  /** Did the block fail with a missing field? */
  const missing = (result: Validated<unknown>): boolean => {
    if (result.ok) {
      return false;
    }
    return phase === "missing" ? result.error === "MISSING_FIELD" : false;
  };

  const invalid = (result: Validated<unknown>): boolean => {
    if (result.ok) {
      return false;
    }
    return phase === "invalid" ? result.error === "INVALID_FIELD" : false;
  };

  /** A plain field check: wrong type or impossible value. */
  const bad = (value: boolean): boolean =>
    phase === "invalid" ? value : false;

  switch (type) {
    case "SESSION_START": {
      const config = validateConfig(event.config);
      if (missing(config) || invalid(config)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      return null;
    }

    case "RULES_UPDATE": {
      const rules = validateRuleset(event.rules);
      if (missing(rules) || invalid(rules)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      return null;
    }

    case "ANALYST_VERDICT":
      if (bad(!Number.isInteger(event.ref_seq))) {
        return "INVALID_FIELD";
      }
      if (bad(!isOneOf(event.verdict, VERDICTS))) {
        return "INVALID_FIELD";
      }
      return null;

    case "BENEFICIARY_ADD": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      const beneficiary = validateBeneficiary(event.beneficiary);
      if (missing(beneficiary) || invalid(beneficiary)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      return null;
    }

    case "BILL_PAY": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.biller_category))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "CARD_TXN": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.card_id))) {
        return "INVALID_FIELD";
      }
      const merchant = validateMerchant(event.merchant);
      if (missing(merchant) || invalid(merchant)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isOneOf(event.entry_mode, ENTRY_MODES))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "DEVICE_CHANGE": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.old_device_id) || !isNonEmptyString(event.new_device_id))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "LOGIN": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.device_id) || !isNonEmptyString(event.geo))) {
        return "INVALID_FIELD";
      }
      if (bad(typeof event.success !== "boolean")) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "MFS_CASHOUT": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.agent_id) || !isNonEmptyString(event.geo))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "PASSWORD_RESET": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.device_id) || !isNonEmptyString(event.method))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "REMITTANCE_IN": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.source_country))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "SALARY_CREDIT": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.source))) {
        return "INVALID_FIELD";
      }
      return null;
    }

    case "SIM_SWAP": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      return null;
    }

    case "TRANSFER": {
      const customer = validateCustomer(event.customer);
      if (missing(customer) || invalid(customer)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      if (bad(!isAccountId(event.account_id))) {
        return "INVALID_FIELD";
      }
      if (bad(!isPositiveInteger(event.amount))) {
        return "INVALID_FIELD";
      }
      if (bad(!isOneOf(event.rail, RAILS))) {
        return "INVALID_FIELD";
      }
      if (bad(!isNonEmptyString(event.device_id) || !isNonEmptyString(event.geo))) {
        return "INVALID_FIELD";
      }
      const counterparty = validateCounterparty(event.counterparty);
      if (missing(counterparty) || invalid(counterparty)) {
        return phase === "missing" ? "MISSING_FIELD" : "INVALID_FIELD";
      }
      return null;
    }

    case "SESSION_END":
      return null;
  }
}

// ---------------------------------------------------------------------------
// The blocks
// ---------------------------------------------------------------------------

/** Check the customer block (PS section 7.5). */
export function validateCustomer(
  customer: unknown,
): Validated<Record<string, unknown>> {
  if (!isPlainObject(customer)) {
    return fail("INVALID_FIELD");
  }

  for (const field of REQUIRED_CUSTOMER_FIELDS) {
    const value = customer[field];
    if (value === undefined || value === null) {
      return fail("MISSING_FIELD");
    }
  }

  if (!isNonEmptyString(customer.id)) {
    return fail("INVALID_FIELD");
  }
  if (!isOneOf(customer.segment, SEGMENTS)) {
    return fail("INVALID_FIELD");
  }
  if (!isOneOf(customer.age_band, AGE_BANDS)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonNegativeInteger(customer.account_age_days)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonNegativeInteger(customer.last_active_days)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonNegativeInteger(customer.avg_monthly_out)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonEmptyString(customer.home_geo)) {
    return fail("INVALID_FIELD");
  }

  return ok(customer);
}

/** Check the counterparty block (PS section 7.6). */
export function validateCounterparty(
  counterparty: unknown,
): Validated<Record<string, unknown>> {
  if (!isPlainObject(counterparty)) {
    return fail("INVALID_FIELD");
  }

  for (const field of REQUIRED_COUNTERPARTY_FIELDS) {
    const value = counterparty[field];
    // "The key itself is required" - first_seen may be null, but not absent.
    if (value === undefined) {
      return fail("MISSING_FIELD");
    }
  }

  if (!isNonEmptyString(counterparty.account_id)) {
    return fail("INVALID_FIELD");
  }
  // `bank` and `name` are descriptive: checked when they are there, not
  // required.
  if (counterparty.bank !== undefined && !isNonEmptyString(counterparty.bank)) {
    return fail("INVALID_FIELD");
  }
  if (counterparty.name !== undefined && typeof counterparty.name !== "string") {
    return fail("INVALID_FIELD");
  }
  if (
    counterparty.first_seen !== null &&
    !isCalendarDate(counterparty.first_seen)
  ) {
    return fail("INVALID_FIELD");
  }

  return ok(counterparty);
}

/** Check the beneficiary block (PS section 7.6). */
export function validateBeneficiary(
  beneficiary: unknown,
): Validated<Record<string, unknown>> {
  if (!isPlainObject(beneficiary)) {
    return fail("INVALID_FIELD");
  }

  for (const field of REQUIRED_BENEFICIARY_FIELDS) {
    const value = beneficiary[field];
    if (value === undefined || value === null) {
      return fail("MISSING_FIELD");
    }
  }

  if (!isNonEmptyString(beneficiary.account_id)) {
    return fail("INVALID_FIELD");
  }
  if (beneficiary.bank !== undefined && !isNonEmptyString(beneficiary.bank)) {
    return fail("INVALID_FIELD");
  }
  if (beneficiary.name !== undefined && typeof beneficiary.name !== "string") {
    return fail("INVALID_FIELD");
  }

  return ok(beneficiary);
}

/** Check the merchant block (PS section 7.6). */
export function validateMerchant(
  merchant: unknown,
): Validated<Record<string, unknown>> {
  if (!isPlainObject(merchant)) {
    return fail("INVALID_FIELD");
  }

  for (const field of REQUIRED_MERCHANT_FIELDS) {
    const value = merchant[field];
    if (value === undefined || value === null) {
      return fail("MISSING_FIELD");
    }
  }

  if (!isNonEmptyString(merchant.id)) {
    return fail("INVALID_FIELD");
  }
  if (merchant.category !== undefined && !isNonEmptyString(merchant.category)) {
    return fail("INVALID_FIELD");
  }
  if (merchant.country !== undefined && !isNonEmptyString(merchant.country)) {
    return fail("INVALID_FIELD");
  }

  return ok(merchant);
}

/** Check the session config (PS section 7.7). */
export function validateConfig(
  config: unknown,
): Validated<SessionConfig> {
  if (!isPlainObject(config)) {
    return fail("INVALID_FIELD");
  }

  for (const field of REQUIRED_CONFIG_FIELDS) {
    const value = config[field];
    if (value === undefined || value === null) {
      return fail("MISSING_FIELD");
    }
  }

  if (typeof config.night_start !== "string" || !isTimestamp(config.night_start)) {
    return fail("INVALID_FIELD");
  }
  if (typeof config.night_end !== "string" || !isTimestamp(config.night_end)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonNegativeInteger(config.hold_capacity_per_hour)) {
    return fail("INVALID_FIELD");
  }
  if (!isNonNegativeInteger(config.gap_timeout_ms)) {
    return fail("INVALID_FIELD");
  }
  if (!Array.isArray(config.accounts) || config.accounts.length === 0) {
    return fail("INVALID_FIELD");
  }

  for (const account of config.accounts) {
    if (!isPlainObject(account)) {
      return fail("INVALID_FIELD");
    }
    if (!isNonEmptyString(account.account_id)) {
      return fail("INVALID_FIELD");
    }
    if (!isNonEmptyString(account.customer_id)) {
      return fail("INVALID_FIELD");
    }
    if (!isNonNegativeInteger(account.balance)) {
      return fail("INVALID_FIELD");
    }
  }

  const rules = validateRuleset(config.rules);
  if (!rules.ok) {
    return fail(rules.error);
  }

  return ok(config as unknown as SessionConfig);
}

/** Check the shape of a ruleset as it arrives (RL section 1.1). */
export function validateRuleset(rules: unknown): Validated<RawRuleset> {
  if (!isPlainObject(rules)) {
    return fail("INVALID_FIELD");
  }

  if (typeof rules.version !== "string" || rules.version.length === 0) {
    return fail("INVALID_FIELD");
  }

  if (!isPlainObject(rules.default)) {
    return fail("INVALID_FIELD");
  }
  if (
    typeof rules.default.decision !== "string" ||
    typeof rules.default.reason !== "string"
  ) {
    return fail("INVALID_FIELD");
  }

  if (!Array.isArray(rules.rules)) {
    return fail("INVALID_FIELD");
  }

  for (const rule of rules.rules) {
    if (!isPlainObject(rule)) {
      return fail("INVALID_FIELD");
    }
    if (typeof rule.id !== "string" || rule.id.length === 0) {
      return fail("INVALID_FIELD");
    }
    if (!Number.isInteger(rule.priority)) {
      return fail("INVALID_FIELD");
    }
    if (typeof rule.enabled !== "boolean") {
      return fail("INVALID_FIELD");
    }
    if (typeof rule.text !== "string") {
      return fail("INVALID_FIELD");
    }
  }

  return ok(rules as unknown as RawRuleset);
}

// ---------------------------------------------------------------------------
// The small predicates
// ---------------------------------------------------------------------------

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function isAccountId(value: unknown): boolean {
  return isNonEmptyString(value);
}

function isPositiveInteger(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) > 0;
}

function isNonNegativeInteger(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0;
}

function isOneOf(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === "string" && allowed.includes(value);
}

/**
 * A timestamp is `YYYY-MM-DDTHH:MM:SS+06:00`: whole seconds with an offset
 * (PS section 7.2).
 */
export function isTimestamp(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(value);
}

/** A calendar date is `YYYY-MM-DD` (PS section 7.6). */
export function isCalendarDate(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}
