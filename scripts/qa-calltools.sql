-- Disposable test database only. All synthetic writes are rolled back.
begin;
set local plpgsql.check_asserts=on;
insert into auth.users(id) values
 ('cc100010-0000-4000-8000-000000000001'),('cc100010-0000-4000-8000-000000000002'),('cc100010-0000-4000-8000-000000000003');
insert into public.profiles(id,full_name,email,role) values
 ('cc100010-0000-4000-8000-000000000001','Integration admin','ct-admin@example.test','admin'),
 ('cc100010-0000-4000-8000-000000000002','Integration opener','ct-rep@example.test','rep'),
 ('cc100010-0000-4000-8000-000000000003','Integration other rep','ct-other@example.test','rep');

do $$ begin
  assert not has_function_privilege('anon','public.crm_calltools_apply(bigint,bigint,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.crm_calltools_apply(bigint,bigint,jsonb)','execute');
  assert not has_table_privilege('authenticated','public.calltools_agent_map','INSERT,UPDATE,DELETE');
  assert not has_function_privilege('service_role','public.crm_calltools_map(bigint,text,uuid)','execute');
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','cc100010-0000-4000-8000-000000000002',true);
do $$ begin
  begin
    perform public.crm_calltools_map(4,'agent-1','cc100010-0000-4000-8000-000000000002');
    raise exception 'Rep mapped a dialer agent' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Administrator required.'; end;
end $$;
select set_config('request.jwt.claim.sub','cc100010-0000-4000-8000-000000000001',true);
select public.crm_calltools_map(4,'agent-1','cc100010-0000-4000-8000-000000000002');
select public.crm_calltools_map(4,'agent-2','cc100010-0000-4000-8000-000000000003');
reset role;

do $$
declare
  fields jsonb := '{"business_name":"QA Hot List Supply","first_name":"Synthetic","last_name":"Owner","phone":"+15555550111","email":"ct-synthetic@example.test",
    "monthly_revenue":45000.55,"fico":650,"positions":2,"requested_amount":30000,"time_in_business_months":30,
    "state":"CA","city":"Example","website":"https://example.test","notes":"Source note","callback":"2028-03-01T18:00:00Z"}';
  payload jsonb := jsonb_build_object('contact',15,'agent','agent-1','synthetic',true,'campaign',125,'suppressed',false,
    'occurred_at','2026-11-30T09:00:00Z','fields',fields);
  lid uuid;
