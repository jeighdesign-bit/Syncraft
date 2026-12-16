-- Server-only access. Applicants manage one shop each, and only admins schedule it.
create table public.shop_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  business_name text not null check (length(business_name) between 2 and 50),
  location text not null check (length(location) between 2 and 60),
  description text not null check (length(description) between 5 and 100),
  website text not null check (website like 'https://%'),
  contact_email text not null,
  asset_id uuid not null,
  revision uuid not null default gen_random_uuid(),
  status text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  review_note text not null default '',
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  consent_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shop_window check (
    (status = 'approved' and starts_at is not null and ends_at is not null and ends_at > starts_at)
    or (status <> 'approved' and starts_at is null and ends_at is null)
  )
);
create index shop_schedule on public.shop_applications(status, ends_at, starts_at);
create index shop_recent on public.shop_applications(updated_at desc);
create index shop_reviewer on public.shop_applications(reviewed_by);
alter table public.shop_applications enable row level security;
revoke all on public.shop_applications from public, anon, authenticated;
grant select, insert, update on public.shop_applications to service_role;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('shop-spotlight','shop-spotlight',false,2097152,array['image/webp']);
notify pgrst, 'reload schema';
