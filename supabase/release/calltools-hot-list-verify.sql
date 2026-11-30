-- Read-only after the CallTools migration.
select 'Mapped agent, source contact and event protections' as check_name,
  case when (select count(*) from pg_class where oid in (
    to_regclass('public.calltools_agent_map'),to_regclass('public.calltools_contacts'),to_regclass('public.calltools_sync_events')
  ) and relrowsecurity)=3 then 'PASS' else 'FAIL' end as status
union all
select 'Only service role can import or record source failures',
  case when has_function_privilege('service_role','public.crm_calltools_apply(bigint,bigint,jsonb)','EXECUTE')
    and has_function_privilege('service_role','public.crm_calltools_failure(bigint,bigint,text)','EXECUTE')
    and not has_function_privilege('anon','public.crm_calltools_apply(bigint,bigint,jsonb)','EXECUTE')
    and not has_function_privilege('authenticated','public.crm_calltools_apply(bigint,bigint,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.crm_calltools_failure(bigint,bigint,text)','EXECUTE')
    and not has_function_privilege('authenticated','public.crm_calltools_failure(bigint,bigint,text)','EXECUTE')
    then 'PASS' else 'FAIL' end
union all
select 'User mapping changes go through authenticated admin checks',
  case when has_function_privilege('authenticated','public.crm_calltools_map(bigint,text,uuid)','EXECUTE')
    and not has_function_privilege('anon','public.crm_calltools_map(bigint,text,uuid)','EXECUTE')
    and not has_table_privilege('authenticated','public.calltools_agent_map','INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated','public.calltools_sync_events','INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated','public.calltools_contacts','INSERT,UPDATE,DELETE')
    then 'PASS' else 'FAIL' end
union all
select 'Current restriction handling cannot be bypassed through the original import function',
  case when not has_function_privilege('service_role','public.crm_calltools_apply_lead(bigint,bigint,jsonb)','EXECUTE')
    and not has_function_privilege('authenticated','public.crm_calltools_apply_lead(bigint,bigint,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.crm_calltools_apply_lead(bigint,bigint,jsonb)','EXECUTE')
    then 'PASS' else 'FAIL' end;
