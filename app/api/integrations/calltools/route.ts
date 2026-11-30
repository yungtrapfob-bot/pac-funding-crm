import { authorizedHeader, callToolsConfig, eventFromRequest } from '@/lib/calltools';
import { importCallToolsEvent } from '@/lib/calltools-import';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  let config;
  try { config = callToolsConfig(process.env); }
  catch { return Response.json({error:'Integration configuration is incomplete.'},{status:503}); }
  if (!config) return new Response(null,{status:404});
  if (!authorizedHeader(req.headers.get('authorization'),config.secret)) return new Response(null,{status:401});
  let id;
  try { id = await eventFromRequest(req); }
  catch { return Response.json({error:'Provide a valid disposition event ID.'},{status:400}); }
  try {
    const status = await importCallToolsEvent(config,id);
    return Response.json({status},{status:status === 'failed' ? 202 : 200});
  } catch { return Response.json({error:'Import unavailable. Retry this event.'},{status:503}); }
}
