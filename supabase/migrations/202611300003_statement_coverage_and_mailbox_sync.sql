begin;
alter table public.crm_sales_events add column verified_statement_months integer
  check (verified_statement_months is null or (verified_statement_months between 1 and 24 and kind='application_completed'));

-- Historical reviews from this RPC wrote both timestamps in the same transaction.
-- Attachment-only milestones have no verified month count.
update public.crm_sales_events e set verified_statement_months =
  substring(e.note from '^([0-9]{1,2}) statement months verified')::integer
from public.deals d where d.id=e.deal_id and e.kind='application_completed'
  and e.occurred_at=d.application_reviewed_at
  and e.note ~ '^([0-9]{1,2}) statement months verified( · Approved exception: .+)?$'
  and substring(e.note from '^([0-9]{1,2})')::integer between 1 and 24;

create or replace function public.crm_confirm_application_documents(target_deal_id uuid, months integer, exception_note text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals%rowtype;
  role_name text := public.crm_role();
begin
  if role_name is null or role_name not in ('admin','rep') then raise exception 'Active CRM account required.'; end if;
  select * into d from public.deals where id=target_deal_id for update;
  if not found or d.archived_at is not null or d.sales_lost
    or d.current_stage::text in ('Funded','Killed','KIF')
    or (role_name<>'admin' and d.assigned_rep_id is distinct from auth.uid())
    then raise exception 'Deal is unavailable for document review.'; end if;
  if not d.application_review_required or d.application_reviewed_at is not null then return; end if;
  if months is null or months not between 1 and 24 or length(coalesce(exception_note,''))>500 then
    raise exception 'Enter the number of verified statement months.';
  end if;
  if months<4 and (role_name<>'admin' or nullif(trim(exception_note),'') is null) then
    raise exception 'Four statement months are required unless an admin records an exception.';
  end if;
  if 2 <> (select count(distinct f.file_type) from public.deal_files f
    join storage.objects o on o.bucket_id='deal-files' and o.name=f.path
    where f.deal_id=d.id and f.file_type in ('application','statement')) then
    raise exception 'Attach an application and bank statements before confirming review.';
  end if;
  update public.deals set application_reviewed_at=now() where id=d.id;
  insert into public.crm_sales_events(deal_id,kind,actor_id,origin_id,assigned_id,closer_id,processor_id,stage,verified_statement_months,note)
  values(d.id,'application_completed',auth.uid(),coalesce(d.owner_profile_id,d.assigned_rep_id),
    d.assigned_rep_id,d.closer_rep_id,d.sales_processor_id,'processing',months,
    concat_ws(' · ',format('%s statement months verified',months),
      case when months<4 then 'Approved exception: ' || trim(exception_note) end));
end;
$$;
revoke all on function public.crm_confirm_application_documents(uuid,integer,text) from public, anon, authenticated;
grant execute on function public.crm_confirm_application_documents(uuid,integer,text) to authenticated;

create table public.processing_mailbox_sync (
  stream text primary key,
  revision bigint not null default 0,
  cursor jsonb,
  updated_at timestamptz not null default now()
);
alter table public.processing_mailbox_sync enable row level security;
revoke all on public.processing_mailbox_sync from public, anon, authenticated, service_role;
grant select on public.processing_mailbox_sync to service_role;

-- Save proposals and their cursor together. Concurrent imports may replay a
-- page, but cannot advance past a page whose writes failed.
create function public.crm_commit_gmail_page(stream_key text, expected_revision bigint,
  next_cursor jsonb, proposals jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare current_revision bigint; inserted integer;
begin
  if stream_key is null or length(stream_key) not between 1 and 300
    or expected_revision is null or expected_revision < 0
    or jsonb_typeof(next_cursor) is distinct from 'object'
    or jsonb_typeof(proposals) is distinct from 'array' or jsonb_array_length(proposals)>100 then
    raise exception 'Invalid mailbox page.';
  end if;
  insert into public.processing_mailbox_sync(stream) values (stream_key) on conflict do nothing;
  select revision into current_revision from public.processing_mailbox_sync where stream=stream_key for update;
  if current_revision<>expected_revision then raise exception 'Mailbox progress changed. Import again.'; end if;
  insert into public.processing_funder_responses(provider,external_id,sender,subject,excerpt,proposed_submission,confidence,proposal)
    select 'gmail',r.external_id,r.sender,r.subject,r.excerpt,r.proposed_submission,r.confidence,r.proposal
    from jsonb_to_recordset(proposals) as r(external_id text,sender text,subject text,excerpt text,proposed_submission uuid,confidence text,proposal jsonb)
    on conflict(provider,external_id) do nothing;
  get diagnostics inserted = row_count;
  update public.processing_mailbox_sync set cursor=next_cursor,revision=revision+1,updated_at=now() where stream=stream_key;
  return inserted;
end $$;
revoke all on function public.crm_commit_gmail_page(text,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.crm_commit_gmail_page(text,bigint,jsonb,jsonb) to service_role;
commit;
