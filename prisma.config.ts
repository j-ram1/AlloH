import { defineConfig, env } from "prisma/config";

// Prisma 7 no longer auto-loads .env when a prisma.config.ts is present, so we
// load it ourselves. Node 20.6+ ships process.loadEnvFile(); in CI the vars are
// already in the environment, so a missing file is fine.
try {
  process.loadEnvFile();
} catch {
  // no .env file — variables are expected to be set in the environment
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  // `migrate` and `db` commands connect directly (no PgBouncer), so they use
  // the direct connection string.
  datasource: {
    url: env("DIRECT_URL"),
  },
  migrations: {
    seed: "tsx prisma/seed.ts",
  },
});
