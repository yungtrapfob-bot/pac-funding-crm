export const guidelineTextFields = {
  positions: 'Eligible positions',
  states: 'States and restrictions',
  payment_frequency: 'Payment frequency',
  industry_yes: 'Preferred industries',
  industry_maybe: 'Conditional industries',
  industry_no: 'Prohibited industries',
  required_docs: 'Required documents',
  notes: 'Exceptions and notes',
} as const;

const sourceTextFields = {
  positions: 'Positions', states: 'States', payment_frequency: 'Payment Frequency', required_docs: 'Required Docs',
  industry_yes: 'Preferred Industries (YES)', industry_maybe: 'Conditional Industries (MAYBE / Rules)',
  industry_no: 'Restricted / Prohibited Industries (NO)', notes: 'Notes',
} as const;

// Matrix detail and the router must both reflect the effective guideline.
// Keep the stored imported row untouched for source inspection and audit.
export function effectiveGuidelineMatrix(row: Partial<Record<keyof typeof sourceTextFields, string | null>> & {
  matrix_row: Record<string, string>; guideline_overrides?: Record<string, string>;
}) {
  const matrix = { ...row.matrix_row, ...row.guideline_overrides };
  for (const field of Object.keys(sourceTextFields) as (keyof typeof sourceTextFields)[]) {
    if (field in row) matrix[sourceTextFields[field]] = row[field] ?? '';
  }
  return matrix;
}

export const guidelineNumberFields = {
  min_monthly_revenue: { label: 'Minimum monthly revenue', matrix: 'Min Monthly Rev', min: 0, max: 9999999999.99, step: 0.01 },
  min_time_in_business_months: { label: 'Minimum months in business', matrix: 'Min Time in Biz (Months)', min: 0, max: 1200, step: 1 },
  min_fico: { label: 'Minimum FICO', matrix: 'Min FICO', min: 300, max: 850, step: 1 },
  max_funding: { label: 'Maximum funding', matrix: 'Max Funding', min: 0, max: 9999999999.99, step: 0.01 },
} as const;

export const supplementalGuidelines = [
  'Min Funding', 'Min Monthly Rev (Trucking/Construction)', 'Max NSFs/Neg Days',
  'Min Deposits/Month', 'Statement Months Required', 'Statement Months (NY/CA)',
  'Buy Rate (20+ wks)', 'Buy Rate (<20 wks)', 'Max Term (Days)', 'Max Term (Weeks)',
  'Early Payoff', 'Pricing', 'Terms', 'Commissions', 'Defaults', 'Side-by-Side', 'Additional Notes (AA)',
] as const;

type LimitField = keyof typeof guidelineNumberFields;
type LimitSource = Partial<Record<LimitField, number | null>> & {
  guideline_overrides?: Record<string, string>;
};

// Simple numeric rules populate the normalized columns. Policy text stays intact
// for review; never use the first number in a product-specific rule as a global limit.
export function parseGuidelineLimit(field: LimitField, text: string): number | null {
  const value = text.trim();
  const money = field === 'min_monthly_revenue' || field === 'max_funding';
  const match = (money
    ? /^\$?((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?)\s*([km]?)$/i
    : field === 'min_time_in_business_months' ? /^(\d+)(?:\s+months?)?$/i : /^(\d+)\+?$/).exec(value);
  if (!match) {
    if (value && /^[+\-0-9$,. ]+$/.test(value)) throw new Error(`Check ${guidelineNumberFields[field].label.toLowerCase()}.`);
    return null;
  }
  const scale = match[2]?.toLowerCase();
  const amount = Number(match[1].replaceAll(',', '')) * (scale === 'm' ? 1000000 : scale === 'k' ? 1000 : 1);
  const limits = guidelineNumberFields[field];
  if (amount < limits.min || amount > limits.max) throw new Error(`Check ${limits.label.toLowerCase()}.`);
  return Math.round(amount * 100) / 100;
}

export function guidelineLimitEdits(current: LimitSource | undefined, values: Record<LimitField, string>) {
  const columns = {} as Record<LimitField, number | null>;
  const overrides: Record<string, string> = {};
  const inherit: LimitField[] = [];
  for (const field of Object.keys(guidelineNumberFields) as LimitField[]) {
    const key = guidelineNumberFields[field].matrix;
    const value = values[field].trim();
    if (!value) {
      columns[field] = current?.[field] ?? null;
      if (current?.guideline_overrides?.[key] !== undefined) inherit.push(field);
    } else {
      overrides[key] = value;
      columns[field] = parseGuidelineLimit(field, value);
    }
  }
  return { columns, overrides, inherit };
}

export function manualLimitRules(overrides: Record<string, string>) {
  return (Object.keys(guidelineNumberFields) as LimitField[]).filter(field => {
    const value = overrides[guidelineNumberFields[field].matrix]?.trim();
    if (!value || /^(?:unknown|not specified|n\/a)$/i.test(value)) return false;
    try {
      if (parseGuidelineLimit(field, value) !== null) return false;
    } catch {
      return true;
    }
    if (field === 'min_fico' && /^(?:no (?:minimum(?: fico)?|fico minimum|min credit)|none \(no credit review\))$/i.test(value)) return false;
    // Each explicit position cap may be checked independently only if the
    // requested position has an exact cap. The router treats unmatched positions as unknown.
    if (field === 'max_funding' && /^(?:\s*\d+(?:st|nd|rd|th)\s*[:=]\s*\$?[\d,.]+[km]?\s*(?:(?:\/|;)\s*|$))+$/i.test(value)) return false;
    return true;
  });
}
