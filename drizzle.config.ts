import { defineConfig } from "drizzle-kit";

// Only `drizzle-kit generate` is used. Migrations are applied by
// scripts/db/migrate.ts (pnpm db:migrate), never by drizzle-kit push/migrate.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  schemaFilter: ["gtm"],
  strict: true,
  verbose: true,
});
