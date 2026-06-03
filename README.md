# Allo — Inventory & Reservation System

A multi-warehouse inventory and order-fulfilment slice that solves the **checkout
race condition**: payment can take minutes, but thousands of shoppers may be
eyeing the same SKU. Decrement at payment time → oversell; decrement at
add-to-cart → phantom stock-outs. The answer is a **reservation**: a short,
time-boxed hold that is either *confirmed* (sold) or *released* (back to the pool).

- **Live demo:** https://allo-5ql881ei6-ramj-s-projects.vercel.app
- **Stack:** Next.js (App Router) · TypeScript · Prisma 7 · Neon (Postgres) · Zod · Tailwind

---

## How it works

A `Stock` row holds two denormalised counters per `(product, warehouse)`:

| field | meaning |
| --- | --- |
| `total` | physical units that exist |
| `reserved` | units currently held by `PENDING` reservations |
| `available` (derived) | `total - reserved` |

The lifecycle of a hold:

| action | effect on counters | reservation status |
| --- | --- | --- |
| **reserve** | `reserved += qty` | `PENDING` (with `expiresAt`) |
| **confirm** (paid) | `total -= qty; reserved -= qty` | `CONFIRMED` |
| **release** (cancel/fail) | `reserved -= qty` | `RELEASED` |
| **expire** (TTL elapsed) | `reserved -= qty` | `RELEASED` |

`available` is unchanged on confirm (those units were never available) and grows
again on release/expire.

---

## Correctness under concurrency — the core

> If two requests arrive simultaneously for the last unit of a SKU, **exactly one
> succeeds and the other gets a 409.**

This is guaranteed with a **single atomic SQL statement**, not application-level
locking. Reserving is one data-modifying CTE:

```sql
WITH upd AS (
  UPDATE "Stock"
  SET reserved = reserved + $qty
  WHERE id = $stockId AND total - reserved >= $qty   -- predicate prevents oversell
  RETURNING id
)
INSERT INTO "Reservation" (...)
SELECT ... FROM upd          -- only inserts if the UPDATE matched a row
RETURNING id
```

Postgres takes a row lock for the `UPDATE`, so concurrent requests for the last
unit **serialize** on that row. The loser re-evaluates the `WHERE` predicate
against the just-committed row, matches **0 rows**, the `INSERT` inserts nothing,
and the API returns **409**. `confirm` and `release` use the same pattern — a
conditional `UPDATE` on the reservation's *status* claims it atomically, so two
concurrent confirms can never both decrement stock.

**Why atomic SQL and not a Redis lock?** The brief suggests Redis for distributed
locking, but when the contended resource *is* a transactional database row, a
conditional `UPDATE` is simpler and strictly stronger: it's race-free by
construction, transactional, and survives process crashes — with zero extra
infrastructure. A Redis lock would add failure modes (lock expiry vs. operation
duration, holder crashes, clock skew) to solve a problem Postgres already solves.
Redis would be the right tool if the resource weren't a DB row.

**A real bug we found and fixed.** The first implementation wrapped each operation
in a Prisma *interactive transaction* (`$transaction(async tx => …)`). Against
real Neon Postgres under a 5-way race, some requests failed with **`P2028: unable
to start a transaction in the given time`** — the interactive transaction held a
pooled connection across multiple network round-trips while contending on the row
lock, exhausting the `maxWait` budget. Correctness was never violated (no
oversell), but returning **500 instead of 409** is wrong. Collapsing each
operation into a single statement removed interactive transactions entirely: the
row lock is held for one round-trip, no connection is pinned across `await`s. See
the commit `fix(reservations): single-statement atomic ops`.

**Verify it yourself:**

```bash
npm run db:seed                       # resets to 1 unit of "Wireless Headphones X" in MUM
node scripts/concurrency-check.mjs    # fires 10 concurrent requests at the last unit
# → 1 × 201, 9 × 409, exits ✅ "No oversell"
```

(The script accepts `[baseUrl] [concurrency]`, so it can be pointed at the
deployed URL too.)

---

## API

