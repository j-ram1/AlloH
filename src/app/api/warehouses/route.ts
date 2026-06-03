import { NextResponse } from "next/server";
import { listWarehouses } from "@/lib/inventory";
import { errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const warehouses = await listWarehouses();
    return NextResponse.json({ warehouses });
  } catch (err) {
    return errorResponse(err);
  }
}
