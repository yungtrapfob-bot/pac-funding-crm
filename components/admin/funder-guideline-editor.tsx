import { saveFunderGuideline } from '@/actions/funders';
import { guidelineNumberFields, guidelineTextFields, supplementalGuidelines } from '@/lib/funder-guideline-fields';
import type { readFunderInventory } from '@/lib/funder-inventory';

type Funder = Awaited<ReturnType<typeof readFunderInventory>>['funders'][number];
type HistoryEntry = {
  id: number;
  changed_at: string;
  source_note: string;
  previous_guideline: Record<string, unknown> | null;
  saved_guideline: Record<string, unknown>;
};

const inputClass = 'rounded-md border bg-background px-2 py-1.5 text-sm';
const fieldClass = 'grid gap-1 text-xs font-medium';

function changedFields(entry: HistoryEntry) {
  if (!entry.previous_guideline) return 'Funder added';
  const changes: string[] = [];
  for (const key of Object.keys(entry.saved_guideline)) {
    if (key === 'updated_at' || JSON.stringify(entry.previous_guideline[key]) === JSON.stringify(entry.saved_guideline[key])) continue;
    if (key in guidelineTextFields) changes.push(guidelineTextFields[key as keyof typeof guidelineTextFields]);
    else if (key in guidelineNumberFields) changes.push(guidelineNumberFields[key as keyof typeof guidelineNumberFields].label);
    else if (key === 'is_active') changes.push('Active status');
    else if (key === 'guideline_overrides') {
      const before = (entry.previous_guideline[key] ?? {}) as Record<string,string>;
      const after = (entry.saved_guideline[key] ?? {}) as Record<string,string>;
      for (const rule of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (before[rule] !== after[rule]) changes.push(rule);
      }
    }
  }
  return [...new Set(changes)].join(', ') || 'Source noted';
}

export function FunderGuidelineEditor({ funder, history, saved, error, dealId }: {
  funder?: Funder; history: HistoryEntry[]; saved?: boolean; error?: string; dealId?: string;
}) {
  return <section id="guideline-editor" className="space-y-3 rounded-xl border bg-card p-4 text-sm">
    <h2 className="font-semibold">{funder ? `Edit ${funder.funder_name} guidelines` : 'Add funder or program'}</h2>
    {saved && <p role="status" className="rounded bg-emerald-50 p-2 text-emerald-800">Guideline saved.</p>}
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-red-800">{error}</p>}
    <form action={saveFunderGuideline} className="space-y-3">
      <input type="hidden" name="deal_id" value={dealId ?? ''} />
      <input type="hidden" name="target_id" value={funder?.id ?? ''} />
      <input type="hidden" name="expected_updated_at" value={funder?.updated_at ?? ''} />
      {!funder && <label className={`${fieldClass} sm:max-w-sm`}>
        Funder or program name<input className={inputClass} name="funder_name" maxLength={150} required />
      </label>}
      <p className="text-xs text-muted-foreground">For limits and supplemental rules, enter a number or the exact guideline wording. A blank override uses the source value shown in the field. Enter “Unknown” to mark a rule unverified.</p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {Object.entries(guidelineNumberFields).map(([field, limit]) => <label key={field} className={fieldClass}>
          {limit.label}<input className={inputClass} name={field} maxLength={1000}
            placeholder={funder?.originalMatrix?.[limit.matrix] || String(funder?.[field as keyof typeof guidelineNumberFields] ?? 'Unspecified')}
            defaultValue={funder?.guideline_overrides?.[limit.matrix] ?? ''} />
        </label>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {Object.entries(guidelineTextFields).map(([field, label]) => <label key={field} className={fieldClass}>
          {label}<textarea className={inputClass} name={field} rows={2} maxLength={2000}
            defaultValue={funder?.[field as keyof typeof guidelineTextFields] ?? ''} />
        </label>)}
      </div>
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-medium">Statement coverage, pricing, terms, and other guidelines</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {supplementalGuidelines.map(field => <label key={field} className={fieldClass}>{field}
            <input className={inputClass} name={field} maxLength={1000} defaultValue={funder?.guideline_overrides?.[field] ?? ''}
              placeholder={funder?.originalMatrix?.[field] || 'Unspecified'} />
          </label>)}
        </div>
      </details>
      <label className={fieldClass}>Guideline source or reason for change
        <textarea className={inputClass} name="source_note" rows={2} maxLength={1000} required />
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <button className="rounded-md bg-primary px-3 py-2 text-primary-foreground" type="submit">Save guideline</button>
        <label className="flex items-center gap-2"><input type="checkbox" name="master_active" defaultChecked={funder?.masterActive ?? false} /> Active in routing</label>
      </div>
    </form>
    {funder && <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">Original guideline evidence</summary>
      <dl className="mt-2 grid gap-2 sm:grid-cols-2">
        {Object.entries(funder.originalMatrix).map(([label, value]) => <div key={label}>
          <dt className="font-medium">{label}</dt><dd className="break-words text-muted-foreground">{String(value ?? '')}</dd>
        </div>)}
      </dl>
    </details>}
    {funder && <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">Recent guideline history</summary>
      {history.length ? <ol className="mt-2 divide-y">{history.map(entry => <li key={entry.id} className="py-2">
        <time dateTime={entry.changed_at} className="text-xs text-muted-foreground">{entry.changed_at.slice(0, 10)}</time>
        <p className="font-medium">{changedFields(entry)}</p><p className="whitespace-pre-wrap break-words">{entry.source_note}</p>
      </li>)}</ol> : <p className="mt-2 text-muted-foreground">No guideline revisions recorded yet.</p>}
    </details>}
  </section>;
}
