"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ReservationDTO } from "@/lib/reservations";
import {
  confirmReservation,
  fetchReservation,
  releaseReservation,
} from "@/lib/api-client";

type Busy = "confirm" | "release" | null;

export function CheckoutClient({
  initialReservation,
}: {
  initialReservation: ReservationDTO;
}) {
  const [reservation, setReservation] = useState(initialReservation);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);

  async function resync() {
    const result = await fetchReservation(reservation.id);
    if (result.ok) setReservation(result.data.reservation);
  }

  async function onConfirm() {
    setBusy("confirm");
    setActionError(null);
    const result = await confirmReservation(reservation.id);
    if (result.ok) {
      setReservation(result.data.reservation); // reflect new state, no refresh
    } else {
      setActionError(result.error.message); // 410 expired, 404, etc.
      await resync();
    }
    setBusy(null);
  }

  async function onRelease() {
    setBusy("release");
    setActionError(null);
    const result = await releaseReservation(reservation.id);
    if (result.ok) {
      setReservation(result.data.reservation);
    } else {
      setActionError(result.error.message);
      await resync();
    }
    setBusy(null);
  }

  return (
    <div className="space-y-5 rounded-lg border border-neutral-200 bg-white p-6 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-lg font-medium">{reservation.product.name}</p>
          <p className="text-sm text-neutral-500">
            {reservation.warehouse.name}{" "}
            <span className="font-mono text-xs text-neutral-400">
              {reservation.warehouse.code}
            </span>
          </p>
        </div>
        <StatusBadge status={reservation.status} />
      </div>

      <dl className="grid grid-cols-2 gap-y-2 text-sm">
        <dt className="text-neutral-500">Quantity</dt>
        <dd className="text-right font-medium">{reservation.quantity}</dd>
        <dt className="text-neutral-500">SKU</dt>
        <dd className="text-right font-mono text-xs text-neutral-600">
          {reservation.product.sku}
        </dd>
      </dl>

      <Countdown reservation={reservation} onExpire={resync} />

      {actionError && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {actionError}
        </div>
      )}

      {reservation.status === "PENDING" ? (
        <div className="flex gap-3">
          <button
            onClick={onConfirm}
            disabled={busy !== null}
            className="flex-1 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-700 disabled:bg-neutral-300"
          >
            {busy === "confirm" ? "Confirming…" : "Confirm purchase"}
          </button>
          <button
            onClick={onRelease}
            disabled={busy !== null}
            className="flex-1 rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50"
          >
            {busy === "release" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      ) : (
        <div className="rounded-md bg-neutral-50 px-4 py-3 text-sm text-neutral-600">
          {reservation.status === "CONFIRMED"
            ? "Purchase confirmed — these units are now yours."
            : "This reservation was released. The units are back in stock."}
          <div className="mt-3">
            <Link href="/" className="font-medium text-neutral-900 underline">
              Browse more products
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: ReservationDTO["status"] }) {
  const styles: Record<ReservationDTO["status"], string> = {
    PENDING: "bg-amber-100 text-amber-700",
    CONFIRMED: "bg-emerald-100 text-emerald-700",
    RELEASED: "bg-neutral-200 text-neutral-600",
  };
  return (
    <span
      className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${styles[status]}`}
    >
      {status}
    </span>
  );
}

function Countdown({
  reservation,
  onExpire,
}: {
  reservation: ReservationDTO;
  onExpire: () => void;
}) {
  const expiresAt = new Date(reservation.expiresAt).getTime();
  const [remaining, setRemaining] = useState(() => expiresAt - Date.now());

  useEffect(() => {
    if (reservation.status !== "PENDING") return;

    // setState happens inside the interval callback (a reaction to an external
    // timer), which is the sanctioned place for it.
    const timer = setInterval(() => {
      const left = expiresAt - Date.now();
      setRemaining(left);
      if (left <= 0) {
        clearInterval(timer);
        onExpire(); // re-fetch so the UI shows the released state
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [expiresAt, reservation.status, onExpire]);

  if (reservation.status !== "PENDING") return null;

  const expired = remaining <= 0;
  const totalSeconds = Math.max(0, Math.floor(remaining / 1000));
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const ss = String(totalSeconds % 60).padStart(2, "0");

  return (
    <div
      className={`rounded-md px-4 py-3 text-center ${
        expired ? "bg-red-50 text-red-700" : "bg-neutral-50 text-neutral-700"
      }`}
    >
      {expired ? (
        <p className="text-sm font-medium">This hold has expired.</p>
      ) : (
        <>
          <p className="text-xs uppercase tracking-wide text-neutral-400">
            Hold expires in
          </p>
          <p className="font-mono text-2xl font-semibold tabular-nums">
            {mm}:{ss}
          </p>
        </>
      )}
    </div>
  );
}
