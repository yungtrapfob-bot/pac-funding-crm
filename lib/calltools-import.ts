import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { callToolsReader, CallToolsReview, readDisposition, type CallToolsConfig } from './calltools.ts';
import { ZodError } from 'zod';

export async function importCallToolsEvent(config: CallToolsConfig, eventId: number) {
  if (config.mode === 'pilot' && !config.pilotEvents.includes(eventId)) return 'ignored';
  const db = createAdminClient();
  const identity = { p_account: config.account, p_event: eventId };
  const previous = await db.from('calltools_sync_events').select('status').eq('account_id',config.account).eq('event_id',eventId).maybeSingle();
  if (previous.error) throw new Error('The integration database is unavailable.');
  if (previous.data && previous.data.status !== 'failed') return previous.data.status as string;
  let payload;
  try {
    payload = await readDisposition(eventId, config, callToolsReader(config));
  } catch (error) {
    const reason = error instanceof ZodError || error instanceof CallToolsReview ? 'invalid_source' : 'provider_unavailable';
    const receipt = await db.rpc('crm_calltools_failure',{...identity,p_reason:reason});
    if (receipt.error || reason === 'provider_unavailable') throw new Error('CallTools import is awaiting retry.');
    return 'failed';
  }
  const result = await db.rpc('crm_calltools_apply',{...identity,p_data:payload});
  if (result.error) {
    await db.rpc('crm_calltools_failure',{...identity,p_reason:'import_unavailable'});
    throw new Error('CallTools import is awaiting retry.');
  }
  return result.data as string;
}
