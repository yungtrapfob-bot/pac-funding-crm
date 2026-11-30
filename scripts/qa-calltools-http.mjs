import assert from 'node:assert/strict';
import { randomInt,randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';

assert.equal(process.env.QA_CALLTOOLS_LOCAL_ONLY,'yes');
const dbUrl=process.env.NEXT_PUBLIC_SUPABASE_URL;
assert.equal(dbUrl,'http://127.0.0.1:54321');
const db=createClient(dbUrl,process.env.SUPABASE_SERVICE_ROLE_KEY);
const port=3110, base='http://127.0.0.1:'+port, account=randomInt(100000000,900000000);
const secret=randomUUID()+randomUUID(), password='Local-'+randomUUID();
const must=result=>{assert.ifError(result.error ? Error(result.error.message) : null);return result.data;};
const env={...process.env,NEXT_TELEMETRY_DISABLED:'1',CALLTOOLS_MODE:'pilot',CALLTOOLS_ACCOUNT_ID:String(account),
  CALLTOOLS_DISPOSITION_ID:'7',CALLTOOLS_CALLBACK_TYPE_ID:'9',CALLTOOLS_FIELD_MAP:'{"business_name":"company","monthly_revenue":"monthly"}',
  CALLTOOLS_API_KEY:'synthetic-api-only',CALLTOOLS_WEBHOOK_SECRET:secret,CALLTOOLS_PILOT_EVENT_IDS:'10,11,12,13,14',CALLTOOLS_PILOT_CONTACT_IDS:'1501',
  NODE_OPTIONS:'--require='+resolve('scripts/qa-calltools-transport.cjs')};
const server=spawn(process.execPath,[resolve('node_modules/next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port',String(port)],
  {env,stdio:['ignore','ignore','pipe']});
let logs='';
server.stderr.on('data',b=>{logs=(logs+b.toString()).slice(-3000);});
let browser;
async function post(id,access=secret) {
  return fetch(base+'/api/integrations/calltools',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+access},body:JSON.stringify({id,contact:999999,app_user:'forged'})});
}
async function newUser(role) {
  const email='ct-http-'+role+'-'+account+'@example.test';
  const {user}=must(await db.auth.admin.createUser({email,password,email_confirm:true}));
  must(await db.from('profiles').insert({id:user.id,email,full_name:'CallTools QA '+role,role}));
  return {id:user.id,email};
}
try {
  let ready=false;
  for(let i=0;i<90;i++) {
    if(server.exitCode!=null) throw Error('Local Next server exited');
    try {const r=await fetch(base+'/login');if(r.ok){ready=true;break;}} catch {}
    await delay(500);
  }
  assert.ok(ready,'Local Next server ready');
  const admin=await newUser('admin'),rep=await newUser('rep');
  assert.equal((await post(10,'incorrect')).status,401);
  assert.equal((await (await post(999)).json()).status,'ignored');
  assert.equal((await (await post(13)).json()).status,'ignored');
  const queued=await post(10);assert.equal(queued.status,202);assert.equal((await queued.json()).status,'failed');
  console.log('PASS actual POST authentication, selected disposition and durable unmapped queue.');
  browser=await chromium.launch({executablePath:process.env.QA_CHROMIUM || '/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
  const signedPage=async email=>{
    const jar=new Map();
    const auth=createServerClient(dbUrl,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,{cookies:{
      getAll:()=>[...jar].map(([name,value])=>({name,value})),
      setAll:cookies=>cookies.forEach(c=>jar.set(c.name,c.value)),
    }});
    must(await auth.auth.signInWithPassword({email,password}));
    const ctx=await browser.newContext();
    await ctx.addCookies([...jar].map(([name,value])=>({name,value,url:base})));
    const page=await ctx.newPage();page.setDefaultTimeout(45000);return page;
  };
  const page=await signedPage(admin.email);
  await page.goto(base+'/admin/calltools');
  await page.getByText(/Map the CallTools agent/).waitFor();
  console.log('PASS authenticated admin failure queue.');
  await page.getByLabel('CallTools agent ID').fill('fixture-agent');await page.getByLabel('CRM rep').selectOption(rep.id);
  await page.getByRole('button',{name:'Save mapping'}).click();await page.getByText('Agent mapping saved').waitFor();
  await page.getByRole('button',{name:'Retry'}).click();await page.getByRole('status').filter({hasText:'Imported'}).waitFor();
  const replays=await Promise.all([post(10),post(11),post(11),post(12)]);
  const outcomes=await Promise.all(replays.map(async r=>(await r.json()).status));
  assert.equal(outcomes[0],'applied');assert.equal(outcomes[3],'applied');
  assert.ok(outcomes.every(status=>status==='applied'||status==='ignored'));
  const rows=must(await db.from('hot_leads').select('*').eq('business_name','Synthetic CallTools '+account));
  assert.equal(rows.length,1);
  const lead=rows[0];
  assert.equal(lead.assigned_rep_id,rep.id);assert.equal(lead.owner_profile_id,rep.id);assert.equal(lead.sales_test,true);
  assert.equal(Number(lead.monthly_revenue),44000);assert.equal(lead.notes,'Synthetic callback requested');
  assert.equal(lead.follow_up_status,'scheduled');assert.ok(Date.parse(lead.next_follow_up_date)>Date.now());
  assert.equal(must(await db.from('crm_sales_events').select('id').eq('lead_id',lead.id).eq('kind','lead_created')).length,1);
  const repPage=await signedPage(rep.email);
  await repPage.goto(base+'/hot-leads/'+lead.id);await repPage.getByRole('heading',{name:'CallTools contact'}).waitFor();
  await repPage.getByText('Contact 1501 · Agent fixture-agent').waitFor();
  await page.goto(base+'/admin/calltools');await page.getByRole('heading',{name:'Sync failures · 0'}).waitFor();
  assert.equal((await (await post(12)).json()).status,'suppressed');
  assert.equal((await (await post(12)).json()).status,'suppressed');
  assert.equal(must(await db.from('crm_sales_events').select('id').eq('lead_id',lead.id).eq('kind','lead_created')).length,1);
  await repPage.reload();await repPage.getByRole('alert').filter({hasText:'Contact restricted in CallTools'}).waitFor();
  assert.equal(await repPage.locator('a[href^="mailto:"], a[href^="tel:"]').count(),0);
  assert.equal(must(await db.from('hot_leads').select('next_follow_up_date').eq('id',lead.id).single()).next_follow_up_date,null);
  console.log('PASS assigned rep saw the DNC hold, contact links disappeared and the synced callback was cleared.');
  console.log('PASS actual POST + source enrichment, nonselected rejection, admin mapping/retry in Chromium, rep/opener, callback, concurrent replays, one lead/milestone, visible source details, empty failure queue.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  // Provider logs and request credentials are intentionally excluded.
  if (server.exitCode && logs) console.error('Check the local Next startup or port.');
}
