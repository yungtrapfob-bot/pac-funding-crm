import { mapCallToolsAgent, retryCallToolsEvent } from '@/actions/calltools';
import { requireRole } from '@/lib/auth';
import { callToolsConfig } from '@/lib/calltools';
import { createClient } from '@/lib/supabase/server';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import Link from 'next/link';

const statuses: Record<string,string> = {
  applied:'Imported', ignored:'Skipped', suppressed:'Contact restricted', failed:'Needs review',
  mapped:'Agent mapping saved', invalid_mapping:'Check the agent ID and active rep',
};
const reasons: Record<string,string> = {
  provider_unavailable:'CallTools read failed. Check provider access and retry.', invalid_source:'Check the event and field mapping in CallTools.',
  import_unavailable:'Database import failed. Check the migration and retry.',agent_unmapped:'Map the CallTools agent to an active rep, then retry.',
  ambiguous_contact:'Multiple CRM identities match. Review the lead records.',previous_lead_removed:'The previously linked lead was deleted.',
  existing_deal:'An existing deal matches this contact.', lead_closed_or_linked:'The lead is closed, converted or awaiting review.',
  ownership_conflict:'The assigned rep or opener differs from the mapping.',test_scope_conflict:'Synthetic and live record designations differ.',
  crm_contact_restricted:'The CRM contact has an opt-out.',identity_needs_review:'Insufficient evidence to link the existing lead.',
  identity_already_linked:'The CRM lead already has a different CallTools identity.',missing_identity:'Business name and an allowed contact channel are required.',
};

export default async function CallToolsAdmin({searchParams}:{searchParams:Promise<{result?:string;page?:string}>}) {
  await requireRole(['admin']);
  const params = await searchParams;
  const page = Math.min(10000,Math.max(1,Math.floor(Number(params.page)) || 1));
  const account = Number(process.env.CALLTOOLS_ACCOUNT_ID);
  let mode: string = 'Disabled';
  try { mode = callToolsConfig(process.env)?.mode ?? mode; } catch { mode = 'Incomplete configuration'; }
  const db = await createClient();
  const [reps,mappings,queue,last] = await Promise.all([
    db.from('profiles').select('id,full_name').eq('role','rep').eq('is_active',true).order('full_name'),
    db.from('calltools_agent_map').select('agent_id,rep_id').eq('account_id',account || -1).order('agent_id'),
    db.from('calltools_sync_events').select('account_id,event_id,agent_id,contact_id,reason,attempts,updated_at',{count:'exact'})
      .eq('account_id',account || -1).eq('status','failed').order('updated_at',{ascending:false}).order('event_id').range((page-1)*25,page*25-1),
    db.from('calltools_sync_events').select('event_id,status,updated_at').eq('account_id',account || -1)
      .order('updated_at',{ascending:false}).limit(1).maybeSingle(),
  ]);
  const failed = [reps,mappings,queue,last].some(result=>result.error);
  return <div className="space-y-3">
    <h1 className="text-xl font-semibold">CallTools Hot List</h1>
    <p className="text-sm">Mode · {mode} {account > 0 && <> · Account {account}</>}</p>
    {params.result && statuses[params.result] && <p role="status">{statuses[params.result]}</p>}
    {failed ? <p role="alert">Integration tables unavailable. Check the migration and access.</p> : <>
      <Card className="space-y-2 p-3"><h2 className="font-semibold">Agent mapping</h2>
        {mappings.data?.map(m => <p key={m.agent_id} className="text-sm">{m.agent_id} · {reps.data?.find(r=>r.id===m.rep_id)?.full_name ?? 'Inactive rep'}</p>)}
        {account > 0 && <form action={mapCallToolsAgent} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="account" value={account}/>
          <label className="text-sm">CallTools agent ID<Input name="agent" maxLength={160} required/></label>
          <label className="text-sm">CRM rep<select className="block rounded border p-2" name="rep" required defaultValue=""><option value="" disabled>Choose rep</option>
            {reps.data?.map(r => <option key={r.id} value={r.id}>{r.full_name}</option>)}</select></label>
          <Button>Save mapping</Button>
        </form>}
      </Card>
      <Card className="space-y-2 p-3"><h2 className="font-semibold">Sync failures · {queue.count ?? 0}</h2>
        {last.data && <p className="text-sm">Last event {last.data.event_id} · {statuses[last.data.status]} · {last.data.updated_at}</p>}
        {queue.data?.map(row => <form key={row.event_id} action={retryCallToolsEvent} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm">
          <p>Event {row.event_id}{row.agent_id && <> · Agent {row.agent_id}</>}{row.contact_id && <> · Contact {row.contact_id}</>} · {row.attempts} attempts · {reasons[row.reason] ?? 'Review the source event.'}</p>
          <input type="hidden" name="account" value={row.account_id}/><input type="hidden" name="event" value={row.event_id}/>
          <Button disabled={!['pilot','live'].includes(mode)}>Retry</Button>
        </form>)}
        {page>1 && <Link className="mr-4 underline" href={'/admin/calltools?page='+(page-1)}>Previous</Link>}
        {(queue.count ?? 0)>page*25 && <Link className="underline" href={'/admin/calltools?page='+(page+1)}>Next</Link>}
      </Card>
    </>}
  </div>;
}
