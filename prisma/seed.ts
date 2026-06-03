import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

// Run directly (`npm run db:seed`) as well as via Prisma (`migrate dev`/`db seed`),
// so load .env ourselves — Prisma loads it when it invokes us, but a bare `tsx`
// run does not.
try {
  process.loadEnvFile();
} catch {
  // no .env file — DATABASE_URL is expected to be in the environment
}

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

const warehouses = [
  { code: "MUM", name: "Mumbai DC" },
  { code: "DEL", name: "Delhi DC" },
  { code: "BLR", name: "Bengaluru DC" },
];

// `stock` maps warehouse code -> total units on hand.
const products: {
  sku: string;
  name: string;
  description: string;
  stock: Record<string, number>;
}[] = [
  {
    sku: "TSHIRT-BLK-M",
    name: "Black T-Shirt (M)",
    description: "100% cotton crew neck.",
    stock: { MUM: 25, DEL: 12, BLR: 8 },
  },
  {
    sku: "MUG-CER-350",
    name: "Ceramic Mug 350ml",
    description: "Dishwasher-safe matte glaze.",
    stock: { MUM: 40, DEL: 0, BLR: 15 },
  },
  {
    sku: "NOTE-A5-DOT",
    name: "A5 Dotted Notebook",
    description: "160 pages, 90gsm dotted paper.",
    stock: { MUM: 5, DEL: 30, BLR: 22 },
  },
  {
    sku: "BOTTLE-SS-750",
    name: "Steel Water Bottle 750ml",
    description: "Double-walled, 24h cold.",
    stock: { MUM: 3, DEL: 3, BLR: 0 },
  },
  {
    sku: "CABLE-USBC-1M",
    name: "USB-C Cable 1m",
    description: "Braided, 60W charging.",
    stock: { MUM: 60, DEL: 45, BLR: 50 },
  },
  {
    sku: "HEADPH-BT-X",
    name: "Wireless Headphones X",
    description: "Last unit in Mumbai — handy for testing the reservation race.",
    stock: { MUM: 1, DEL: 0, BLR: 0 },
  },
];

async function main() {
  // Reset transactional data so each seed gives a clean, predictable demo state.
  await prisma.reservation.deleteMany();
  await prisma.idempotencyKey.deleteMany();

  const warehouseByCode = new Map<string, { id: string }>();
  for (const w of warehouses) {
    const record = await prisma.warehouse.upsert({
      where: { code: w.code },
      update: { name: w.name },
      create: w,
    });
    warehouseByCode.set(w.code, record);
  }

  for (const p of products) {
    const product = await prisma.product.upsert({
      where: { sku: p.sku },
      update: { name: p.name, description: p.description },
      create: { sku: p.sku, name: p.name, description: p.description },
    });

    for (const [code, total] of Object.entries(p.stock)) {
      const warehouse = warehouseByCode.get(code);
      if (!warehouse) continue;
      await prisma.stock.upsert({
        where: {
          productId_warehouseId: {
            productId: product.id,
            warehouseId: warehouse.id,
          },
        },
        // Reset to the seed total and clear any held units.
        update: { total, reserved: 0 },
        create: {
          productId: product.id,
          warehouseId: warehouse.id,
          total,
          reserved: 0,
        },
      });
    }
  }

  console.log(
    `Seeded ${warehouses.length} warehouses and ${products.length} products.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
