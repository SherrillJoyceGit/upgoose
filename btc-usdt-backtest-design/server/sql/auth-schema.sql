alter table public.app_users add column if not exists username text;
alter table public.app_users add column if not exists password_hash text;
alter table public.app_users add column if not exists role text not null default 'user';
alter table public.app_users add column if not exists status text not null default 'active';
alter table public.app_users add column if not exists last_login_at timestamptz;
alter table public.app_users add column if not exists quota_config jsonb not null default '{}'::jsonb;
alter table public.app_users add column if not exists usage_state jsonb not null default '{}'::jsonb;

create unique index if not exists idx_app_users_username
  on public.app_users(lower(username))
  where username is not null;

create table if not exists public.app_permissions (
  permission_key text primary key,
  description text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.app_role_permissions (
  role text not null,
  permission_key text not null references public.app_permissions(permission_key) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (role, permission_key)
);

create table if not exists public.app_user_permissions (
  user_id text not null references public.app_users(user_id) on delete cascade,
  permission_key text not null references public.app_permissions(permission_key) on delete cascade,
  effect text not null default 'allow' check (effect in ('allow', 'deny')),
  created_at timestamptz not null default now(),
  primary key (user_id, permission_key)
);

insert into public.app_permissions (permission_key, description) values
  ('market.read', 'Read market data snapshots'),
  ('upgoose.manifest.read', 'Read upgoose capability manifest'),
  ('backtest.run', 'Run research backtests'),
  ('ai.config.read', 'Read masked model configuration'),
  ('ai.config.write', 'Update model configuration'),
  ('ai.strategy.generate', 'Generate strategy from natural language'),
  ('strategy.session.read', 'Read strategy chat sessions'),
  ('strategy.session.delete', 'Delete own strategy chat sessions'),
  ('strategy.publish', 'Publish owned strategy runs'),
  ('strategy.update', 'Update owned strategy metadata'),
  ('strategy.fork', 'Fork public strategies'),
  ('strategy.subscribe', 'Subscribe to public strategies'),
  ('admin.user.read', 'Read users'),
  ('admin.user.write', 'Update users'),
  ('admin.permission.write', 'Update permissions')
on conflict (permission_key) do update set description = excluded.description;

insert into public.app_role_permissions (role, permission_key)
select 'admin', permission_key from public.app_permissions
on conflict (role, permission_key) do nothing;

insert into public.app_role_permissions (role, permission_key)
select 'user', permission_key
from public.app_permissions
where permission_key not like 'admin.%'
on conflict (role, permission_key) do nothing;

insert into public.app_role_permissions (role, permission_key) values
  ('readonly', 'market.read'),
  ('readonly', 'upgoose.manifest.read'),
  ('readonly', 'strategy.session.read'),
  ('readonly', 'ai.config.read')
on conflict (role, permission_key) do nothing;
