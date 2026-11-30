export type GmailCursor = { phase: 'full' | 'history'; historyId: string; pageToken?: string; offset?: number };
type HistoryEntry = {
  messagesAdded?: { message: { id: string } }[];
  labelsAdded?: { message: { id: string }; labelIds: string[] }[];
};
type GmailPage = { nextPageToken?: string; historyId?: string; messages?: { id: string }[]; history?: HistoryEntry[] };
export class GmailReadError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Could not read the configured Gmail label.');
    this.status = status;
  }
}

export async function gmailPage(
  read: (path: string) => Promise<GmailPage>, cursor: GmailCursor | null, profileHistory: string, label: string,
) {
  if (!label || !/^\d+$/.test(profileHistory)) throw new Error('Missing mailbox identity or label.');
  const start: GmailCursor = cursor ?? { phase:'full', historyId:profileHistory };
  const params = new URLSearchParams({maxResults:'25'});
  if (start.pageToken) params.set('pageToken',start.pageToken);
  let path = '/messages';
  if (start.phase === 'full') params.set('labelIds',label);
  else {
    path = '/history';
    params.set('startHistoryId',start.historyId);
    params.set('labelId',label);
    params.append('historyTypes','messageAdded');
    params.append('historyTypes','labelAdded');
  }
  let page: GmailPage;
  try { page = await read(path+'?'+params); }
  catch (error) {
    if (error instanceof GmailReadError && ((start.phase==='history' && error.status===404)
      || (start.pageToken && error.status===400))) {
      return { ids:[], next:{ phase:'full',historyId:profileHistory } as GmailCursor, more:true };
    }
    throw error;
  }
  const ids = new Set<string>();
  for (const message of page.messages ?? []) ids.add(message.id);
  for (const entry of page.history ?? []) {
    for (const added of entry.messagesAdded ?? []) ids.add(added.message.id);
    for (const added of entry.labelsAdded ?? []) if (added.labelIds.includes(label)) ids.add(added.message.id);
  }
  const ordered = [...ids];
  const offset = start.offset ?? 0;
  const batch = ordered.slice(offset,offset+25);
  if (offset+batch.length < ordered.length) return {ids:batch,next:{...start,offset:offset+batch.length},more:true};
  if (page.nextPageToken) return {ids:batch,next:{phase:start.phase,historyId:start.historyId,pageToken:page.nextPageToken},more:true};
  // Capture the baseline BEFORE the full listing so arrivals during pagination are replayed.
  const historyId = start.phase==='full' ? start.historyId : page.historyId;
  if (!historyId || !/^\d+$/.test(historyId)) throw new Error('Gmail did not return a history checkpoint.');
  return {ids:batch,next:{phase:'history' as const,historyId},more:start.phase==='full'};
}
