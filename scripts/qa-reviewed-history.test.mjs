import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateHistoryRule } from '../lib/adverse-history.ts';
import { evaluateProcessingFunders } from '../lib/processing-routing.ts';

const clear = { defaults: 'absent', bankruptcies: 'absent', liens_judgments: 'absent', felonies: 'absent' };
const matrix = { 'Statement Months Required': '3', 'Statement Months (NY/CA)': '4',
  'Max NSFs/Neg Days':'4', 'Min Deposits/Month':'6', 'Min FICO':'600',
  Defaults: 'Max 1 discharged BK; no excessive liens/judgments (5 yrs); no felonies' };
const program = { id:'synthetic', funder_name:'Synthetic Standard', is_active:true, positions:'1st 2nd 3rd',
  states:'All states', industry_yes:'Retail', min_monthly_revenue:10000, min_time_in_business_months:12,
  min_fico:600, max_funding:500000, matrix_row:matrix, notes:'2nd positions allowed with an existing provider and sufficient paydown' };
const deal = {state:'CA', industry:'Retail', positions:0, monthly_revenue:180000, deposits:35, requested_amount:25000,
  time_in_business_months:36, fico:720, nsf_count:0, negative_days:0, underwriting_reviewed:true, verified_statement_months:4 };
const fit = (data, f=program) => evaluateProcessingFunders([f],{...deal,...data})[0]?.fit;

test('reviewed findings clear only fully interpreted conditions on eligible programs', () => {
  assert.equal(fit({}),'MAYBE');
  assert.equal(fit({adverse_history:clear}),'YES');
  assert.equal(fit({adverse_history:{...clear, bankruptcies:'present'}}),'MAYBE');
  assert.equal(fit({adverse_history:{...clear, felonies:'present'}}),'NO');
  assert.equal(fit({adverse_history:clear,fico:550}),'NO');
  assert.equal(fit({adverse_history:clear,verified_statement_months:3}),'NO');
  assert.equal(fit({adverse_history:clear,positions:1}),'MAYBE');
  assert.equal(fit({adverse_history:clear,underwriting_reviewed:false}),'MAYBE');
  assert.equal(fit({adverse_history:clear},{...program,is_active:false}),undefined);
  assert.equal(fit({adverse_history:clear},{...program,is_active:false,masterActive:true}),'YES');
  assert.equal(evaluateHistoryRule('No prior MCA defaults; ask about prior stacking',clear).status,'warn');
  assert.equal(evaluateHistoryRule('No defaults',{...clear, defaults:'present'}).status,'fail');
});

test('an explicit no-credit-minimum guideline differs from missing credit guidance', () => {
  const creditProgram = value => ({...program,min_fico:null,matrix_row:{...matrix,'Min FICO':value}});
  assert.equal(fit({adverse_history:clear,fico:null},creditProgram('None (no credit review)')),'YES');
  assert.equal(fit({adverse_history:clear,fico:null},creditProgram('Not specified')),'MAYBE');
});

test('legacy state names cannot evade state exclusions or lose ordinary coverage', () => {
  assert.equal(fit({adverse_history:clear,state:'Pennsylvania',verified_statement_months:3}),'YES');
  assert.equal(fit({adverse_history:clear,state:'Texas'},{...program, states:'All states except TX'}),'NO');
  assert.equal(fit({adverse_history:clear,state:'ZZ'}),'MAYBE');
  const unknownCap = {...program,positions:'1st 2nd 3rd',notes:'',matrix_row:{...matrix,'Max Funding':'1st: $25k / 2nd: $50k'}};
  assert.equal(fit({adverse_history:clear,positions:2},unknownCap),'MAYBE');
  assert.equal(fit({adverse_history:clear,requested_amount:25000},{...program,max_funding:10000,manualLimitRules:['max_funding']}),'MAYBE');
});
