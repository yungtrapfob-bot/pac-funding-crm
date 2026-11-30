'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { historyFields } from '@/lib/adverse-history';
import { requireRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export async function saveBackgroundReview(dealId: string, underwritingVersion: string, priorVersion: string | null,
  form: FormData) {
  await requireRole(['admin']);
  const findings = Object.fromEntries(Object.keys(historyFields).map(key => [
    key, z.enum(['unknown','absent','present']).parse(form.get(key)),
  ]));
  const client = await createClient();
  const { error } = await client.rpc('crm_review_processing_history', {
    target_deal: z.uuid().parse(dealId), underwriting_version: underwritingVersion, prior_version: priorVersion,
    findings, evidence_source: z.string().trim().min(1).max(350).parse(form.get('source')),
  });
  if (error) throw new Error(error.code === 'P0001' ? error.message : 'Could not save the background review.');
  for (const path of [`/deals/${dealId}`, '/admin/processing', '/admin/funders']) revalidatePath(path);
}
