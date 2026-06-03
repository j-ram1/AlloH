import Link from "next/link";
import { notFound } from "next/navigation";
import { getReservation } from "@/lib/reservations";
import { CheckoutClient } from "@/components/checkout-client";

export const dynamic = "force-dynamic";

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const reservation = await getReservation(id);

  if (!reservation) notFound();

  return (
    <div className="mx-auto max-w-lg space-y-6">
      <Link href="/" className="text-sm text-neutral-500 hover:underline">
        ← Back to products
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Checkout</h1>
      <CheckoutClient initialReservation={reservation} />
    </div>
  );
}
