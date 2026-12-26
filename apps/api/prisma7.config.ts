import 'dotenv/config';
import { defineConfig } from '@prisma/prisma7/config';

// Prisma 7 CLI configuration (run with `prisma7`, package @prisma/prisma7, R3 CLI rename): connection URLs live here (not in schema.prisma) and .env is no longer auto-loaded.
// `prisma7 generate` does not connect, so a placeholder keeps image builds / CI generate steps working without a database.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'ts-node --transpile-only prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5433/kiorly_platform?schema=public',
  },
});
