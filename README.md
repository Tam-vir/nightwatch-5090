# Night Watch

A Bun and Hono API for the RUET CSE Fest 2K27 Night Watch challenge.

## Setup

```bash
bun install
cp .env.example .env
```

Configure `MONGODB_URI` in `.env` before enabling database-backed processing.

## Commands

```bash
bun run dev
bun run test
bun run typecheck
bun run build
bun run start
```

## Endpoints

- `GET /health` returns service health.
- `POST /decide` accepts event JSON and currently returns a placeholder acknowledgement.

The rule engine, sequence handling, persistence, and full validation are implemented in subsequent development steps.
