import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorizedHeader, callToolsConfig, callToolsReader, eventFromRequest, readDisposition } from '../lib/calltools.ts';

const env = {
  CALLTOOLS_MODE:'pilot', CALLTOOLS_ACCOUNT_ID:'4',CALLTOOLS_DISPOSITION_ID:'7',CALLTOOLS_CALLBACK_TYPE_ID:'9',
  CALLTOOLS_PILOT_EVENT_IDS:'31',CALLTOOLS_PILOT_CONTACT_IDS:'15',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54321',
  CALLTOOLS_FIELD_MAP:'{"business_name":"company","monthly_revenue":"monthly","fico":"credit","website":"site","existing_lender":"lender","employee_size":"employees","best_time_to_call":"best"}',
  CALLTOOLS_API_KEY:'synthetic-only',CALLTOOLS_WEBHOOK_SECRET:'synthetic-only-webhook-secret-for-local-test',
};
const config = callToolsConfig(env);
const now = new Date('2026-11-01T09:00:00Z');
const identity = {account_id:4,contact:15};
const event = {...identity,id:31,app_user:'agent-2',disposition:7,campaign:3,created_on:now.toISOString(),phone_number:'+15555550111'};
const contact = {account_id:4,id:15,do_not_contact:false,all_phone_numbers_fdnc:false,suppress_until:null,company:'QA Supply',
  first_name:'Test',last_name:'Owner',address:'1 Example St.',city:'Test City',state:'CA',zip_code:'00000',monthly:'$35,000.50',credit:650,
  site:'https://example.test',lender:'QA Lender',employees:7,best:'Afternoon'};
const disposition = {id:7,account_id:4,name:'Add to Hot List',set_contact_dnc:false,set_phone_number_dnc:false};
const phone = {id:5,...identity,phone_number:event.phone_number,do_not_contact:false,is_fdnc:false,do_not_sms:false};
const email = {id:10,...identity,email:'rep@example.test',do_not_contact:false};
const callback = {id:112,...identity,app_user:event.app_user,type:9,event_start:'2026-11-02T22:00:00Z'};
const list = results => ({count:results.length,next:null,results});
function source(overrides={}) {
  const paths = [];
  const data = {donotcontact:list([]),donotsms:list([]),donotcontactareacodes:list([]),historicalcalldispositions:event,calldispositions:disposition,contacts:contact,phonenumbers:list([phone]),emailaddresses:list([email]),
    notes:list([{id:120,...identity,note:'Synthetic follow-up',created_on:now.toISOString()}]),
    calendarevents:list([callback,{...callback,id:113,app_user:'different',event_start:'2026-11-01T21:00:00Z'}]),...overrides};
  return {paths,read:async path=>{
    paths.push(path);
    const key=path.split('/')[0];
    if (['phonenumbers','emailaddresses','notes','calendarevents'].includes(key)) assert.equal(new URLSearchParams(path.split('?')[1]).get('contact_id'),'15');
    assert.ok(Object.hasOwn(data,key));
    return data[key];
  }};
}

test('synthetic-only pilot validates scope, credentials and request before provider reads', async()=>{
  assert.equal(callToolsConfig({}),null);
  assert.equal(callToolsConfig({...env,CALLTOOLS_MODE:'live'}),null);
  assert.throws(()=>callToolsConfig({...env,VERCEL_ENV:'production'}));
  assert.throws(()=>callToolsConfig({...env,NEXT_PUBLIC_SUPABASE_URL:'https://other.supabase.co',CALLTOOLS_PILOT_PROJECT_REF:'isolated'}));
  assert.ok(authorizedHeader('Bearer '+config.secret,config.secret));
  assert.equal(authorizedHeader('Bearer wrong',config.secret),false);
  const req=body => new Request('http://localhost/test',{method:'POST',headers:{'Content-Type':'application/json'},body});
  assert.equal(await eventFromRequest(req('{"id":31,"app_user":"untrusted"}')),31);
  await assert.rejects(eventFromRequest(req('{"id":-1}')));
  await assert.rejects(eventFromRequest(req('x'.repeat(9000))));
  const mock=source();
  assert.equal(await readDisposition(32,config,mock.read,now),null);
  assert.deepEqual(mock.paths,[]);
  const moved=source({historicalcalldispositions:{...event,contact:999}});
  assert.equal(await readDisposition(31,config,moved.read,now),null);
  assert.equal(moved.paths.length,1);
});

