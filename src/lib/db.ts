import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

// Prisma 7 connects through a driver adapter rather than a URL in the schema.
// We use node-postgres (`pg`) against Neon's pooled connection string, which
// works the same locally and on Vercel's Node runtime.
const connectionString = process.env.DATABASE_URL;

// A single PrismaClient (and underlying pg pool) is reused across hot reloads in
// dev and across warm serverless invocations in production to avoid leaking
// connections.
const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

function createClient() {
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
