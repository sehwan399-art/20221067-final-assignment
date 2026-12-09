import { createServer } from 'node:http';
import { PlanError } from './plan.mjs';

const ownerCookie = 'drop_plan_owner';
function getOwner(req) {
  return (req.headers.cookie || '').match(/(?:^|;\s*)drop_plan_owner=([\w-]{43})(?:;|$)/)?.[1] || '';
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new PlanError('invalid_request');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 80_000) throw new PlanError('invalid_request');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new PlanError('invalid_request'); }
}

async function readImage(req) {
  if (req.headers['content-type'] !== 'image/png') throw new PlanError('invalid_request');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 9_000_000) throw new PlanError('ocr_invalid_image');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function planServer({ plan, appOrigin, callback, recognizeImage }) {
  const appHost = new URL(appOrigin).host;
  const callbackHost = new URL(callback).host;
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, appOrigin);
      if (url.pathname === '/auth/callback' && req.method === 'GET' && req.headers.host === callbackHost) {
        let outcome = 'signed_in';
        try { await plan.complete(url.searchParams); }
        catch (error) { outcome = error instanceof PlanError ? error.code : 'provider_error'; }
        res.writeHead(303, { Location: appOrigin + '/?ai=' + encodeURIComponent(outcome) + '#add' });
        res.end();
        return;
      }
      if (req.headers.host !== appHost) return json(403, { error: 'forbidden' });
      const owner = getOwner(req);
      if (req.method === 'GET' && url.pathname === '/api/ai/status') {
        return json(200, await plan.status(owner));
      }
      if (req.method !== 'POST') return json(404, { error: 'not_found' });
      if (req.headers.origin !== appOrigin) return json(403, { error: 'forbidden' });
      if (url.pathname === '/api/local/ocr' && recognizeImage) {
        return json(200,{ text:await recognizeImage(await readImage(req)) });
      }
      const body = await readJson(req);
      switch (url.pathname) {
        case '/api/ai/connect': {
          const result = await plan.start(owner);
          res.setHeader('Set-Cookie', ownerCookie + '=' + result.owner + '; HttpOnly; SameSite=Strict; Path=/api/ai; Max-Age=2592000');
          return json(200, { authorize: result.authorize });
        }
        case '/api/ai/verify':
          return json(200, await plan.verify(owner, body.creditsDisabled));
        case '/api/ai/summary':
          return json(200, { text: await plan.summarize(owner, body.text) });
        case '/api/ai/summary-batch':
          return json(200, { text: await plan.summarizeBatch(owner, body.bodies) });
        case '/api/ai/organize':
          return json(200, await plan.organize(owner, body));
        case '/api/ai/answer':
          return json(200, await plan.answer(owner,body));
        case '/api/ai/study':
          return json(200, await plan.study(owner,body));
        case '/api/ai/disconnect':
          return json(200, { revoked: await plan.disconnect(owner) });
        default:
          return json(404, { error: 'not_found' });
      }
    } catch (error) {
      // Never return or log provider bodies, credentials, or callback URLs.
      const code = error instanceof PlanError ? error.code : 'service_error';
      return json(code === 'limited' ? 429 : code === 'service_error' ? 503 : 400, { error: code });
    }
  });
}
