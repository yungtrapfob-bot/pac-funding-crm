type MonthsRule = { months: number; alternative?: boolean; currentMonth?: boolean; positionSpecific?: boolean };
type Rule = MonthsRule | 'unknown' | 'none';
type Decision = { status: 'pass' | 'warn' | 'fail'; message: string };

function monthsRule(value: string): Rule {
  const match = /^(\d{1,2})(?:\s*months?)?$/.exec(value.trim());
  const months = match ? Number(match[1]) : 0;
  return months >= 1 && months <= 24 ? { months } : 'unknown';
}

function generalRule(raw: string, state: string, position: number | null): Rule {
  if (/^(?:none|not required|no statements required)$/.test(raw)) return 'none';
  const exception = /^(\d+)\s*\((\d+)\s+(ca|ny)\)$/.exec(raw);
  if (exception) return state ? monthsRule(state === exception[3] ? exception[2] : exception[1]) : 'unknown';
  const alternative = /^(\d+)\+?\s*\(or bank integration\)$/.exec(raw);
  if (alternative) {
    const rule = monthsRule(alternative[1]);
    return typeof rule === 'object' ? { ...rule, alternative: true } : rule;
  }
  const first = /^1st position requires (\d+) months statements; otherwise not specified$/.exec(raw);
  if (first) {
    const rule = monthsRule(first[1]);
    return position === 1 && typeof rule === 'object' ? { ...rule, positionSpecific: true } : 'unknown';
  }
  return monthsRule(raw);
}

function stateRule(raw: string, state: string, general: Rule): Rule {
  if (!raw || /^(?:unknown|not specified|n\/a|none specified)$/.test(raw)) return general;
  if (!state) return 'unknown';
  if (state !== 'ca' && state !== 'ny') return general;
  const clauses = raw.split(';').map(part => part.trim());
  const stateClauses = clauses.map(part => /^(ca|ny)\s*[:=]?\s*(\d+(?: months?)?|not specified)$/.exec(part));
  if (stateClauses.every(clause => clause !== null)) {
    const applicable = stateClauses.filter(clause => clause[1] === state);
    if (applicable.length === 0) return general;
    return applicable.length === 1 ? monthsRule(applicable[0][2]) : 'unknown';
  }
  const shared = /^(?:ca\/ny:\s*(\d+) months statements required|(\d+) months (?:required )?for ca\s*(?:\/|&)\s*ny)$/.exec(raw);
  if (shared) return monthsRule(shared[1] ?? shared[2]);
  const mtd = /^mtd \+ last (\d+) months bank statements$/.exec(raw);
  if (mtd) {
    const rule = monthsRule(mtd[1]);
    return typeof rule === 'object' ? { ...rule, currentMonth: true } : rule;
  }
  return monthsRule(raw);
}

export function statementCoverageDecision(
  matrix: Record<string, string>, verified: number | null | undefined, stateInput: string | null, position: number | null,
): Decision | null {
  if (!('Statement Months Required' in matrix) && !('Statement Months (NY/CA)' in matrix)) return null;
  const stateText = (stateInput ?? '').trim().toLowerCase();
  const state = stateText === 'california' ? 'ca' : stateText === 'new york' ? 'ny' : /^[a-z]{2}$/.test(stateText) ? stateText : '';
  const general = generalRule((matrix['Statement Months Required'] ?? '').trim().toLowerCase(), state, position);
  const local = stateRule((matrix['Statement Months (NY/CA)'] ?? '').trim().toLowerCase(), state, general);
  if (local === 'none') return { status: 'pass', message: 'Statements are not required by this guideline.' };
  if (local === 'unknown') return { status: 'warn', message: 'Verify the applicable statement rule or product condition.' };
  const months = typeof general === 'object' && general.positionSpecific ? Math.max(local.months, general.months) : local.months;
  if (verified == null || !Number.isInteger(verified) || verified < 0 || verified > 24) {
    return { status: 'warn', message: `Review statement coverage against the ${months}-month requirement.` };
  }
  if (verified < months) return {
    status: local.alternative ? 'warn' : 'fail',
    message: `${verified} verified months out of ${months} required.${local.alternative ? ' Confirm the permitted bank integration.' : ''}`,
  };
  if (local.currentMonth) return { status: 'warn', message: `${verified} verified months. Confirm the required month-to-date statement.` };
  if (position === null && /^1st position requires /.test(matrix['Statement Months Required']?.toLowerCase().trim() ?? '')) {
    return { status: 'warn', message: 'Confirm the funding position and its statement requirement.' };
  }
  return { status: 'pass', message: `${verified} verified statement months meet the ${months}-month requirement.` };
}
