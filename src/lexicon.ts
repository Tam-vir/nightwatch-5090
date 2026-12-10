/**
 * The keyword table (RL section 2).
 *
 * This is the single source of truth for every fact a rule may read. It drives
 * BOTH the compiler (phrase -> keyword) and the engine (keyword -> value), so
 * a keyword typo can only exist in one place.
 *
 * Three kinds of fact:
 *   1. Event fields  `event.<dotted.path>`  - read from the current event.
 *   2. Built-in facts                        - derived from the event and state.
 *   3. Features      `f.<name>`              - computed from the night's history.
 *
 * A keyword that is not in this table counts as MISSING (RL section 1.5).
 */

import type { Condition } from "./types";

// ---------------------------------------------------------------------------
// Feature kinds
// ---------------------------------------------------------------------------

/** What a feature counts or measures. */
export type FeatureKind =
  /** Number of earlier events of given types. */
  | "count"
  /** Sum of `event.amount` over earlier events. */
  | "sum"
  /** Largest `event.amount` over earlier events. */
  | "max"
  /** Number of DISTINCT values of a field over earlier events. */
  | "distinct"
  /** The value of a field on the latest earlier matching event. */
  | "latestValue"
  /** Whole minutes since the latest earlier matching event. */
  | "minsSince";

/** The key a past event must share with the current event. */
export type FeatureKey = "account_id" | "customer_id" | "card_id" | "device_id" | "payee_account_id";

export interface FeatureSpec {
  /** The keyword, e.g. `f.out_count_10m`. */
  keyword: string;
  kind: FeatureKind;
  /** Event types whose earlier occurrences count. */
  eventTypes: string[];
  /** The shared key. */
  key: FeatureKey;
  /** Window in minutes. Undefined for `latestValue` and `minsSince`. */
  windowMinutes?: number;
  /** "The current event also counts if it qualifies." */
  includeCurrent: boolean;
  /** "Missing if none" - true for max and latest features. */
  missingIfNone: boolean;
  /** For `sum`: the field summed. For `distinct`: the field counted distinctly. */
  field?: string;
  /** For `distinct`: the field whose distinct values are counted. */
  distinctField?: string;
  /** For `count` with a threshold filter: only events matching count. */
  filter?: { field: string; op: "gte" | "lte" | "eq"; value: number | boolean | string };
  /**
   * For `count`, `sum` and `distinct` with a filter on a nested field, whose
   * value may be missing or null.
   */
  nestedFilter?: {
    /** The dotted path inside the event, e.g. `counterparty.first_seen`. */
    path: string;
    /** "missing" means the field is absent or null. */
    op: "missing" | "present";
  };
  /** For `latestValue`: the field read off the latest matching event. */
  valueField?: string;
  /** For `minsSince`: only events matching this filter count. */
  sinceFilter?: { field: string; op: "eq"; value: boolean | string };
}

/** A built-in fact, computed from the current event and session state. */
export interface BuiltInSpec {
  keyword: string;
  /** "Money-out events only", "Transfers only", or a geo-carrying qualifier. */
  scope: "money_out" | "transfer" | "money_out_with_geo";
  /** The type the value holds, used for strict type checking at compile time. */
  valueType: "integer" | "boolean";
}

export interface EventFieldSpec {
  keyword: string;
  /** The type the value holds, when it is always one. */
  valueType?: "string" | "number" | "boolean";
}

// ---------------------------------------------------------------------------
// Event types
// ---------------------------------------------------------------------------

export const MONEY_OUT_TYPES = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"] as const;
export const MONEY_IN_TYPES = ["SALARY_CREDIT", "REMITTANCE_IN"] as const;

/** Every event type the grader may send (PS section 7.3). */
export const EVENT_TYPES = [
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
] as const;

// ---------------------------------------------------------------------------
// Built-in facts (RL section 2)
// ---------------------------------------------------------------------------

