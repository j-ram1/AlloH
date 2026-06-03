import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import {
  ConflictError,
  InsufficientStockError,
  NotFoundError,
  ReservationExpiredError,
} from "./errors";

const DEFAULT_TTL_MINUTES = 10;

function ttlMinutes(): number {
  const raw = Number(process.env.RESERVATION_TTL_MINUTES);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TTL_MINUTES;
}

// What the API returns for a reservation: flattened, with the human-readable
// product/warehouse attached and dates as ISO strings.
export type ReservationDTO = {
  id: string;
  status: "PENDING" | "CONFIRMED" | "RELEASED";
  quantity: number;
  expiresAt: string;
  confirmedAt: string | null;
  releasedAt: string | null;
  createdAt: string;
  product: { id: string; sku: string; name: string };
  warehouse: { id: string; code: string; name: string };
};

const reservationInclude = {
  stock: { include: { product: true, warehouse: true } },
} satisfies Prisma.ReservationInclude;

type ReservationWithRelations = Prisma.ReservationGetPayload<{
  include: typeof reservationInclude;
}>;

function toDTO(r: ReservationWithRelations): ReservationDTO {
  return {
    id: r.id,
    status: r.status,
    quantity: r.quantity,
    expiresAt: r.expiresAt.toISOString(),
    confirmedAt: r.confirmedAt?.toISOString() ?? null,
    releasedAt: r.releasedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    product: {
      id: r.stock.product.id,
      sku: r.stock.product.sku,
      name: r.stock.product.name,
    },
    warehouse: {
      id: r.stock.warehouse.id,
      code: r.stock.warehouse.code,
      name: r.stock.warehouse.name,
    },
  };
}

async function loadReservation(
  id: string,
): Promise<ReservationWithRelations | null> {
  return prisma.reservation.findUnique({
    where: { id },
    include: reservationInclude,
  });
}

async function loadReservationDTO(id: string): Promise<ReservationDTO> {
  const reservation = await prisma.reservation.findUniqueOrThrow({
    where: { id },
    include: reservationInclude,
  });
  return toDTO(reservation);
}

/**
 * Release every PENDING reservation whose hold has expired, returning the units
 * to available stock. Optionally scoped to a single stock row.
 *
 * One atomic statement: data-modifying CTEs claim the expired reservations
 * (status -> RELEASED) and decrement the stock counters from *exactly* the rows
 * claimed, so a concurrent confirm/release can never double-count a unit.
 * Returns the number of reservations released.
 */
export async function releaseExpiredReservations(
  stockId?: string,
): Promise<number> {
  const scope = stockId ? Prisma.sql`AND "stockId" = ${stockId}` : Prisma.empty;

  const rows = await prisma.$queryRaw<{ released: number }[]>`
    WITH released AS (
      UPDATE "Reservation"
      SET status = 'RELEASED', "releasedAt" = now(), "updatedAt" = now()
      WHERE status = 'PENDING' AND "expiresAt" <= now() ${scope}
      RETURNING "stockId", quantity
    ),
    agg AS (
      SELECT "stockId", SUM(quantity)::int AS qty
      FROM released
      GROUP BY "stockId"
    ),
    bumped AS (
      UPDATE "Stock" s
      SET reserved = s.reserved - agg.qty, "updatedAt" = now()
      FROM agg
      WHERE s.id = agg."stockId"
      RETURNING s.id
    )
    SELECT COUNT(*)::int AS released FROM released
  `;

  return rows[0]?.released ?? 0;
}

/**
 * Reserve `quantity` units of a product in a warehouse for the configured TTL.
 *
 * Concurrency guarantee — the hold is taken and the reservation row created in a
 * SINGLE statement:
 *
 *   WITH upd AS (
 *     UPDATE "Stock" SET reserved = reserved + qty
 *     WHERE id = ? AND total - reserved >= qty      -- the predicate prevents oversell
 *     RETURNING id
 *   )
 *   INSERT INTO "Reservation" (...) SELECT ... FROM upd RETURNING id
 *
 * Postgres row-locks the UPDATE, so two simultaneous requests for the last unit
 * serialize; the loser's predicate fails, `upd` is empty, the INSERT inserts
 * nothing, and we return a 409. Because it's one statement the lock is held for
 * a single round-trip — no interactive transaction, no connection held across
 * awaits (which is what caused P2028 timeouts under load).
 *
 * Throws NotFoundError (404) if there's no stock row, InsufficientStockError
 * (409) if there isn't enough available.
 */
