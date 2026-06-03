# Allo — Inventory & Reservation System

When a shopper checks out, stock is held for a short window (10 min) instead of
decremented immediately. If payment succeeds the hold is **confirmed** (stock
permanently decremented); if it fails, is cancelled, or the timer runs out, the
hold is **released** back to the pool. This avoids both overselling (decrement at
payment) and phantom stock-outs (decrement at add-to-cart).

- **Live demo:** https://allo-5ql881ei6-ramj-s-projects.vercel.app
- **Repo:** https://github.com/j-ram1/Allo-
- **Stack:** Next.js (App Router) · TypeScript · Prisma · Neon (Postgres) · Zod · Tailwind

The frontend has a product listing (available stock per warehouse + Reserve) and a
checkout page (reservation details, live countdown, Confirm, Cancel) that updates
without a manual refresh and surfaces 409/410 errors to the user.

## Data model

- **Product**, **Warehouse**.
- **Stock** — one row per `(product, warehouse)` with `total` and `reserved`;
  `available = total − reserved`.
- **Reservation** — `status` (`PENDING` / `CONFIRMED` / `RELEASED`) and `expiresAt`.

Reserve: `reserved += qty`. Confirm: `total -= qty; reserved -= qty`. Release /
expire: `reserved -= qty`.

## API

| Method | Path | Behaviour |
| --- | --- | --- |
| `GET` | `/api/products` | Products with available stock per warehouse. |
| `GET` | `/api/warehouses` | List warehouses. |
| `POST` | `/api/reservations` | Reserve units. **409** if not enough available. |
| `POST` | `/api/reservations/:id/confirm` | Confirm. **410** if expired. |
| `POST` | `/api/reservations/:id/release` | Release early. |

## Correctness under concurrency

The hold is taken in a **single atomic SQL statement** — a conditional `UPDATE`
that only succeeds if there's enough stock, with the reservation inserted in the
same statement:

```sql
WITH upd AS (
  UPDATE "Stock" SET reserved = reserved + $qty
  WHERE id = $stockId AND total - reserved >= $qty   -- prevents oversell
  RETURNING id
)
INSERT INTO "Reservation" (...) SELECT ... FROM upd RETURNING id
```

Postgres row-locks the `UPDATE`, so two simultaneous requests for the last unit
serialize: the loser's predicate fails, nothing is inserted, and the API returns
**409**. Exactly one request wins. `confirm` and `release` use the same pattern on
the reservation's status, so concurrent calls can't double-apply.

I chose an atomic SQL `UPDATE` over a Redis lock because the contended resource
*is* a transactional database row — the predicate makes it race-free by
construction, with no extra infrastructure or lock-expiry edge cases.

Verify it:

```bash
npm run db:seed                     # seeds 1 unit of one SKU
node scripts/concurrency-check.mjs  # 10 concurrent requests → 1×201, 9×409, no oversell
```

## Reservation expiry (production)

Two layers:

1. **Lazy cleanup on read** — `GET /api/products` and the reserve path release
   expired holds before they read/contend, so `available` is always accurate
   regardless of any background job. This is what guarantees correctness.
2. **Scheduled sweep** — `vercel.json` runs a cron (`/api/cron/release-expired`,
   protected by `CRON_SECRET`) to tidy stale rows. It's set **daily** because
   Vercel's Hobby tier caps cron at once/day; correctness doesn't depend on it
   (the lazy layer does), so on a paid plan you'd just run it more often.

## Idempotency (bonus)

`POST /api/reservations` and `…/confirm` accept an optional `Idempotency-Key`
header. The key is claimed in an `IdempotencyKey` row **before** the work runs;
the primary-key insert is the race guard (one of N concurrent requests wins, the
rest hit a unique violation). A retry replays the stored response instead of
repeating the side effect; a still-running request gets `409`, and the same key
reused with a different body gets `422`. Only successful results are stored — if
the handler throws, the claim is released so a real retry can re-run.

## Running locally

Requires Node 20.6+ and a hosted Postgres (Neon).

```bash
npm install

cp .env.example .env
# Fill DATABASE_URL and DIRECT_URL from Neon; set CRON_SECRET to any random string.

npx prisma migrate dev --name init   # creates tables (auto-runs the seed)
npm run db:seed                      # or reseed an existing DB to a clean state

npm run dev                          # http://localhost:3000
```

| Env var | Purpose |
| --- | --- |
| `DATABASE_URL` | App connection (Neon **pooled** in production). |
| `DIRECT_URL` | Direct connection used by `prisma migrate`. |
| `RESERVATION_TTL_MINUTES` | Hold duration; default `10`. |
| `CRON_SECRET` | Bearer secret for the expiry-sweep endpoint. |

## Trade-offs / with more time

- Reservation ids are UUIDs (generated in app code) so the reserve can be a single
  `INSERT … RETURNING`; other models use cuid.
- The first version used Prisma interactive transactions, which timed out (`P2028`)
  under concurrent load on Neon; collapsing each op into one statement fixed it.
- No automated test suite beyond `concurrency-check.mjs` — I'd add Vitest + a
  throwaway Postgres in CI.
- No auth or real payment gateway — confirm/release stand in for a payment webhook.
- Would add a DB `CHECK (reserved >= 0 AND reserved <= total)` as defence-in-depth.