| Method | Path | Behaviour |
| --- | --- | --- |
| `GET` | `/api/products` | Products with available stock per warehouse (sweeps expired holds first). |
| `GET` | `/api/warehouses` | List warehouses. |
| `POST` | `/api/reservations` | Reserve units. **201** on success, **409** if not enough available, **400** invalid body. |
| `GET` | `/api/reservations/:id` | Fetch one reservation (used by the checkout page). |
| `POST` | `/api/reservations/:id/confirm` | Confirm (payment ok). **410** if expired/released, **404** unknown. |
| `POST` | `/api/reservations/:id/release` | Release early. **409** if already confirmed. |
| `GET` | `/api/cron/release-expired` | Expiry sweep (Bearer `CRON_SECRET`); invoked by Vercel Cron. |

Errors use a consistent envelope: `{ "error": { "code": "INSUFFICIENT_STOCK", "message": "…" } }`.

`POST /api/reservations` and `…/confirm` accept an optional **`Idempotency-Key`**
header (see below).

---

## Expiry mechanism

Holds expire after `RESERVATION_TTL_MINUTES` (default 10). Two layers:

1. **Lazy cleanup on read (the correctness guarantee).** `GET /api/products` and
   the reserve path both run a set-based "release expired holds" statement before
   they read/contend. So `available` is **always** accurate the moment anyone
   looks — regardless of whether any background job has run. This is the layer
   the system actually relies on.
2. **Scheduled sweep (housekeeping).** [`vercel.json`](vercel.json) registers a
   cron hitting `/api/cron/release-expired` so stale rows don't accumulate for
   products nobody is viewing.

> **Note on the cron cadence:** Vercel's Hobby (free) tier caps cron at **once per
> day**, so the schedule is daily. That's fine *because correctness comes from the
> lazy layer, not the cron* — on a paid plan you'd simply change the schedule to
> e.g. every minute. The cron is protected by `CRON_SECRET` (Vercel sends it as
> `Authorization: Bearer …`).

The expiry sweep is itself a single atomic statement (data-modifying CTEs claim
the expired reservations and decrement counters from exactly those rows), so it
can't race a concurrent confirm/release.

---

## Idempotency (bonus)

If a client sends an `Idempotency-Key` header on reserve/confirm, a retry replays
the original response instead of repeating the side effect.

- An `IdempotencyKey` row is **claimed before** the work runs. The primary-key
  insert is the concurrency guard: of N simultaneous requests with the same key,
  exactly one inserts the row; the rest hit a unique violation.
- On a retry: if the original **completed**, its stored `{status, body}` is
  replayed verbatim; if it's still **in-flight**, the retry gets `409
  REQUEST_IN_PROGRESS`; if the same key is reused with a **different body**, it
  gets `422 IDEMPOTENCY_KEY_REUSE` (the request fingerprint, scope + body, is
  hashed and compared).
- Only **successful** results are memoised — if the handler throws, the claim is
  released so a genuine retry can re-run. (A failed reserve has no side effect to
  dedupe; the property we protect is "don't apply a success twice.")

Verified: two identical reserve requests with the same key return the same
reservation id and decrement stock **once**.

---

## Running locally

**Prerequisites:** Node 20.6+ (uses `process.loadEnvFile`) and a hosted Postgres
(Neon recommended — the brief requires hosted, not local/SQLite).

```bash
# 1. Install
npm install

# 2. Configure env
cp .env.example .env
#    then fill in DATABASE_URL and DIRECT_URL from your Neon dashboard
#    (pooled string → DATABASE_URL, direct string → DIRECT_URL; they may be the
#     same to start). Set CRON_SECRET to any long random string.

# 3. Create tables + seed sample data (migrate auto-runs the seed)
npx prisma migrate dev --name init
#    or, to (re)seed an existing DB to a clean demo state:
npm run db:seed

