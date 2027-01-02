-- 0029_mailbox_holds.sql  -  run by hand, as postgres, AFTER 0028.
--
-- Why the email tool paused a mailbox, for the Credentials tab: the ACTIVE safety holds of the given mailboxes, with the
-- tool's own reason, since when, and when it resumes by itself (null = a person must release it). The email tool's
-- tables stay closed to the app's key; this function is the only thing it may call. Read only, service_role only.
-- Until this has run the tab shows "Safety hold" without the reason, as before.
-- Undo: drop function public.revenueos_mailbox_holds(uuid[]);

create or replace function public.revenueos_mailbox_holds(p_mailbox_ids uuid[])
returns table (mailbox_id uuid, reason text, held_at timestamptz, resume_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select h.target_mailbox_id, h.reason, h.created_at, h.resume_at
  from public.safety_holds h
  where h.target_mailbox_id = any (p_mailbox_ids[1:50]) and h.status = 'ACTIVE'
  order by h.created_at desc;
$$;

comment on function public.revenueos_mailbox_holds(uuid[]) is
  'Active safety holds (reason, since, resumes at) of the given email-tool mailboxes. service_role only.';

revoke all on function public.revenueos_mailbox_holds(uuid[]) from public, anon, authenticated;
grant execute on function public.revenueos_mailbox_holds(uuid[]) to service_role;
