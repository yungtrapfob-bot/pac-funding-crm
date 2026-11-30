function loopbackOrigin(value: string | undefined) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function providerPilotEnvironment() {
  if (process.env.VERCEL_ENV === 'preview') return true;
  return process.env.PROCESSING_LOCAL_PILOT === 'true' && !process.env.VERCEL && !process.env.VERCEL_ENV
    && loopbackOrigin(process.env.NEXT_PUBLIC_APP_URL) && loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
}
