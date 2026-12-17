-- Pitch Persona database schema.
-- Paste into Supabase → SQL Editor → Run. Safe to run again (everything is "if not exists").

-- Users are created by the Clerk webhook (and on first chat, as a fallback).
create table if not exists public.users (
  id          text primary key,                 -- Clerk user id, e.g. user_2abc...
  email       text,
  first_name  text,
  last_name   text,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One conversation with one persona. "Clear chat" starts a new session; old ones are kept.
create table if not exists public.sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null references public.users(id) on delete cascade,
  persona_slug  text not null,
  title         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists sessions_user_persona_idx on public.sessions (user_id, persona_slug, updated_at desc);
create index if not exists sessions_created_idx on public.sessions (created_at desc);

create table if not exists public.messages (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null references public.sessions(id) on delete cascade,
  user_id     text not null references public.users(id) on delete cascade, -- copied here so rate limiting is one indexed query
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  provider    text,                               -- which AI answered (assistant rows)
  model       text,
  created_at  timestamptz not null default now()
);
create index if not exists messages_session_idx on public.messages (session_id, created_at);
create index if not exists messages_user_recent_idx on public.messages (user_id, created_at desc) where role = 'user';

create table if not exists public.scorecards (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null references public.sessions(id) on delete cascade,
  scores      jsonb not null,                     -- validated ScoreResponse JSON
  provider    text,
  model       text,
  created_at  timestamptz not null default now()
);
create index if not exists scorecards_session_idx on public.scorecards (session_id, created_at desc);

-- Row Level Security ON with no policies: the browser's publishable key can read or write nothing.
-- Only the server, using the secret (service-role) key, can touch these tables.
alter table public.users      enable row level security;
alter table public.sessions   enable row level security;
alter table public.messages   enable row level security;
alter table public.scorecards enable row level security;

-- One row per successful AI call (chat reply, follow-up questions, score). Quotas count these rows:
-- per user per hour, per user per day, and for the whole app per day (free tiers cap the app, not each user).
create table if not exists public.ai_usage (
  id          bigint generated always as identity primary key,
  user_id     text not null references public.users(id) on delete cascade,
  kind        text not null check (kind in ('chat', 'followup', 'score')),
  provider    text,
  model       text,
  created_at  timestamptz not null default now()
);
create index if not exists ai_usage_user_recent_idx on public.ai_usage (user_id, created_at desc);
create index if not exists ai_usage_recent_idx on public.ai_usage (created_at desc);
alter table public.ai_usage enable row level security;
