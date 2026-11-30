begin;
set local lock_timeout='5s';

alter function public.crm_calltools_apply(bigint,bigint,jsonb) rename to crm_calltools_apply_lead;
revoke all on function public.crm_calltools_apply_lead(bigint,bigint,jsonb) from public,anon,authenticated,service_role;

create function public.crm_calltools_apply(p_account bigint,p_event bigint,p_data jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare
  source_contact bigint;
  source_agent text;
  occurred timestamptz;
  link public.calltools_contacts%rowtype;
  receipt public.calltools_sync_events%rowtype;
begin
  if (p_data->>'suppressed')::boolean is distinct from true then
    return public.crm_calltools_apply_lead(p_account,p_event,p_data);
  end if;
  source_contact := (p_data->>'contact')::bigint;
  source_agent := p_data->>'agent';
  occurred := (p_data->>'occurred_at')::timestamptz;
  if p_account is null or p_account<=0 or p_event is null or p_event<=0 or source_contact is null
    or source_contact<=0 or occurred is null or (p_data->>'synthetic')::boolean is null
    or length(trim(coalesce(source_agent,''))) not between 1 and 160 then raise exception 'Invalid event identity.'; end if;

  -- The event dates the original selection. The restriction was read from CallTools now.
  perform pg_advisory_xact_lock(hashtextextended('pac.calltools.'||p_account::text,0));
  select * into receipt from public.calltools_sync_events where account_id=p_account and event_id=p_event for update;
  if receipt.contact_id is not null and receipt.contact_id<>source_contact then raise exception 'Event identity changed.'; end if;
  select * into link from public.calltools_contacts where account_id=p_account and contact_id=source_contact for update;
  if receipt.status='suppressed' and link.suppressed then return 'suppressed'; end if;
  insert into public.calltools_contacts(account_id,contact_id,agent_id,last_event,last_occurred_at,suppressed)
    values(p_account,source_contact,source_agent,p_event,occurred,true)
    on conflict(account_id,contact_id) do update set suppressed=true,
      last_event=case when (excluded.last_occurred_at,excluded.last_event)>(calltools_contacts.last_occurred_at,calltools_contacts.last_event)
        then excluded.last_event else calltools_contacts.last_event end,
      last_occurred_at=greatest(calltools_contacts.last_occurred_at,excluded.last_occurred_at);
  if link.lead_id is not null then
    update public.hot_leads set next_follow_up_date=null,follow_up_status='pending'
    where id=link.lead_id and archived_at is null and converted_at is null and not sales_review and not sales_lost
      and next_follow_up_date=(link.details->>'callback')::timestamptz;
  end if;
  insert into public.calltools_sync_events(account_id,event_id,status,reason,agent_id,contact_id)
    values(p_account,p_event,'suppressed','contact_restricted',source_agent,source_contact)
    on conflict(account_id,event_id) do update set status='suppressed',reason='contact_restricted',
      attempts=calltools_sync_events.attempts+1,updated_at=clock_timestamp(),agent_id=excluded.agent_id,contact_id=excluded.contact_id;
  return 'suppressed';
end $$;
revoke all on function public.crm_calltools_apply(bigint,bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.crm_calltools_apply(bigint,bigint,jsonb) to service_role;
commit;
