-- Read-only before the CallTools migration.
select 'Lead lifecycle and ownership dependencies' as check_name,
  case when to_regprocedure('public.crm_role()') is not null
    and to_regprocedure('public.crm_cleanup_linked_deals(uuid[])') is not null
    and (select count(*) from information_schema.columns where table_schema='public' and table_name='hot_leads'
      and column_name in ('owner_profile_id','assigned_rep_id','sales_lost','sales_review','converted_at','sales_test','next_follow_up_date'))=7
    and exists (select from pg_trigger where tgrelid=to_regclass('public.hot_leads') and tgfoid=to_regprocedure('public.crm_sales_lead_created()')
      and not tgisinternal and tgenabled<>'D') then 'PASS' else 'FAIL' end as status
union all
select 'CallTools migration unapplied',
  case when to_regclass('public.calltools_agent_map') is null and to_regclass('public.calltools_contacts') is null
    and to_regclass('public.calltools_sync_events') is null and to_regprocedure('public.crm_calltools_apply_lead(bigint,bigint,jsonb)') is null then 'PASS' else 'FAIL' end;
