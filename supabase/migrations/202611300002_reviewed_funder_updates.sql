begin;

alter table public.processing_funder_responses
  add column reviewed_kind text check (reviewed_kind in (
    'approval', 'decline', 'acknowledged', 'underwriting', 'documents_requested',
    'stipulations', 'contract_sent', 'funding_confirmation'
  )),
  add column reviewed_details text check (length(reviewed_details) <= 350),
  add column reviewed_origination_fee numeric(12,2) check (reviewed_origination_fee >= 0);

alter function public.crm_review_funder_response(uuid,uuid,text,jsonb)
  rename to crm_apply_funder_response_offer;
revoke all on function public.crm_apply_funder_response_offer(uuid,uuid,text,jsonb) from public, anon, authenticated;

create function public.crm_review_funder_response(response_id uuid, submission_id uuid, decision text, terms jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  response_status text;
  details text := nullif(trim(terms->>'reviewedDetails'), '');
  fee numeric(12,2) := (terms->>'originationFee')::numeric;
begin
  if public.crm_role() is distinct from 'admin' then raise exception 'Admin access required.'; end if;
  select status into response_status from public.processing_funder_responses where id=response_id for update;
  if not found then raise exception 'Response unavailable.'; end if;
  if response_status <> 'review' then return; end if;
  if decision in ('approval', 'decline', 'dismiss') then
    perform public.crm_apply_funder_response_offer(response_id, submission_id, decision, terms);
    if decision <> 'dismiss' then
      update public.processing_funder_responses set reviewed_kind=decision,
        reviewed_origination_fee=case when decision='approval' then fee end where id=response_id;
    end if;
    return;
  end if;
  if decision is null or decision not in (
    'acknowledged', 'underwriting', 'documents_requested', 'stipulations', 'contract_sent', 'funding_confirmation'
  ) then raise exception 'Select a supported response type.'; end if;
  if details is null or length(details) > 350 then raise exception 'Enter a short description of the verified update.'; end if;
  perform id from public.funder_submission_logs where id=submission_id and status='sent';
  if not found then raise exception 'Select a confirmed submission.'; end if;
  update public.processing_funder_responses set status='applied', reviewed_at=now(), reviewed_by=auth.uid(),
    final_submission=submission_id, reviewed_kind=decision, reviewed_details=details where id=response_id;
end;
$$;

revoke all on function public.crm_review_funder_response(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.crm_review_funder_response(uuid,uuid,text,jsonb) to authenticated;

commit;
