import { prisma } from "./db";
import { releaseExpiredReservations } from "./reservations";

// Read-side queries for the product listing and warehouse pages.

export type WarehouseDTO = {
  id: string;
  code: string;
  name: string;
};

export type ProductStockDTO = {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  total: number;
  reserved: number;
  available: number;
};

export type ProductDTO = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  stock: ProductStockDTO[];
};

/**
 * List products with available stock per warehouse.
 *
 * Lazy expiry: we sweep expired holds first so `available` reflects reality even
 * if the cron job hasn't run yet (see README → expiry mechanism).
 */
export async function listProductsWithStock(): Promise<ProductDTO[]> {
  await releaseExpiredReservations();

  const products = await prisma.product.findMany({
    orderBy: { name: "asc" },
    include: {
      stocks: {
        include: { warehouse: true },
        orderBy: { warehouse: { code: "asc" } },
      },
    },
  });

  return products.map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    description: p.description,
    stock: p.stocks.map((s) => ({
      warehouseId: s.warehouseId,
      warehouseCode: s.warehouse.code,
      warehouseName: s.warehouse.name,
      total: s.total,
      reserved: s.reserved,
      available: s.total - s.reserved,
    })),
  }));
}

export async function listWarehouses(): Promise<WarehouseDTO[]> {
  const warehouses = await prisma.warehouse.findMany({
    orderBy: { code: "asc" },
  });
  return warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name }));
}
