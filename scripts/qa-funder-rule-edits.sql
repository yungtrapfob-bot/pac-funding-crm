-- Disposable QA only. All synthetic fixtures and edits roll back.
begin;
set local plpgsql.check_asserts = on;
insert into auth.users(id) values ('b0050000-0000-4000-9000-000000000001'),('b0050000-0000-4000-9000-000000000002');
insert into public.profiles (id,full_name,email,role) values
  ('b0050000-0000-4000-9000-000000000001','Synthetic Reviewer','rule-reviewer@example.test','admin'),
  ('b0050000-0000-4000-9000-000000000002','Synthetic Rep','rule-rep@example.test','rep');
insert into public.funder_master(id,funder_name,matrix_row,max_funding,min_fico,is_active) values (
  'b0050000-0000-4000-9000-000000000003','Synthetic program 005',
  '{"Max Funding":"1st: $20k / 2nd: $50k","Defaults":"Source rule","Min FICO":"Unknown"}',50000,0,true);
insert into public.funder_submission_configs(funder_key,funder_name,is_active)
  values ('synthetic-program-005','Synthetic program 005',false);

set local role authenticated;
select set_config('request.jwt.claim.sub','b0050000-0000-4000-9000-000000000001',true);
do $$
declare
  id_value constant uuid := 'b0050000-0000-4000-9000-000000000003';
  initial public.funder_master%rowtype;
  revised public.funder_master%rowtype;
begin
  select * into strict initial from public.funder_master where id=id_value;
  perform public.crm_save_funder_guideline(id_value,initial.updated_at,
    '{"max_funding":45000,"min_fico":650,"guideline_overrides":{"Max Funding":"$45,000","Min FICO":"650","Defaults":"Updated rule","Side-by-Side":"Yes"},"inherit_limits":[]}',
    'Synthetic updated guidelines');
  select * into strict revised from public.funder_master where id=id_value;
  assert revised.max_funding=45000 and revised.min_fico=650 and revised.is_active;
  assert revised.matrix_row=initial.matrix_row;
  assert revised.guideline_overrides->>'Defaults'='Updated rule';
  assert (select is_active=false from public.funder_submission_configs where funder_key='synthetic-program-005');
  begin
    perform public.crm_save_funder_guideline(id_value,initial.updated_at,'{}','Synthetic stale save');
    raise exception using errcode='XX000',message='Stale write accepted';
  exception when raise_exception then
    if sqlerrm <> 'The guideline changed. Reopen the editor and try again.' then raise; end if;
  end;
  -- Persist the older client's fields while retaining expanded rules on rollback.
  perform public.crm_save_funder_guideline(id_value,revised.updated_at,'{"guideline_overrides":{"Terms":"Weekly"}}','Legacy form');
  select * into strict revised from public.funder_master where id=id_value;
  assert revised.guideline_overrides->>'Defaults'='Updated rule';
  assert revised.guideline_overrides->>'Terms'='Weekly';
  perform public.crm_save_funder_guideline(id_value,revised.updated_at,
    '{"guideline_overrides":{"Terms":"Weekly"},"inherit_limits":["max_funding","min_fico"]}',
    'Restore imported limits');
  select * into strict revised from public.funder_master where id=id_value;
  assert revised.max_funding=50000 and revised.min_fico=0;
  assert revised.guideline_overrides='{"Terms":"Weekly"}'::jsonb and revised.matrix_row=initial.matrix_row;
  assert (select count(*) from public.funder_guideline_history where funder_id=id_value)=3;
  assert (select previous_guideline->>'max_funding' from public.funder_guideline_history where funder_id=id_value order by id limit 1)::numeric=50000;
  perform set_config('request.jwt.claim.sub','b0050000-0000-4000-9000-000000000002',true);
  begin
    perform public.crm_save_funder_guideline(id_value,revised.updated_at,'{}','Synthetic rep edit');
    raise exception using errcode='XX000',message='Rep write accepted';
  exception when raise_exception then
    if sqlerrm <> 'Admin access required.' then raise; end if;
  end;
end $$;
rollback;
