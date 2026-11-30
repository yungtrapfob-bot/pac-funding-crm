import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const id = z.number().int().positive().safe();
const agent = z.string().trim().min(1).max(160);
const timestamp = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  id, account_id: id, contact: id.nullable(), app_user: agent.nullable(), disposition: id,
  campaign: id.nullable(), created_on: timestamp, phone_number: z.string().nullable().optional(),
});
const contactSchema = z.looseObject({
  id, account_id: id, first_name: z.string().nullish(), last_name: z.string().nullish(),
  address: z.string().nullish(), city: z.string().nullish(), state: z.string().nullish(), zip_code: z.string().nullish(),
  do_not_contact: z.boolean(), all_phone_numbers_fdnc: z.boolean(), suppress_until: timestamp.nullable(),
});
const phoneSchema = z.object({
  id, account_id: id, contact: id, phone_number: z.string(), do_not_contact: z.boolean(),
  is_fdnc: z.boolean(), do_not_sms: z.boolean(),
});
const emailSchema = z.object({ id, account_id: id, contact: id, email: z.email(), do_not_contact: z.boolean() });
const noteSchema = z.object({ id, account_id: id, contact: id, note: z.string(), created_on: timestamp });
const callbackSchema = z.object({ id, account_id: id, contact: id, app_user: agent, type: id.nullable(), event_start: timestamp });
const dispositionSchema = z.object({ id, account_id: id, name: z.string(), set_contact_dnc: z.boolean(), set_phone_number_dnc: z.boolean() });

const customKeys = ['business_name','industry','monthly_revenue','fico','positions','requested_amount',
  'time_in_business_months','website','existing_lender','employee_size','best_time_to_call','lead_source'] as const;
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z_0-9]{0,127}$/);
const mappingSchema = z.partialRecord(z.enum(customKeys),fieldName);
const accountNumber = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id);
const allowlist = (value: string | undefined) => z.array(accountNumber).min(1).max(50).parse(value?.split(',').map(i => i.trim()));

export type CallToolsConfig = {
  mode: 'pilot' | 'live'; account: number; disposition: number; callbackType: number;
  fieldMap: z.infer<typeof mappingSchema>; pilotEvents: number[]; pilotContacts: number[];
  key: string; secret: string;
};

export function callToolsConfig(env: NodeJS.ProcessEnv): CallToolsConfig | null {
  const mode = env.CALLTOOLS_MODE;
  if (mode !== 'pilot' && !(mode === 'live' && env.CALLTOOLS_LIVE_APPROVED === 'true')) return null;
  if (mode === 'pilot') {
    const target = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://invalid');
    const local = ['localhost','127.0.0.1','[::1]'].includes(target.hostname);
    if (!local && (!env.CALLTOOLS_PILOT_PROJECT_REF || target.origin !== 'https://' + env.CALLTOOLS_PILOT_PROJECT_REF + '.supabase.co')) {
      throw new Error('Pilot database does not match the configured isolated project.');
    }
    if (env.VERCEL_ENV === 'production') throw new Error('Use a local or isolated Preview target for pilot imports.');
  }
  const fieldMap = mappingSchema.parse(JSON.parse(env.CALLTOOLS_FIELD_MAP ?? '{}'));
  if (!fieldMap.business_name) throw new Error('A verified business name field is required.');
  return {
    mode, account: accountNumber.parse(env.CALLTOOLS_ACCOUNT_ID), disposition: accountNumber.parse(env.CALLTOOLS_DISPOSITION_ID),
    callbackType: accountNumber.parse(env.CALLTOOLS_CALLBACK_TYPE_ID), fieldMap,
    pilotEvents: mode === 'pilot' ? allowlist(env.CALLTOOLS_PILOT_EVENT_IDS) : [],
    pilotContacts: mode === 'pilot' ? allowlist(env.CALLTOOLS_PILOT_CONTACT_IDS) : [],
    key: z.string().min(1).parse(env.CALLTOOLS_API_KEY), secret: z.string().min(32).parse(env.CALLTOOLS_WEBHOOK_SECRET),
  };
}

