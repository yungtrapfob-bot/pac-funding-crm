export const historyFields = {
  defaults: 'Prior or current MCA defaults',
  bankruptcies: 'Prior or current bankruptcies',
  liens_judgments: 'Liens or judgments',
  felonies: 'Felony history',
} as const;

export type HistoryFinding = 'unknown' | 'absent' | 'present';
export type AdverseHistory = Record<keyof typeof historyFields, HistoryFinding>;
type Clause = { field: keyof AdverseHistory; prohibited?: boolean };
type Outcome = { status: 'warn' | 'fail' | 'pass'; message: string };

// Only clauses with known scope are evaluated. Edited or compound policies with
// additional obligations remain visible for individual review.
function interpretClause(text: string): Clause | undefined {
  if (/^no (?:prior |previous )?(?:mca )?defaults?$/.test(text)) return { field: 'defaults', prohibited: true };
  if (/^(?:no recent defaults|satisfied defaults considered case.by.case|case by case defaults|open defaults may be considered case.by.case|past satisfied defaults accepted|defaults ok if satisfied & >12mo)$/.test(text)) return { field: 'defaults' };
  if (/^(?:no open bk|closed bankruptcies ok|max \d+ discharged (?:bk|bankruptcies))$/.test(text)) return { field: 'bankruptcies' };
  if (/^no excessive liens\/judgments \(\d+ (?:yrs|years)\)$/.test(text)) return { field: 'liens_judgments' };
  if (text === 'no felonies') return { field: 'felonies', prohibited: true };
}

export function evaluateHistoryRule(rule: string, facts?: AdverseHistory): Outcome {
  const clauses = rule.toLowerCase().trim().replace(/\.$/, '').split(/\s*;\s*/);
  let uncertain = false;
  for (const text of clauses) {
    const clause = interpretClause(text);
    if (!clause) { uncertain = true; continue; }
    const value = facts?.[clause.field];
    if (clause.prohibited && value === 'present') {
      return { status: 'fail', message: `Reviewed history conflicts with the guideline “${text}”.` };
    }
    if (value !== 'absent') uncertain = true;
  }
  return uncertain
    ? { status: 'warn', message: `Review background guideline: ${rule}` }
    : { status: 'pass', message: 'Reviewed history satisfies the documented background conditions.' };
}
