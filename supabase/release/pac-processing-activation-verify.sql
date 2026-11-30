-- Read-only. Run after the activation migrations.
select 'Guideline history is readable only under RLS and client writes are revoked' as check_name,
  case when exists (
    select 1 from pg_class where oid=to_regclass('public.funder_guideline_history') and relrowsecurity
  ) and exists (
    select 1 from pg_policies where schemaname='public' and tablename='funder_guideline_history'
      and policyname='funder_guideline_history_admin_read'
  ) and has_table_privilege('authenticated','public.funder_guideline_history','SELECT')
    and not has_table_privilege('authenticated','public.funder_guideline_history','INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon','public.funder_guideline_history','SELECT')
    then 'PASS' else 'FAIL' end as status
union all
select 'Guideline and response entry points require an authenticated session and apply admin checks',
  case when has_function_privilege('authenticated','public.crm_save_funder_guideline(uuid,timestamptz,jsonb,text)','EXECUTE')
    and not has_function_privilege('anon','public.crm_save_funder_guideline(uuid,timestamptz,jsonb,text)','EXECUTE')
    and has_function_privilege('authenticated','public.crm_review_funder_response(uuid,uuid,text,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.crm_review_funder_response(uuid,uuid,text,jsonb)','EXECUTE')
    and not has_function_privilege('authenticated','public.crm_apply_funder_response_offer(uuid,uuid,text,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.crm_apply_funder_response_offer(uuid,uuid,text,jsonb)','EXECUTE')
    then 'PASS' else 'FAIL' end
union all
select 'Reviewed fields and guideline overrides exist',
  case when (
    select count(*) from information_schema.columns
    where table_schema='public' and table_name='processing_funder_responses'
      and column_name in ('reviewed_kind','reviewed_details','reviewed_origination_fee')
  )=3 and exists (
    select 1 from information_schema.columns where table_schema='public'
      and table_name='funder_master' and column_name='guideline_overrides'
  ) then 'PASS' else 'FAIL' end
union all
select 'Document review stores verified months and only the importer can commit mailbox pages',
  case when exists (select from information_schema.columns where table_schema='public'
    and table_name='crm_sales_events' and column_name='verified_statement_months')
    and exists (select from pg_class where oid=to_regclass('public.processing_mailbox_sync') and relrowsecurity)
    and not has_table_privilege('authenticated','public.processing_mailbox_sync','SELECT, INSERT, UPDATE, DELETE')
    and not has_table_privilege('anon','public.processing_mailbox_sync','SELECT, INSERT, UPDATE, DELETE')
    and has_function_privilege('service_role','public.crm_commit_gmail_page(text,bigint,jsonb,jsonb)','EXECUTE')
    and not has_function_privilege('authenticated','public.crm_commit_gmail_page(text,bigint,jsonb,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.crm_commit_gmail_page(text,bigint,jsonb,jsonb)','EXECUTE')
    then 'PASS' else 'FAIL' end
union all
select 'Reviewed background evidence is admin-controlled',
  case when has_function_privilege('authenticated','public.crm_review_processing_history(uuid,timestamptz,timestamptz,jsonb,text)','EXECUTE')
    and not has_function_privilege('anon','public.crm_review_processing_history(uuid,timestamptz,timestamptz,jsonb,text)','EXECUTE')
    and not has_table_privilege('authenticated','public.processing_underwriting','UPDATE')
    then 'PASS' else 'FAIL' end;

select count(*) as total, count(*) filter (where is_active) as active,
  count(*) filter (where not is_active) as inactive,
  array_agg(funder_name order by funder_name) filter (where not is_active) as inactive_names
from public.funder_master;
