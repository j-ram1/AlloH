// Thin typed wrappers around the JSON API, shared by the frontend pages.
// `import type` keeps the server-only DTO definitions (which pull in Prisma)
// out of the client bundle — only the types are referenced, then erased.
import type { ProductDTO } from "./inventory";
import type { ReservationDTO } from "./reservations";

export type ApiError = { code: string; message: string };

// Result wrapper so callers can branch on status (e.g. 409/410) without throwing.
export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: ApiError };

async function request<T>(
  input: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  const res = await fetch(input, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (res.ok) {
    return { ok: true, status: res.status, data: json as T };
  }
  const error: ApiError = json?.error ?? {
    code: "UNKNOWN",
    message: "Something went wrong",
  };
  return { ok: false, status: res.status, error };
}

export function fetchProducts() {
  return request<{ products: ProductDTO[] }>("/api/products");
}

export function createReservation(body: {
  productId: string;
  warehouseId: string;
  quantity: number;
}) {
  return request<{ reservation: ReservationDTO }>("/api/reservations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function fetchReservation(id: string) {
  return request<{ reservation: ReservationDTO }>(
    `/api/reservations/${id}`,
  );
}

export function confirmReservation(id: string) {
  return request<{ reservation: ReservationDTO }>(
    `/api/reservations/${id}/confirm`,
    { method: "POST" },
  );
}

export function releaseReservation(id: string) {
  return request<{ reservation: ReservationDTO }>(
    `/api/reservations/${id}/release`,
    { method: "POST" },
  );
}
