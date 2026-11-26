import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
    // For migrations with Neon's pooled endpoint: use the direct (non-pooler) connection.
    // Falls back to url if DIRECT_URL is not set.
    directUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '',
  },
});
