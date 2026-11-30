export type FunderMessage = {
  id: string; sender: string; subject: string; text: string;
  references: string[]; senderVerified: boolean;
};
export type SentSubmission = {
  id: string; deal_id: string; funder_name: string; recipient: string;
  provider_message_id: string | null; idempotency_key: string;
};
const stages = ['acknowledged','underwriting','approved','declined','documents_requested','stipulations',
  'revised_approval','contract_sent','funding_confirmation'] as const;
type ResponseKind = typeof stages[number] | 'other';

function email(value: string) {
  return (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();
}

export function matchFunderReply(message: FunderMessage, sent: SentSubmission[], trustedMock = false) {
  const content = message.subject + '\n' + message.text;
  const refs = new Set([...content.matchAll(/\bPAC-([a-f0-9]{64})\b/gi)].map(match => match[1]!.toLowerCase()));
  const matches = sent.filter(entry => refs.has(entry.idempotency_key) ||
    (entry.provider_message_id && message.references.includes(entry.provider_message_id)));
  const match = matches.length === 1 ? matches[0]! : null;
  return {
    submissionId: match?.id ?? null,
    confidence: !match ? 'manual' : message.senderVerified && (trustedMock || email(message.sender) === email(match.recipient))
      ? 'verified_reference' : 'reference_needs_sender_review',
  };
}

export function extractFunderReply(message: FunderMessage) {
  const text = message.text.slice(0,4000).split(/^\s*(?:On .{1,240} wrote:|[- ]{2,}(?:Original Message|Forwarded message)[- ]*|From:\s+.*<[^>]+>)\s*$/im)[0]
    .split(/\r?\n/).filter(line=>!/^\s*>/.test(line)).join('\n');
  const values = new Map<string, string>();
  const conflictingFields = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const field = line.match(/^([a-z][a-z _-]{0,28}):\s*(.{1,350})$/i);
    if (!field) continue;
    const key = field[1]!.toLowerCase().trim().replace(/[_-]+/g, ' ');
    const value = field[2]!.trim();
    if (values.has(key) && values.get(key) !== value) conflictingFields.add(key);
    else values.set(key, value);
  }
  for (const key of conflictingFields) values.delete(key);
  const declarations = new Set([values.get('decision'), values.get('status')].filter(Boolean).map(value => value!.toLowerCase().replace(/[ -]+/g, '_')));
  const declared = [...declarations][0];
  const conditional = /subject to|conditional(?:ly)? approv|pre[- ]?qualif|not (?:an approval|approved|declined)|marketing only|(?:might|may|could) (?:approve|offer)|up to \$|cannot approve|can['’]t approve|if (?:approved|we approve)/i.test(text);
  const approval = /\b(?:we (?:can approve|can offer|approved|have approved)|approved(?= \$)|approved (?:for|at|amount)|approval (?:for|of))\b/i.test(text);
  const decline = /\b(?:we (?:must |have )?decline[d]?|(?:deal|file|application) (?:was |is |has been )?declined|unable to approve)\b/i.test(text);
  const documentRequest = /\b(?:please (?:send|provide|attach)|we (?:still )?need)\s+([^.!?\n]{3,150})/i.exec(text)?.[1]?.trim();
  const inferred: ResponseKind = approval ? 'approved' : decline ? 'declined' : documentRequest ? 'documents_requested' : 'other';
  const decisionConflict = declarations.size > 1 || approval && decline || Boolean(declared && ((declared==='declined' && approval) || (declared==='approved' && decline)));
  const kind: ResponseKind = conditional || decisionConflict || conflictingFields.has('decision') || conflictingFields.has('status') ? 'other'
    : stages.find(stage=>stage===declared) ?? inferred;
  const amount = (field: string, pattern?: RegExp) => {
    if (conflictingFields.has(field)) return null;
    const raw = values.get(field);
    const evidence = new Set<number>();
    for (const value of [raw, ...pattern ? [...text.matchAll(pattern)].map(match=>match[1]) : []]) {
      if (!value) continue;
      const cleaned=value.replace(/[$,]/g,'').trim();
      if (!/^\d+(?:\.\d{1,3})?k?$/i.test(cleaned)) continue;
      const number=Number.parseFloat(cleaned)*(/k$/i.test(cleaned)?1000:1);
      if (Number.isFinite(number) && number<=9999999999.99) evidence.add(Number(number.toFixed(3)));
    }
    if (evidence.size>1) conflictingFields.add(field);
    return evidence.size===1 ? [...evidence][0] : null;
  };
  const principal = amount('approved amount', /\b(?:approve(?:d)?(?:\s+(?:for|at))?|we can offer|approval (?:for|of))\s+(\$[\d,]+(?:\.\d{1,2})?k?)\b/gi);
  const factor = amount('factor rate', /\b(1(?:\.\d{1,3})?)\s+(?:factor|buy rate)\b/gi);
  const payback = amount('total payback', /\b(?:total payback|payback (?:of|is))\s+(\$[\d,]+(?:\.\d{1,2})?k?)\b/gi);
  const payment = amount('payment amount', /(\$[\d,]+(?:\.\d{1,2})?k?)\s+(?:weekly|daily|monthly|per week|per day)\b/gi);
  const frequencies = new Set([...text.matchAll(/\$[\d,.]+k?\s+(weekly|daily|monthly|per week|per day)\b/gi)]
    .map(match=>match[1].toLowerCase().replace('per week','weekly').replace('per day','daily')));
  const terms = new Set([...text.matchAll(/\b(?:over|for)\s+(\d{1,3}\s+(?:weeks?|months?|days?))\b/gi)].map(match=>match[1].toLowerCase()));
  const proposalText = (key: string, inferred: Set<string>) => {
    const explicit = values.get(key);
    if (explicit) inferred.add(explicit.toLowerCase());
    if (inferred.size>1) conflictingFields.add(key);
    return conflictingFields.has(key) ? null : explicit ?? [...inferred][0] ?? null;
  };
  const frequency = proposalText('payment frequency',frequencies);
  const term = proposalText('term',terms);
  const inconsistentPayback = principal !== null && factor !== null && payback !== null && Math.abs(principal * factor - payback) > 1;
  return {
    kind, amount: principal, factor, payback, mismatch: decisionConflict || inconsistentPayback || conflictingFields.size > 0, conditional,
    originationFee: amount('origination fee'),
    requestedDocuments: values.get('documents requested') ?? values.get('additional documents') ?? documentRequest ?? null,
    update: values.get('underwriting update') ?? values.get('update') ?? null,
    payment, frequency,
    term, stipulations: values.get('stipulations') ?? null,
    declineReason: values.get('decline reason') ?? null,
    expiration: values.get('offer expiration') ?? null,
  };
}
