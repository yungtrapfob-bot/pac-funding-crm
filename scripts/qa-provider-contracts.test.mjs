import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// Next resolves this marker to an empty module for its server build.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') return next('next/dist/compiled/server-only/empty.js', context);
    return next(specifier, context);
  },
});

function configure(t, env) {
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('local pilot requires explicit opt-in and loopback app and database origins', async t => {
  const {providerPilotEnvironment} = await import('../lib/provider-pilot.ts');
  configure(t, {PROCESSING_LOCAL_PILOT:'true', VERCEL:undefined, VERCEL_ENV:undefined,
    NEXT_PUBLIC_APP_URL:'http://127.0.0.1:3000', NEXT_PUBLIC_SUPABASE_URL:'http://localhost:54321'});
  assert.equal(providerPilotEnvironment(),true);
  for (const unsafe of ['https://db.example.test', 'http://localhost.example.test', 'http://localhost@db.example.test',
    'ftp://localhost', 'http://localhost/proxy', '']) {
    process.env.NEXT_PUBLIC_SUPABASE_URL=unsafe;
    assert.equal(providerPilotEnvironment(),false,unsafe);
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL='http://[::1]:54321';
  delete process.env.PROCESSING_LOCAL_PILOT;
  assert.equal(providerPilotEnvironment(),false);
  process.env.PROCESSING_LOCAL_PILOT='true';
  process.env.VERCEL_ENV='production';
  assert.equal(providerPilotEnvironment(),false);
});

test('Responses adapter submits synthetic PDF bytes and rejects incomplete or unparseable output', async t => {
  const {getDocumentAnalysisProvider} = await import('../lib/document-analysis-provider.ts');
  configure(t,{PROCESSING_ANALYSIS_MODEL:'synthetic-vision-model', OPENAI_API_KEY:'test-only'});
  const pdf = new TextEncoder().encode('%PDF-1.4\nsynthetic statement only\n%%EOF');
  const documents = [{type:'statement',bytes:pdf.buffer}];
  const facts = {application:null,statements:[],flags:['unreadable']};
  const response = {status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(facts)}]}]};
  const send = t.mock.method(globalThis,'fetch',async (url, request) => {
    assert.equal(String(url),'https://api.openai.com/v1/responses');
    const body=JSON.parse(request.body);
    assert.equal(body.store,false);
    assert.equal(body.model,'synthetic-vision-model');
    assert.equal(body.input[0].content[0].filename,'0-statement.pdf');
    assert.deepEqual(Buffer.from(body.input[0].content[0].file_data.split(',')[1],'base64'),Buffer.from(pdf));
    return Response.json(response);
  });
  const service=getDocumentAnalysisProvider('openai-pilot');
  assert.deepEqual(await service.extract(documents),facts);
  response.status='incomplete';
  await assert.rejects(service.extract(documents),/incomplete/);
  response.status='completed'; response.output[0].content[0].text='{"wrong":"shape"}';
  await assert.rejects(service.extract(documents));
  assert.equal(send.mock.callCount(),3);
});

