import { NextRequest, NextResponse } from "next/server";
import { releaseExpiredReservations } from "@/lib/reservations";
import { errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

// GET /api/cron/release-expired
//
// Releases every PENDING reservation past its expiry, returning the units to
// available stock. Invoked on a schedule by Vercel Cron (see vercel.json), which
// sends `Authorization: Bearer $CRON_SECRET`.
//
// Note: correctness does NOT depend on this running on time — lazy cleanup on
// read keeps availability accurate (see src/lib/inventory.ts). This endpoint is
// housekeeping so stale rows don't accumulate for products nobody is viewing.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;

  // Enforce the secret when one is configured. If unset (local dev), allow it so
  // the endpoint can be hit by hand — but it MUST be set in production.
  if (secret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json(
        { error: { code: "UNAUTHORIZED", message: "Invalid cron secret" } },
        { status: 401 },
      );
    }
  }

  try {
    const released = await releaseExpiredReservations();
    return NextResponse.json({ released });
  } catch (err) {
    return errorResponse(err);
  }
}
