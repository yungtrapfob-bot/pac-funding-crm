import { pacificDate } from './pacific-time.ts';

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

const offerTerms = /\b(?:approv(?:e|ed|al|als|ing)|offer(?:s|ed)?|fund(?:ing)?|terms|payback|advance)\b/i;
const adverseLanguage = /\b(?:expired|lapsed|rescinded|revoked|withdr(?:awn|ew|aw(?:ing|al)?)|retract(?:ed|ing)?|cancel(?:l?ed|l?ing)?|(?:offer|approval|terms) (?:is |are |was |were |has been )?(?:void|pulled|dead)|pull(?:ed|ing)? (?:the|our|this) (?:offer|approval)|off the table|no longer (?:valid|available|approved|open|on (?:the )?table)|not (?:valid|available|an approval|approved)|past (?:its |the )?expir(?:y|ation))\b/i;
const conditionalLanguage = /\b(?:subject to|contingent (?:on|upon)|provided (?:that|we|it)|as long as|only if|tentative(?:ly)?|pending (?:review|verification|approval|final|underwriting)|condition(?:al|ally)|pre[- ]?qualif\w*|pre[- ]?approv\w*|indicative|hypothetical(?:ly)?|illustrative|for (?:example|illustration)|marketing only|up to\s*\$)/i;
const uncertainDecision = /\b(?:if|unless|assuming|suppose|supposing|hypothetically|whether|might|could|would|may|possibly|potential(?:ly)?|previous(?:ly)?|originally|last (?:week|month|year)|used to|requested|seeking)\b/i;
const negativeDecision = /\b(?:cannot|can['’]t|won['’]t|unable to|did not|didn['’]t|not (?:able to|yet)|never|no longer)\s+(?:approve|offer|fund|extend|honou?r|proceed|move forward)|\b(?:not|never|no longer) (?:an? )?(?:firm |final )?(?:approved|approval|offer|declined)\b/i;
const quoteBoundary = /^\s*(?:On .{1,300} wrote:|[- ]{2,}(?:Original Message|Forwarded message)[- ]*|Begin forwarded message:|From:\s+.+)\s*$/im;

function expirationDate(raw: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const value = iso ? raw : us ? [us[3], us[1].padStart(2, '0'), us[2].padStart(2, '0')].join('-') : null;
  if (!value) return null;
  const epoch = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(epoch) && new Date(epoch).toISOString().startsWith(value + 'T') ? value : null;
}

function offerDeadline(context: string) {
  const dates = new Set<string>();
  let requiresReview = false;
  // Scan the unquoted text before excluding labeled lines from prose. Capture every
  // deadline so that a second label cannot silently override an earlier cutoff.
  const cue = /\b(?:expires(?: on)?|(?:offer[ _-]+)?(?:expiration|expiry)(?:[ _-]+date)?|deadline|(?:valid|good)[ _-]+(?:until|through|thru|for))\b[ \t]*:?[ \t]*/gi;
  for (const match of context.matchAll(cue)) {
    const tail = context.slice(match.index! + match[0].length);
    if (/^good for/i.test(match[0]) && /^(?:\$|USD )/i.test(tail)) continue;
    // A bare calendar date includes that Pacific business day. An hour, relative
    // duration, or missing anchor cannot be resolved from an imported excerpt.
    const literal = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})[ \t]*(?=\r?\n|$|[.!?](?:\s|$))/.exec(tail);
    const date = literal ? expirationDate(literal[1]) : null;
    if (date) dates.add(date);
    else requiresReview = true;
  }
  return { date: dates.size === 1 ? [...dates][0] : null, requiresReview: requiresReview || dates.size > 1 };
}

function offerWarning(text: string, subject: string, expiration: string | null, today: string) {
  const context = subject + '\n' + text;
  if (adverseLanguage.test(context)) return 'The message refers to expired, withdrawn, or unavailable terms.';
  if (expiration && expiration < today) return 'The stated offer expiration date has passed.';
  if (conditionalLanguage.test(context) || negativeDecision.test(context)) return 'The message qualifies or negates the offer.';
  // Keep a question about closing documents separate from a question about approval.
  // Decimal points inside quoted rates must not split a decision sentence.
  const sentences = context.match(/(?:[^.!?\n]|(?<=\d)\.(?=\d))+[.!?]?/g) ?? [];
  if (sentences.some(sentence => offerTerms.test(sentence) && (sentence.trimEnd().endsWith('?') ||
      uncertainDecision.test(sentence) || /^(?:can|should|is|are|was|please confirm|please check)\b.*\b(?:we|you|they|it|this)\b/i.test(sentence.trim())))) {
    return 'The message asks about or describes a possible or prior offer.';
  }
  return null;
}

