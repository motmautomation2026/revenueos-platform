-- Sign-ups typed in by the owner each Monday (R3 Results screen, own products).
--
-- An own product counts sign-ups in its own app, which the Brain cannot read yet, so the owner types this week's
-- number on the execution page's Results card; it is shown next to the month's target. One row per project and week
-- (the week's Monday); typing again replaces it. Written and read by the app with the server-side key only.
-- Run by hand, like 0021.

create table if not exists public.revenueos_weekly_signups (
  project_id uuid not null references public.revenueos_projects (id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  signups integer not null check (signups >= 0 and signups <= 100000),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (project_id, week_start)
);

drop trigger if exists set_updated_at on public.revenueos_weekly_signups;
create trigger set_updated_at before update on public.revenueos_weekly_signups
  for each row execute function public.revenueos_set_updated_at();

alter table public.revenueos_weekly_signups enable row level security;
revoke all on public.revenueos_weekly_signups from anon, authenticated;
