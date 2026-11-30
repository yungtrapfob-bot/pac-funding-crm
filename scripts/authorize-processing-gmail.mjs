import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const mailbox = 'processing@paragonaltcap.com';

export async function authorization(options) {
  const {credentials, labelName, outputDir, openLogin, request = fetch} = options;
  if (!credentials?.client_id || !credentials?.client_secret || !labelName?.trim()) {
    throw new Error('Supply a Google Desktop app client and the dedicated pilot label name.');
  }
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let finish;
  const callback = new Promise((resolve, reject) => { finish = {resolve,reject}; });
  const server = createServer((req,res) => {
    const url = new URL(req.url,'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/') { res.writeHead(404).end(); return; }
    if (url.searchParams.get('state') !== state) { res.writeHead(403).end(); return; }
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    if (url.searchParams.has('error') || !url.searchParams.get('code')) {
      res.writeHead(400).end('Consent was not granted. You may close this window.');
      finish.reject(new Error('Google consent did not complete.'));
      return;
    }
    res.end('Authorization received. Return to the local setup terminal.');
    finish.resolve(url.searchParams.get('code'));
  });
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  const redirect = 'http://127.0.0.1:'+server.address().port;
  const login = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  login.search = new URLSearchParams({
    client_id:credentials.client_id,redirect_uri:redirect,response_type:'code',
    scope,access_type:'offline',prompt:'consent',login_hint:mailbox,state,
    code_challenge:challenge,code_challenge_method:'S256',
  }).toString();
  const timeout = setTimeout(()=>finish.reject(new Error('Local consent timed out.')),180000);
  try {
    const [,code] = await Promise.all([openLogin(login),callback]);
    const tokenResponse = await request('https://oauth2.googleapis.com/token',{
      method:'POST', signal:AbortSignal.timeout(10000), body:new URLSearchParams({
        code,client_id:credentials.client_id,client_secret:credentials.client_secret,
        grant_type:'authorization_code',redirect_uri:redirect,code_verifier:verifier,
      }),
    });
    if (!tokenResponse.ok) throw new Error('Google could not exchange the authorization code.');
    const token=await tokenResponse.json();
    if (token.scope?.trim() !== scope || !token.access_token || !token.refresh_token) {
      throw new Error('The grant must contain exactly gmail.readonly and an offline refresh token.');
    }
    async function read(path) {
      const result = await request('https://gmail.googleapis.com/gmail/v1/users/me/'+path,{
        headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(10000),
      });
      if (!result.ok) throw new Error('Google could not verify the mailbox or pilot label.');
      return result.json();
    }
    if ((await read('profile')).emailAddress?.toLowerCase() !== mailbox) throw new Error('Incorrect processing mailbox.');
    const {labels=[]} = await read('labels?fields=labels(id,name,type)');
    const matches=labels.filter(label => label.type === 'user' && label.name === labelName);
    if (matches.length !== 1) throw new Error('The dedicated user-created label must already exist in the processing mailbox.');

    await mkdir(outputDir,{recursive:true,mode:0o700});
    const parent=await realpath(outputDir);
    const repo=resolve(fileURLToPath(new URL('..',import.meta.url)));
    const within=relative(repo,parent);
    if (!within || (within !== '..' && !within.startsWith('..'+sep))) throw new Error('Store credentials outside the repository.');
    const directory=await mkdtemp(join(parent,'gmail-'));
    const file=join(directory,'processing-gmail.json');
    await writeFile(file,JSON.stringify({
      PROCESSING_GMAIL_CLIENT_ID:credentials.client_id,PROCESSING_GMAIL_CLIENT_SECRET:credentials.client_secret,
      PROCESSING_GMAIL_REFRESH_TOKEN:token.refresh_token,PROCESSING_GMAIL_LABEL_ID:matches[0].id,
    }),{flag:'wx',mode:0o600});
    return file;
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [clientFile,labelName]=process.argv.slice(2);
  if (!clientFile || !labelName || process.argv.length !== 4) {
    console.error('Usage: node scripts/authorize-processing-gmail.mjs PATH_TO_DESKTOP_CLIENT_JSON "PILOT LABEL NAME"');
    process.exitCode=1;
  } else {
    try {
      const credentials=JSON.parse(await readFile(clientFile,'utf8')).installed;
      const file=await authorization({credentials,labelName,outputDir:join(homedir(),'.config','pac-crm'),
        openLogin:url=>console.log('Open this Google consent URL in the browser on this computer:\n'+url.href)});
      console.log('Verified read-only processing credentials saved in a private file:',file);
    } catch (error) {
      // Raw provider payloads, URLs, credential input, and unexpected exceptions can contain secrets.
      const known = ['Supply a Google','Google consent','Local consent','Google could','The grant must','Incorrect processing',
        'The dedicated user','Store credentials'];
      console.error(known.some(prefix=>error.message?.startsWith(prefix))?error.message:'Secure Gmail setup failed.');
      process.exitCode=1;
    }
  }
}
