import { NextRequest, NextResponse } from "next/server";
import { createReservationSchema } from "@/lib/validation";
import { createReservation } from "@/lib/reservations";
import { errorResponse, readJson } from "@/lib/http";
import { withIdempotency } from "@/lib/idempotency";

// POST /api/reservations — reserve units for a product/warehouse.
// 201 on success, 409 if not enough stock, 400 on invalid body.
// Optional `Idempotency-Key` header makes retries safe (bonus).
export async function POST(req: NextRequest) {
  const idempotencyKey = req.headers.get("Idempotency-Key");
  try {
    const body = await readJson(req);
    const { status, body: payload } = await withIdempotency(
      idempotencyKey,
      "POST /api/reservations",
      body,
      async () => {
        const input = createReservationSchema.parse(body);
        const reservation = await createReservation(input);
        return { status: 201, body: { reservation } };
      },
    );
    return NextResponse.json(payload, { status });
  } catch (err) {
    return errorResponse(err);
  }
}
