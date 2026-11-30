import Link from 'next/link';
import { z } from 'zod';
import { requireRole } from '@/lib/auth';
import { readPages } from '@/lib/supabase/read-pages';
import { createClient } from '@/lib/supabase/server';
import { extractFunderReply } from '@/lib/funder-replies';
import { mailboxMode } from '@/lib/processing-mailbox';
import { ProcessingReplyReview, type ReviewReply } from '@/components/admin/processing-reply-review';

export default async function ProcessingResponses({ searchParams }: {
  searchParams: Promise<{ deal?: string; page?: string }>;
}) {
  await requireRole(['admin']);
  const params = await searchParams;
  const input = z.guid().safeParse(params.deal);
  const dealId = input.success ? input.data : undefined;
  const page = z.coerce.number().int().min(1).max(1000000).catch(1).parse(params.page);
  const pageSize = 40;
  const start = (page - 1) * pageSize;
  const pageUrl = (number: number) => ({
    pathname: '/admin/processing/responses', query: { ...(dealId ? { deal:dealId } : {}), page:String(number) },
  });
  const supabase = await createClient();
  const fields = 'id,sender,subject,excerpt,proposal,proposed_submission,final_submission,confidence,status,reviewed_kind,reviewed_details,reviewed_origination_fee';
  // Empty embeds filter both possible links without returning either submission's data.
  const links = ',proposed_match:funder_submission_logs!proposed_submission(),final_match:funder_submission_logs!final_submission()';
  let query = supabase.from('processing_funder_responses').select(dealId ? fields + links : fields);
  if (dealId) query = query.eq('proposed_match.deal_id',dealId).eq('final_match.deal_id',dealId)
    .or('final_match.not.is.null,and(final_submission.is.null,proposed_match.not.is.null),and(final_submission.is.null,proposed_submission.is.null)');
  const [sent, replies] = await Promise.all([
    readPages((from,to) => supabase.from('funder_submission_logs').select('id,deal_id,funder_name,deals(business_name)').eq('status','sent')
      .order('submitted_at',{ascending:false}).order('id').range(from,to)).catch(() => null),
    query.order('created_at',{ascending:false}).order('id').range(start,start+pageSize),
  ]);
  if (!sent || replies.error) return <p role="alert">Funder responses are unavailable.</p>;
  const entries = sent.map(entry => {
    const relation = Array.isArray(entry.deals) ? entry.deals[0] : entry.deals;
    return { id: entry.id, dealId: entry.deal_id, name: `${relation?.business_name ?? 'Deal'} · ${entry.funder_name}` };
  });
  const visible = (replies.data as unknown as ReviewReply[]).slice(0,pageSize).map(reply => reply.status === 'review'
    ? { ...reply, proposal: extractFunderReply({ text: reply.excerpt, subject: reply.subject }) }
    : reply);
  return <div className="space-y-3">
    <Link className="text-sm text-primary hover:underline" href={dealId ? `/deals/${dealId}?context=processing&tab=tracker` : '/admin/processing'}>Back to processing</Link>
    <h1 className="text-2xl font-semibold">Funder response review</h1>
    <ProcessingReplyReview dealId={dealId} mode={mailboxMode()} replies={visible} submissions={entries} />
    {(page > 1 || replies.data.length > pageSize) && <nav aria-label="Funder response pages" className="flex gap-4 text-sm text-primary">
      {page > 1 && <Link className="underline" href={pageUrl(page-1)}>Newer replies</Link>}
      {replies.data.length > pageSize && <Link className="underline" href={pageUrl(page+1)}>Older replies</Link>}
    </nav>}
  </div>;
}
