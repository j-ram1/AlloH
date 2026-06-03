import { NextRequest, NextResponse } from "next/server";
import { confirmReservation } from "@/lib/reservations";
import { errorResponse } from "@/lib/http";

// POST /api/reservations/:id/confirm — payment succeeded.
// 200 on success, 410 if the reservation has expired/been released, 404 if unknown.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const reservation = await confirmReservation(id);
    return NextResponse.json({ reservation });
  } catch (err) {
    return errorResponse(err);
  }
}
