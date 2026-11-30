import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { callToolsReader, CallToolsReview, readDisposition, type CallToolsConfig } from './calltools.ts';
import { ZodError } from 'zod';

export async function importCallToolsEvent(config: CallToolsConfig, eventId: number) {
  if (config.mode === 'pilot' && !config.pilotEvents.includes(eventId)) return 'ignored';
  const db = createAdminClient();
  const identity = { p_account: config.account, p_event: eventId };
  const previous = await db.from('calltools_sync_events').select('status,contact_id').eq('account_id',config.account).eq('event_id',eventId).maybeSingle();
  if (previous.error) throw new Error('The integration database is unavailable.');
  const prior = previous.data;
  if (prior?.status === 'suppressed') return 'suppressed';
  const checkedReplay = Boolean(prior?.contact_id && (prior.status === 'applied' || prior.status === 'ignored'));
  if (prior?.status === 'ignored' && !checkedReplay) return 'ignored';
  let payload;
  try {
    payload = await readDisposition(eventId, config, callToolsReader(config),new Date(),checkedReplay);
  } catch (error) {
    const reason = error instanceof ZodError || error instanceof CallToolsReview ? 'invalid_source' : 'provider_unavailable';
    const receipt = await db.rpc('crm_calltools_failure',{...identity,p_reason:reason});
    if (receipt.error || reason === 'provider_unavailable') throw new Error('CallTools import is awaiting retry.');
    return 'failed';
  }
  if (checkedReplay && !payload) return prior!.status as string;
  const result = await db.rpc('crm_calltools_apply',{...identity,p_data:payload});
  if (result.error) {
    await db.rpc('crm_calltools_failure',{...identity,p_reason:'import_unavailable'});
    throw new Error('CallTools import is awaiting retry.');
  }
  return result.data as string;
}