export function authorizedHeader(value: string | null, expected: string) {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return !!value && expected.length >= 32 && timingSafeEqual(digest(value),digest('Bearer ' + expected));
}

export async function eventFromRequest(req: Request) {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Error('JSON required');
  const reader = req.body?.getReader();
  if (!reader) throw new Error('Missing body');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 8192) { await reader.cancel(); throw new Error('Body too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return z.object({ id }).parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).id;
}

const api = 'https://app.calltools.io/api/';
export function callToolsReader(config: CallToolsConfig, transport = fetch) {
  return async (path: string) => {
    const res = await transport(api + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { Authorization: 'Token ' + config.key, Accept: 'application/json' } });
    if (!res.ok) throw new Error('CallTools read failed');
    return res.json() as Promise<unknown>;
  };
}

export class CallToolsReview extends Error {}
type Reader = (path: string) => Promise<unknown>;

async function contactRows<T extends { account_id: number; contact: number }>(read: Reader, path: string, query: URLSearchParams,
  schema: z.ZodType<T>, account: number, contact: number) {
  const envelope = z.object({ count: z.number().int().nonnegative(), results: z.array(schema), next: z.string().nullable() });
  const rows: T[] = [];
  for (let page = 1; page <= 5; page++) {
    query.set('page', String(page));
    const data = envelope.parse(await read(path + '/?' + query));
    if (data.results.some(row => row.account_id !== account || row.contact !== contact)) throw new CallToolsReview('Related record identity mismatch');
    rows.push(...data.results);
    if (!data.next) {
      if (rows.length !== data.count) throw new CallToolsReview('Related records changed during import');
      return rows;
    }
  }
  throw new CallToolsReview('Too many related records for one import');
}

function scalar(value: unknown, max: number): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new CallToolsReview('Mapped field is not scalar');
  const text = String(value).trim();
  if (text.length > max) throw new CallToolsReview('Mapped field exceeds CRM limit');
  return text || null;
}

const numericFields: Record<string,[number,boolean]> = {
  monthly_revenue: [9999999999.99,false], requested_amount: [9999999999.99,false],
  fico: [850,true], positions: [100,true], time_in_business_months: [2400,true], employee_size: [10000000,true],
};
function customValues(contact: z.infer<typeof contactSchema>, config: CallToolsConfig) {
  const values: Record<string,string | number> = {};
  for (const [key,field] of Object.entries(config.fieldMap)) {
    const input = scalar(contact[field],1000);
    if (!input) continue;
    const spec = numericFields[key];
    if (!spec) { values[key] = input; continue; }
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(input)) throw new CallToolsReview('Invalid numeric field');
    const amount = Number(input.replace(/[,$]/g,''));
    if (amount > spec[0] || (spec[1] && !Number.isInteger(amount))) throw new CallToolsReview('Numeric field outside CRM range');
    values[key] = amount;
  }
  return values;
}

// Account suppression lists can include entries that have not been scrubbed onto existing contacts.
async function registryRestricted(read: Reader, phone?: string, email?: string) {
  const checks = new Set<string>();
  const lookup = (resource: string, key: string, value: string) => {
    checks.add(resource + '/?' + new URLSearchParams({[key]:value, page_size:'1'}));
  };
  if (phone) {
    const digits = phone.replace(/[^0-9]/g,'');
    const variants = new Set([phone,digits]);
    if (/^1?\d{10}$/.test(digits)) {
      const national = digits.slice(-10);
      [national,'1'+national,'+1'+national].forEach(v=>variants.add(v));
      lookup('donotcontactareacodes','area_code',national.slice(0,3));
    }
    for (const v of variants) {
      lookup('donotcontact','entry',v);
      lookup('donotsms','entry',v);
    }
  }
  if (email) {
    lookup('donotcontact','entry',email);
    lookup('donotcontact','entry',email.toLowerCase());
  }
  const paths = [...checks];
  for (let i=0; i<paths.length; i+=3) {
    const counts = await Promise.all(paths.slice(i,i+3).map(async path => {
      const page = z.object({count:z.number().int().nonnegative()}).parse(await read(path));
      return page.count;
    }));
    if (counts.some(count => count>0)) return true;
  }
  return false;
}

