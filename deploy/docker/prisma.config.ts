// Prisma config for migrations inside the Docker image: the CLI lives in
// /opt/prisma (next to this file, so `prisma/config` resolves), the schema and
// migrations ship with the server in /app/server/prisma.
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: '/app/server/prisma/schema.prisma',
  migrations: { path: '/app/server/prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
