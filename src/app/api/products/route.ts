import { NextResponse } from "next/server";
import { listProductsWithStock } from "@/lib/inventory";
import { errorResponse } from "@/lib/http";

// Stock changes constantly — never cache this response.
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const products = await listProductsWithStock();
    return NextResponse.json({ products });
  } catch (err) {
    return errorResponse(err);
  }
}
