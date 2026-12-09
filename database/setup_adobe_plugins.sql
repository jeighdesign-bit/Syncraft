-- Server-only pairing, revocable desktop sessions, and operation receipts.
create table if not exists public.adobe_plugin_sessions (
  id uuid primary key,
  secret_hash text not null,
  code_hash text not null,
  user_id uuid references auth.users(id) on delete cascade,
  claimed_at timestamptz,
  expires_at timestamptz not null
);

create index if not exists adobe_plugin_sessions_expiry
  on public.adobe_plugin_sessions (expires_at);

create table if not exists public.adobe_plugin_operations (
  request_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  action text not null check (action in ('extract', 'remove-bg', 'extend', 'vector')),
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);

create unique index if not exists adobe_plugin_one_running_operation
  on public.adobe_plugin_operations (project_id) where status = 'running';

create index if not exists adobe_plugin_project_operations
  on public.adobe_plugin_operations (project_id, user_id, created_at desc);

alter table public.adobe_plugin_sessions enable row level security;
alter table public.adobe_plugin_operations enable row level security;
revoke all on public.adobe_plugin_sessions, public.adobe_plugin_operations from anon, authenticated;
grant select, insert, update, delete on public.adobe_plugin_sessions, public.adobe_plugin_operations to service_role;
