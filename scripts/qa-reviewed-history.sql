-- Disposable CRM only. Exercise the normal document and underwriting roles in
-- a rollback-only transaction; the service key is unnecessary for reviews.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  reviewer uuid := gen_random_uuid(); rep uuid := gen_random_uuid(); example uuid := gen_random_uuid();
  ver timestamptz; evidence_ver timestamptz;
  findings jsonb := '{"defaults":"absent","bankruptcies":"absent","liens_judgments":"absent","felonies":"absent"}';
begin
  insert into auth.users(id) values(reviewer),(rep);
  insert into public.profiles(id,full_name,email,role) values(reviewer,'Test Admin',reviewer||'@example.test','admin'),
    (rep,'Test Rep',rep||'@example.test','rep');
  insert into public.deals(id,business_name,owner_name,email,phone,assigned_rep_id,sales_test)
    values(example,'Synthetic review fixture','Synthetic','example@example.test','5550100',rep,true);
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  set local role authenticated;
  perform public.crm_save_processing_underwriting(example,null,'{"state":"CA","positions":0}');
  select reviewed_at into strict ver from public.processing_underwriting where deal_id=example;
  perform public.crm_review_processing_history(example,ver,null,findings,'Synthetic verification fixture');
  select history_recorded_at into strict evidence_ver from public.processing_underwriting
    where deal_id=example and history_for_review=reviewed_at and adverse_history=findings and history_recorded_by=reviewer;
  begin
    perform public.crm_review_processing_history(example,ver,null,findings,'Stale');
    raise exception 'Stale form accepted' using errcode='XX000';
  exception when raise_exception then if sqlerrm not like 'Underwriting or background review changed.%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',rep::text,true);
  assert not exists(select from public.processing_underwriting where deal_id=example);
  begin
    perform public.crm_review_processing_history(example,ver,evidence_ver,findings,'Not permitted');
    raise exception 'Rep write accepted' using errcode='XX000';
  exception when raise_exception then if sqlerrm <> 'Admin access required.' then raise; end if; end;
  reset role;
  assert not exists(select from public.commissions where deal_id=example);
end $$;
rollback;
