import 'server-only';
import { gmailPage, GmailReadError, type GmailCursor } from './gmail-sync.ts';
import type { FunderMessage, SentSubmission } from '@/lib/funder-replies';

export function mailboxMode() {
  if (process.env.PROCESSING_MAILBOX_PROVIDER === 'mock') return 'mock';
  if (process.env.PROCESSING_MAILBOX_PROVIDER === 'gmail' && process.env.PROCESSING_MAILBOX_APPROVED === 'true'
    && process.env.PROCESSING_GMAIL_CLIENT_ID && process.env.PROCESSING_GMAIL_CLIENT_SECRET
    && process.env.PROCESSING_GMAIL_REFRESH_TOKEN && process.env.PROCESSING_GMAIL_LABEL_ID) return 'gmail';
  return 'disabled';
}

export interface ProcessingMailbox {
  read(): Promise<FunderMessage[]>;
}

export function mockProcessingMailbox(entries: SentSubmission[]): ProcessingMailbox {
  return {
    async read() {
      return entries.slice(0,2).map((entry,index) => ({
        id: `synthetic-${entry.id}`, sender: 'funding-review@example.test', senderVerified: true,
        references: entry.provider_message_id ? [entry.provider_message_id] : [],
        subject: `Synthetic response PAC-${entry.idempotency_key}`,
        text: index === 0
          ? 'Decision: approved\nApproved amount: $25,000\nFactor rate: 1.25\nTotal payback: $31,250\nPayment frequency: Weekly\nTerm: 20 weeks'
          : 'Decision: declined\nDecline reason: Synthetic underwriting example',
      }));
    },
  };
}

type MimePart = { mimeType?: string; body?: { data?: string }; parts?: MimePart[]; headers?: { name: string; value: string }[] };

function messageText(part: MimePart, mime: string): string {
  if (part.mimeType === mime && part.body?.data) {
    let text = Buffer.from(part.body.data.slice(0,64000),'base64url').toString('utf8');
    if (mime === 'text/html') text = text.replace(/<(script|style|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
      .replace(/<(?:br\s*\/?|\/p|\/div|\/tr)>/gi,'\n').replace(/<[^>]*>/g,' ')
      .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>');
    return text.slice(0,4000);
  }
  for (const child of part.parts ?? []) {
    const text = messageText(child,mime);
    if (text) return text;
  }
  return '';
}

export function gmailProcessingMailbox() {
  return {
    async read(cursor: GmailCursor | null) {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', signal: AbortSignal.timeout(8_000), body: new URLSearchParams({
          client_id: process.env.PROCESSING_GMAIL_CLIENT_ID ?? '',
          client_secret: process.env.PROCESSING_GMAIL_CLIENT_SECRET ?? '',
          refresh_token: process.env.PROCESSING_GMAIL_REFRESH_TOKEN ?? '', grant_type: 'refresh_token',
        }),
      });
      if (!tokenResponse.ok) throw new Error('Gmail authorization failed.');
      const token = await tokenResponse.json() as { access_token?: string; scope?: string };
      if (!token.access_token || token.scope?.trim() !== 'https://www.googleapis.com/auth/gmail.readonly') {
        throw new Error('Gmail must be authorized with the gmail.readonly scope.');
      }
      async function read(path: string) {
        const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me' + path, {
          headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new GmailReadError(response.status);
        return response.json();
      }
      const profile = await read('/profile') as { emailAddress?: string; historyId?: string };
      if (profile.emailAddress?.toLowerCase() !== 'processing@paragonaltcap.com') {
        throw new Error('Authorize the processing@paragonaltcap.com Gmail mailbox.');
      }
      const label = process.env.PROCESSING_GMAIL_LABEL_ID ?? '';
      const selected = await read('/labels/'+encodeURIComponent(label)+'?fields=id,type') as {id?:string;type?:string};
      if (selected.id !== label || selected.type !== 'user') throw new Error('Choose a dedicated user-created Gmail label.');
      const page = await gmailPage(read,cursor,profile.historyId ?? '',label);
      const messages: FunderMessage[] = [];
      async function readMessage(id: string) {
        const path='/messages/'+encodeURIComponent(id);
        // Confirm current membership before retrieving any body, including after label changes.
        const meta = await read(path+'?format=minimal') as {labelIds?:string[]};
        if (!meta.labelIds?.includes(label)) return;
        const message = await read(path+'?format=full') as {labelIds?:string[];payload?:MimePart};
        if (!message.labelIds?.includes(label)) return;
        const payload = message.payload ?? {};
        const headers = new Map((payload.headers ?? []).map(header => [header.name.toLowerCase(),header.value]));
        messages.push({
          id, sender: (headers.get('from') ?? '').slice(0,254), subject: (headers.get('subject') ?? '').slice(0,300), text: messageText(payload,'text/plain') || messageText(payload,'text/html'),
          references: [headers.get('in-reply-to'), headers.get('references')].filter(Boolean).join(' ').split(/\s+/).map(value => value.replace(/[<>]/g,'')),
          // A raw From header cannot verify sender identity. Review every live match.
          senderVerified: false,
        });
      }
      for (let i=0;i<page.ids.length;i+=5) {
        await Promise.all(page.ids.slice(i,i+5).map(async id=>{
          try { await readMessage(id); }
          catch (error) { if (!(error instanceof GmailReadError && error.status===404)) throw error; }
        }));
      }
      return {messages,next:page.next,more:page.more};
    },
  };
}
