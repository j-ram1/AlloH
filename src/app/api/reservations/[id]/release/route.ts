import { NextRequest, NextResponse } from "next/server";
import { releaseReservation } from "@/lib/reservations";
import { errorResponse } from "@/lib/http";

// POST /api/reservations/:id/release — payment failed or user cancelled.
// 200 on success (idempotent if already released), 409 if already confirmed.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const reservation = await releaseReservation(id);
    return NextResponse.json({ reservation });
  } catch (err) {
    return errorResponse(err);
  }
}
