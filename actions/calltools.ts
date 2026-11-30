'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { callToolsConfig } from '@/lib/calltools';
import { importCallToolsEvent } from '@/lib/calltools-import';

const adminPage = '/admin/calltools';

export async function mapCallToolsAgent(form: FormData) {
  await requireRole(['admin']);
  const values = z.object({agent:z.string().trim().min(1).max(160),rep:z.uuid(),account:z.coerce.number().int().positive().safe()})
    .safeParse(Object.fromEntries(form));
  if (!values.success || String(values.data.account) !== process.env.CALLTOOLS_ACCOUNT_ID) redirect(adminPage+'?result=invalid_mapping');
  const db = await createClient();
  const {error} = await db.rpc('crm_calltools_map',{p_account:values.data.account,p_agent:values.data.agent,p_rep:values.data.rep});
  if (error) redirect(adminPage+'?result=invalid_mapping');
  revalidatePath(adminPage);
  redirect(adminPage+'?result=mapped');
}

export async function retryCallToolsEvent(form: FormData) {
  await requireRole(['admin']);
  const event = z.coerce.number().int().positive().safe().safeParse(form.get('event'));
  let outcome = 'failed';
  try {
    const config = callToolsConfig(process.env);
    if (config && event.success && String(config.account) === form.get('account')) {
      const db = await createClient();
      const {data,error} = await db.from('calltools_sync_events').select('status').eq('account_id',config.account)
        .eq('event_id',event.data).eq('status','failed').maybeSingle();
      if (!error && data) outcome = await importCallToolsEvent(config,event.data);
    }
  } catch { outcome = 'failed'; }
  revalidatePath(adminPage);
  revalidatePath('/hot-leads');
  redirect(adminPage+'?result='+encodeURIComponent(outcome));
}
