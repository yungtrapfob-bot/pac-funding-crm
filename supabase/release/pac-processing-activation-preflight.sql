-- Read-only. Run before the activation migrations.
select 'Admin authorization and funder catalog' as check_name,
  case when to_regprocedure('public.crm_role()') is not null
    and to_regclass('public.funder_master') is not null
    and to_regclass('public.funder_submission_configs') is not null
    and exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name='funder_master' and column_name='is_active'
    ) then 'PASS' else 'FAIL' end as status
union all
select 'Existing response workflow',
  case when to_regclass('public.processing_funder_responses') is not null
    and to_regclass('public.funder_submission_logs') is not null
    and to_regprocedure('public.crm_review_funder_response(uuid,uuid,text,jsonb)') is not null
    then 'PASS' else 'FAIL' end
union all
select 'Activation migrations are unapplied',
  case when to_regclass('public.funder_guideline_history') is null
    and to_regclass('public.processing_mailbox_sync') is null
    and to_regprocedure('public.crm_review_processing_history(uuid,timestamptz,timestamptz,jsonb,text)') is null
    and to_regprocedure('public.crm_confirm_application_documents(uuid,integer,text)') is not null
    and to_regprocedure('public.crm_apply_funder_response_offer(uuid,uuid,text,jsonb)') is null
    then 'PASS' else 'FAIL' end;

select count(*) as total, count(*) filter (where is_active) as active,
  count(*) filter (where not is_active) as inactive,
  array_agg(funder_name order by funder_name) filter (where not is_active) as inactive_names
from public.funder_master;
