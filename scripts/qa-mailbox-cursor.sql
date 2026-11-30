-- Run on a synthetic database after the activation migrations.
begin;
set local plpgsql.check_asserts = on;
set local role service_role;
do $$
declare
  stream text := 'qa-' || gen_random_uuid()::text;
  results jsonb;
  checkpoint jsonb := '{"phase":"history","historyId":"123"}';
begin
  results := jsonb_build_array(jsonb_build_object('external_id',stream,'sender','qa@example.test',
    'subject','Synthetic','excerpt','Synthetic','confidence','manual','proposal','{}'::jsonb));
  assert public.crm_commit_gmail_page(stream,0,checkpoint,results)=1;
  assert public.crm_commit_gmail_page(stream,1,checkpoint,results)=0;
  begin
    perform public.crm_commit_gmail_page(stream,0,checkpoint,'[]');
    raise exception 'Stale writer accepted' using errcode='XX000';
  exception when raise_exception then
    if sqlerrm <> 'Mailbox progress changed. Import again.' then raise; end if;
  end;
  begin
    perform public.crm_commit_gmail_page(stream,2,checkpoint,'[{}]');
    raise exception 'Invalid row accepted';
  exception when not_null_violation then null;
  end;
  assert (select revision=2 and cursor=checkpoint from public.processing_mailbox_sync where processing_mailbox_sync.stream=(results->0->>'external_id'));
end $$;
rollback;