export const BUILT_IN_FACTS: BuiltInSpec[] = [
  { keyword: "account.balance", scope: "money_out", valueType: "integer" },
  { keyword: "txn.hour", scope: "money_out", valueType: "integer" },
  { keyword: "txn.geo_is_home", scope: "money_out_with_geo", valueType: "boolean" },
  { keyword: "txn.amount_pct_of_monthly_avg", scope: "money_out", valueType: "integer" },
  { keyword: "counterparty.is_new", scope: "transfer", valueType: "boolean" },
  { keyword: "counterparty.first_seen_days", scope: "transfer", valueType: "integer" },
  { keyword: "counterparty.confirmed_fraud", scope: "transfer", valueType: "boolean" },
  {
    keyword: "counterparty.mins_since_beneficiary_add",
    scope: "transfer",
    valueType: "integer",
  },
];

// ---------------------------------------------------------------------------
// Event fields (RL section 2)
// ---------------------------------------------------------------------------

export const EVENT_FIELDS: EventFieldSpec[] = [
  { keyword: "event.type" },
  { keyword: "event.amount", valueType: "number" },
  { keyword: "event.account_id", valueType: "string" },
  { keyword: "event.customer.id", valueType: "string" },
  { keyword: "event.customer.segment", valueType: "string" },
  { keyword: "event.customer.age_band", valueType: "string" },
  { keyword: "event.customer.account_age_days", valueType: "number" },
  { keyword: "event.customer.last_active_days", valueType: "number" },
  { keyword: "event.customer.avg_monthly_out", valueType: "number" },
  { keyword: "event.customer.home_geo", valueType: "string" },
  { keyword: "event.geo", valueType: "string" },
  { keyword: "event.device_id", valueType: "string" },
  { keyword: "event.rail", valueType: "string" },
  { keyword: "event.memo", valueType: "string" },
  { keyword: "event.counterparty.account_id", valueType: "string" },
  { keyword: "event.counterparty.bank", valueType: "string" },
  { keyword: "event.counterparty.name", valueType: "string" },
  { keyword: "event.counterparty.first_seen", valueType: "string" },
  { keyword: "event.agent_id", valueType: "string" },
  { keyword: "event.card_id", valueType: "string" },
  { keyword: "event.merchant.id", valueType: "string" },
  { keyword: "event.merchant.category", valueType: "string" },
  { keyword: "event.merchant.country", valueType: "string" },
  { keyword: "event.entry_mode", valueType: "string" },
  { keyword: "event.biller_category", valueType: "string" },
  { keyword: "event.source", valueType: "string" },
  { keyword: "event.source_country", valueType: "string" },
  { keyword: "event.success", valueType: "boolean" },
  { keyword: "event.old_device_id", valueType: "string" },
  { keyword: "event.new_device_id", valueType: "string" },
  { keyword: "event.method", valueType: "string" },
  { keyword: "event.beneficiary.account_id", valueType: "string" },
  { keyword: "event.beneficiary.bank", valueType: "string" },
  { keyword: "event.beneficiary.name", valueType: "string" },
  { keyword: "event.ref_seq", valueType: "number" },
  { keyword: "event.verdict", valueType: "string" },
];

// ---------------------------------------------------------------------------
// Features (RL section 2)
// ---------------------------------------------------------------------------

const MONEY_OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];

