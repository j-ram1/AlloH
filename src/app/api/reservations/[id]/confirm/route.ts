import { NextRequest, NextResponse } from "next/server";
import { confirmReservation } from "@/lib/reservations";
import { errorResponse } from "@/lib/http";
import { withIdempotency } from "@/lib/idempotency";

// POST /api/reservations/:id/confirm — payment succeeded.
// 200 on success, 410 if expired/released, 404 if unknown.
// Optional `Idempotency-Key` header makes retries safe (bonus).
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const idempotencyKey = req.headers.get("Idempotency-Key");
  try {
    const { status, body: payload } = await withIdempotency(
      idempotencyKey,
      `POST /api/reservations/${id}/confirm`,
      null,
      async () => {
        const reservation = await confirmReservation(id);
        return { status: 200, body: { reservation } };
      },
    );
    return NextResponse.json(payload, { status });
  } catch (err) {
    return errorResponse(err);
  }
}
