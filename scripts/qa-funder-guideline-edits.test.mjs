import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveGuidelineMatrix, guidelineLimitEdits, manualLimitRules } from '../lib/funder-guideline-fields.ts';
import { evaluateFunders } from '../lib/funder-routing.ts';

const blank = { min_monthly_revenue: '', max_funding: '', min_time_in_business_months: '', min_fico: '' };

test('numeric overrides replace an imported product cap and preserve source evidence', () => {
  const row = {
    funder_name: 'Synthetic retail program', positions: '1st 2nd', states: 'All states',
    min_monthly_revenue: 10000, min_time_in_business_months: 6, min_fico: 500, max_funding: 50000,
    industry_yes: 'Retail', industry_no: '', industry_maybe: '', payment_frequency: 'Weekly',
    matrix_row: { 'Max Funding':'1st: $20,000 / 2nd: $50,000', 'Max NSFs/Neg Days':'2', 'Min Deposits/Month':'3' },
  };
  const deal = { monthlyRevenue: 100000, timeInBusinessMonths: 36, fico: 720, positions: 1, nsfCount: 0,
    depositsPerMonth: 10, state: 'CA', industry: 'Retail', requestedAmount: 30000, verifiedStatementMonths: 4 };
  assert.equal(evaluateFunders([row], deal)[0].fit,'NO');
  const edits = guidelineLimitEdits(row, { ...blank, max_funding: '$45,000' });
  const revised = { ...row, ...edits.columns, guideline_overrides: edits.overrides };
  const effective = effectiveGuidelineMatrix(revised);
  assert.equal(edits.columns.max_funding,45000);
  assert.equal(evaluateFunders([{...revised,matrix_row:effective}], deal)[0].fit,'YES');
  assert.equal(row.matrix_row['Max Funding'],'1st: $20,000 / 2nd: $50,000');
  assert.deepEqual(guidelineLimitEdits(revised,blank).inherit,['max_funding']);
});

test('unknown, product-dependent, and invalid numbers cannot become an invented general limit', () => {
  const unknown = guidelineLimitEdits(undefined, { ...blank, min_fico: 'Unknown', min_time_in_business_months: '18 months' });
  assert.equal(unknown.columns.min_fico,null);
  assert.equal(unknown.overrides['Min FICO'],'Unknown');
  assert.equal(unknown.columns.min_time_in_business_months,18);
  const conditional = guidelineLimitEdits(undefined, { ...blank, min_monthly_revenue: 'Retail 100k; other programs on review' });
  assert.equal(conditional.columns.min_monthly_revenue,null);
  assert.deepEqual(manualLimitRules(conditional.overrides),['min_monthly_revenue']);
  assert.throws(()=>guidelineLimitEdits(undefined,{...blank,min_fico:'1000'}),/Minimum FICO/i);
  assert.throws(()=>guidelineLimitEdits(undefined,{...blank,max_funding:'-1000'}), /Maximum funding/i);
});

test('effective text reflects saved edits and cleared fields while the imported record remains intact', () => {
  const matrix_row = { States:'CA', Defaults:'Source condition', Notes:'Original notes' };
  const result = effectiveGuidelineMatrix({ matrix_row, states:'NY', notes:null, guideline_overrides:{Defaults:'Current condition'} });
  assert.deepEqual(result,{ States:'NY', Defaults:'Current condition', Notes:'' });
  assert.deepEqual(matrix_row,{ States:'CA', Defaults:'Source condition', Notes:'Original notes' });
});
