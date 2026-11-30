begin;
set local lock_timeout = '5s';

create table public.calltools_agent_map (
  account_id bigint not null check (account_id>0),
  agent_id text not null check (length(trim(agent_id)) between 1 and 160),
  rep_id uuid not null references public.profiles(id),
  changed_by uuid not null references public.profiles(id),
  changed_at timestamptz not null default now(),
  primary key (account_id,agent_id)
);
create table public.calltools_contacts (
  account_id bigint not null,
  contact_id bigint not null,
  lead_id uuid unique references public.hot_leads(id) on delete set null,
  agent_id text not null,
  last_event bigint not null,
  last_occurred_at timestamptz not null,
  suppressed boolean not null default false,
  details jsonb not null default '{}',
  primary key (account_id,contact_id)
);
create table public.calltools_sync_events (
  account_id bigint not null,
  event_id bigint not null,
  agent_id text,
  contact_id bigint,
  status text not null check (status in ('failed','applied','suppressed','ignored')),
  reason text,
  attempts integer not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (account_id,event_id)
);
create index calltools_event_queue on public.calltools_sync_events(account_id,status,updated_at desc);
alter table public.calltools_agent_map enable row level security;
alter table public.calltools_contacts enable row level security;
alter table public.calltools_sync_events enable row level security;
revoke all on public.calltools_agent_map, public.calltools_contacts, public.calltools_sync_events from public, anon, authenticated, service_role;
grant select on public.calltools_agent_map, public.calltools_contacts, public.calltools_sync_events to authenticated;
grant select on public.calltools_sync_events to service_role;
create policy calltools_map_admin on public.calltools_agent_map for select to authenticated using ((select public.crm_role())='admin');
create policy calltools_health_admin on public.calltools_sync_events for select to authenticated using ((select public.crm_role())='admin');
create policy calltools_link_read on public.calltools_contacts for select to authenticated using (
  (select public.crm_role())='admin' or ((select public.crm_role())='rep' and exists
    (select from public.hot_leads l where l.id=lead_id and l.assigned_rep_id=(select auth.uid())))
);

