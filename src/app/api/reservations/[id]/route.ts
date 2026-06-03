import { NextRequest, NextResponse } from "next/server";
import { getReservation } from "@/lib/reservations";
import { errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

// GET /api/reservations/:id — fetch a single reservation (used by the checkout
// page to load/refresh state). 404 if it doesn't exist.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const reservation = await getReservation(id);
    if (!reservation) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Reservation not found" } },
        { status: 404 },
      );
    }
    return NextResponse.json({ reservation });
  } catch (err) {
    return errorResponse(err);
  }
}