# 4. Run
npm run dev          # http://localhost:3000
```

### Environment variables

| var | purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection used by the app at runtime (Neon **pooled** in prod). |
| `DIRECT_URL` | Direct (non-pooled) connection used by `prisma migrate`. |
| `RESERVATION_TTL_MINUTES` | Hold duration; defaults to `10`. |
| `CRON_SECRET` | Bearer secret protecting the expiry-sweep endpoint. |

### Scripts

| script | does |
| --- | --- |
| `npm run dev` | Start the dev server. |
| `npm run build` | `prisma generate` + `next build`. |
| `npm run db:migrate` | `prisma migrate dev`. |
| `npm run db:seed` | Seed/reset sample data. |
| `npm run db:studio` | Prisma Studio. |
| `node scripts/concurrency-check.mjs` | Prove the reservation race is correct. |

---

## Deployment (Vercel + Neon)

1. Push to GitHub and import the repo in Vercel.
2. Set env vars in Vercel: `DATABASE_URL` (Neon **pooled**), `DIRECT_URL` (Neon
   direct), `RESERVATION_TTL_MINUTES`, `CRON_SECRET`.
3. The `build` script runs `prisma generate`. Apply migrations to the prod DB with
   `npx prisma migrate deploy` (locally against the prod `DIRECT_URL`, or as a
   build/deploy step), then `npm run db:seed` once for demo data.
4. The cron in `vercel.json` is picked up automatically.

---

## Project structure

```
prisma/
  schema.prisma          # models: Product, Warehouse, Stock, Reservation, IdempotencyKey
  migrations/            # SQL migration history
  seed.ts                # sample warehouses/products/stock (idempotent)
prisma.config.ts         # Prisma 7 config (datasource URL for migrate, seed hook)
src/
  lib/
    db.ts                # PrismaClient singleton (pg driver adapter)
    reservations.ts      # the atomic domain logic (reserve/confirm/release/expire)
    inventory.ts         # read queries for the listing page
    idempotency.ts       # Idempotency-Key claim/replay
    validation.ts        # shared Zod schemas
    errors.ts            # typed domain errors → HTTP status
    http.ts              # uniform error envelope
    api-client.ts        # typed fetch helpers for the frontend
  app/
    page.tsx                       # product listing (Server Component)
    reservations/[id]/page.tsx     # checkout (Server Component)
    api/.../route.ts               # the API
  components/
    product-list.tsx     # listing interactivity (Client)
    checkout-client.tsx  # countdown + confirm/cancel (Client)
scripts/concurrency-check.mjs      # race-condition proof
```

The frontend fetches initial data in **Server Components** and keeps Client
Components for interactivity only (which is also why the production lint passes
without on-mount `useEffect` fetching).

---

## Trade-offs & what I'd do with more time

- **One Neon string for both URLs in dev.** For simplicity `DATABASE_URL` and
  `DIRECT_URL` can be the same (direct) string locally. In production
  `DATABASE_URL` should be the **pooled** endpoint to avoid exhausting connections
  on serverless; `DIRECT_URL` stays direct for migrations.
- **Reservation ids are UUIDs.** They're generated in app code so the reserve can
  be a single `INSERT … RETURNING` (cuid would need a round-trip or a DB
  extension). Other models keep cuid. Cosmetic inconsistency, not functional.
- **Lazy sweep on every product read.** Cheap at this scale, but on a busy catalog
  I'd add a partial index on `(status, expiresAt)` (already present) and consider
  moving the sweep entirely to the scheduled job on a paid plan, or computing
  availability with a join that excludes expired holds.
- **No DB check constraint** like `CHECK (reserved >= 0 AND reserved <= total)`.
  The atomic predicate already prevents oversell; I'd add the constraint as
  defence-in-depth in a follow-up migration.
- **Testing.** The committed `concurrency-check.mjs` proves the core guarantee,
  but I'd add a real suite (Vitest + a throwaway Postgres) covering confirm/expire
  edge cases and idempotency in CI.
- **No auth / no real payment.** Confirm/release stand in for a payment webhook.
- **Git history is the spec.** Each feature is its own branch merged with
  `--no-ff`, Conventional Commits throughout — the history shows the order the
  problem was reasoned through, including the concurrency bug found against real
  Postgres and its fix.
