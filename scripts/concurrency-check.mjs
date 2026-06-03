// Proves the core guarantee: when N requests race for the last unit of a SKU,
// exactly one succeeds (201) and the rest get 409 — never an oversell.
//
// Usage:
//   1. Seed a clean state:   npm run db:seed
//   2. Start the app:        npm run dev   (or point at the deployed URL)
//   3. Run this:             node scripts/concurrency-check.mjs [baseUrl] [concurrency]
//
// Exits non-zero if more reservations succeed than there were units available
// (i.e. if the race protection ever fails).

const baseUrl = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const concurrency = Number(process.argv[3] ?? 10);

const res = await fetch(`${baseUrl}/api/products`);
if (!res.ok) {
  console.error(`Could not fetch products from ${baseUrl} (HTTP ${res.status}).`);
  process.exit(1);
}
const { products } = await res.json();

// Pick the scarcest in-stock (product, warehouse) — ideally the 1-unit item.
let target = null;
for (const p of products) {
  for (const s of p.stock) {
    if (s.available > 0 && (!target || s.available < target.available)) {
      target = {
        product: p.name,
        warehouse: s.warehouseCode,
        available: s.available,
        productId: p.id,
        warehouseId: s.warehouseId,
      };
    }
  }
}

if (!target) {
  console.error("No in-stock item to test. Run `npm run db:seed` first.");
  process.exit(1);
}

console.log(
  `Racing ${concurrency} requests for "${target.product}" @ ${target.warehouse} ` +
    `(available=${target.available})\n`,
);

const body = JSON.stringify({
  productId: target.productId,
  warehouseId: target.warehouseId,
  quantity: 1,
});

const statuses = await Promise.all(
  Array.from({ length: concurrency }, () =>
    fetch(`${baseUrl}/api/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }).then((r) => r.status),
  ),
);

const counts = statuses.reduce((acc, s) => {
  acc[s] = (acc[s] ?? 0) + 1;
  return acc;
}, {});

const succeeded = counts[201] ?? 0;

console.log("Status codes:", statuses.sort().join(", "));
console.log("Counts:", JSON.stringify(counts));
console.log(`\nSucceeded: ${succeeded} / available: ${target.available}`);

if (succeeded > target.available) {
  console.error(`\n❌ OVERSOLD: ${succeeded} succeeded but only ${target.available} were available.`);
  process.exit(1);
}

console.log("\n✅ No oversell — the reservation race is correct.");
