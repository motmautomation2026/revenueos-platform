-- 0024_sending_limits.sql  -  run by hand, as postgres, AFTER 0023 and CRM 028.
--
-- 1. revenueos_projects.sending_limits (jsonb, null = the defaults in brain/sending_limits.json): the owner's Sending
--    limits from the Credentials tab: {"email_per_mailbox_day": int, "whatsapp_per_phone_day": int,
--    "skip_warmup": bool}. Written by the app (service role, owner only), read by the Brain (weekly/facts.py,
--    run_for.py -> SENDING_LIMITS). No new grants: the table keeps its own.
--
-- 2. brain_email_mailboxes (CRM 028) replaced, same columns first + 3 new at the end:
--      - the customer's workspace now ALSO comes from the Credentials tab (a connected, not removed row's
--        public.workspaceId), so a project that connected a mailbox but never launched shows its mailboxes
--        (QuickICP, 2026-12-14: Test & connect OK, view empty). The latest launch's workspace still counts.
--      - address     the mailbox's address, lower case (no credential)
--      - daily_cap   the email tool's own cap for this mailbox (its tenant_rate_policies MAILBOX rows with a window
--                    of 1 h or more, as messages per day, the tightest = the tool's pacing.daily_equivalent); null =
--                    no row (the Brain then uses the config fallback and the card says so)
--      - min_spacing_seconds  the largest spacing any of those rows asks for
--
-- 3. brain_sender_history (new view): per channel and sender address (email: lower case; WhatsApp: the phone's
--    digits) the first time it really sent, in ANY workspace / WhatsApp account. The Brain skips the warm-up for a
--    sender that sent before its current record existed.
--
-- Read-only views, SELECT for service_role only (like 027 / 028). Drop the new view and re-run 028's view to undo.
-- Any later migration that calls crm_secure_objects() may remove the grants again: re-run the access block below.

begin;

alter table public.revenueos_projects add column if not exists sending_limits jsonb;
comment on column public.revenueos_projects.sending_limits is
  'Owner''s Sending limits (Credentials tab): email_per_mailbox_day, whatsapp_per_phone_day, skip_warmup. Null = brain/sending_limits.json defaults. The Brain plans at the lower of these and the tools'' own ceilings.';

create or replace view public.brain_email_mailboxes as
with launched as (
  select distinct on (r.customer) r.customer, t.response ->> 'workspace_id' as workspace_id
    from public.brain_tool_calls t
    join public.brain_plan_tasks p on p.id = t.task_row_id
    join public.brain_customer_runs r on r.id = p.run_id
   where t.tool = 'email_tool' and t.step = 'launch' and t.status = 'done'
     and t.response ->> 'workspace_id' is not null
   order by r.customer, t.started_at desc
), stored as (
  select p.brain_customer_key as customer, c.public ->> 'workspaceId' as workspace_id
    from public.revenueos_project_credentials c
    join public.revenueos_projects p on p.id = c.project_id
   where c.channel = 'email' and c.removed_at is null and c.status = 'connected'
     and coalesce(c.public ->> 'workspaceId', '') <> '' and coalesce(p.brain_customer_key, '') <> ''
), ws as (
  select customer, workspace_id from launched
  union
  select customer, workspace_id from stored
)
select ws.customer, w.id as workspace_id, w.status as workspace_status, w.sending_restriction_reason,
       m.id as mailbox_id, m.connection_state, m.health_state, m.policy_state, m.circuit_state, m.blocked_until,
       m.created_at,
       exists (select 1 from public.safety_holds h where h.target_mailbox_id = m.id and h.status = 'ACTIVE') as safety_hold,
       lower(m.original_address) as address,
       (select min(greatest(1, r.limit_value::bigint * 86400 / r.window_seconds))
          from public.tenant_rate_policies r
         where r.workspace_id = w.id and r.mailbox_id = m.id and r.kind = 'MAILBOX' and r.unit = 'MESSAGE'
           and r.window_seconds >= 3600)::int as daily_cap,
       (select max(r.min_spacing_seconds)
          from public.tenant_rate_policies r
         where r.workspace_id = w.id and r.mailbox_id = m.id and r.kind = 'MAILBOX' and r.unit = 'MESSAGE')::int
         as min_spacing_seconds
  from ws
  join public.workspaces w on w.id::text = ws.workspace_id
  left join public.mailboxes m on m.workspace_id = w.id;

create or replace view public.brain_sender_history as
select 'email'::text as channel, lower(m.original_address) as address, min(a.started_at) as first_sent_at
  from public.message_attempts a
  join public.mailboxes m on m.id = a.mailbox_id
 where a.evidence_state = 'ACCEPTED'
 group by lower(m.original_address)
union all
select 'whatsapp'::text, regexp_replace(d.phone, '\D', '', 'g'), min(coalesce(x.sent_at, x.created_at))
  from public.whatsapp_messages x
  join public.whatsapp_devices d
    on d.client_reference = x.client_reference and d.source_id = x.source_id and d.local_id = x.device_local_id
 where x.status in ('sent', 'delivered', 'read') and regexp_replace(coalesce(d.phone, ''), '\D', '', 'g') <> ''
 group by regexp_replace(d.phone, '\D', '', 'g');

-- Access: the Brain and the app read via the Data API (service_role); nobody else -----------------------------
do $$
declare
  v text;
begin
  foreach v in array array['brain_email_mailboxes', 'brain_sender_history'] loop
    execute format('alter view public.%I owner to postgres', v);
    execute format('revoke all on public.%I from public, anon, authenticated, crm_app', v);
    execute format('grant select on public.%I to service_role', v);
  end loop;
end $$;

commit;
