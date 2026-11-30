begin;
alter table public.processing_underwriting
  add column adverse_history jsonb,
  add column history_for_review timestamptz,
  add column history_recorded_at timestamptz,
  add column history_recorded_by uuid references public.profiles(id),
  add column history_source text;

create function public.crm_review_processing_history(target_deal uuid, underwriting_version timestamptz,
  prior_version timestamptz, findings jsonb, evidence_source text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_review public.processing_underwriting%rowtype;
  keys text[] := array['defaults','bankruptcies','liens_judgments','felonies'];
begin
  if public.crm_role() is distinct from 'admin' then raise exception 'Admin access required.'; end if;
  if jsonb_typeof(findings) is distinct from 'object' or not (findings ?& keys) or findings - keys <> '{}'::jsonb
    or exists(select from jsonb_each_text(findings) where value is null or value not in ('unknown','absent','present'))
    or length(trim(coalesce(evidence_source,''))) not between 1 and 350 then
    raise exception 'Review each finding and identify its source.';
  end if;
  perform id from public.deals where id=target_deal and archived_at is null and not sales_lost
    and current_stage::text not in ('Funded','Killed','KIF') for update;
  if not found then raise exception 'Deal is closed or unavailable.'; end if;
  select * into current_review from public.processing_underwriting where deal_id=target_deal for update;
  if not found or current_review.reviewed_at is distinct from underwriting_version
    or current_review.history_recorded_at is distinct from prior_version then
    raise exception 'Underwriting or background review changed. Refresh and review the current evidence.';
  end if;
  update public.processing_underwriting set adverse_history=findings,history_source=trim(evidence_source),
    history_for_review=reviewed_at, history_recorded_at=clock_timestamp(),history_recorded_by=auth.uid()
  where deal_id=target_deal;
end $$;
revoke all on function public.crm_review_processing_history(uuid,timestamptz,timestamptz,jsonb,text) from public,anon,authenticated;
grant execute on function public.crm_review_processing_history(uuid,timestamptz,timestamptz,jsonb,text) to authenticated;
commit;