type ReplyText = { text: string; subject?: string };

export function extractFunderReply(message: ReplyText, now = new Date()) {
  const text = message.text.slice(0, 4000).split(quoteBoundary)[0]
    .split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n');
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
  const prose = text.split(/\r?\n/).filter(line => !/^[a-z][a-z _-]{0,28}:/i.test(line)).join('\n');
  const approval = /\b(?:we(?:['’]ve| have)? (?:can approve|can offer|approved)|(?:file|deal|application|merchant) (?:is|was|has been) approved|approved (?:for|at) \$|approval (?:for|of) \$)/i.test(prose) || /^\s*approved\s+\$/im.test(prose);
  const decline = /\b(?:we (?:must |have )?decline[d]?|(?:deal|file|application) (?:was |is |has been )?declined|unable to approve)\b/i.test(prose);
  const documentRequest = /\b(?:please (?:send|provide|attach)|we (?:still )?need)\s+([^.!?\n]{3,150})/i.exec(prose)?.[1]?.trim();
  const inferred: ResponseKind = approval ? 'approved' : decline ? 'declined' : documentRequest ? 'documents_requested' : 'other';
  const declaredStage = stages.find(stage => stage === declared);
  const assertedApproval = approval || declaredStage === 'approved' || declaredStage === 'revised_approval';
  const decisionConflict = declarations.size > 1 || conflictingFields.has('decision') || conflictingFields.has('status') ||
    (assertedApproval && (decline || declaredStage === 'declined')) || Boolean(declared && !declaredStage);
  const provisional = declaredStage ?? inferred;
  const subject = message.subject ?? '';
  const { date: expiration, requiresReview: ambiguousDeadline } = offerDeadline(subject + '\n' + text);
  let reviewReason: string | null = null;
  if (decisionConflict) reviewReason = 'The decision is unclear or contradictory.';
  else if (message.text.length >= 4000) reviewReason = 'Only a limited excerpt of the message is available.';
  else if (assertedApproval && ambiguousDeadline) {
    reviewReason = 'Confirm the stated expiration date.';
  } else if (assertedApproval || provisional === 'other') {
    reviewReason = offerWarning(text, subject, expiration, pacificDate(now));
  } else if (provisional === 'declined' && /\b(?:not|never) declined\b/i.test(subject + '\n' + text)) {
    reviewReason = 'The message negates the decline.';
  }
  const kind: ResponseKind = reviewReason ? 'other' : provisional;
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
  const originationFee = amount('origination fee');
  const inconsistentPayback = principal !== null && factor !== null && payback !== null && Math.abs(principal * factor - payback) > 1;
  const mismatch = decisionConflict || inconsistentPayback || conflictingFields.size > 0;
  const activeTerms = (kind === 'approved' || kind === 'revised_approval') && !mismatch;
  return {
    kind: mismatch && assertedApproval ? 'other' as const : kind,
    amount: activeTerms ? principal : null, factor: activeTerms ? factor : null, payback: activeTerms ? payback : null,
    payment: activeTerms ? payment : null, frequency: activeTerms ? frequency : null, term: activeTerms ? term : null,
    originationFee: !reviewReason && !mismatch && kind !== 'other' && kind !== 'declined' ? originationFee : null,
    expiration: activeTerms ? expiration : null,
    conditional: Boolean(reviewReason), mismatch,
    reviewReason: reviewReason ?? (mismatch ? 'The stated terms disagree. Verify the figures in the original message.' : null),
    requestedDocuments: values.get('documents requested') ?? values.get('additional documents') ?? documentRequest ?? null,
    update: values.get('underwriting update') ?? values.get('update') ?? null,
    stipulations: reviewReason || mismatch ? null : values.get('stipulations') ?? null,
    declineReason: kind === 'declined' ? values.get('decline reason') ?? null : null,
  };
}

type StoredReply = { status: string; subject: string; excerpt: string; proposal: ReturnType<typeof extractFunderReply> };

export function proposalForReview(reply: StoredReply, now = new Date()) {
  if (reply.status !== 'review') return reply.proposal;
  return extractFunderReply({ subject: reply.subject, text: reply.excerpt }, now);
}
