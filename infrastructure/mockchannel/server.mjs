import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  createChannelState,
  isShipmentUpdate,
  isStockUpdate,
} from './channel-state.mjs';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function mockchannelConfig(env) {
  const endpoint = new URL(env.MOCKCHANNEL_N8N_WEBHOOK_URL);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !(
      endpoint.protocol === 'https:' ||
      (endpoint.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', 'host.docker.internal', 'n8n'].includes(
          endpoint.hostname,
        ))
    )
  ) {
    throw new Error(
      'Configure a trusted HTTPS n8n webhook or a local development endpoint.',
    );
  }
  const token = env.MOCKCHANNEL_WEBHOOK_TOKEN;
  if (!token || token.length < 16 || /[\r\n]/.test(token))
    throw new Error('Set MOCKCHANNEL_WEBHOOK_TOKEN (16+ characters).');
  if (
    !env.MOCKCHANNEL_ORCA_OPTIONS_URL &&
    !UUID.test(env.MOCKCHANNEL_PRODUCT_ID ?? '')
  )
    throw new Error(
      'Set a real active seller product UUID in MOCKCHANNEL_PRODUCT_ID.',
    );
  const port = Number(env.MOCKCHANNEL_PORT ?? 2325);
  let optionsEndpoint;
  if (env.MOCKCHANNEL_ORCA_OPTIONS_URL) {
    const url = new URL(env.MOCKCHANNEL_ORCA_OPTIONS_URL);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', 'host.docker.internal'].includes(
            url.hostname,
          ))
      )
    )
      throw new Error('Use a trusted ORCA options endpoint.');
    if (
      !env.MOCKCHANNEL_ORCA_API_KEY ||
      /[\r\n]/.test(env.MOCKCHANNEL_ORCA_API_KEY)
    )
      throw new Error(
        'Set the seller order API key on the mockchannel server.',
      );
    optionsEndpoint = url.href;
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Invalid mockchannel port.');
  // WF-07/WF-08 from a local n8n container reach the host through host.docker.internal; keep the
  // default loopback bind unless the demo explicitly needs that route.
  const listenHost = env.MOCKCHANNEL_LISTEN_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(listenHost))
    throw new Error('MOCKCHANNEL_LISTEN_HOST must be 127.0.0.1 or 0.0.0.0.');
  return {
    endpoint: endpoint.href,
    token,
    productId: env.MOCKCHANNEL_PRODUCT_ID,
    productName: env.MOCKCHANNEL_PRODUCT_NAME ?? 'Demo SKU',
    port,
    optionsEndpoint,
    orcaApiKey: env.MOCKCHANNEL_ORCA_API_KEY,
    listenHost,
  };
}

function sameToken(expected, received) {
  if (typeof received !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(request, limit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) return { tooLarge: true };
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { invalid: true };
  }
}

export function createMockchannelServer(
  config,
  transport = fetch,
  channel = createChannelState(),
) {
  const html = readFile(new URL('./index.html', import.meta.url));
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const json = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const host = (request.headers.host ?? '').split(':')[0];
    // SS-1273/SS-1317: n8n applies signed ORCA updates with the shared channel token. Deliveries are
    // at-least-once; the state deduplicates by eventId and keeps the newest event time/version.
    if (
      request.method === 'POST' &&
      ['/channel/shipment-events', '/channel/stock-events'].includes(
        request.url,
      )
    ) {
      if (!['localhost', '127.0.0.1', 'host.docker.internal'].includes(host)) {
        json(400, { code: 'INVALID_HOST' });
        return;
      }
      if (!sameToken(config.token, request.headers['x-mockchannel-token'])) {
        json(401, { code: 'INVALID_CHANNEL_TOKEN' });
        return;
      }
      const body = await readJson(request, 16384);
      if (body.tooLarge) {
        json(413, { code: 'PAYLOAD_TOO_LARGE' });
        return;
      }
      const isShipment = request.url === '/channel/shipment-events';
      if (
        body.invalid ||
        !(isShipment ? isShipmentUpdate(body.value) : isStockUpdate(body.value))
      ) {
        json(400, { code: 'INVALID_CHANNEL_UPDATE' });
        return;
      }
      json(
        200,
        isShipment
          ? channel.applyShipment(body.value)
          : channel.applyStock(body.value),
      );
      return;
    }
    if (!['localhost', '127.0.0.1'].includes(host)) {
      json(400, { code: 'INVALID_HOST' });
      return;
    }
    try {
      if (request.method === 'GET' && request.url === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(await html);
        return;
      }
      if (
        request.method === 'GET' &&
        ['/client.js', '/styles.css'].includes(request.url)
      ) {
        response.writeHead(200, {
          'Content-Type': request.url.endsWith('.js')
            ? 'text/javascript'
            : 'text/css',
        });
        response.end(
          await readFile(new URL(`.${request.url}`, import.meta.url)),
        );
        return;
      }
      if (request.method === 'GET' && request.url === '/channel/state') {
        json(200, channel.snapshot());
        return;
      }
      if (request.method === 'GET' && request.url === '/config') {
        if (config.optionsEndpoint) {
          const upstream = await transport(config.optionsEndpoint, {
            headers: { 'X-Api-Key': config.orcaApiKey },
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
          const body = await upstream.json();
          if (
            !upstream.ok ||
            body?.success !== true ||
            !Array.isArray(body.data?.products) ||
            !Array.isArray(body.data?.locations)
          ) {
            json(502, { code: 'DIRECTORY_UNAVAILABLE' });
            return;
          }
          json(200, {
            products: body.data.products,
            locations: body.data.locations,
          });
          return;
        }
        json(200, {
          productId: config.productId,
          productName: config.productName,
          locations: [],
        });
        return;
      }
      if (request.method !== 'POST' || request.url !== '/orders') {
        json(404, { code: 'NOT_FOUND' });
        return;
      }
      if (
        request.headers.origin &&
        request.headers.origin !== `http://${request.headers.host}`
      ) {
        json(403, { code: 'INVALID_ORIGIN' });
        return;
      }
      if (!request.headers['content-type']?.startsWith('application/json')) {
        json(415, { code: 'JSON_REQUIRED' });
        return;
      }
      const key = request.headers['x-idempotency-key'];
      if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
        json(400, { code: 'INVALID_REFERENCE' });
        return;
      }
      let length = 0;
      const chunks = [];
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 65536) {
          json(413, { code: 'PAYLOAD_TOO_LARGE' });
          return;
        }
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const upstream = await transport(config.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/json',
          'X-Mockchannel-Token': config.token,
        },
        body: JSON.stringify({ rowId: key, order: input }),
      });
      const body = await upstream.json();
      if (
        upstream.status === 202 &&
        body?.success === true &&
        UUID.test(body.data?.orderId ?? '') &&
        body.data?.status === 'RECEIVED'
      ) {
        json(202, {
          success: true,
          data: { orderId: body.data.orderId, status: 'RECEIVED' },
        });
      } else {
        json(
          upstream.status >= 400 && upstream.status <= 599
            ? upstream.status
            : 502,
          { code: 'ORDER_NOT_CONFIRMED' },
        );
      }
    } catch {
      json(502, { code: 'RETRY_SAME_REFERENCE' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = mockchannelConfig(process.env);
  const server = createMockchannelServer(config);
  server.listen(config.port, config.listenHost, () => {
    console.log(`Mock storefront: http://127.0.0.1:${config.port}`);
  });
  const close = () => server.close();
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}