begin
  assert public.crm_calltools_apply(4,9,null)='ignored';
  assert not exists(select from public.calltools_sync_events where account_id=4 and event_id=9);
  assert public.crm_calltools_apply(4,10,payload || '{"agent":"agent-unmapped"}')='failed';
  assert (select reason='agent_unmapped' from public.calltools_sync_events where account_id=4 and event_id=10);
  assert public.crm_calltools_apply(4,10,payload)='applied';
  assert public.crm_calltools_apply(4,10,payload)='applied';
  select lead_id into strict lid from public.calltools_contacts where account_id=4 and contact_id=15;
  assert (select assigned_rep_id=owner_profile_id and owner_profile_id='cc100010-0000-4000-8000-000000000002' and sales_test
    and next_follow_up_date='2028-03-01T18:00:00Z' and follow_up_status='scheduled' and monthly_revenue=45000.55 and positions=2
    and requested_amount=30000 and fico=650 and time_in_business_months=30 and notes='Source note' from public.hot_leads where id=lid);
  assert (select count(*)=1 from public.crm_sales_events where lead_id=lid and kind='lead_created');
  assert (select count(*)=1 from public.hot_leads where business_name='QA Hot List Supply');
  assert (select attempts=2 from public.calltools_sync_events where account_id=4 and event_id=10);

  assert public.crm_calltools_failure(4,10,'provider_unavailable')='applied';
  assert public.crm_calltools_apply(4,11,payload||'{"agent":"agent-2"}')='failed';
  assert (select reason='ownership_conflict' from public.calltools_sync_events where event_id=11 and account_id=4);
  assert public.crm_calltools_apply(4,12,payload||'{"synthetic":false}')='failed';
  assert (select reason='test_scope_conflict' from public.calltools_sync_events where event_id=12 and account_id=4);
  update public.hot_leads set next_follow_up_date='2028-03-02T18:00:00Z',notes='Rep note' where id=lid;
  assert public.crm_calltools_apply(4,13,payload || jsonb_build_object('fields',fields||'{"monthly_revenue":55000,"notes":"New source note","callback":"2028-03-03T18:00:00Z"}'))='applied';
  assert (select monthly_revenue=55000 and next_follow_up_date='2028-03-02T18:00:00Z' and notes='Rep note' from public.hot_leads where id=lid);
  assert public.crm_calltools_apply(4,1,payload||'{"occurred_at":"2026-11-29T12:00:00Z"}')='ignored';
  assert public.crm_calltools_apply(4,14,payload||'{"contact":20}')='failed';
  assert (select reason='identity_already_linked' from public.calltools_sync_events where event_id=14 and account_id=4);

  update public.hot_leads set sales_lost=true where id=lid;
  assert public.crm_calltools_apply(4,15,payload)='failed';
  assert (select sales_lost from public.hot_leads where id=lid);
  update public.hot_leads set sales_lost=false,converted_at=now() where id=lid;
  assert public.crm_calltools_apply(4,16,payload)='failed';
  assert (select converted_at is not null from public.hot_leads where id=lid);
  update public.hot_leads set converted_at=null,outcome_tag='Do not call' where id=lid;
  assert public.crm_calltools_apply(4,17,payload)='failed';
  assert (select reason='crm_contact_restricted' from public.calltools_sync_events where event_id=17 and account_id=4);
  update public.hot_leads set outcome_tag=null,next_follow_up_date='2028-03-03T18:00:00Z' where id=lid;
  -- A later REST read can discover DNC even on an older, already applied event.
  assert public.crm_calltools_apply(4,10,payload||'{"suppressed":true}')='suppressed';
  assert public.crm_calltools_apply(4,10,payload||'{"suppressed":true}')='suppressed';
  assert (select last_event=13 and details->>'monthly_revenue'='55000' from public.calltools_contacts where lead_id=lid);
  assert (select count(*)=1 from public.calltools_sync_events where account_id=4 and event_id=10);
  assert public.crm_calltools_apply(4,18,payload||'{"suppressed":true}')='suppressed';
  assert (select next_follow_up_date is null from public.hot_leads where id=lid);
  assert (select suppressed from public.calltools_contacts where lead_id=lid);
  assert public.crm_calltools_apply(4,19,payload)='suppressed';
  assert public.crm_calltools_apply(4,99,payload||'{"occurred_at":"2026-11-29T12:00:00Z"}')='ignored';
  assert public.crm_calltools_apply(4,10,payload)='suppressed';
  assert (select suppressed and last_event=19 from public.calltools_contacts where lead_id=lid);
  assert (select next_follow_up_date is null from public.hot_leads where id=lid);
  assert public.crm_calltools_apply(4,20,payload||'{"contact":44,"suppressed":true}')='suppressed';
  assert not exists(select from public.calltools_contacts where contact_id=44 and lead_id is not null);
  assert (select count(*)=1 from public.crm_sales_events where lead_id=lid and kind='lead_created');
  assert not exists(select from public.commissions where rep_id='cc100010-0000-4000-8000-000000000002');
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','cc100010-0000-4000-8000-000000000003',true);
do $$ begin
  assert not exists(select from public.calltools_sync_events);
  assert not exists(select from public.calltools_agent_map);
  assert not exists(select from public.calltools_contacts);
end $$;
select set_config('request.jwt.claim.sub','cc100010-0000-4000-8000-000000000002',true);
do $$ begin assert (select count(*)=1 from public.calltools_contacts where contact_id=15); end $$;
select set_config('request.jwt.claim.sub','cc100010-0000-4000-8000-000000000001',true);
do $$ begin assert exists(select from public.calltools_sync_events where status='failed'); end $$;
-- The existing authorized cleanup RPC can still delete this synthetic, unconverted lead.
-- The source link retains its hold; delivery cannot recreate or reopen the removed lead.
do $$ declare target uuid; begin
  select lead_id into strict target from public.calltools_contacts where account_id=4 and contact_id=15;
  assert public.crm_sales_manage_leads(array[target],'delete',null)=1;
end $$;
reset role;
do $$ begin
  assert (select lead_id is null and suppressed from public.calltools_contacts where account_id=4 and contact_id=15);
  assert public.crm_calltools_apply(4,200,'{"contact":15,"agent":"agent-1","synthetic":true,"occurred_at":"2026-12-02T12:00:00Z","suppressed":false}')='suppressed';
  assert not exists(select from public.hot_leads where business_name='QA Hot List Supply');
end $$;
rollback;
select 'calltools-hot-list-acceptance-pass' as receipt;
