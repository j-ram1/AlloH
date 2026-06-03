import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";

// The shape a handler returns and what we replay: an HTTP status + JSON body.
export type IdempotentResult = { status: number; body: unknown };

function fingerprint(scope: string, body: unknown): string {
  // Fold the scope (method + path, including :id) into the hash so the same key
  // used against a different endpoint or payload is detected as reuse.
  return crypto
    .createHash("sha256")
    .update(`${scope}\n${JSON.stringify(body ?? null)}`)
    .digest("hex");
}

/**
 * Wrap a side-effecting handler with Idempotency-Key semantics.
 *
 * - No key            -> run the handler normally (no memoization).
 * - First time        -> claim the key (insert in-flight row), run the handler,
 *                        store the result, return it.
 * - Retry, completed  -> replay the stored response (no re-execution).
 * - Retry, in-flight  -> 409 (the original request is still processing).
 * - Same key, new body-> 422 (key reuse with a different request).
 *
 * Only *successful* results are memoized: if the handler throws, the claim is
 * released so a later retry can re-run. (A failed reserve has no side effect to
 * dedupe — the property we protect is "don't apply a success twice".)
 */
export async function withIdempotency(
  key: string | null,
  scope: string,
  requestBody: unknown,
  handler: () => Promise<IdempotentResult>,
): Promise<IdempotentResult> {
  if (!key) return handler();

  const requestHash = fingerprint(scope, requestBody);

  // Atomically claim the key. The PK makes this race-free: exactly one
  // concurrent request inserts the row; the rest hit a unique violation.
  try {
    await prisma.idempotencyKey.create({ data: { key, scope, requestHash } });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return replayOrConflict(key, requestHash);
    }
    throw err;
  }

  // We own the key — run the work and persist the outcome.
  let result: IdempotentResult;
  try {
    result = await handler();
  } catch (err) {
    // Release the claim so the client can retry this key.
    await prisma.idempotencyKey
      .delete({ where: { key } })
      .catch(() => undefined);
    throw err;
  }

  await prisma.idempotencyKey.update({
    where: { key },
    data: {
      statusCode: result.status,
      response: result.body as Prisma.InputJsonValue,
      completedAt: new Date(),
    },
  });

  return result;
}

async function replayOrConflict(
  key: string,
  requestHash: string,
): Promise<IdempotentResult> {
  const existing = await prisma.idempotencyKey.findUnique({ where: { key } });

  // Lost the row to a concurrent cleanup — treat as in-progress.
  if (!existing) {
    return inProgress();
  }

  if (existing.requestHash !== requestHash) {
    return {
      status: 422,
      body: {
        error: {
          code: "IDEMPOTENCY_KEY_REUSE",
          message:
            "This Idempotency-Key was already used with a different request",
        },
      },
    };
  }

  if (existing.statusCode == null) {
    return inProgress();
  }

  // Completed — replay the original response verbatim.
  return { status: existing.statusCode, body: existing.response };
}

function inProgress(): IdempotentResult {
  return {
    status: 409,
    body: {
      error: {
        code: "REQUEST_IN_PROGRESS",
        message:
          "A request with this Idempotency-Key is still being processed",
      },
    },
  };
}
