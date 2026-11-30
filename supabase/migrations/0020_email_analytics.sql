-- Full email analytics for the RevenueOS Email dashboard: the same numbers the email tool's own
-- dashboard shows (bounces incl. hard/soft, opens, complaints, unsubscribes, delivered estimate,
-- and a failure breakdown), plus a per-mailbox deliverability view. Computed with the email tool's
-- own definitions (backend/app/modules/analytics/repository.py), from the same shared tables.
--
-- Still counts only: no email address body, subject or message text is returned by the campaign
-- function. The deliverability function returns the sending mailbox address (as the email tool's
-- deliverability page does), which the project already owns. Both are service_role only.

-- The return shape gains columns, so the old function is dropped and recreated.
drop function if exists public.revenueos_email_campaign_stats(uuid[]);

create or replace function public.revenueos_email_campaign_stats(p_campaign_ids uuid[])
returns table (
  campaign_id uuid,
  campaign_status text,
  recipients integer,
  recipients_by_state jsonb,
  messages integer,
  messages_by_status jsonb,
  accepted integer,
  first_accepted_at timestamptz,
  last_accepted_at timestamptz,
  next_due_at timestamptz,
  failure_reasons jsonb,
  events_by_kind jsonb,
  outcomes_by_kind jsonb,
  replies integer,
  -- Added for the full dashboard (email tool parity):
  bounced integer,
  hard_bounced integer,
  soft_bounced integer,
  opened integer,
  total_opens integer,
  complained integer,
  unsubscribed integer,
  failure_categories jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.id,
    c.status,
    (select count(*)::int from public.campaign_enrollments e where e.campaign_id = c.id),
    coalesce((
      select jsonb_object_agg(s.state, s.n)
      from (select e.state, count(*) n from public.campaign_enrollments e where e.campaign_id = c.id group by e.state) s
    ), '{}'::jsonb),
    (select count(*)::int from public.messages m where m.campaign_id = c.id),
    coalesce((
      select jsonb_object_agg(s.status, s.n)
      from (select m.status, count(*) n from public.messages m where m.campaign_id = c.id group by m.status) s
    ), '{}'::jsonb),
    (select count(*)::int from public.messages m where m.campaign_id = c.id and m.accepted_at is not null),
    (select min(m.accepted_at) from public.messages m where m.campaign_id = c.id),
    (select max(m.accepted_at) from public.messages m where m.campaign_id = c.id),
    (select min(m.due_at) from public.messages m where m.campaign_id = c.id and m.accepted_at is null and m.terminal_reason is null),
    coalesce((
      select jsonb_object_agg(s.reason, s.n)
      from (
        select m.terminal_reason reason, count(*) n
        from public.messages m
        where m.campaign_id = c.id and m.terminal_reason is not null
        group by m.terminal_reason
      ) s
    ), '{}'::jsonb),
    coalesce((
      select jsonb_object_agg(s.kind, s.n)
      from (
        select ev.kind, count(distinct ev.message_id) n
        from public.message_events ev
        join public.messages m on m.id = ev.message_id
        where m.campaign_id = c.id
        group by ev.kind
      ) s
    ), '{}'::jsonb),
    coalesce((
      select jsonb_object_agg(s.kind, s.n)
      from (
        select o.kind, count(distinct o.enrollment_id) n
        from public.recipient_outcomes o
        join public.campaign_enrollments e on e.id = o.enrollment_id
        where e.campaign_id = c.id
        group by o.kind
      ) s
    ), '{}'::jsonb),
    (
      select count(*)::int
      from public.inbound_messages im
      where im.conversation_id in (
        select m.conversation_id from public.messages m
        where m.campaign_id = c.id and m.conversation_id is not null
      )
    ),
    -- bounced: distinct messages of this campaign with a BOUNCED event
    (select count(distinct ev.message_id)::int
       from public.message_events ev join public.messages m on m.id = ev.message_id
       where m.campaign_id = c.id and ev.kind = 'BOUNCED'),
    (select count(distinct ev.message_id)::int
       from public.message_events ev join public.messages m on m.id = ev.message_id
       where m.campaign_id = c.id and ev.kind = 'BOUNCED' and ev.bounce_type = 'HARD'),
    (select count(distinct ev.message_id)::int
       from public.message_events ev join public.messages m on m.id = ev.message_id
       where m.campaign_id = c.id and ev.kind = 'BOUNCED' and ev.bounce_type = 'SOFT'),
    -- opened: distinct messages with a qualified OPEN and no bounce (the email tool's definition)
    (select count(distinct o.message_id)::int
       from public.message_events o join public.messages m on m.id = o.message_id
       where m.campaign_id = c.id and o.kind = 'OPENED' and o.qualified_at is not null
         and not exists (select 1 from public.message_events b where b.message_id = o.message_id and b.kind = 'BOUNCED')),
    (select coalesce(sum(o.qualified_count), 0)::int
       from public.message_events o join public.messages m on m.id = o.message_id
       where m.campaign_id = c.id and o.kind = 'OPENED'
         and not exists (select 1 from public.message_events b where b.message_id = o.message_id and b.kind = 'BOUNCED')),
    (select count(distinct ro.enrollment_id)::int
       from public.recipient_outcomes ro join public.campaign_enrollments e on e.id = ro.enrollment_id
       where e.campaign_id = c.id and ro.kind = 'COMPLAINT'),
    (select count(distinct ro.enrollment_id)::int
       from public.recipient_outcomes ro join public.campaign_enrollments e on e.id = ro.enrollment_id
       where e.campaign_id = c.id and ro.kind = 'UNSUBSCRIBED'),
    -- failure breakdown by provider error category (rejected send attempts)
    coalesce((
      select jsonb_object_agg(s.cat, s.n)
      from (
        select a.error_category cat, count(*) n
        from public.message_attempts a join public.messages m on m.id = a.message_id
        where m.campaign_id = c.id and a.evidence_state = 'REJECTED' and a.error_category is not null
        group by a.error_category
      ) s
    ), '{}'::jsonb)
  from public.campaigns c
  where c.id = any (p_campaign_ids[1:50]);
$$;

comment on function public.revenueos_email_campaign_stats(uuid[]) is
  'Counts + full analytics (bounces, opens, complaints, unsubscribes, failure breakdown) for the given email campaigns. No message content. service_role only.';

revoke all on function public.revenueos_email_campaign_stats(uuid[]) from public, anon, authenticated;
grant execute on function public.revenueos_email_campaign_stats(uuid[]) to service_role;


-- Per-mailbox deliverability for the sending mailboxes used by the given campaigns.
create or replace function public.revenueos_email_deliverability(p_campaign_ids uuid[])
returns table (
  mailbox_id uuid,
  email_address text,
  provider text,
  connection_state text,
  health_state text,
  policy_state text,
  sent integer,
  bounced integer,
  failed integer,
  active_holds integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    mb.id,
    mb.original_address,
    mb.provider,
    mb.connection_state,
    mb.health_state,
    mb.policy_state,
    (select count(*)::int from public.messages m
       where m.mailbox_id = mb.id and m.campaign_id = any (p_campaign_ids[1:50]) and m.status = 'SENT'),
    (select count(distinct ev.message_id)::int
       from public.message_events ev join public.messages m on m.id = ev.message_id
       where m.mailbox_id = mb.id and m.campaign_id = any (p_campaign_ids[1:50]) and ev.kind = 'BOUNCED'),
    (select count(*)::int from public.messages m
       where m.mailbox_id = mb.id and m.campaign_id = any (p_campaign_ids[1:50]) and m.status = 'FAILED'),
    (select count(*)::int from public.safety_holds sh
       where sh.target_mailbox_id = mb.id and sh.resolved_at is null)
  from public.mailboxes mb
  where mb.id in (
    select distinct m.mailbox_id from public.messages m
    where m.campaign_id = any (p_campaign_ids[1:50]) and m.mailbox_id is not null
  );
$$;

comment on function public.revenueos_email_deliverability(uuid[]) is
  'Per-mailbox deliverability (sent, bounced, failed, active safety holds, health) for the mailboxes used by the given campaigns. service_role only.';

revoke all on function public.revenueos_email_deliverability(uuid[]) from public, anon, authenticated;
grant execute on function public.revenueos_email_deliverability(uuid[]) to service_role;