test('Gmail adapter reads only the configured identity and user label and skips vanished messages', async t => {
  const {gmailProcessingMailbox} = await import('../lib/processing-mailbox.ts');
  configure(t,{PROCESSING_GMAIL_CLIENT_ID:'test-client', PROCESSING_GMAIL_CLIENT_SECRET:'test-secret',
    PROCESSING_GMAIL_REFRESH_TOKEN:'test-refresh', PROCESSING_GMAIL_LABEL_ID:'Label_QA'});
  const scope = 'https://www.googleapis.com/auth/gmail.readonly';
  let tokenScope=scope, mailbox='processing@paragonaltcap.com', labelType='user';
  const reads=[];
  t.mock.method(globalThis,'fetch',async (url, init) => {
    if (String(url)==='https://oauth2.googleapis.com/token') {
      assert.equal(init.method,'POST');
      assert.equal(init.body.get('grant_type'),'refresh_token');
      return Response.json({access_token:'synthetic',scope:tokenScope});
    }
    const parsed=new URL(url);
    assert.equal(parsed.origin,'https://gmail.googleapis.com');
    assert.equal(init.method ?? 'GET','GET');
    assert.equal(init.headers.Authorization,'Bearer synthetic');
    const path=parsed.pathname.replace('/gmail/v1/users/me','')+parsed.search;
    reads.push(path);
    if(path==='/profile') return Response.json({emailAddress:mailbox,historyId:'10'});
    if(path.startsWith('/labels/Label_QA?')) return Response.json({id:'Label_QA',type:labelType});
    if(path.startsWith('/messages?')) {
      assert.equal(parsed.searchParams.get('labelIds'),'Label_QA');
      return Response.json({messages:[{id:'new'},{id:'removed'},{id:'deleted'}]});
    }
    if(path==='/messages/removed?format=minimal') return Response.json({labelIds:['INBOX']});
    if(path==='/messages/deleted?format=minimal') return new Response('',{status:404});
    if(path==='/messages/new?format=minimal') return Response.json({labelIds:['Label_QA']});
    if(path==='/messages/new?format=full') return Response.json({labelIds:['Label_QA'],payload:{
      mimeType:'text/plain',headers:[{name:'From',value:'synthetic@example.test'}],
      body:{data:Buffer.from('Synthetic offer only').toString('base64url')},
    }});
    assert.fail('Unexpected mail read '+path);
  });
  const client=gmailProcessingMailbox();
  const page=await client.read(null);
  assert.deepEqual(page.messages.map(message=>[message.id,message.text,message.senderVerified]),[['new','Synthetic offer only',false]]);
  assert.equal(page.next.historyId,'10');
  reads.length=0; labelType='system';
  await assert.rejects(client.read(null),/user-created/);
  assert.ok(reads.every(path=>!path.startsWith('/messages')));
  reads.length=0; mailbox='wrong@example.test';
  await assert.rejects(client.read(null),/Authorize/);
  assert.deepEqual(reads,['/profile']);
  reads.length=0; tokenScope=scope+' https://mail.google.com/';
  await assert.rejects(client.read(null),/gmail.readonly/);
  assert.deepEqual(reads,[]);
});

test('desktop OAuth binds state and PKCE to loopback, verifies identity and stores only private offline credentials', async t => {
  const { authorization } = await import('./authorize-processing-gmail.mjs');
  const { createHash } = await import('node:crypto');
  const { mkdtemp, readFile, stat, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const outputDir=await mkdtemp(join(tmpdir(),'pac-synthetic-auth-'));
  t.after(()=>rm(outputDir,{force:true,recursive:true}));
  let login;
  const file=await authorization({
    credentials:{client_id:'synthetic-client',client_secret:'synthetic-secret'},labelName:'Synthetic QA',outputDir,
    openLogin:async url=>{
      login=url;
      const callback=new URL(url.searchParams.get('redirect_uri'));
      assert.equal(callback.hostname,'127.0.0.1');
      callback.search=new URLSearchParams({state:'wrong',code:'synthetic'}).toString();
      assert.equal((await fetch(callback)).status,403);
      callback.searchParams.set('state',url.searchParams.get('state'));
      assert.equal((await fetch(callback)).status,200);
    },
    request:async (url,init)=>{
      if (url==='https://oauth2.googleapis.com/token') {
        assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),login.searchParams.get('code_challenge'));
        assert.equal(init.body.get('redirect_uri'),login.searchParams.get('redirect_uri'));
        return Response.json({access_token:'synthetic-short-lived',refresh_token:'synthetic-refresh',scope:login.searchParams.get('scope')});
      }
      assert.equal(init.headers.Authorization,'Bearer synthetic-short-lived');
      if (url.endsWith('/profile')) return Response.json({emailAddress:'processing@paragonaltcap.com'});
      assert.match(url,/\/labels\?fields=/);
      return Response.json({labels:[{name:'Synthetic QA',id:'Label_synthetic',type:'user'}]});
    },
  });
  assert.equal((await stat(file)).mode & 0o777,0o600);
  const saved=JSON.parse(await readFile(file,'utf8'));
  assert.equal(saved.PROCESSING_GMAIL_LABEL_ID,'Label_synthetic');
  assert.equal(saved.PROCESSING_GMAIL_REFRESH_TOKEN,'synthetic-refresh');
  assert.ok(!Object.values(saved).includes('synthetic-short-lived'));
});
