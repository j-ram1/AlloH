"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ProductDTO, ProductStockDTO } from "@/lib/inventory";
import { createReservation, fetchProducts } from "@/lib/api-client";

export function ProductList({
  initialProducts,
}: {
  initialProducts: ProductDTO[];
}) {
  const [products, setProducts] = useState(initialProducts);

  // Re-pull availability after a failed reserve (someone else took the stock).
  // This runs from an event handler, not an effect — no on-mount fetch needed.
  async function refresh() {
    const result = await fetchProducts();
    if (result.ok) setProducts(result.data.products);
  }

  if (products.length === 0) {
    return (
      <p className="text-sm text-neutral-400">
        No products yet. Seed the database to get started.
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      {products.map((product) => (
        <ProductCard key={product.id} product={product} onReserved={refresh} />
      ))}
    </div>
  );
}

function ProductCard({
  product,
  onReserved,
}: {
  product: ProductDTO;
  onReserved: () => void;
}) {
  return (
    <section className="rounded-lg border border-neutral-200 bg-white p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h2 className="text-lg font-medium">{product.name}</h2>
          {product.description && (
            <p className="mt-0.5 text-sm text-neutral-500">
              {product.description}
            </p>
          )}
        </div>
        <span className="shrink-0 rounded bg-neutral-100 px-2 py-1 font-mono text-xs text-neutral-500">
          {product.sku}
        </span>
      </div>

      <div className="mt-4 divide-y divide-neutral-100 border-t border-neutral-100">
        {product.stock.length === 0 && (
          <p className="py-3 text-sm text-neutral-400">
            Not stocked in any warehouse.
          </p>
        )}
        {product.stock.map((stock) => (
          <WarehouseRow
            key={stock.warehouseId}
            productId={product.id}
            stock={stock}
            onReserved={onReserved}
          />
        ))}
      </div>
    </section>
  );
}

function WarehouseRow({
  productId,
  stock,
  onReserved,
}: {
  productId: string;
  stock: ProductStockDTO;
  onReserved: () => void;
}) {
  const router = useRouter();
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const soldOut = stock.available <= 0;
  const overAsk = quantity > stock.available;

  async function reserve() {
    setBusy(true);
    setError(null);
    const result = await createReservation({
      productId,
      warehouseId: stock.warehouseId,
      quantity,
    });

    if (result.ok) {
      router.push(`/reservations/${result.data.reservation.id}`);
      return;
    }

    // Surface 409 (and any other) errors to the user; don't swallow them.
    setError(result.error.message);
    setBusy(false);
    onReserved(); // refresh availability
  }

  return (
    <div className="flex flex-wrap items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {stock.warehouseName}{" "}
          <span className="font-mono text-xs text-neutral-400">
            {stock.warehouseCode}
          </span>
        </p>
        <p className="text-xs text-neutral-500">
          <span
            className={
              soldOut
                ? "font-semibold text-red-600"
                : "font-semibold text-emerald-600"
            }
          >
            {stock.available}
          </span>{" "}
          available
          <span className="text-neutral-400">
            {" "}
            · {stock.reserved} reserved · {stock.total} total
          </span>
        </p>
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </div>

      <input
        type="number"
        min={1}
        max={Math.max(stock.available, 1)}
        value={quantity}
        disabled={soldOut || busy}
        onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
        className="w-16 rounded border border-neutral-300 px-2 py-1 text-sm disabled:bg-neutral-100"
        aria-label="Quantity"
      />
      <button
        onClick={reserve}
        disabled={soldOut || overAsk || busy}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:bg-neutral-300"
      >
        {busy ? "Reserving…" : soldOut ? "Sold out" : "Reserve"}
      </button>
    </div>
  );
}
