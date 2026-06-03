import { z } from "zod";

// Shared validation schemas. Imported by the API route handlers and by the
// frontend forms so the contract is defined once.

export const createReservationSchema = z.object({
  productId: z.string().min(1, "productId is required"),
  warehouseId: z.string().min(1, "warehouseId is required"),
  quantity: z
    .number({ message: "quantity must be a number" })
    .int("quantity must be a whole number")
    .positive("quantity must be at least 1")
    .max(1000, "quantity is unreasonably large"),
});

export type CreateReservationInput = z.infer<typeof createReservationSchema>;
