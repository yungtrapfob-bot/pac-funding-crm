// Loaded only by the local HTTP acceptance runner into its disposable Next server.
if (process.env.QA_CALLTOOLS_LOCAL_ONLY !== 'yes' || process.env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:54321') {
  throw new Error('Local synthetic CallTools test environment required.');
}
const realFetch = globalThis.fetch;
let contactOptedOut=false;
let replayChecks=0;
globalThis.fetch = async function(input,options) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname !== 'app.calltools.io') {
    if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Nonlocal test transport blocked.');
    return realFetch(input,options);
  }
  if (url.origin!=='https://app.calltools.io' || options?.headers?.Authorization!=='Token synthetic-api-only') throw new Error('Unexpected vendor transport.');
  const account=Number(process.env.CALLTOOLS_ACCOUNT_ID);
  const contact=1501;
  const shared={account_id:account,contact};
  const list=results=>({count:results.length,next:null,results});
  const callbackDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10)+'T22:00:00Z';
  const path=url.pathname.replace('/api/','');
  if (path.startsWith('historicalcalldispositions/')) {
    const id=Number(path.split('/')[1]);
    const disposition=id===13 ? 8 : 7;
    // An applied event is received again after the contact opted out in CallTools.
    if(id===12 && ++replayChecks===2) contactOptedOut=true;
    return Response.json({...shared,id,app_user:'fixture-agent',disposition,campaign:29,created_on:new Date(1785589200000+id*60000).toISOString()});
  }
  if (path==='calldispositions/7/') return Response.json({id:7,account_id:account,name:'Add to Hot List',set_contact_dnc:false,set_phone_number_dnc:false});
  if (path==='contacts/'+contact+'/') return Response.json({id:contact,account_id:account,do_not_contact:contactOptedOut,all_phone_numbers_fdnc:false,suppress_until:null,
    company:'Synthetic CallTools '+account,monthly:'44000',first_name:'Test',last_name:'Opener',state:'CA',city:'Fixture City'});
  if (path==='phonenumbers/') return Response.json(list([]));
  if (path==='emailaddresses/') return Response.json(list([{id:2,...shared,email:'fixture-'+account+'@example.test',do_not_contact:false}]));
  if (path==='notes/') return Response.json(list([{id:3,...shared,note:'Synthetic callback requested',created_on:new Date().toISOString()}]));
  if (path==='calendarevents/') return Response.json(list([{id:4,...shared,app_user:'fixture-agent',type:9,event_start:callbackDate}]));
  if (path==='donotcontact/') return Response.json(list([]));
  throw new Error('Undeclared synthetic vendor route');
};
