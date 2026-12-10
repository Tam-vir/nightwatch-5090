# Night Watch

A Bun and Hono rule-engine service for the RUET CSE Fest 2K27 Night Watch
challenge (Mission 01).

This project uses [puku.ai](https://puku.ai) for AI-assisted development.

The grader streams simulated banking "nights" at a deployed HTTPS service.
Every event must get exactly one correct response, returned synchronously
within 8 seconds.

## What it does

- **Compiles the rules.** Rules arrive as spoken English and change mid-night.
  They are compiled into an exact rule the engine runs: condition, outcome and
  stop flag. A deterministic hand-written parser does this — no LLM, no API
  key, fast and repeatable.
- **Keeps the night's state.** Balances, holds, freezes, the history of
  everything that has happened, and the capacity buckets, per session id.
- **Puts the night back in order.** Events arrive out of order, twice, late or
  never. Each one is answered exactly once, with the response it was given the
  first time.
- **Answers in the body of the HTTP response.** No callbacks, no polling.

## Setup

```bash
bun install
cp .env.example .env
```

`MONGODB_URI` is optional. The service works with the database disabled or
unreachable: snapshots are written behind the request path, and a failed write
is dropped, never thrown.

## Commands

```bash
bun run dev        # watch mode
bun run start      # production
bun run test       # the whole suite
bun run typecheck  # tsc, strict
bun run build      # bundle to dist/
```

### Testing a live server

`scripts/test_api.py` exercises a running service over real HTTP: the health
check, every event type, every error code, the response shape, the rules, the
ordering rules, the rush-hour concurrency, and the timings. It needs only
`requests`.

```bash
PORT=3000 bun index.ts          # in one shell
python3 scripts/test_api.py      # in another

python3 scripts/test_api.py --base-url https://your.service
python3 scripts/test_api.py --only ordering --verbose
```

It exits 0 when everything passes, 1 when a test fails, and 2 when the service
cannot be reached.

## Endpoints

- `GET /health` — `{"status":"ok"}`, HTTP 200. The grader waits up to 90 s for
  this before the first night.
- `POST /decide` — one event as JSON. The response body is the answer.

## The shape of it

```
src/
  types.ts           all shared types
  time.ts            Dhaka clock helpers
  lexicon.ts         THE keyword table: features, built-in facts, event fields
  compile/
    tokenizer.ts     text -> tokens
    subjects.ts      phrases -> keywords
    compiler.ts      text -> a compiled rule
  engine/
    features.ts      the features over the night's history
    evaluate.ts      the condition language
  ledger.ts          balances, holds, freezes, capacity
  session.ts         the night, its order and its errors
  pipeline.ts        the decision pipeline
  persist.ts         the MongoDB write-behind
  app.ts             HTTP wiring
```

One shared `lexicon.ts` drives both the compiler's phrase-to-keyword mapping
and the engine's feature computation, so a keyword typo can only exist in one
place.

## The tests that matter

- `src/replay.test.ts` — the golden replay of Night 0: every delivery must get
  exactly the expected status and body. This is the acceptance gate.
- `src/api.test.ts` — the API over HTTP: every status code of PS section 8.4,
  the shape of a good answer, duplicates, and the ordering of a night.
- `src/compile/compiler.test.ts` — the gold compiled JSON from the Rule
  Language PDF.
- `src/compile/conformance.test.ts` — the desk's phrasings (RL section 1.7).
- `src/compile/coverage.test.ts` — every keyword reachable from two phrasings.
- `src/concurrency.test.ts` — parallel nights, same-account races, timing.

## Deploying

The service must be reachable at a public HTTPS base URL and stay up for the
whole 48-hour evaluation window.

```bash
bun run build
PORT=3000 bun index.ts
```

Put it behind any TLS-terminating proxy (Caddy, nginx, a tunnel). The service
listens on plain HTTP and trusts the proxy to terminate TLS.
