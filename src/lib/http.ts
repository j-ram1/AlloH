import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { DomainError } from "./errors";

// Consistent JSON error envelope for all API routes:
//   { "error": { "code": "INSUFFICIENT_STOCK", "message": "..." } }
//
// DomainError -> its own status (404/409/410). ZodError -> 400 with issues.
// Anything else -> 500 (logged, but not leaked to the client).
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof DomainError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status },
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request body",
          issues: err.issues,
        },
      },
      { status: 400 },
    );
  }

  console.error("Unhandled API error:", err);
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: "Something went wrong" } },
    { status: 500 },
  );
}

/** Parse a JSON request body, returning null on malformed JSON (so Zod reports it). */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}