export async function readDisposition(eventId: number, config: CallToolsConfig, read: Reader, now = new Date(), restrictionsOnly = false) {
  id.parse(eventId);
  if (config.mode === 'pilot' && !config.pilotEvents.includes(eventId)) return null;
  const event = eventSchema.parse(await read('historicalcalldispositions/' + eventId + '/'));
  if (event.id !== eventId || event.account_id !== config.account || event.disposition !== config.disposition) return null;
  if (!event.contact || !event.app_user) throw new CallToolsReview('Disposition lacks an agent or contact');
  if (config.mode === 'pilot' && !config.pilotContacts.includes(event.contact)) return null;
  const disposition = dispositionSchema.parse(await read('calldispositions/' + config.disposition + '/'));
  if (disposition.account_id !== config.account || disposition.id !== config.disposition || disposition.name !== 'Add to Hot List'
    || disposition.set_contact_dnc || disposition.set_phone_number_dnc) throw new CallToolsReview('Disposition settings changed');

  const contact = contactSchema.parse(await read('contacts/' + event.contact + '/'));
  if (contact.id !== event.contact || contact.account_id !== config.account) throw new CallToolsReview('Contact identity mismatch');
  const identity = { agent: event.app_user, contact: contact.id, occurred_at: event.created_on, campaign: event.campaign, synthetic: config.mode === 'pilot' };
  const blocked = { ...identity, suppressed: true };
  if (contact.do_not_contact || contact.all_phone_numbers_fdnc || (contact.suppress_until && new Date(contact.suppress_until) > now)) return blocked;

  const query = (extra: Record<string,string> = {}) => new URLSearchParams({contact_id:String(contact.id),page_size:'100',ordering:'id',...extra});
  const [phones, emails] = await Promise.all([
    contactRows(read,'phonenumbers',query(),phoneSchema,config.account,contact.id),
    contactRows(read,'emailaddresses',query(),emailSchema,config.account,contact.id),
  ]);
  // A partial or mixed consent record requires manual reconciliation before transfer.
  if (phones.some(p => p.do_not_contact || p.is_fdnc || p.do_not_sms) || emails.some(e => e.do_not_contact)) return blocked;
  const currentPhone = phones.find(p => p.phone_number === event.phone_number) ?? phones[0];
  if (await registryRestricted(read,currentPhone?.phone_number,emails[0]?.email)) return blocked;
  if (restrictionsOnly) return null;
  const [notes, callbacks] = await Promise.all([
    contactRows(read,'notes',query(),noteSchema,config.account,contact.id),
    contactRows(read,'calendarevents',query({type_id:String(config.callbackType)}),callbackSchema,config.account,contact.id),
  ]);
  const callback = callbacks.filter(c => c.type === config.callbackType && c.app_user === event.app_user && new Date(c.event_start) >= now)
    .sort((a,b) => Date.parse(a.event_start) - Date.parse(b.event_start))[0];
  const note = notes.map(n => n.note.trim()).filter(Boolean).join('\n');
  if (note.length > 16000) throw new CallToolsReview('Contact notes exceed import limit');
  return { ...identity, suppressed: false, fields: {
    ...customValues(contact,config), first_name: contact.first_name, last_name: contact.last_name,
    phone: currentPhone?.phone_number, email: emails[0]?.email, address: contact.address, city: contact.city,
    state: contact.state, zip: contact.zip_code, notes: note || undefined, callback: callback?.event_start,
  }};
}
