// Domain errors carry the HTTP status the API should return, so route handlers
// can map any thrown DomainError to a response without knowing the specifics.

export class DomainError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** 404 — referenced product/warehouse/reservation does not exist. */
export class NotFoundError extends DomainError {
  constructor(message = "Not found") {
    super(message, "NOT_FOUND", 404);
  }
}

/** 409 — not enough available stock to satisfy the reservation. */
export class InsufficientStockError extends DomainError {
  constructor(message = "Not enough stock available") {
    super(message, "INSUFFICIENT_STOCK", 409);
  }
}

/** 410 — the reservation hold has expired (or was already released). */
export class ReservationExpiredError extends DomainError {
  constructor(message = "Reservation has expired") {
    super(message, "RESERVATION_EXPIRED", 410);
  }
}

/** 409 — the reservation is in a state that forbids the requested transition. */
export class ConflictError extends DomainError {
  constructor(message = "Conflict") {
    super(message, "CONFLICT", 409);
  }
}
