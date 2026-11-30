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

export const guidelineNumberFields = {
  min_monthly_revenue: { label: 'Minimum monthly revenue', min: 0, max: 9999999999.99, step: 0.01 },
  min_time_in_business_months: { label: 'Minimum months in business', min: 0, max: 1200, step: 1 },
  min_fico: { label: 'Minimum FICO', min: 300, max: 850, step: 1 },
  max_funding: { label: 'Maximum funding', min: 0, max: 9999999999.99, step: 0.01 },
} as const;

export const supplementalGuidelines = [
  'Min Funding', 'Min Monthly Rev (Trucking/Construction)', 'Max NSFs/Neg Days',
  'Min Deposits/Month', 'Statement Months Required', 'Statement Months (NY/CA)',
  'Buy Rate (20+ wks)', 'Buy Rate (<20 wks)', 'Max Term (Days)', 'Max Term (Weeks)',
  'Early Payoff', 'Pricing', 'Terms', 'Commissions',
] as const;
