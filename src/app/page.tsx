import { listProductsWithStock } from "@/lib/inventory";
import { ProductList } from "@/components/product-list";

// Always render fresh — stock changes constantly.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const products = await listProductsWithStock();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Products</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Available stock is shown per warehouse. Reserving holds the units for
          10 minutes while you check out.
        </p>
      </div>

      <ProductList initialProducts={products} />
    </div>
  );
}
