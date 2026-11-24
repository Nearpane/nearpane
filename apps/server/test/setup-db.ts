// Before the tests: an empty test database at the latest migration.
// TEST_DATABASE_URL must point at a database these tests may wipe.

import { execFileSync } from 'node:child_process';
import pg from 'pg';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://rdesk@127.0.0.1:55432/rdesk_test';

export default async function setup() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('drop schema public cascade; create schema public;');
  await c.end();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: TEST_DB },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
