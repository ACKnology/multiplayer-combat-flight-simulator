import { defineConfig } from "drizzle-kit";

// Usa DATABASE_URL (produção/Vercel); sem ela, cai no banco local de desenvolvimento.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/app_db",
  },
});
