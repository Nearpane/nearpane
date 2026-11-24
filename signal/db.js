// PostgreSQL storage: accounts, workspaces, devices, enrollment tokens and the
// server's pass-signing key. Schema changes are numbered migrations applied
// at startup, each in its own transaction.
//
// Workspaces own devices. Every user gets a personal workspace at signup;
// team workspaces (several members with roles) reuse the same tables later.

import pg from 'pg';

const MIGRATIONS = [
  // 1: accounts, devices, enrollment
  `
  create table users (
    id uuid primary key default gen_random_uuid(),
    email text not null,
    password_hash text not null,
    created_at timestamptz not null default now()
  );
  create unique index users_email on users (lower(email));

  create table workspaces (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    personal boolean not null default false,
    created_at timestamptz not null default now()
  );

  create table memberships (
    workspace_id uuid not null references workspaces on delete cascade,
    user_id uuid not null references users on delete cascade,
    role text not null check (role in ('owner', 'admin', 'member')),
    primary key (workspace_id, user_id)
  );
  create index memberships_user on memberships (user_id);

  create table sessions (
    token_hash bytea primary key,
    user_id uuid not null references users on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
  );
  create index sessions_user on sessions (user_id);

  -- Every device id an agent has registered. register_hash proves ownership
  -- of the id (sha256 of the agent's registration secret, hex).
  create table devices (
    id text primary key,
    register_hash text not null,
    workspace_id uuid references workspaces on delete set null,
    name text,
    info jsonb not null default '{}',
    settings jsonb not null default '{}',
    created_at timestamptz not null default now(),
    last_seen timestamptz not null default now()
  );
  create index devices_workspace on devices (workspace_id);

  create table enroll_tokens (
    token_hash bytea primary key,
    workspace_id uuid not null references workspaces on delete cascade,
    created_by uuid references users on delete set null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz,
    device_id text
  );

  create table server_secrets (
    name text primary key,
    value text not null
  );
  `,
];

/** Connect and bring the schema up to date. */
export async function openDb(url) {
  if (!url) throw new Error('DATABASE_URL is not set (e.g. postgres://rdesk@127.0.0.1/rdesk)');
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (e) => console.error(`database: ${e.message}`));
  await migrate(pool);
  return pool;
}

async function migrate(pool) {
  const c = await pool.connect();
  try {
    // One server migrates at a time.
    await c.query('select pg_advisory_lock(7262757)');
    await c.query(`create table if not exists schema_migrations (
      version int primary key, applied_at timestamptz not null default now())`);
    const { rows } = await c.query('select coalesce(max(version), 0) as v from schema_migrations');
    for (let v = rows[0].v + 1; v <= MIGRATIONS.length; v++) {
      await c.query('begin');
      try {
        await c.query(MIGRATIONS[v - 1]);
        await c.query('insert into schema_migrations (version) values ($1)', [v]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw new Error(`migration ${v}: ${e.message}`);
      }
    }
  } finally {
    await c.query('select pg_advisory_unlock(7262757)').catch(() => {});
    c.release();
  }
}

/** Run `fn(client)` in a transaction. */
export async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