export async function createReservation(input: {
  productId: string;
  warehouseId: string;
  quantity: number;
}): Promise<ReservationDTO> {
  const { productId, warehouseId, quantity } = input;

  const stock = await prisma.stock.findUnique({
    where: { productId_warehouseId: { productId, warehouseId } },
    select: { id: true },
  });
  if (!stock) {
    throw new NotFoundError("No stock for this product in this warehouse");
  }

  // Free any expired holds on this stock first, so an expired reservation never
  // blocks a fresh one (lazy cleanup at the point of contention).
  await releaseExpiredReservations(stock.id);

  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ttlMinutes() * 60_000);

  const inserted = await prisma.$queryRaw<{ id: string }[]>`
    WITH upd AS (
      UPDATE "Stock"
      SET reserved = reserved + ${quantity}, "updatedAt" = now()
      WHERE id = ${stock.id} AND total - reserved >= ${quantity}
      RETURNING id
    )
    INSERT INTO "Reservation" (
      id, "stockId", quantity, status, "expiresAt", "createdAt", "updatedAt"
    )
    SELECT ${id}, id, ${quantity}, 'PENDING'::"ReservationStatus", ${expiresAt}, now(), now()
    FROM upd
    RETURNING id
  `;

  if (inserted.length === 0) {
    throw new InsufficientStockError();
  }

  return loadReservationDTO(id);
}

/**
 * Confirm a reservation (payment succeeded): the held units are permanently
 * sold, so both `total` and `reserved` are decremented in one atomic statement
 * that also claims the reservation. Concurrent confirms can't both decrement —
 * only the one whose conditional UPDATE matches a PENDING row wins.
 *
 * - Already CONFIRMED  -> returns the reservation (idempotent success).
 * - RELEASED / expired -> ReservationExpiredError (410).
 * - Unknown id         -> NotFoundError (404).
 */
export async function confirmReservation(id: string): Promise<ReservationDTO> {
  const affected = await prisma.$executeRaw`
    WITH claimed AS (
      UPDATE "Reservation"
      SET status = 'CONFIRMED', "confirmedAt" = now(), "updatedAt" = now()
      WHERE id = ${id} AND status = 'PENDING' AND "expiresAt" > now()
      RETURNING "stockId", quantity
    )
    UPDATE "Stock" s
    SET total = total - c.quantity,
        reserved = reserved - c.quantity,
        "updatedAt" = now()
    FROM claimed c
    WHERE s.id = c."stockId"
  `;

  if (affected === 0) {
    const existing = await loadReservation(id);
    if (!existing) throw new NotFoundError("Reservation not found");
    if (existing.status === "CONFIRMED") return toDTO(existing); // idempotent
    if (existing.status === "RELEASED") {
      throw new ReservationExpiredError("Reservation is no longer active");
    }
    // Still PENDING but past expiry: release the hold now and report 410.
    await releaseExpiredReservations(existing.stockId);
    throw new ReservationExpiredError();
  }

  return loadReservationDTO(id);
}

/**
 * Release a reservation early (payment failed or user cancelled): the held units
 * return to available stock, in one atomic claim-and-decrement statement.
 *
 * - Already RELEASED  -> returns the reservation (idempotent success).
 * - Already CONFIRMED -> ConflictError (409): a completed sale can't be released.
 * - Unknown id        -> NotFoundError (404).
 */
export async function releaseReservation(id: string): Promise<ReservationDTO> {
  const affected = await prisma.$executeRaw`
    WITH claimed AS (
      UPDATE "Reservation"
      SET status = 'RELEASED', "releasedAt" = now(), "updatedAt" = now()
      WHERE id = ${id} AND status = 'PENDING'
      RETURNING "stockId", quantity
    )
    UPDATE "Stock" s
    SET reserved = s.reserved - c.quantity, "updatedAt" = now()
    FROM claimed c
    WHERE s.id = c."stockId"
  `;

  if (affected === 0) {
    const existing = await loadReservation(id);
    if (!existing) throw new NotFoundError("Reservation not found");
    if (existing.status === "RELEASED") return toDTO(existing); // idempotent
    throw new ConflictError("Reservation is already confirmed");
  }

  return loadReservationDTO(id);
}

/** Fetch a single reservation as a DTO, or null if it doesn't exist. */
export async function getReservation(
  id: string,
): Promise<ReservationDTO | null> {
  const reservation = await loadReservation(id);
  return reservation ? toDTO(reservation) : null;
}
