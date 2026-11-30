import { readPages } from '@/lib/supabase/read-pages';
import type { createClient } from '@/lib/supabase/server';

export async function reviewedStatementMonths(client: Awaited<ReturnType<typeof createClient>>, ids: string[]) {
  const counts = new Map<string, number>();
  for (let index = 0; index < ids.length; index += 100) {
    const rows = await readPages((from,to) => client.from('crm_sales_events').select('id,deal_id,verified_statement_months')
      .eq('kind','application_completed').not('verified_statement_months','is',null).in('deal_id',ids.slice(index,index+100))
      .order('occurred_at').order('id').range(from,to));
    for (const row of rows) {
      counts.set(row.deal_id,row.verified_statement_months);
    }
  }
  return counts;
}
