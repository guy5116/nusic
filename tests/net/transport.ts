import type { Transport } from '../../src/main/net/client';

// Node's fetch stands in for Electron's net.request, which needs a running app. Redirects come
// back unfollowed, as the client expects. A generic User-Agent: this is a test run, not the app.
export const transport: Transport = async (req) => {
  const res = await fetch(req.url, {
    method: req.method,
    headers: { ...req.headers, 'user-agent': 'generic-client/1.0' },
    ...(req.body ? { body: Buffer.from(req.body) } : {}),
    redirect: 'manual',
    signal: req.signal,
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const stream = res.body;
  return {
    status: res.status,
    headers,
    body: (async function* () {
      if (stream) for await (const chunk of stream) yield chunk;
    })(),
  };
};
