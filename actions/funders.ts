'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { readFunderInventory, funderKey } from '@/lib/funder-inventory';
import { normalizeSubmissionMethod } from '@/lib/funder-routing';
import { guidelineLimitEdits, guidelineNumberFields, guidelineTextFields, supplementalGuidelines } from "@/lib/funder-guideline-fields";

export async function updateFunderSubmissionConfig(formData: FormData) {
  await requireRole(['admin']);
  const supabase = await createClient();
  const funderName = String(formData.get('funder_name') ?? '').trim();
  const key = String(formData.get('funder_key') ?? funderKey(funderName)).trim();

  if (!funderName || !key) {
    redirect('/admin/funders?configError=missing-funder');
  }

  const submissionMethod = normalizeSubmissionMethod(String(formData.get('submission_method') ?? 'tbd'));
  const required_document_types = String(formData.get('required_document_types') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const master = (await readFunderInventory(supabase)).funders.find(row => row.key === key);
  const primary = String(formData.get('primary_submission_email') ?? '').trim();
  const cc = String(formData.get('submission_cc') ?? '').trim();
  const bcc = String(formData.get('submission_bcc') ?? '').trim();
  const portal = String(formData.get('portal_url') ?? '').trim();
  const portalUrl = z.url({ protocol: /^https$/ }).safeParse(portal);
  const validPortal = portalUrl.success && !new URL(portalUrl.data).username && !new URL(portalUrl.data).password;
  const verify = formData.get('verify_destination') === 'on';
  const emailValid = [primary, ...cc.split(','), ...bcc.split(',')].every(address => !address.trim() || z.email().safeParse(address.trim()).success);
  const verificationAllowed = submissionMethod === 'email' ? Boolean(primary) && emailValid
    : ['portal', 'manual_portal'].includes(submissionMethod) && validPortal;
  if (!master || master.configurationAmbiguous || !emailValid || (portal && !validPortal) || (verify && !verificationAllowed)) {
    redirect(`/admin/funders?configError=invalid-destination&funder=${encodeURIComponent(funderName)}`);
  }
  const expectedVersion = String(formData.get('config_version') ?? '');
  const dealId = z.uuid().safeParse(String(formData.get('deal_id') ?? ''));
  const keepSelection = `&config=${master.id}${dealId.success ? `&dealId=${dealId.data}` : ''}`;
  const staleUrl = `/admin/funders?configError=stale${keepSelection}#submission-config`;
  if (expectedVersion !== (master.configUpdatedAt ?? '')) redirect(staleUrl);
  const nextVersion = new Date(Math.max(Date.now(), expectedVersion ? Date.parse(expectedVersion) + 1 : 0)).toISOString();
  const values = {
    funder_key: key,
    funder_name: master.funder_name,
    portal_url: portal || null,
    verified_at: verify ? new Date().toISOString() : null,
    submission_method: submissionMethod,
    primary_submission_email: primary || null,
    submission_cc: cc || null,
    submission_bcc: bcc || null,
    subject_template: String(formData.get('subject_template') ?? '').trim() || 'Submission: {{business_name}} - {{requested_amount}} - {{state}}',
    body_template: String(formData.get('body_template') ?? '').trim(),
    required_document_types: required_document_types.length ? required_document_types : ['application', 'statement'],
    internal_submission_notes: String(formData.get('internal_submission_notes') ?? '').trim() || null,
    is_active: master.masterActive && formData.get('is_active') === 'on',
    updated_at: nextVersion,
  };
  const configs = supabase.from('funder_submission_configs');
  const {data: saved, error} = expectedVersion
    ? await configs.update(values).eq('funder_key',key).eq('updated_at',expectedVersion).select('funder_key').maybeSingle()
    : await configs.insert(values).select('funder_key').single();
  if (error?.code === '23505' || (!error && !saved)) redirect(staleUrl);

  if (error) {
    console.error('Failed to save funder submission config', { code: error.code });
    redirect(`/admin/funders?configError=save-failed&funder=${encodeURIComponent(funderName)}`);
  }

  revalidatePath('/admin/funders');
  revalidatePath('/admin/processing');
  revalidatePath('/deals/[id]', 'page');
  redirect(`/admin/funders?configSaved=${encodeURIComponent(funderName)}${keepSelection}#submission-config`);
}

export async function saveFunderGuideline(formData: FormData) {
  await requireRole(['admin']);
  const text = (name: string) => String(formData.get(name) ?? '').trim();
  const targetId = z.union([z.literal(''), z.uuid()]).parse(text('target_id'));
  const version = targetId ? z.iso.datetime({ offset: true }).parse(text('expected_updated_at')) : null;
  const source = z.string().min(1).max(1000).parse(text('source_note'));
  const guideline: Record<string, unknown> = {
    is_active: formData.get('master_active') === 'on',
    funder_name: targetId ? null : z.string().min(1).max(150).parse(text('funder_name')),
  };
  for (const field of Object.keys(guidelineTextFields)) {
    guideline[field] = z.string().max(2000).parse(text(field)) || null;
  }
  const supabase = await createClient();
  const dealId = z.uuid().safeParse(text('deal_id'));
  const context = dealId.success ? `&dealId=${dealId.data}` : '';
  const editorUrl = `/admin/funders?guideline=${targetId || 'new'}${context}`;
  const current = targetId ? await supabase.from('funder_master')
    .select('min_monthly_revenue,min_time_in_business_months,min_fico,max_funding,guideline_overrides')
    .eq('id',targetId).single() : null;
  if (current?.error) redirect(`${editorUrl}&guidelineError=Could%20not%20load%20the%20current%20guideline.#guideline-editor`);
  const limitValues = Object.fromEntries(Object.keys(guidelineNumberFields)
    .map(field => [field, z.string().max(1000).parse(text(field))])) as Record<keyof typeof guidelineNumberFields, string>;
  let edits: ReturnType<typeof guidelineLimitEdits>;
  try {
    edits = guidelineLimitEdits(current?.data ?? undefined, limitValues);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Check the guideline limits.';
    redirect(`${editorUrl}&guidelineError=${encodeURIComponent(message)}#guideline-editor`);
  }
  Object.assign(guideline, edits.columns, { inherit_limits: edits.inherit });
  guideline.guideline_overrides = {
    ...edits.overrides,
    ...Object.fromEntries(supplementalGuidelines.flatMap(field => {
      const value = z.string().max(1000).parse(text(field));
      return value ? [[field, value]] : [];
    })),
  };
  const { data: id, error } = await supabase.rpc('crm_save_funder_guideline', {
    target_id: targetId || null, expected_updated_at: version, guideline, source_note: source,
  });
  if (error || !id) {
    redirect(`${editorUrl}&guidelineError=${error?.code === 'P0001' ? encodeURIComponent(error.message) : 'Could%20not%20save%20the%20guideline.'}#guideline-editor`);
  }
  revalidatePath('/admin/funders');
  revalidatePath('/admin/processing');
  revalidatePath('/deals/[id]', 'page');
  redirect(`/admin/funders?guideline=${id}${context}&guidelineSaved=1#guideline-editor`);
}
