'use client';

import { useState, useTransition } from 'react';
import { saveBackgroundReview } from '@/actions/processing-history';
import { historyFields, type AdverseHistory } from '@/lib/adverse-history';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function ProcessingHistory({dealId, version, recordedAt, facts, source}: {
  dealId: string; version: string; recordedAt: string | null; facts?: AdverseHistory; source?: string | null;
}) {
  const [message, setMessage] = useState('');
  const [pending, startTransition] = useTransition();
  return <details className="rounded-lg border border-border bg-card p-3 text-sm">
    <summary className="cursor-pointer font-semibold">Background review for funder matching</summary>
    <form className="mt-2 space-y-2" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      startTransition(async () => {
        try { await saveBackgroundReview(dealId, version, recordedAt, data); setMessage('Review saved. Recommendations refreshed.'); }
        catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save the review.'); }
      });
    }}>
      <p className="text-xs text-muted-foreground">Record only findings supported by reviewed evidence. Unverified items keep affected funders in review.</p>
      <div className="grid gap-2 sm:grid-cols-2">{(Object.keys(historyFields) as (keyof AdverseHistory)[]).map(key =>
        <label key={key} className="grid gap-1">{historyFields[key]}
          <select className="rounded border p-2" name={key} defaultValue={facts?.[key] ?? 'unknown'}>
            <option value="unknown">Unverified</option><option value="absent">Verified absent</option><option value="present">Verified present</option>
          </select>
        </label>)}</div>
      <label className="grid gap-1">Evidence source<Input name="source" maxLength={350} required defaultValue={source ?? ''} /></label>
      <Button disabled={pending} type="submit">Save background review</Button>
      {message && <p role="status">{message}</p>}
    </form>
  </details>;
}
