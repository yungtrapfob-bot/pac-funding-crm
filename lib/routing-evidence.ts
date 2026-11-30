import type { AdverseHistory } from '@/lib/adverse-history';
import { reviewedStatementMonths } from '@/lib/reviewed-statement-months';
import { readPages } from '@/lib/supabase/read-pages';
import type { createClient } from '@/lib/supabase/server';

export type RoutingEvidence = { verified_statement_months?: number; adverse_history?: AdverseHistory };
type Review = { deal_id: string; reviewed_at: string; history_for_review: string | null; adverse_history: AdverseHistory | null };

export async function getRoutingEvidence(client: Awaited<ReturnType<typeof createClient>>, ids: string[]) {
  const months = await reviewedStatementMonths(client, ids);
  const evidence = new Map<string, RoutingEvidence>();
  for (const [id, count] of months) evidence.set(id, { verified_statement_months: count });
  for (let index = 0; index < ids.length; index += 100) {
    const rows = await readPages<Review>((from, to) => client.from('processing_underwriting')
      .select('deal_id,reviewed_at,history_for_review,adverse_history').in('deal_id', ids.slice(index, index + 100))
      .not('adverse_history', 'is', null).order('deal_id').range(from, to));
    for (const row of rows) {
      if (row.adverse_history && row.history_for_review === row.reviewed_at) {
        evidence.set(row.deal_id, { ...evidence.get(row.deal_id), adverse_history: row.adverse_history });
      }
    }
  }
  return evidence;
}