export const FEATURES: FeatureSpec[] = [
  // --- distinct counts -----------------------------------------------------
  {
    keyword: "f.agents_90m",
    kind: "distinct",
    eventTypes: ["MFS_CASHOUT"],
    key: "account_id",
    windowMinutes: 90,
    includeCurrent: true,
    missingIfNone: false,
    distinctField: "agent_id",
  },
  {
    keyword: "f.cp_senders_30m",
    kind: "distinct",
    eventTypes: ["TRANSFER"],
    key: "payee_account_id",
    windowMinutes: 30,
    includeCurrent: true,
    missingIfNone: false,
    distinctField: "account_id",
  },
  {
    keyword: "f.senders_15m",
    kind: "distinct",
    eventTypes: ["TRANSFER"],
    key: "payee_account_id",
    windowMinutes: 15,
    includeCurrent: true,
    missingIfNone: false,
    distinctField: "account_id",
  },
  {
    keyword: "f.senders_to_cp_60m",
    kind: "distinct",
    eventTypes: ["TRANSFER"],
    key: "payee_account_id",
    windowMinutes: 60,
    includeCurrent: true,
    missingIfNone: false,
    distinctField: "account_id",
  },
  {
    keyword: "f.payers_60m",
    kind: "distinct",
    eventTypes: ["TRANSFER"],
    key: "payee_account_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
    distinctField: "account_id",
  },
  {
    keyword: "f.devices_60m",
    kind: "distinct",
    eventTypes: ["LOGIN"],
    key: "customer_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
    distinctField: "device_id",
  },
  {
    keyword: "f.dev_people_60m",
    kind: "distinct",
    eventTypes: ["LOGIN", "TRANSFER"],
    key: "device_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
    distinctField: "customer_id",
  },

  // --- counts --------------------------------------------------------------
  {
    keyword: "f.out_cnt_60m",
    kind: "count",
    eventTypes: MONEY_OUT,
    key: "account_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.bills_20m",
    kind: "count",
    eventTypes: ["BILL_PAY"],
    key: "account_id",
    windowMinutes: 20,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.cash_count_60m",
    kind: "count",
    eventTypes: ["MFS_CASHOUT"],
    key: "customer_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.cashouts_10m",
    kind: "count",
    eventTypes: ["MFS_CASHOUT"],
    key: "account_id",
    windowMinutes: 10,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.card_30m",
    kind: "count",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 30,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.card_cnt_5m",
    kind: "count",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 5,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.card_count_10m",
    kind: "count",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 10,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.card_txn_15m",
    kind: "count",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 15,
    includeCurrent: false,
    missingIfNone: false,
  },
  {
    keyword: "f.dev_big_60m",
    kind: "count",
    eventTypes: ["TRANSFER", "MFS_CASHOUT"],
    key: "device_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
    filter: { field: "amount", op: "gte", value: 10000 },
  },
  {
    keyword: "f.dev_fail_30m",
    kind: "count",
    eventTypes: ["LOGIN"],
    key: "device_id",
    windowMinutes: 30,
    includeCurrent: false,
    missingIfNone: false,
    filter: { field: "success", op: "eq", value: false },
  },
  {
    keyword: "f.failed_25m",
    kind: "count",
    eventTypes: ["LOGIN"],
    key: "customer_id",
    windowMinutes: 25,
    includeCurrent: false,
    missingIfNone: false,
    filter: { field: "success", op: "eq", value: false },
  },
  {
    keyword: "f.small_card_10m",
    kind: "count",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 10,
    includeCurrent: false,
    missingIfNone: false,
    filter: { field: "amount", op: "lte", value: 100 },
  },

  // --- sums ----------------------------------------------------------------
  {
    keyword: "f.cust_amt_60m",
    kind: "sum",
    eventTypes: ["TRANSFER", "LOGIN"],
    key: "customer_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: false,
    field: "amount",
  },
  {
    keyword: "f.out_new_sum_90m",
    kind: "sum",
    eventTypes: ["TRANSFER"],
    key: "account_id",
    windowMinutes: 90,
    includeCurrent: false,
    missingIfNone: false,
    field: "amount",
    // "whose event.counterparty.first_seen is missing or null"
    nestedFilter: { path: "counterparty.first_seen", op: "missing" },
  },
  {
    keyword: "f.out_sum_30m_inc",
    kind: "sum",
    eventTypes: MONEY_OUT,
    key: "account_id",
    windowMinutes: 30,
    includeCurrent: true,
    missingIfNone: false,
    field: "amount",
  },

  // --- maxima --------------------------------------------------------------
  {
    keyword: "f.card_max_30m",
    kind: "max",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 30,
    includeCurrent: false,
    missingIfNone: true,
    field: "amount",
  },
  {
    keyword: "f.card_max_120m",
    kind: "max",
    eventTypes: ["CARD_TXN"],
    key: "card_id",
    windowMinutes: 120,
    includeCurrent: true,
    missingIfNone: true,
    field: "amount",
  },
  {
    keyword: "f.cash_max_45m",
    kind: "max",
    eventTypes: ["MFS_CASHOUT"],
    key: "account_id",
    windowMinutes: 45,
    includeCurrent: false,
    missingIfNone: true,
    field: "amount",
  },
  {
    keyword: "f.tr_max_60m",
    kind: "max",
    eventTypes: ["TRANSFER"],
    key: "account_id",
    windowMinutes: 60,
    includeCurrent: false,
    missingIfNone: true,
    field: "amount",
  },

  // --- latest event values -------------------------------------------------
  {
    keyword: "f.last_memo",
    kind: "latestValue",
    eventTypes: ["TRANSFER"],
    key: "account_id",
    includeCurrent: false,
    missingIfNone: true,
    valueField: "memo",
  },
  {
    keyword: "f.last_out_memo",
    kind: "latestValue",
    eventTypes: ["TRANSFER", "MFS_CASHOUT"],
    key: "account_id",
    includeCurrent: false,
    missingIfNone: true,
    valueField: "memo",
  },
  {
    keyword: "f.last_reset_method",
    kind: "latestValue",
    eventTypes: ["PASSWORD_RESET"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
    valueField: "method",
  },
  {
    keyword: "f.new_device",
    kind: "latestValue",
    eventTypes: ["DEVICE_CHANGE"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
    valueField: "new_device_id",
  },

  // --- minutes since -------------------------------------------------------
  {
    keyword: "f.mins_since_device_change",
    kind: "minsSince",
    eventTypes: ["DEVICE_CHANGE"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
  },
  {
    keyword: "f.mins_since_fail",
    kind: "minsSince",
    eventTypes: ["LOGIN"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
    sinceFilter: { field: "success", op: "eq", value: false },
  },
  {
    keyword: "f.mins_since_login",
    kind: "minsSince",
    eventTypes: ["LOGIN"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
    // "the latest earlier event among the logins (LOGIN) of the same customer
    //  whose event.success equals true"
    sinceFilter: { field: "success", op: "eq", value: true },
  },
  {
    keyword: "f.mins_since_out",
    kind: "minsSince",
    eventTypes: MONEY_OUT,
    key: "account_id",
    includeCurrent: false,
    missingIfNone: true,
  },
  {
    keyword: "f.mins_since_reset",
    kind: "minsSince",
    eventTypes: ["PASSWORD_RESET"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
  },
  {
    keyword: "f.mins_since_sim_swap",
    kind: "minsSince",
    eventTypes: ["SIM_SWAP"],
    key: "customer_id",
    includeCurrent: false,
    missingIfNone: true,
  },
];

// ---------------------------------------------------------------------------
// Parameterised families (RL section 2)
// ---------------------------------------------------------------------------

export const OUT_COUNT_WINDOWS = [10, 15, 20, 25, 30] as const;
export const FAILED_LOGIN_WINDOWS = [20, 30, 45, 60] as const;
export const OUT_SUM_WINDOWS = [15, 30, 60, 90] as const;

/**
 * Build the features of the `{N}` families. `f.out_sum_30m_inc` is a separate
 * fixed keyword and is NOT part of the `f.out_sum_{N}m` family.
 */
function buildParameterisedFeatures(): FeatureSpec[] {
  const specs: FeatureSpec[] = [];

  for (const n of OUT_COUNT_WINDOWS) {
    specs.push({
      keyword: `f.out_count_${n}m`,
      kind: "count",
      eventTypes: MONEY_OUT,
      key: "account_id",
      windowMinutes: n,
      includeCurrent: false,
      missingIfNone: false,
    });
  }

  for (const n of FAILED_LOGIN_WINDOWS) {
    specs.push({
      keyword: `f.failed_logins_${n}m`,
      kind: "count",
      eventTypes: ["LOGIN"],
      key: "customer_id",
      windowMinutes: n,
      includeCurrent: false,
      missingIfNone: false,
      filter: { field: "success", op: "eq", value: false },
    });
  }

  for (const n of OUT_SUM_WINDOWS) {
    specs.push({
      keyword: `f.out_sum_${n}m`,
      kind: "sum",
      eventTypes: MONEY_OUT,
      key: "account_id",
      windowMinutes: n,
      includeCurrent: false,
      missingIfNone: false,
      field: "amount",
    });
  }

  return specs;
}

export const ALL_FEATURES: FeatureSpec[] = [...FEATURES, ...buildParameterisedFeatures()];

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

export const FEATURE_BY_KEYWORD = new Map<string, FeatureSpec>(
  ALL_FEATURES.map((spec) => [spec.keyword, spec]),
);

export const BUILT_IN_BY_KEYWORD = new Map<string, BuiltInSpec>(
  BUILT_IN_FACTS.map((spec) => [spec.keyword, spec]),
);

export const EVENT_FIELD_BY_KEYWORD = new Map<string, EventFieldSpec>(
  EVENT_FIELDS.map((spec) => [spec.keyword, spec]),
);

/** Every keyword that may appear in the `facts` output. */
export const GRADED_FACT_KEYWORDS = new Set<string>([
  ...ALL_FEATURES.map((spec) => spec.keyword),
  ...BUILT_IN_FACTS.map((spec) => spec.keyword),
]);

export function isEventField(keyword: string): boolean {
  return EVENT_FIELD_BY_KEYWORD.has(keyword);
}

export function isBuiltIn(keyword: string): boolean {
  return BUILT_IN_BY_KEYWORD.has(keyword);
}

export function isFeature(keyword: string): boolean {
  return FEATURE_BY_KEYWORD.has(keyword);
}

/** The value type a keyword holds, when it is always one. */
export function valueTypeOf(keyword: string): "string" | "number" | "boolean" | "integer" | undefined {
  const feature = FEATURE_BY_KEYWORD.get(keyword);
  if (feature) {
    if (feature.kind === "count" || feature.kind === "distinct" || feature.kind === "sum") {
      return "integer";
    }
    if (feature.kind === "max" || feature.kind === "minsSince") {
      return "integer";
    }
    if (feature.kind === "latestValue") {
      return undefined;
    }
  }

  const builtIn = BUILT_IN_BY_KEYWORD.get(keyword);
  if (builtIn) {
    return builtIn.valueType === "integer" ? "integer" : "boolean";
  }

  const field = EVENT_FIELD_BY_KEYWORD.get(keyword);
  if (field) {
    return field.valueType === "number" ? "number" : field.valueType;
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Published enum values (RL section 1.7)
// ---------------------------------------------------------------------------

/**
 * Enum values that may be said in plain words fitting exactly one value.
 * Keyed by the keyword they belong to.
 */
export const ENUM_VALUES: Record<string, string[]> = {
  "event.rail": ["NPSB", "BEFTN", "RTGS", "INTERNAL"],
  "event.customer.segment": [
    "STUDENT",
    "SALARIED",
    "BUSINESS",
    "ELDERLY",
    "EXPAT_FAMILY",
    "GENERAL",
  ],
  "event.customer.age_band": ["18-25", "26-35", "36-45", "46-59", "60+"],
  "event.entry_mode": ["ONLINE", "POS"],
  "event.verdict": ["FRAUD", "LEGIT"],
  "event.type": [
    "LOGIN",
    "DEVICE_CHANGE",
    "SIM_SWAP",
    "PASSWORD_RESET",
    "BENEFICIARY_ADD",
    "TRANSFER",
    "MFS_CASHOUT",
    "CARD_TXN",
    "BILL_PAY",
    "SALARY_CREDIT",
    "REMITTANCE_IN",
    "ANALYST_VERDICT",
  ],
};

// ---------------------------------------------------------------------------
// Condition traversal
// ---------------------------------------------------------------------------

/**
 * Every fact a condition reads, as a set. Used to build the `facts` output
 * (PS section 8.2): features and built-in facts only, never `event.*` fields.
 */
export function collectFactsRead(condition: Condition, into: Set<string> = new Set()): Set<string> {
  if ("fact" in condition) {
    if (!isEventField(condition.fact)) {
      into.add(condition.fact);
    }
    return into;
  }

  if ("all" in condition) {
    for (const child of condition.all) {
      collectFactsRead(child, into);
    }
    return into;
  }

  if ("any" in condition) {
    for (const child of condition.any) {
      collectFactsRead(child, into);
    }
    return into;
  }

  collectFactsRead(condition.not, into);
  return into;
}
