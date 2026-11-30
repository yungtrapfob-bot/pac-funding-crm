begin;

create or replace function public.crm_save_funder_guideline(
  target_id uuid, expected_updated_at timestamptz, guideline jsonb, source_note text
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  previous public.funder_master%rowtype;
  saved public.funder_master%rowtype;
  proposed public.funder_master%rowtype;
  normalized_name text;
  imported_limits jsonb;
  restore_limits jsonb := coalesce(guideline->'inherit_limits','[]'::jsonb);
  limit_field text;
  valid_limit_fields constant text[] := array['min_monthly_revenue','min_time_in_business_months','min_fico','max_funding'];
begin
  if public.crm_role() is distinct from 'admin' then
    raise exception 'Admin access required.';
  end if;
  if jsonb_typeof(guideline) is distinct from 'object'
     or length(trim(coalesce(source_note, ''))) not between 1 and 1000 then
    raise exception 'Provide a guideline and identify the source of the change.';
  end if;
  if target_id is null then
    proposed.funder_name := trim(guideline->>'funder_name');
    normalized_name := trim(both '-' from regexp_replace(lower(proposed.funder_name), '[^a-z0-9]+', '-', 'g'));
    if coalesce(length(normalized_name), 0) = 0 or length(proposed.funder_name) > 150 then
      raise exception 'Enter a valid funder or program name.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(normalized_name, 24795));
    if exists (
      select from public.funder_master m
      where trim(both '-' from regexp_replace(lower(m.funder_name), '[^a-z0-9]+', '-', 'g')) = normalized_name
    ) or exists (
      select from public.funder_submission_configs c where c.funder_key = normalized_name
    ) then
      raise exception 'That name matches an existing funder or submission configuration.';
    end if;
    insert into public.funder_master (funder_name, matrix_row, is_active)
      values (proposed.funder_name, '{}'::jsonb, false)
      returning id into target_id;
  else
    select * into previous from public.funder_master where id = target_id for update;
    if not found or previous.updated_at is distinct from expected_updated_at then
      raise exception 'The guideline changed. Reopen the editor and try again.';
    end if;
  end if;

  if jsonb_typeof(restore_limits) is distinct from 'array' then
    raise exception 'Invalid source limit selection.';
  end if;
  if exists (select from jsonb_array_elements_text(restore_limits) f(name)
             where name is null or not name=any(valid_limit_fields)) then
    raise exception 'Invalid source limit selection.';
  end if;
  proposed := jsonb_populate_record(previous, guideline);
  if jsonb_array_length(restore_limits)>0 then
    -- The first audited pre-edit image retains the imported scalar, including
    -- deliberate nulls on complex source rules. New programs have no baseline.
    select coalesce(h.previous_guideline,'{}'::jsonb) into imported_limits
    from public.funder_guideline_history h where h.funder_id=target_id
    order by h.id limit 1;
    imported_limits := coalesce(imported_limits, to_jsonb(previous), '{}'::jsonb);
    for limit_field in select jsonb_array_elements_text(restore_limits) loop
      proposed := jsonb_populate_record(proposed,jsonb_build_object(limit_field,imported_limits->limit_field));
    end loop;
  end if;
  -- Older app versions do not render the expanded fields. Do not clear those
  -- saved overrides when a legacy form posts the older set of fields.
  if not (guideline ? 'inherit_limits') and previous.id is not null then
    proposed.guideline_overrides :=
      (coalesce(previous.guideline_overrides,'{}'::jsonb) - array[
        'Min Funding','Min Monthly Rev (Trucking/Construction)','Max NSFs/Neg Days','Min Deposits/Month',
        'Statement Months Required','Statement Months (NY/CA)','Buy Rate (20+ wks)','Buy Rate (<20 wks)',
        'Max Term (Days)','Max Term (Weeks)','Early Payoff','Pricing','Terms','Commissions'
      ]) || coalesce(proposed.guideline_overrides,'{}'::jsonb);
  end if;
  if jsonb_typeof(proposed.guideline_overrides) is distinct from 'object'
     or proposed.guideline_overrides - array[
       'Min Funding', 'Min Monthly Rev (Trucking/Construction)', 'Max NSFs/Neg Days',
       'Min Deposits/Month', 'Statement Months Required', 'Statement Months (NY/CA)',
       'Buy Rate (20+ wks)', 'Buy Rate (<20 wks)', 'Max Term (Days)', 'Max Term (Weeks)',
       'Early Payoff', 'Pricing', 'Terms', 'Commissions', 'Defaults', 'Side-by-Side', 'Additional Notes (AA)',
       'Min Monthly Rev', 'Min Time in Biz (Months)', 'Min FICO', 'Max Funding'
     ] <> '{}'::jsonb
     or exists (
       select from jsonb_each(proposed.guideline_overrides) as entry
       where jsonb_typeof(entry.value) <> 'string' or length(entry.value #>> '{}') > 1000
     )
     or proposed.is_active is null
     or proposed.min_monthly_revenue < 0 or proposed.max_funding < 0
     or proposed.min_time_in_business_months not between 0 and 1200
     or (proposed.min_fico not between 300 and 850
       and proposed.min_fico is distinct from previous.min_fico
       and not (restore_limits ? 'min_fico')) then
    raise exception 'Check the numeric limits and supplemental guideline values.';
  end if;

  update public.funder_master set
    is_active = proposed.is_active,
    positions = proposed.positions,
    states = proposed.states,
    min_monthly_revenue = proposed.min_monthly_revenue,
    min_time_in_business_months = proposed.min_time_in_business_months,
    min_fico = proposed.min_fico,
    max_funding = proposed.max_funding,
    payment_frequency = proposed.payment_frequency,
    required_docs = proposed.required_docs,
    industry_yes = proposed.industry_yes,
    industry_maybe = proposed.industry_maybe,
    industry_no = proposed.industry_no,
    notes = proposed.notes,
    guideline_overrides = proposed.guideline_overrides,
    updated_at = clock_timestamp()
  where id = target_id returning * into saved;

  insert into public.funder_guideline_history(funder_id, changed_by, source_note, previous_guideline, saved_guideline)
    values (
      target_id, auth.uid(), trim(source_note),
      case when previous.id is not null then to_jsonb(previous) - 'matrix_row' end,
      to_jsonb(saved) - 'matrix_row'
    );
  return target_id;
end;
$$;

revoke all on function public.crm_save_funder_guideline(uuid,timestamptz,jsonb,text) from public, anon, authenticated;
grant execute on function public.crm_save_funder_guideline(uuid,timestamptz,jsonb,text) to authenticated;

commit;
