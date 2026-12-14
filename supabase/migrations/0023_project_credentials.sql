-- A project's sending credentials (Credentials tab, owner only): one row per mailbox, one 'call' row per project.
--
-- The secret part (mailbox password; calling-account password + Vobiz auth token) is encrypted by the app before it
-- is written: AES-256-GCM, "v1.<iv>.<tag>.<ciphertext>", key CREDENTIALS_KEY (platform + Brain worker env). The
-- database never sees plain text. `public` holds what may be shown (sender name, address, hosts, security, the email
-- tool's workspace / mailbox ids). Written and read with the server-side key only: no policies, no grants, so the
-- browser can never select it. Old plain-text fields stay until a later, separate step; readers try this table first.
-- Also: the project's email style (was the checklist's SENDER-STYLE), now chosen on the Credentials email card.
-- Run by hand, like 0022.

create table if not exists public.revenueos_project_credentials (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.revenueos_projects (id) on delete cascade,
  channel text not null check (channel in ('email', 'call')),
  -- email: the sender address, lower case; call: 'calls' (one per project).
  address text not null check (address = lower(address) and length(address) between 1 and 320),
  public jsonb not null default '{}'::jsonb,
  secret text not null check (secret like 'v1.%'),
  -- saved = stored, not tested here (moved from old fields); connected / failed = the last "Test & connect".
  status text not null default 'saved' check (status in ('saved', 'connected', 'failed')),
  last_error text,
  tested_at timestamptz,
  -- Removed on the Credentials tab: kept (secret emptied) so the Brain knows the store, not the old fields, is the
  -- truth for this project. Adding the same address again brings the row back.
  removed_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, channel, address)
);

create index if not exists revenueos_project_credentials_project on public.revenueos_project_credentials (project_id);

drop trigger if exists set_updated_at on public.revenueos_project_credentials;
create trigger set_updated_at before update on public.revenueos_project_credentials
  for each row execute function public.revenueos_set_updated_at();

alter table public.revenueos_project_credentials enable row level security;
revoke all on public.revenueos_project_credentials from anon, authenticated;

alter table public.revenueos_projects
  add column if not exists email_style text check (email_style in ('HYPER_PERSONALIZED', 'STANDARD'));
