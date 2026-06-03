import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import {
  ConflictError,
  InsufficientStockError,
  NotFoundError,
  ReservationExpiredError,
} from "./errors";

// A client that can run raw queries — either the top-level PrismaClient or a
// transaction client. Used so the sweep can run standalone (cron) or inside the
// reserve transaction (lazy cleanup).
type RawClient = Pick<PrismaClient, "$executeRaw" | "$queryRaw">;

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

/**
 * Release every PENDING reservation whose hold has expired, returning the units
 * to available stock. Optionally scoped to a single stock row.
 *
 * This is a single atomic statement: data-modifying CTEs claim the expired
 * reservations (status -> RELEASED) and decrement the stock counters based on
 * *exactly* the rows claimed. Because the claim and the decrement happen in one
 * statement, a concurrent confirm/release can never double-count a unit.
 *
 * Returns the number of reservations released.
 */
export async function releaseExpiredReservations(
  client: RawClient = prisma,
  stockId?: string,
): Promise<number> {
  const scope = stockId
    ? Prisma.sql`AND "stockId" = ${stockId}`
    : Prisma.empty;

  const rows = await client.$queryRaw<{ released: number }[]>`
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
 * Concurrency guarantee: the hold is taken with a single conditional UPDATE
 *   UPDATE "Stock" SET reserved = reserved + qty
 *   WHERE id = ? AND total - reserved >= qty
 * Postgres takes a row lock for the UPDATE, so two simultaneous requests for the
 * last unit are serialized; the predicate is re-evaluated against the committed
 * row, so the loser updates 0 rows and gets a 409. No app-level lock needed.
 *
 * Throws NotFoundError (404) if the product/warehouse pair has no stock row, or
 * InsufficientStockError (409) if there isn't enough available.
 */
export async function createReservation(input: {
  productId: string;
  warehouseId: string;
  quantity: number;
}): Promise<ReservationDTO> {
  const { productId, warehouseId, quantity } = input;
  const expiresAt = new Date(Date.now() + ttlMinutes() * 60_000);

  const reservation = await prisma.$transaction(async (tx) => {
    const stock = await tx.stock.findUnique({
      where: { productId_warehouseId: { productId, warehouseId } },
      select: { id: true },
    });
    if (!stock) {
      throw new NotFoundError("No stock for this product in this warehouse");
    }

    // Free any expired holds on this stock first, so an expired reservation
    // never blocks a fresh one (lazy cleanup at the point of contention).
    await releaseExpiredReservations(tx, stock.id);

    // Atomic, race-free hold.
    const affected = await tx.$executeRaw`
      UPDATE "Stock"
      SET reserved = reserved + ${quantity}, "updatedAt" = now()
      WHERE id = ${stock.id} AND total - reserved >= ${quantity}
    `;
    if (affected === 0) {
      throw new InsufficientStockError();
    }

    const created = await tx.reservation.create({
      data: { stockId: stock.id, quantity, expiresAt },
      include: reservationInclude,
    });
    return created;
  });

  return toDTO(reservation);
}

/**
 * Confirm a reservation (payment succeeded): the held units are permanently
 * sold, so both `total` and `reserved` are decremented (available is unchanged
 * since those units were never available).
 *
 * The status transition is itself an atomic conditional UPDATE, so two
 * concurrent confirms can't both decrement the stock — exactly one claims it.
 *
 * - Already CONFIRMED  -> returns the reservation (idempotent success).
 * - RELEASED / expired -> ReservationExpiredError (410).
 * - Unknown id         -> NotFoundError (404).
 */
export async function confirmReservation(id: string): Promise<ReservationDTO> {
  return prisma.$transaction(async (tx) => {
    // Claim the reservation: only a PENDING, non-expired row transitions.
    const claimed = await tx.$executeRaw`
      UPDATE "Reservation"
      SET status = 'CONFIRMED', "confirmedAt" = now(), "updatedAt" = now()
      WHERE id = ${id} AND status = 'PENDING' AND "expiresAt" > now()
    `;

    if (claimed === 0) {
      // Didn't claim it — work out why for the right status code.
      const existing = await tx.reservation.findUnique({
        where: { id },
        include: reservationInclude,
      });
      if (!existing) throw new NotFoundError("Reservation not found");
      if (existing.status === "CONFIRMED") return toDTO(existing); // idempotent
      if (existing.status === "RELEASED") {
        throw new ReservationExpiredError("Reservation is no longer active");
      }
      // Still PENDING but past expiry: release the hold now and report 410.
      await releaseExpiredReservations(tx, existing.stockId);
      throw new ReservationExpiredError();
    }

    const reservation = await tx.reservation.findUniqueOrThrow({
      where: { id },
      include: reservationInclude,
    });

    // Permanently remove the sold units.
    await tx.$executeRaw`
      UPDATE "Stock"
      SET total = total - ${reservation.quantity},
          reserved = reserved - ${reservation.quantity},
          "updatedAt" = now()
      WHERE id = ${reservation.stockId}
    `;

    return toDTO(reservation);
  });
}

/**
 * Release a reservation early (payment failed or user cancelled): the held units
 * return to available stock.
 *
 * - Already RELEASED  -> returns the reservation (idempotent success).
 * - Already CONFIRMED -> ConflictError (409): a completed sale can't be released.
 * - Unknown id        -> NotFoundError (404).
 */
export async function releaseReservation(id: string): Promise<ReservationDTO> {
  return prisma.$transaction(async (tx) => {
    // Claim regardless of expiry — releasing an expired-but-unswept hold is fine.
    const claimed = await tx.$executeRaw`
      UPDATE "Reservation"
      SET status = 'RELEASED', "releasedAt" = now(), "updatedAt" = now()
      WHERE id = ${id} AND status = 'PENDING'
    `;

    if (claimed === 0) {
      const existing = await tx.reservation.findUnique({
        where: { id },
        include: reservationInclude,
      });
      if (!existing) throw new NotFoundError("Reservation not found");
      if (existing.status === "RELEASED") return toDTO(existing); // idempotent
      throw new ConflictError("Reservation is already confirmed");
    }

    const reservation = await tx.reservation.findUniqueOrThrow({
      where: { id },
      include: reservationInclude,
    });

    // Return the held units to available stock.
    await tx.$executeRaw`
      UPDATE "Stock"
      SET reserved = reserved - ${reservation.quantity}, "updatedAt" = now()
      WHERE id = ${reservation.stockId}
    `;

    return toDTO(reservation);
  });
}

/** Fetch a single reservation as a DTO, or null if it doesn't exist. */
export async function getReservation(id: string): Promise<ReservationDTO | null> {
  const reservation = await prisma.reservation.findUnique({
    where: { id },
    include: reservationInclude,
  });
  return reservation ? toDTO(reservation) : null;
}
