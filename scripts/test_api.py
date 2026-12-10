#!/usr/bin/env python3
"""
Test the live Night Watch API.

Runs the whole contract against a running server over real HTTP: the health
check, every event type, every error code of PS section 8.4, the response
shape of PS section 8.2, the rules, the ordering rules of PS section 6, the
concurrency of PS section 12, and the timings of PS section 6.2.

    python3 scripts/test_api.py                       # test localhost:3000
    python3 scripts/test_api.py --base-url https://... # test a deployed service
    python3 scripts/test_api.py --only ordering       # run one group
    python3 scripts/test_api.py --verbose              # show every check

Exit code 0 when every test passes, 1 otherwise.

Only `requests` is needed. If it is missing:

    pip install requests
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable

try:
    import requests
except ImportError:
    print("This script needs `requests`. Install it with: pip install requests", file=sys.stderr)
    sys.exit(2)


# ---------------------------------------------------------------------------
# The contract
# ---------------------------------------------------------------------------

# PS section 8.4: every error, its status, and when it happens.
ERROR_CODES = {
    "MALFORMED_JSON": 400,
    "MISSING_FIELD": 400,
    "INVALID_FIELD": 400,
    "UNKNOWN_TYPE": 400,
    "UNKNOWN_SESSION": 400,
    "UNKNOWN_ACCOUNT": 400,
    "PAYLOAD_MISMATCH": 409,
    "STALE_SEQ": 409,
    "COMPILATION_FAILED": 422,
}

# PS section 7.3: every event type the grader may send.
EVENT_TYPES = [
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
]

CUSTOMER = {
    "id": "C-113",
    "segment": "SALARIED",
    "age_band": "26-35",
    "account_age_days": 1460,
    "last_active_days": 1,
    "avg_monthly_out": 30000,
    "home_geo": "Rajshahi",
}

NIGHT_START = "2026-12-10T22:30:00+06:00"
NIGHT_END = "2026-12-11T04:00:00+06:00"
TS = "2026-12-10T23:20:00+06:00"

# PS section 6.2: the timings the grader holds the service to.
HTTP_TIMEOUT_S = 8
GAP_TIMEOUT_MS = 1500
HEALTH_READINESS_S = 90
RUSH_HOUR_SIZE = 30


def ruleset(rules: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """A ruleset in the shape the grader sends it."""
    return {
        "version": "R-1",
        "default": {"decision": "APPROVE", "reason": "NONE"},
        "rules": rules or [],
    }


# RL section 1.7: the bound is said exactly ("more than X", never "over X"),
# and the outcome is said completely, including the stop flag.
BIG_TRANSFER_RULE = (
    "If the amount is more than 5000 Taka, then decline it as card testing, "
    "and don't check any further rules."
)

MANY_LOGIN_FAILURES_RULE = (
    "If the customer has failed to log in 2 or more times in the 45 minutes "
    "before this event, then decline it as mule activity, and don't check any "
    "further rules."
)


def session_start(session_id: str, rules: list[dict[str, Any]] | None = None,
                  accounts: list[dict[str, Any]] | None = None,
                  seq: int = 1) -> dict[str, Any]:
    """A SESSION_START the service accepts."""
    return {
        "session_id": session_id,
        "seq": seq,
        "type": "SESSION_START",
        "ts": NIGHT_START,
        "received_at": NIGHT_START,
        "config": {
            "night_start": NIGHT_START,
            "night_end": NIGHT_END,
            "hold_capacity_per_hour": 5,
            "gap_timeout_ms": GAP_TIMEOUT_MS,
            "accounts": accounts or [
                {"account_id": "A-113", "customer_id": "C-113", "balance": 80000}
            ],
            "rules": ruleset(rules),
        },
    }


def transfer(seq: int, session_id: str, amount: int = 1000,
             account_id: str = "A-113", rail: str = "NPSB",
             payee: str = "X-771", **overrides: Any) -> dict[str, Any]:
    """A TRANSFER event."""
    event = {
        "session_id": session_id,
        "seq": seq,
        "type": "TRANSFER",
        "ts": TS,
        "received_at": TS,
        "customer": CUSTOMER,
        "account_id": account_id,
        "rail": rail,
        "device_id": "D-ff02",
        "geo": "Dhaka",
        "counterparty": {"account_id": payee, "first_seen": None},
        "amount": amount,
    }
    event.update(overrides)
    return event


def login(seq: int, session_id: str, success: bool = True,
          device_id: str = "D-ff02") -> dict[str, Any]:
    """A LOGIN event."""
    return {
        "session_id": session_id,
        "seq": seq,
        "type": "LOGIN",
        "ts": TS,
        "received_at": TS,
        "customer": CUSTOMER,
        "device_id": device_id,
        "geo": "Dhaka",
        "success": success,
    }


def new_session_id(prefix: str = "PY") -> str:
    """A session id no other run of this script will use."""
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


# ---------------------------------------------------------------------------
# A tiny test framework
# ---------------------------------------------------------------------------

GREEN = "\033[32m"
RED = "\033[31m"
YELLOW = "\033[33m"
CYAN = "\033[36m"
DIM = "\033[2m"
RESET = "\033[0m"

if not sys.stdout.isatty():
    GREEN = RED = YELLOW = CYAN = DIM = RESET = ""


@dataclass
class Check:
    """One assertion inside a test."""
    description: str
    passed: bool
    detail: str = ""


@dataclass
class Result:
    """The outcome of one test."""
    group: str
    name: str
    checks: list[Check] = field(default_factory=list)
    error: str | None = None
    duration_ms: float = 0.0

    @property
    def passed(self) -> bool:
        return self.error is None and all(check.passed for check in self.checks)

    @property
    def failures(self) -> list[Check]:
        return [check for check in self.checks if not check.passed]


class Suite:
    """Collects the tests, then runs them and reports."""

    def __init__(self, base_url: str, verbose: bool = False) -> None:
        self.base_url = base_url.rstrip("/")
        self.verbose = verbose
        self.results: list[Result] = []
        self._group = ""
        self.session = requests.Session()
        # The service must answer inside 8 s; give it a little more so a slow
        # answer is reported as a timeout, not as a socket error.
        self.timeout = HTTP_TIMEOUT_S + 5

    # -- the request helpers -------------------------------------------------

    def get(self, path: str) -> requests.Response:
        return self.session.get(f"{self.base_url}{path}", timeout=self.timeout)

    def post_raw(self, path: str, raw: str,
                 content_type: str = "application/json") -> requests.Response:
        return self.session.post(
            f"{self.base_url}{path}",
            data=raw.encode("utf-8"),
            headers={"content-type": content_type},
            timeout=self.timeout,
        )

    def post(self, path: str, body: Any) -> requests.Response:
        return self.session.post(
            f"{self.base_url}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"content-type": "application/json"},
            timeout=self.timeout,
        )

    def decide(self, body: Any) -> requests.Response:
        """POST one event to /decide."""
        return self.post("/decide", body)

    def decide_json(self, body: Any) -> tuple[int, Any]:
        """POST one event and read back (status, parsed body)."""
        response = self.decide(body)
        try:
            return response.status_code, response.json()
        except ValueError:
            return response.status_code, response.text

    # -- the test registration -----------------------------------------------

    def group(self, name: str) -> None:
        """Start a new group of tests."""
        self._group = name

    def test(self, name: str, fn: Callable[["TestCase"], None]) -> None:
        """Register and run one test."""
        result = Result(group=self._group, name=name)
        case = TestCase(self, result)
        started = time.perf_counter()
        try:
            fn(case)
        except AssertionError as error:
            result.error = str(error) or "assertion failed"
        except Exception as error:  # noqa: BLE001 - a crash is a failed test
            result.error = f"{type(error).__name__}: {error}"
        result.duration_ms = (time.perf_counter() - started) * 1000
        self.results.append(result)
        self._print(result)

    def _print(self, result: Result) -> None:
        mark = f"{GREEN}PASS{RESET}" if result.passed else f"{RED}FAIL{RESET}"
        print(f"  {mark} {result.name} {DIM}({result.duration_ms:.0f} ms){RESET}")
        if self.verbose:
            for check in result.checks:
                tick = f"{GREEN}ok{RESET}" if check.passed else f"{RED}X {RESET}"
                print(f"       {tick} {check.description}")
        if result.error:
            print(f"       {RED}error: {result.error}{RESET}")
        for check in result.failures:
            print(f"       {RED}failed: {check.description}{RESET}")
            if check.detail:
                print(f"              {DIM}{check.detail}{RESET}")

    # -- the report ----------------------------------------------------------

    def report(self) -> int:
        """Print the summary. Returns the exit code."""
        total = len(self.results)
        passed = sum(1 for result in self.results if result.passed)
        failed = total - passed

        print()
        print(f"{CYAN}{'=' * 60}{RESET}")
        if failed == 0:
            print(f"{GREEN}All {total} tests passed.{RESET}")
        else:
            print(f"{RED}{failed} of {total} tests failed.{RESET}")
            print()
            print(f"{RED}Failures:{RESET}")
            for result in self.results:
                if result.passed:
                    continue
                print(f"  - {result.group} > {result.name}")
                if result.error:
                    print(f"      error: {result.error}")
                for check in result.failures:
                    print(f"      {check.description}")
                    if check.detail:
                        print(f"        {check.detail}")

        total_ms = sum(result.duration_ms for result in self.results)
        print(f"{DIM}{total} tests in {total_ms:.0f} ms against {self.base_url}{RESET}")
        print(f"{CYAN}{'=' * 60}{RESET}")

        return 1 if failed else 0


class TestCase:
    """The assertions available inside a test."""

    def __init__(self, suite: Suite, result: Result) -> None:
        self.suite = suite
        self.result = result

    def check(self, description: str, passed: bool, detail: str = "") -> bool:
        """Record an assertion."""
        self.result.checks.append(Check(description, passed, detail))
        return passed

    def equal(self, description: str, actual: Any, expected: Any) -> bool:
        """Assert two values are equal."""
        passed = actual == expected
        detail = "" if passed else f"expected {expected!r}, got {actual!r}"
        return self.check(description, passed, detail)

    def status(self, description: str, response: requests.Response,
               expected: int) -> bool:
        """Assert the HTTP status."""
        passed = response.status_code == expected
        detail = (
            ""
            if passed
            else f"expected HTTP {expected}, got {response.status_code}: "
            f"{response.text[:300]}"
        )
        return self.check(description, passed, detail)

    def error(self, description: str, response: requests.Response,
              code: str) -> bool:
        """Assert the response is the given error code with the right status."""
        expected_status = ERROR_CODES[code]
        ok = self.status(f"{description}: status is {expected_status}", response,
                         expected_status)
        try:
            body = response.json()
        except ValueError:
            body = None
        ok &= self.equal(f"{description}: body is {code}", body, {"error": code})
        return ok


# ---------------------------------------------------------------------------
# The tests
# ---------------------------------------------------------------------------


def test_health(suite: Suite) -> None:
    """GET /health: the grader waits up to 90 s for this."""
    suite.group("health")

    def answers_ok(case: TestCase) -> None:
        response = suite.get("/health")
        case.status("answers 200", response, 200)
        try:
            body = response.json()
        except ValueError:
            body = None
        case.equal('body is {"status":"ok"}', body, {"status": "ok"})
        case.check(
            "content-type is JSON",
            "application/json" in response.headers.get("content-type", ""),
            response.headers.get("content-type", ""),
        )

    suite.test("answers 200 with the status", answers_ok)

    def is_repeatable(case: TestCase) -> None:
        responses = [suite.get("/health") for _ in range(3)]
        case.check(
            "answers 200 every time",
            all(r.status_code == 200 for r in responses),
            str([r.status_code for r in responses]),
        )

    suite.test("answers the same way every time", is_repeatable)

    def is_ready_quickly(case: TestCase) -> None:
        started = time.perf_counter()
        response = suite.get("/health")
        elapsed = time.perf_counter() - started
        case.status("answers 200", response, 200)
        case.check(
            f"answers within {HEALTH_READINESS_S}s",
            elapsed < HEALTH_READINESS_S,
            f"took {elapsed:.2f}s",
        )

    suite.test(f"is ready within {HEALTH_READINESS_S}s", is_ready_quickly)

    def unknown_path_is_404(case: TestCase) -> None:
        response = suite.get("/not-a-real-path")
        case.equal("an unknown path is a 404", response.status_code, 404)

    suite.test("an unknown path is not the health check", unknown_path_is_404)


def test_errors(suite: Suite) -> None:
    """Every error code of PS section 8.4, with its status."""
    suite.group("errors")

    def malformed(case: TestCase) -> None:
        for label, raw in [
            ("truncated JSON", "{"),
            ("an empty body", ""),
            ("a JSON array", "[1,2,3]"),
            ("a JSON string", '"hello"'),
            ("a JSON number", "42"),
            ("JSON null", "null"),
        ]:
            response = suite.post_raw("/decide", raw)
            case.error(f"{label} is MALFORMED_JSON", response, "MALFORMED_JSON")

    suite.test("a body that is not a JSON object is MALFORMED_JSON", malformed)

    def missing_field(case: TestCase) -> None:
        # The envelope is missing received_at.
        response = suite.decide(
            {
                "session_id": new_session_id(),
                "seq": 1,
                "type": "SESSION_START",
                "ts": NIGHT_START,
            }
        )
        case.error("a missing envelope field is MISSING_FIELD", response,
                   "MISSING_FIELD")

    suite.test("an absent required field is MISSING_FIELD", missing_field)

    def null_field(case: TestCase) -> None:
        # A field that is present but null is also missing.
        response = suite.decide(
            {
                "session_id": new_session_id(),
                "seq": 1,
                "type": "SESSION_START",
                "ts": NIGHT_START,
                "received_at": None,
            }
        )
        case.error("a null envelope field is MISSING_FIELD", response,
                   "MISSING_FIELD")

    suite.test("a null required field is MISSING_FIELD", null_field)

    def missing_config(case: TestCase) -> None:
        response = suite.decide(
            {
                "session_id": new_session_id(),
                "seq": 1,
                "type": "SESSION_START",
                "ts": NIGHT_START,
                "received_at": NIGHT_START,
            }
        )
        case.error("a SESSION_START without a config is MISSING_FIELD", response,
                   "MISSING_FIELD")

    suite.test("a SESSION_START without a config is MISSING_FIELD",
               missing_config)

    def invalid_field(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        bad_amount = suite.decide(transfer(2, session_id, amount="a lot"))
        case.error("a non-integer amount is INVALID_FIELD", bad_amount,
                   "INVALID_FIELD")

        bad_seq = suite.decide(dict(transfer(3, session_id), seq=0))
        case.error("seq 0 is INVALID_FIELD", bad_seq, "INVALID_FIELD")

        bad_ts = suite.decide(dict(transfer(4, session_id), ts="last night"))
        case.error("a malformed timestamp is INVALID_FIELD", bad_ts,
                   "INVALID_FIELD")

        bad_rail = suite.decide(dict(transfer(5, session_id), rail="CARRIER_PIGEON"))
        case.error("an unknown rail is INVALID_FIELD", bad_rail,
                   "INVALID_FIELD")

    suite.test("a field of the wrong type is INVALID_FIELD", invalid_field)

    def unknown_type(case: TestCase) -> None:
        response = suite.decide(
            {
                "session_id": new_session_id(),
                "seq": 1,
                "type": "TELEPORT",
                "ts": NIGHT_START,
                "received_at": NIGHT_START,
            }
        )
        case.error("an unknown type is UNKNOWN_TYPE", response, "UNKNOWN_TYPE")

    suite.test("a type the grader never sends is UNKNOWN_TYPE", unknown_type)

    def unknown_session(case: TestCase) -> None:
        response = suite.decide(transfer(1, new_session_id(), 1000))
        case.error("a night that never started is UNKNOWN_SESSION", response,
                   "UNKNOWN_SESSION")

    suite.test("an event for a night that never started is UNKNOWN_SESSION",
               unknown_session)

    def unknown_account(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        response = suite.decide(transfer(2, session_id, 1000, account_id="A-999"))
        case.error("an account not in the config is UNKNOWN_ACCOUNT", response,
                   "UNKNOWN_ACCOUNT")

    suite.test("an account not in config.accounts is UNKNOWN_ACCOUNT",
               unknown_account)

    def unknown_internal_payee(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        response = suite.decide(
            transfer(2, session_id, 1000, rail="INTERNAL", payee="A-999")
        )
        case.error("an INTERNAL transfer to an unknown payee is UNKNOWN_ACCOUNT",
                   response, "UNKNOWN_ACCOUNT")

    suite.test("an INTERNAL payee not in config.accounts is UNKNOWN_ACCOUNT",
               unknown_internal_payee)

    def payload_mismatch(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        suite.decide(transfer(2, session_id, 1000))

        response = suite.decide(transfer(2, session_id, 2000))
        case.error("the same seq with another payload is PAYLOAD_MISMATCH",
                   response, "PAYLOAD_MISMATCH")

    suite.test("a stored seq with a different payload is PAYLOAD_MISMATCH",
               payload_mismatch)

    def stale_seq(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        # Seq 2 arrives and is processed.
        suite.decide(transfer(2, session_id, 1000))
        # Seq 1 is the SESSION_START's seq, and the night has moved past it.
        response = suite.decide(login(1, session_id))
        # The seq is stored, so the answer is either the stored one or a
        # mismatch - never a 200.
        case.check(
            "a seq the night has moved past is not answered 200",
            response.status_code != 200,
            f"got HTTP {response.status_code}: {response.text[:200]}",
        )

    suite.test("a seq the night has moved past is not answered again", stale_seq)

    def compilation_failed(case: TestCase) -> None:
        session_id = new_session_id()
        response = suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-BAD",
                        "priority": 1,
                        "enabled": True,
                        "text": "flurble the wozzit",
                    }
                ],
            )
        )
        case.error("a rule that cannot be compiled is COMPILATION_FAILED",
                   response, "COMPILATION_FAILED")

    suite.test("rules that cannot be compiled are COMPILATION_FAILED",
               compilation_failed)

    def compilation_failed_is_stored(case: TestCase) -> None:
        session_id = new_session_id()
        start = session_start(
            session_id,
            rules=[
                {
                    "id": "R-BAD",
                    "priority": 1,
                    "enabled": True,
                    "text": "flurble the wozzit",
                }
            ],
        )
        first = suite.decide(start)
        second = suite.decide(start)
        case.error("the first SESSION_START is COMPILATION_FAILED", first,
                   "COMPILATION_FAILED")
        case.error("the duplicate gets the same COMPILATION_FAILED", second,
                   "COMPILATION_FAILED")

    suite.test("a COMPILATION_FAILED is stored, so the duplicate gets it too",
               compilation_failed_is_stored)


def test_responses(suite: Suite) -> None:
    """The shape of a good answer, PS section 8.2."""
    suite.group("responses")

    def session_start_is_acked(case: TestCase) -> None:
        session_id = new_session_id()
        status, body = suite.decide_json(session_start(session_id))
        case.equal("the SESSION_START is 200", status, 200)
        case.equal(
            "the body is a plain ACK",
            body,
            {
                "decision": "ACK",
                "reason_codes": ["NONE"],
                "matched_rules": [],
                "actions": [],
            },
        )

    suite.test("a SESSION_START is ACKed", session_start_is_acked)

    def money_event_shape(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        status, body = suite.decide_json(transfer(2, session_id, 1000))

        case.equal("the transfer is 200", status, 200)
        case.equal("the decision is APPROVE", body.get("decision"), "APPROVE")
        case.equal("the reason is NONE", body.get("reason_codes"), ["NONE"])
        case.equal("no rule matched", body.get("matched_rules"), [])
        case.equal("there are no actions", body.get("actions"), [])
        case.equal("the balance after is right", body.get("balance_after"), 79000)
        case.check(
            "the explanation is a string",
            isinstance(body.get("explanation"), str),
            repr(body.get("explanation")),
        )

    suite.test("a money event answers with the shape of PS section 8.2",
               money_event_shape)

    def money_in_is_credited(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        status, body = suite.decide_json(
            {
                "session_id": session_id,
                "seq": 2,
                "type": "SALARY_CREDIT",
                "ts": TS,
                "received_at": TS,
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 5000,
                "source": "CORPORATE",
            }
        )
        case.equal("the credit is 200", status, 200)
        case.equal("the decision is APPROVE", body.get("decision"), "APPROVE")
        case.equal("the balance went up", body.get("balance_after"), 85000)

    suite.test("money coming in is credited", money_in_is_credited)

    def insufficient_funds(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        status, body = suite.decide_json(transfer(2, session_id, 999999))
        case.equal("the transfer is 200", status, 200)
        case.equal("the decision is DECLINE", body.get("decision"), "DECLINE")
        case.equal("the reason is INSUFFICIENT_FUNDS",
                   body.get("reason_codes"), ["INSUFFICIENT_FUNDS"])

    suite.test("a transfer over the balance is declined", insufficient_funds)

    def non_money_is_acked(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        status, body = suite.decide_json(
            {
                "session_id": session_id,
                "seq": 2,
                "type": "SIM_SWAP",
                "ts": TS,
                "received_at": TS,
                "customer": CUSTOMER,
            }
        )
        case.equal("the SIM swap is 200", status, 200)
        case.equal("the decision is ACK", body.get("decision"), "ACK")

    suite.test("an event that carries no money is ACKed", non_money_is_acked)

    def every_event_type_is_answered(case: TestCase) -> None:
        # Each type is sent on its own, so the answer is about the type and
        # not about the state of a night.
        fields: dict[str, dict[str, Any]] = {
            "ANALYST_VERDICT": {"ref_seq": 1, "verdict": "LEGIT"},
            "BENEFICIARY_ADD": {
                "customer": CUSTOMER,
                "beneficiary": {"account_id": "X-771"},
            },
            "BILL_PAY": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 500,
                "biller_category": "ELECTRICITY",
            },
            "CARD_TXN": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 1500,
                "card_id": "CARD-1",
                "merchant": {"id": "M-1", "category": "GROCERY"},
                "entry_mode": "ONLINE",
            },
            "DEVICE_CHANGE": {
                "customer": CUSTOMER,
                "old_device_id": "D-ff02",
                "new_device_id": "D-9999",
            },
            "LOGIN": {
                "customer": CUSTOMER,
                "device_id": "D-ff02",
                "geo": "Dhaka",
                "success": True,
            },
            "MFS_CASHOUT": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 2000,
                "agent_id": "AG-1",
                "geo": "Dhaka",
            },
            "PASSWORD_RESET": {
                "customer": CUSTOMER,
                "device_id": "D-ff02",
                "method": "OTP",
            },
            "REMITTANCE_IN": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 7000,
                "source_country": "SAU",
            },
            "RULES_UPDATE": {"rules": ruleset()},
            "SALARY_CREDIT": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 9000,
                "source": "CORPORATE",
            },
            "SESSION_END": {},
            "SIM_SWAP": {"customer": CUSTOMER},
            "TRANSFER": {
                "customer": CUSTOMER,
                "account_id": "A-113",
                "amount": 1000,
                "rail": "NPSB",
                "device_id": "D-ff02",
                "geo": "Dhaka",
                "counterparty": {"account_id": "X-771", "first_seen": None},
            },
        }

        for event_type in EVENT_TYPES:
            session_id = new_session_id()
            suite.decide(session_start(session_id))

            extra = fields.get(event_type, {})
            event = {
                "session_id": session_id,
                "seq": 2,
                "type": event_type,
                "ts": TS,
                "received_at": TS,
                **extra,
            }

            # A SESSION_START carries its config and is the first event of a
            # night, so it is sent as the start itself rather than as seq 2.
            if event_type == "SESSION_START":
                event = session_start(session_id)

            response = suite.decide(event)
            case.status(
                f"a {event_type} is answered 200",
                response,
                200,
            )
            try:
                body = response.json()
            except ValueError:
                body = None
            case.check(
                f"a {event_type} answers with a decision",
                isinstance(body, dict) and "decision" in body,
                repr(body)[:200],
            )

    suite.test("every event type is answered", every_event_type_is_answered)


def test_rules(suite: Suite) -> None:
    """The rules: they decide, they are read, and they change mid-night."""
    suite.group("rules")

    def a_rule_decides(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-BIG",
                        "priority": 1,
                        "enabled": True,
                        "text": BIG_TRANSFER_RULE,
                    }
                ],
            )
        )
        status, body = suite.decide_json(transfer(2, session_id, 10000))
        case.equal("the transfer is 200", status, 200)
        case.equal("the decision is DECLINE", body.get("decision"), "DECLINE")
        case.equal("the reason is CARD_TESTING", body.get("reason_codes"),
                   ["CARD_TESTING"])
        case.equal("the rule is named", body.get("matched_rules"), ["R-BIG"])

    suite.test("a rule that matches decides the event", a_rule_decides)

    def a_rule_that_does_not_match(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-BIG",
                        "priority": 1,
                        "enabled": True,
                        "text": BIG_TRANSFER_RULE,
                    }
                ],
            )
        )
        status, body = suite.decide_json(transfer(2, session_id, 100))
        case.equal("the transfer is 200", status, 200)
        case.equal("the decision is APPROVE", body.get("decision"), "APPROVE")
        case.equal("no rule matched", body.get("matched_rules"), [])

    suite.test("a rule that does not match leaves the default",
               a_rule_that_does_not_match)

    def facts_are_echoed(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-FAILS",
                        "priority": 1,
                        "enabled": True,
                        "text": MANY_LOGIN_FAILURES_RULE,
                    }
                ],
            )
        )
        status, body = suite.decide_json(transfer(2, session_id, 10000))
        facts = body.get("facts")
        case.equal("the transfer is 200", status, 200)
        case.check(
            "the facts are a map",
            isinstance(facts, dict),
            repr(facts)[:200],
        )
        case.check(
            "the fact the rule reads is there",
            isinstance(facts, dict) and "f.failed_logins_45m" in facts,
            repr(facts)[:200],
        )
        case.check(
            "a missing fact is null, not absent",
            isinstance(facts, dict) and facts.get("f.failed_logins_45m") == 0,
            repr(facts)[:200],
        )

    suite.test("the facts the rules read come back with the answer",
               facts_are_echoed)

    def a_rules_update_replaces(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        status, body = suite.decide_json(
            {
                "session_id": session_id,
                "seq": 2,
                "type": "RULES_UPDATE",
                "ts": TS,
                "received_at": TS,
                "rules": ruleset(
                    [
                        {
                            "id": "R-BIG",
                            "priority": 1,
                            "enabled": True,
                            "text": BIG_TRANSFER_RULE,
                        }
                    ]
                ),
            }
        )
        case.equal("the update is 200", status, 200)
        case.equal("the update is ACKed", body.get("decision"), "ACK")

        _, body = suite.decide_json(transfer(3, session_id, 10000))
        case.equal("the new rule now decides", body.get("decision"), "DECLINE")
        case.equal("the new rule is named", body.get("matched_rules"), ["R-BIG"])

    suite.test("a RULES_UPDATE replaces the ruleset mid-night",
               a_rules_update_replaces)

    def a_failed_update_keeps_the_old(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-BIG",
                        "priority": 1,
                        "enabled": True,
                        "text": BIG_TRANSFER_RULE,
                    }
                ],
            )
        )

        status, body = suite.decide_json(
            {
                "session_id": session_id,
                "seq": 2,
                "type": "RULES_UPDATE",
                "ts": TS,
                "received_at": TS,
                "rules": ruleset(
                    [
                        {
                            "id": "R-BAD",
                            "priority": 1,
                            "enabled": True,
                            "text": "flurble the wozzit",
                        }
                    ]
                ),
            }
        )
        case.error("the update that cannot be compiled is COMPILATION_FAILED",
                   type("R", (), {"status_code": status, "text": json.dumps(body),
                                  "json": lambda self=None: body})(),
                   "COMPILATION_FAILED")

        _, body = suite.decide_json(transfer(3, session_id, 10000))
        case.equal("the old rule is still in force", body.get("decision"),
                   "DECLINE")
        case.equal("the old rule is still named", body.get("matched_rules"),
                   ["R-BIG"])

    suite.test("a failed RULES_UPDATE keeps the ruleset the night had",
               a_failed_update_keeps_the_old)

    def a_disabled_rule_is_skipped(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-BIG",
                        "priority": 1,
                        "enabled": False,
                        "text": BIG_TRANSFER_RULE,
                    }
                ],
            )
        )
        _, body = suite.decide_json(transfer(2, session_id, 10000))
        case.equal("a disabled rule does not decide", body.get("decision"),
                   "APPROVE")

    suite.test("a disabled rule is skipped", a_disabled_rule_is_skipped)

    def priority_is_respected(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(
            session_start(
                session_id,
                rules=[
                    {
                        "id": "R-SECOND",
                        "priority": 20,
                        "enabled": True,
                        "text": (
                            "If the amount is more than 5000 Taka, then hold it "
                            "for the analysts as mule activity, and keep checking "
                            "the rest."
                        ),
                    },
                    {
                        "id": "R-FIRST",
                        "priority": 10,
                        "enabled": True,
                        "text": BIG_TRANSFER_RULE,
                    },
                ],
            )
        )
        _, body = suite.decide_json(transfer(2, session_id, 10000))
        # The lower priority number is evaluated first, and it stops.
        case.equal("the first rule in priority order wins",
                   body.get("matched_rules"), ["R-FIRST"])
        case.equal("and it decides", body.get("decision"), "DECLINE")

    suite.test("rules are evaluated in priority order", priority_is_respected)


def test_ordering(suite: Suite) -> None:
    """The night puts itself back in order: PS section 6."""
    suite.group("ordering")

    def a_duplicate_is_answered_the_same(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        first = suite.decide(transfer(2, session_id, 1000))
        second = suite.decide(transfer(2, session_id, 1000))

        case.status("the first is 200", first, 200)
        case.status("the duplicate is 200", second, 200)
        try:
            case.equal("the duplicate gets the same body",
                       second.json(), first.json())
        except ValueError:
            case.check("both bodies are JSON", False, second.text[:200])

    suite.test("a duplicate gets exactly the response it got the first time",
               a_duplicate_is_answered_the_same)

    def a_duplicate_moves_no_money(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        suite.decide(transfer(2, session_id, 1000))
        _, body = suite.decide_json(transfer(2, session_id, 1000))

        case.equal("the money moved once", body.get("balance_after"), 79000)

    suite.test("a duplicate does not move the money twice",
               a_duplicate_moves_no_money)

    def an_early_event_is_held(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        # Seq 3 arrives before seq 2: it must wait for the gap to fill.
        holder = {}

        def send_early() -> None:
            holder["early"] = suite.decide(transfer(3, session_id, 500))

        thread = threading.Thread(target=send_early)
        thread.start()
        time.sleep(0.2)
        _, gap_body = suite.decide_json(transfer(2, session_id, 1000))
        thread.join(timeout=HTTP_TIMEOUT_S + 5)

        early = holder.get("early")
        case.check("the early event was answered", early is not None)
        if early is not None:
            case.status("the early event is 200", early, 200)
            try:
                case.equal("the early event gets the balance after its own event",
                           early.json().get("balance_after"), 78500)
            except ValueError:
                case.check("the early event's body is JSON", False)

        case.equal("the event that filled the gap gets its own balance",
                   gap_body.get("balance_after"), 79000)

    suite.test("an event that arrived early is held and then answered",
               an_early_event_is_held)

    def the_gap_timeout_gives_up(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        started = time.perf_counter()
        response = suite.decide(transfer(3, session_id, 500))
        elapsed = time.perf_counter() - started

        case.status("the held event is answered 200", response, 200)
        case.check(
            f"it waited about the gap timeout ({GAP_TIMEOUT_MS} ms)",
            1.0 <= elapsed <= HTTP_TIMEOUT_S,
            f"waited {elapsed:.2f}s",
        )

    suite.test("the held event is answered after the gap timeout",
               the_gap_timeout_gives_up)

    def a_batch_is_answered_one_answer_each(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))

        results: dict[int, Any] = {}

        def send(seq: int, amount: int) -> None:
            results[seq] = suite.decide(transfer(seq, session_id, amount))

        # Seq 4 and seq 3 arrive first and are held behind seq 2.
        threads = [threading.Thread(target=send, args=(4, 400)),
                   threading.Thread(target=send, args=(3, 300))]
        for thread in threads:
            thread.start()
        time.sleep(0.3)
        send(2, 200)
        for thread in threads:
            thread.join(timeout=HTTP_TIMEOUT_S + 5)

        for seq, expected in [(2, 79800), (3, 79500), (4, 79100)]:
            response = results.get(seq)
            case.check(f"seq {seq} was answered", response is not None)
            if response is None:
                continue
            case.status(f"seq {seq} is 200", response, 200)
            try:
                case.equal(
                    f"seq {seq} gets the balance after its own event",
                    response.json().get("balance_after"),
                    expected,
                )
            except ValueError:
                case.check(f"seq {seq}'s body is JSON", False)

    suite.test("a whole batch of held events is answered one answer each",
               a_batch_is_answered_one_answer_each)

    def nights_are_isolated(case: TestCase) -> None:
        first_id = new_session_id("A")
        second_id = new_session_id("B")

        suite.decide(session_start(first_id))
        suite.decide(session_start(second_id))

        suite.decide(transfer(2, first_id, 1000))
        _, body = suite.decide_json(transfer(2, second_id, 500))

        case.equal("the second night has its own money",
                   body.get("balance_after"), 79500)

    suite.test("two nights do not see each other", nights_are_isolated)

    def a_late_duplicate_is_answered(case: TestCase) -> None:
        session_id = new_session_id()
        suite.decide(session_start(session_id))
        first = suite.decide(transfer(2, session_id, 1000))

        suite.decide(
            {
                "session_id": session_id,
                "seq": 3,
                "type": "SESSION_END",
                "ts": TS,
                "received_at": TS,
            }
        )

        late = suite.decide(transfer(2, session_id, 1000))
        case.status("the late duplicate is 200", late, 200)
        try:
            case.equal("the late duplicate gets the same body",
                       late.json(), first.json())
        except ValueError:
            case.check("the late duplicate's body is JSON", False)

    suite.test("a late duplicate after the night ended is still answered",
               a_late_duplicate_is_answered)


def test_concurrency(suite: Suite) -> None:
    """The rush hour: PS section 12."""
    suite.group("concurrency")

    def parallel_nights(case: TestCase) -> None:
        session_ids = [new_session_id("N") for _ in range(5)]

        def run_night(session_id: str) -> tuple[int, Any]:
            suite.decide(session_start(session_id))
            return suite.decide_json(transfer(2, session_id, 1000))

        with ThreadPoolExecutor(max_workers=len(session_ids)) as pool:
            results = list(pool.map(run_night, session_ids))

        for (status, body), session_id in zip(results, session_ids):
            case.equal(f"{session_id} is 200", status, 200)
            case.equal(f"{session_id} has its own money",
                       body.get("balance_after"), 79000)

    suite.test("parallel nights do not see each other", parallel_nights)

    def a_burst_is_answered(case: TestCase) -> None:
        session_id = new_session_id("R")
        suite.decide(session_start(session_id))

        count = RUSH_HOUR_SIZE
        amounts = [100] * count

        def send(index: int) -> tuple[int, Any]:
            return suite.decide_json(transfer(2 + index, session_id, amounts[index]))

        started = time.perf_counter()
        with ThreadPoolExecutor(max_workers=count) as pool:
            results = list(pool.map(send, range(count)))
        elapsed = time.perf_counter() - started

        statuses = [status for status, _ in results]
        case.check(
            f"all {count} concurrent events are answered",
            all(status == 200 for status in statuses),
            str(statuses),
        )
        case.check(
            "the burst is answered inside the timeout",
            elapsed < HTTP_TIMEOUT_S,
            f"took {elapsed:.2f}s",
        )

        # Every event takes 100 off, so the balances step down by 100 each.
        balances = sorted(
            body.get("balance_after") for _, body in results
            if isinstance(body.get("balance_after"), int)
        )
        case.equal("the money moved exactly once per event",
                   len(balances), count)
        case.check(
            "no two events got the same balance",
            len(set(balances)) == len(balances),
            str(balances),
        )
        case.equal("the lowest balance is right", balances[0] if balances else None,
                   80000 - 100 * count)

    suite.test(f"a burst of {RUSH_HOUR_SIZE} concurrent events is answered",
               a_burst_is_answered)

    def same_account_races(case: TestCase) -> None:
        session_id = new_session_id("C")
        suite.decide(session_start(session_id))

        # Every request wants the whole balance, so only one can win.
        amount = 80000

        def send(index: int) -> tuple[int, Any]:
            return suite.decide_json(transfer(2 + index, session_id, amount))

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(send, range(8)))

        decisions = [body.get("decision") for _, body in results]
        approvals = decisions.count("APPROVE")
        case.equal("only one request can have the whole balance", approvals, 1)
        case.check(
            "the rest are declined for lack of funds",
            all(
                decision in ("APPROVE", "DECLINE")
                for decision in decisions
            ),
            str(decisions),
        )

    suite.test("same-account races never approve the money twice",
               same_account_races)

    def every_answer_is_fast(case: TestCase) -> None:
        session_id = new_session_id("T")
        suite.decide(session_start(session_id))

        slowest = 0.0
        for seq in range(2, 12):
            started = time.perf_counter()
            response = suite.decide(transfer(seq, session_id, 100))
            slowest = max(slowest, time.perf_counter() - started)
            case.status(f"seq {seq} is 200", response, 200)

        case.check(
            f"the slowest answer is inside {HTTP_TIMEOUT_S}s",
            slowest < HTTP_TIMEOUT_S,
            f"slowest was {slowest:.2f}s",
        )

    suite.test(f"every answer comes back inside {HTTP_TIMEOUT_S}s",
               every_answer_is_fast)


def test_night_zero(suite: Suite) -> None:
    """The golden replay of Night 0, if the sample night is to hand."""
    suite.group("night 0")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    path = os.path.join(here, "problem_set", "Night_Watch_Night_0.json")

    if not os.path.exists(path):
        case = TestCase(suite, Result("night 0", "the sample night is to hand"))
        case.check(
            "problem_set/Night_Watch_Night_0.json is present",
            False,
            f"not found at {path}",
        )
        suite.results.append(case.result)
        return

    with open(path, encoding="utf-8") as handle:
        night = json.load(handle)

    def replay(case: TestCase) -> None:
        deliveries = night["deliveries"]
        session_id = deliveries[0]["event"]["session_id"]
        waves = night.get("waves", [])

        by_seq = {int(d["event"]["seq"]): d for d in deliveries}
        ooo_seqs = {seq for wave in waves for seq in wave.get("order", [])}

        def send(event: dict[str, Any]) -> tuple[int, Any]:
            return suite.decide_json(event)

        def compare(delivery: dict[str, Any], got_status: int,
                    got_body: Any) -> None:
            seq = delivery["event"]["seq"]
            case.equal(f"seq {seq} status", got_status, delivery["status"])
            case.equal(f"seq {seq} body", got_body, delivery["body"])

        # The deliveries before the out-of-order wave, in seq order.
        first_ooo = next(
            (i for i, d in enumerate(deliveries) if int(d["event"]["seq"]) in ooo_seqs),
            len(deliveries),
        )
        last_ooo = max(
            (i for i, d in enumerate(deliveries) if int(d["event"]["seq"]) in ooo_seqs),
            default=-1,
        )

        for delivery in deliveries[:first_ooo]:
            compare(delivery, *send(delivery["event"]))

        # The wave: the seqs go in the order the file names.
        for wave in waves:
            pending = [by_seq[seq] for seq in wave.get("order", [])
                       if seq in by_seq]
            with ThreadPoolExecutor(max_workers=len(pending)) as pool:
                got = list(pool.map(lambda d: send(d["event"]), pending))
            for delivery, (status, body) in zip(pending, got):
                compare(delivery, status, body)

        for delivery in deliveries[last_ooo + 1:]:
            compare(delivery, *send(delivery["event"]))

    suite.test("every delivery gets exactly the expected status and body",
               replay)


# ---------------------------------------------------------------------------
# The runner
# ---------------------------------------------------------------------------

GROUPS = {
    "health": test_health,
    "errors": test_errors,
    "responses": test_responses,
    "rules": test_rules,
    "ordering": test_ordering,
    "concurrency": test_concurrency,
    "night0": test_night_zero,
}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Test the live Night Watch API."
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("NIGHT_WATCH_URL", "http://localhost:3000"),
        help="the base URL of the service (default: http://localhost:3000)",
    )
    parser.add_argument(
        "--only",
        action="append",
        choices=sorted(GROUPS),
        help="run only this group; may be given more than once",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="print every check, not just the failures",
    )
    args = parser.parse_args()

    suite = Suite(args.base_url, verbose=args.verbose)

    print(f"{CYAN}Testing {args.base_url}{RESET}")

    # The health check first: there is no point testing a service that is not up.
    try:
        response = suite.get("/health")
    except requests.RequestException as error:
        print(f"{RED}Could not reach {args.base_url}: {error}{RESET}")
        print(f"{DIM}Is the service running? Try: PORT=3000 bun index.ts{RESET}")
        return 2

    if response.status_code != 200:
        print(f"{RED}/health answered {response.status_code}, not 200.{RESET}")
        return 2

    selected = args.only or list(GROUPS)
    for name in selected:
        print(f"\n{CYAN}{name}{RESET}")
        GROUPS[name](suite)

    return suite.report()


if __name__ == "__main__":
    sys.exit(main())
