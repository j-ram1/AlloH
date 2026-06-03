import { NextRequest, NextResponse } from "next/server";
import { createReservationSchema } from "@/lib/validation";
import { createReservation } from "@/lib/reservations";
import { errorResponse, readJson } from "@/lib/http";

// POST /api/reservations — reserve units for a product/warehouse.
// 201 on success, 409 if not enough stock, 400 on invalid body.
export async function POST(req: NextRequest) {
  try {
    const input = createReservationSchema.parse(await readJson(req));
    const reservation = await createReservation(input);
    return NextResponse.json({ reservation }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