create function public.crm_calltools_map(p_account bigint,p_agent text,p_rep uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.crm_role() is distinct from 'admin' then raise exception 'Administrator required.'; end if;
  if p_account is null or p_account<=0 or length(trim(coalesce(p_agent,''))) not between 1 and 160 then
    raise exception 'Enter a valid CallTools identity.'; end if;
  perform from public.profiles where id=p_rep and role='rep' and is_active for share;
  if not found then raise exception 'Choose an active sales representative.'; end if;
  insert into public.calltools_agent_map(account_id,agent_id,rep_id,changed_by) values(p_account,trim(p_agent),p_rep,auth.uid())
    on conflict(account_id,agent_id) do update set rep_id=excluded.rep_id,changed_by=excluded.changed_by,changed_at=clock_timestamp();
end $$;

create function public.crm_calltools_receipt(p_account bigint,p_event bigint,p_status text,p_reason text,p_agent text default null,p_contact bigint default null) returns text
language plpgsql security definer set search_path='' as $$
declare result text;
begin
  if p_account is null or p_account<=0 or p_event is null or p_event<=0 then raise exception 'Missing event identity.'; end if;
  insert into public.calltools_sync_events(account_id,event_id,status,reason,agent_id,contact_id)
    values(p_account,p_event,p_status,p_reason,p_agent,p_contact) on conflict(account_id,event_id) do update
    set status=excluded.status,reason=excluded.reason,agent_id=coalesce(excluded.agent_id,calltools_sync_events.agent_id),
      contact_id=coalesce(excluded.contact_id,calltools_sync_events.contact_id),attempts=calltools_sync_events.attempts+1,updated_at=clock_timestamp()
    where calltools_sync_events.status='failed' returning status into result;
  if result is null then select status into result from public.calltools_sync_events where account_id=p_account and event_id=p_event; end if;
  return result;
end $$;

create function public.crm_calltools_failure(p_account bigint,p_event bigint,p_reason text) returns text
language plpgsql security definer set search_path='' as $$
begin
  if p_reason not in ('provider_unavailable','invalid_source','import_unavailable') or p_reason is null then raise exception 'Invalid receipt.'; end if;
  return public.crm_calltools_receipt(p_account,p_event,'failed',p_reason);
end $$;

create function public.crm_calltools_apply(p_account bigint,p_event bigint,p_data jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare
  contact bigint := (p_data->>'contact')::bigint;
  agent text := p_data->>'agent';
  occurred timestamptz := (p_data->>'occurred_at')::timestamptz;
  synthetic boolean := (p_data->>'synthetic')::boolean;
  fields jsonb := coalesce(p_data->'fields','{}') - array['account_id','agent','contact','synthetic'];
  rep uuid;
  link public.calltools_contacts%rowtype;
  lead public.hot_leads%rowtype;
  matches uuid[];
  candidate uuid;
  reason text;
  prior_status text;
  incoming_phone text := nullif(regexp_replace(coalesce(fields->>'phone',''),'[^0-9]','','g'),'');
  incoming_email text := lower(nullif(trim(fields->>'email'),''));
  business text := nullif(trim(fields->>'business_name'),'');
  owner_name text := nullif(trim(concat_ws(' ',fields->>'first_name',fields->>'last_name')),'');
  callback timestamptz := (fields->>'callback')::timestamptz;
  source text := coalesce(nullif(fields->>'lead_source',''),'CallTools' || coalesce(' campaign '||(p_data->>'campaign'),''));
  hold boolean := (p_data->>'suppressed')::boolean;
begin
  if p_account is null or p_event is null or p_account<=0 or p_event<=0 then raise exception 'Invalid event identity.'; end if;
  -- A short transaction orders imports that may share a phone/email under different external IDs.
  perform pg_advisory_xact_lock(hashtextextended('pac.calltools.'||p_account::text,0));
  select status into prior_status from public.calltools_sync_events where account_id=p_account and event_id=p_event for update;
  if prior_status is not null and prior_status<>'failed' then return prior_status; end if;
  if p_data is null then
    if prior_status='failed' then return public.crm_calltools_receipt(p_account,p_event,'ignored','not_selected'); end if;
    return 'ignored';
  end if;
  if contact is null or contact<=0 or occurred is null or length(trim(coalesce(agent,''))) not between 1 and 160
    or synthetic is null or hold is null or jsonb_typeof(fields) is distinct from 'object' then raise exception 'Invalid source data.'; end if;
  select * into link from public.calltools_contacts where account_id=p_account and contact_id=contact for update;
  if link.last_event is not null and (occurred,p_event)<=(link.last_occurred_at,link.last_event) then
    return public.crm_calltools_receipt(p_account,p_event,'ignored','older_event',agent,contact);
  end if;
  if hold or link.suppressed then
    insert into public.calltools_contacts(account_id,contact_id,lead_id,agent_id,last_event,last_occurred_at,suppressed)
      values(p_account,contact,link.lead_id,agent,p_event,occurred,true)
      on conflict(account_id,contact_id) do update set suppressed=true,last_event=p_event,last_occurred_at=occurred;
    if link.lead_id is not null then
      -- Clear only a still-active callback previously supplied by this integration.
      update public.hot_leads set next_follow_up_date=null,follow_up_status='pending' where id=link.lead_id and archived_at is null
        and converted_at is null and not sales_lost and not sales_review and next_follow_up_date=(link.details->>'callback')::timestamptz;
    end if;
    return public.crm_calltools_receipt(p_account,p_event,'suppressed','contact_restricted',agent,contact);
  end if;

  select m.rep_id into rep from public.calltools_agent_map m join public.profiles p on p.id=m.rep_id
    where m.account_id=p_account and m.agent_id=agent and p.role='rep' and p.is_active for share of m,p;
  if rep is null then return public.crm_calltools_receipt(p_account,p_event,'failed','agent_unmapped',agent,contact); end if;
  if business is null or (incoming_phone is null and incoming_email is null) then
    return public.crm_calltools_receipt(p_account,p_event,'failed','missing_identity',agent,contact);
  end if;
  -- US country code is optional. Retain longer international numbers in full.
  if incoming_phone ~ '^1[0-9]{10}$' then incoming_phone:=substr(incoming_phone,2); end if;
  select array_agg(l.id) into matches from public.hot_leads l where
    (incoming_email is not null and lower(trim(l.email))=incoming_email)
    or (incoming_phone is not null and regexp_replace(regexp_replace(l.phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1')=incoming_phone)
    or lower(trim(l.business_name))=lower(business);
  if cardinality(matches)>1 or (link.lead_id is not null and cardinality(matches)=1 and link.lead_id<>matches[1]) then
    reason:='ambiguous_contact';
  elsif link.last_event is not null and link.lead_id is null then reason:='previous_lead_removed';
  elsif exists(select from public.deals d where lower(trim(d.business_name))=lower(business)
    or lower(trim(d.email))=incoming_email or regexp_replace(regexp_replace(d.phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1')=incoming_phone) then
    reason:='existing_deal';
  end if;
  if reason is not null then return public.crm_calltools_receipt(p_account,p_event,'failed',reason,agent,contact); end if;

  candidate := coalesce(link.lead_id,matches[1]);
  if candidate is not null then
    select * into lead from public.hot_leads where id=candidate for update;
    if lead.id is null or lead.archived_at is not null or lead.converted_at is not null or lead.sales_review or lead.sales_lost
      or exists(select from public.crm_cleanup_linked_deals(array[candidate])) then reason:='lead_closed_or_linked';
    elsif lead.assigned_rep_id<>rep or coalesce(lead.owner_profile_id,rep)<>rep then reason:='ownership_conflict';
    elsif lead.sales_test<>synthetic then reason:='test_scope_conflict';
    elsif lower(coalesce(lead.outcome_tag,'')) ~ '(do[ -]?not[ -]?(call|contact|text|email)|opt[ -]?out|dnc|unsubscrib)' then reason:='crm_contact_restricted';
    elsif link.lead_id is null and (lower(trim(lead.business_name))<>lower(business) or not (
      coalesce(lower(trim(lead.email))=incoming_email,false) or coalesce(
        regexp_replace(regexp_replace(lead.phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1')=incoming_phone,false)
    )) then reason:='identity_needs_review';
    elsif exists(select from public.calltools_contacts c where c.lead_id=candidate and (c.account_id,c.contact_id)<>(p_account,contact)) then
      reason:='identity_already_linked';
    end if;
    if reason is not null then return public.crm_calltools_receipt(p_account,p_event,'failed',reason,agent,contact); end if;
    -- Preserve a callback the rep changed or completed after the previous sync.
    if lead.next_follow_up_date is distinct from (link.details->>'callback')::timestamptz then callback:=lead.next_follow_up_date; end if;
    update public.hot_leads l set
      business_name=business,owner_name=coalesce(nullif(trim(concat_ws(' ',fields->>'first_name',fields->>'last_name')),''),l.owner_name),
      phone=coalesce(fields->>'phone',l.phone),email=coalesce(fields->>'email',l.email),industry=coalesce(fields->>'industry',l.industry),
      monthly_revenue=coalesce((fields->>'monthly_revenue')::numeric,l.monthly_revenue),fico=coalesce((fields->>'fico')::integer,l.fico),
      positions=coalesce((fields->>'positions')::integer,l.positions),requested_amount=coalesce((fields->>'requested_amount')::numeric,l.requested_amount),
      time_in_business_months=coalesce((fields->>'time_in_business_months')::integer,l.time_in_business_months),state=coalesce(fields->>'state',l.state),
      notes=case when nullif(l.notes,'') is null or l.notes=link.details->>'notes' then coalesce(fields->>'notes',l.notes) else l.notes end,
      next_follow_up_date=callback,follow_up_status=case when callback is not null then 'scheduled'::public.follow_up_status
        when l.next_follow_up_date is not null then 'pending'::public.follow_up_status else l.follow_up_status end,updated_at=now()
      where l.id=candidate;
  else
    insert into public.hot_leads(business_name,owner_name,phone,email,industry,monthly_revenue,fico,positions,requested_amount,
      time_in_business_months,state,notes,assigned_rep_id,owner_profile_id,sales_source,sales_test,next_follow_up_date,follow_up_status)
    values(business,coalesce(owner_name,''),coalesce(fields->>'phone',''),coalesce(fields->>'email',''),fields->>'industry',
      (fields->>'monthly_revenue')::numeric,(fields->>'fico')::integer,(fields->>'positions')::integer,(fields->>'requested_amount')::numeric,
      (fields->>'time_in_business_months')::integer,fields->>'state',fields->>'notes',rep,rep,source,synthetic,callback,
      case when callback is null then 'pending'::public.follow_up_status else 'scheduled'::public.follow_up_status end)
    returning id into candidate;
  end if;

  insert into public.calltools_contacts(account_id,contact_id,lead_id,agent_id,last_event,last_occurred_at,details)
    values(p_account,contact,candidate,agent,p_event,occurred,jsonb_strip_nulls(fields||jsonb_build_object('campaign',p_data->'campaign')))
    on conflict(account_id,contact_id) do update set agent_id=excluded.agent_id,last_event=excluded.last_event,last_occurred_at=excluded.last_occurred_at,
      details=excluded.details;
  return public.crm_calltools_receipt(p_account,p_event,'applied',null,agent,contact);
end $$;
revoke all on function public.crm_calltools_map(bigint,text,uuid),public.crm_calltools_receipt(bigint,bigint,text,text,text,bigint),
  public.crm_calltools_failure(bigint,bigint,text),public.crm_calltools_apply(bigint,bigint,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.crm_calltools_map(bigint,text,uuid) to authenticated;
grant execute on function public.crm_calltools_failure(bigint,bigint,text),public.crm_calltools_apply(bigint,bigint,jsonb) to service_role;
commit;