test('only the authenticated account and selected disposition trigger contact enrichment', async()=>{
  for (const change of [{id:45},{account_id:8},{disposition:11}]) {
    const mock=source({historicalcalldispositions:{...event,...change}});
    assert.equal(await readDisposition(31,config,mock.read,now),null);
    assert.equal(mock.paths.length,1);
  }
  for (const change of [{name:'Follow-up'},{set_phone_number_dnc:true}]) {
    const mock=source({calldispositions:{...disposition,...change}});
    await assert.rejects(readDisposition(31,config,mock.read,now));assert.equal(mock.paths.length,2);
  }
  const credentials=[];
  const read=callToolsReader(config,async(url,options)=>{
    credentials.push([url,options.headers.Authorization,options.redirect]);
    return Response.json({});
  });
  await read('historicalcalldispositions/31/');
  assert.deepEqual(credentials,[['https://app.calltools.io/api/historicalcalldispositions/31/','Token synthetic-only','error']]);
});

test('source fields, allowed channels and rep-specific future callbacks are transferred',async()=>{
  const mock=source();
  const result=await readDisposition(31,config,mock.read,now);
  assert.deepEqual([result.agent,result.contact,result.campaign,result.synthetic,result.suppressed],['agent-2',15,3,true,false]);
  assert.deepEqual(result.fields,{business_name:'QA Supply',monthly_revenue:35000.5,fico:650,website:'https://example.test',
    existing_lender:'QA Lender',employee_size:7,best_time_to_call:'Afternoon',first_name:'Test',last_name:'Owner',
    phone:'+15555550111',email:'rep@example.test',address:'1 Example St.',city:'Test City',state:'CA',zip:'00000',
    callback:callback.event_start,notes:'Synthetic follow-up'});
  assert.ok(mock.paths.some(p=>p.startsWith('calendarevents/')&&p.includes('type_id=9')));
  const invalid=source({contacts:{...contact,credit:'about 650'}});
  await assert.rejects(readDisposition(31,config,invalid.read,now),/Invalid numeric/);
});

test('DNC, opt-outs, missing restrictions and cross-account objects fail closed',async()=>{
  for (const change of [{do_not_contact:true},{all_phone_numbers_fdnc:true},{suppress_until:'2026-12-01T00:00:00Z'}]) {
    const mock=source({contacts:{...contact,...change}});
    assert.equal((await readDisposition(31,config,mock.read,now)).suppressed,true);
    assert.equal(mock.paths.length,3);
  }
  for (const overrides of [{phonenumbers:list([{...phone,is_fdnc:true}])},{phonenumbers:list([{...phone,do_not_sms:true}])},
    {emailaddresses:list([{...email,do_not_contact:true}])}]) {
    const mock=source(overrides);
    assert.equal((await readDisposition(31,config,mock.read,now)).suppressed,true);
    assert.ok(!mock.paths.some(path=>path.startsWith('notes/')));
  }
  for(const key of ['donotcontact','donotsms','donotcontactareacodes']) {
    const mock=source({[key]:{count:1}}); assert.equal((await readDisposition(31,config,mock.read,now)).suppressed,true);
    assert.ok(!mock.paths.some(p=>p.startsWith('notes/')));
  }
  for(const overrides of [{contacts:{...contact,do_not_contact:undefined}}, {notes:list([{id:9,...identity,contact:9,note:'example',created_on:now.toISOString()}])}]) {
    await assert.rejects(readDisposition(31,config,source(overrides).read,now));
  }
});

test('pagination checks every channel before release and never follows an external next URL',async()=>{
  const mock=source();
  const paths=[];
  const result=await readDisposition(31,config,async path=>{
    paths.push(path);
    if(!path.startsWith('phonenumbers/')) return mock.read(path);
    return path.includes('page=2') ? {count:2,next:null,results:[{...phone,id:6,do_not_contact:true}]} :
      {count:2,next:'https://unrelated.example.test',results:[phone]};
  },now);
  assert.equal(result.suppressed,true);
  assert.ok(!paths.some(p=>p.includes('://')));
});

test('delivery replay checks current restrictions without reenriching an already imported lead', async()=>{
  const allowed=source();
  assert.equal(await readDisposition(31,config,allowed.read,now,true),null);
  assert.ok(allowed.paths.some(p=>p.startsWith('donotcontact/')));
  assert.ok(!allowed.paths.some(p=>p.startsWith('notes/') || p.startsWith('calendarevents/')));
  const restricted=source({contacts:{...contact,do_not_contact:true}});
  assert.equal((await readDisposition(31,config,restricted.read,now,true)).suppressed,true);
});
