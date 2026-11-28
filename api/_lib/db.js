// Postgres (Neon) over HTTP. Schema is created/upgraded automatically on first use.
const SCHEMA_VERSION = '3';

const SCHEMA = [
  `create table if not exists users(
    id uuid primary key,
    email text unique not null,
    name text,
    password_hash text not null,
    lang text default 'en',
    created_at timestamptz default now(),
    pro_until timestamptz,
    bonus_ai int not null default 0,
    stripe_customer_id text,
    stripe_subscription_id text,
    sub_status text,
    sub_interval text,
    sub_period_end timestamptz,
    sub_cancel_at_period_end boolean default false,
    billing_synced_at timestamptz,
    ref_code text unique,
    referred_by uuid
  )`,
  `create table if not exists sessions(
    token_hash text primary key,
    user_id uuid not null references users(id) on delete cascade,
    created_at timestamptz default now(),
    expires_at timestamptz not null
  )`,
  `create index if not exists sessions_user on sessions(user_id)`,
  `create table if not exists trips(
    id uuid primary key,
    user_id uuid not null references users(id) on delete cascade,
    title text,
    destination text,
    start_date text,
    days int,
    cover text,
    data jsonb not null,
    share_id text unique,
    created_at timestamptz default now(),
    updated_at timestamptz default now()
  )`,
  `create index if not exists trips_user on trips(user_id, updated_at desc)`,
  `create table if not exists usage(
    user_key text not null,
    period text not null,
    kind text not null,
    count int not null default 0,
    primary key(user_key, period, kind)
  )`,
  `create table if not exists events(
    id bigserial primary key,
    user_id uuid,
    anon text,
    name text not null,
    props jsonb,
    created_at timestamptz default now()
  )`,
  `create index if not exists events_name_time on events(name, created_at)`,
  `create table if not exists resets(
    token_hash text primary key,
    user_id uuid not null references users(id) on delete cascade,
    expires_at timestamptz not null,
    used boolean default false
  )`,
  `create table if not exists referrals(
    referred uuid primary key,
    referrer uuid not null,
    rewarded boolean default false,
    created_at timestamptz default now()
  )`,
  `create table if not exists meta(k text primary key, v text)`
];

let client = null;
let ready = null;

function url() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '';
}
function hasDb() { return !!url(); }

function raw() {
  if (!client) {
    const { neon } = require('@neondatabase/serverless');
    client = neon(url());
  }
  return client;
}

async function migrate() {
  const s = raw();
  try {
    const rows = await s.query(`select v from meta where k='schema'`);
    if (rows[0] && rows[0].v === SCHEMA_VERSION) return;
  } catch { /* meta table missing on first run */ }
  for (const stmt of SCHEMA) await s.query(stmt);
  await s.query(`insert into meta(k,v) values('schema',$1) on conflict(k) do update set v=excluded.v`, [SCHEMA_VERSION]);
}

async function ensure() {
  if (!hasDb()) throw Object.assign(new Error('Database is not connected yet'), { code: 'NO_DB', status: 503 });
  if (!ready) ready = migrate().catch(e => { ready = null; throw e; });
  return ready;
}

async function q(text, params = []) {
  await ensure();
  return raw().query(text, params);
}

async function one(text, params = []) {
  const rows = await q(text, params);
  return rows[0] || null;
}

module.exports = { hasDb, q, one, ensure };
