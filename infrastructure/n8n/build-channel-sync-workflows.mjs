import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import {
  channelAcknowledged,
  validateShipmentWebhook,
  validateStockWebhook,
} from './channel-sync-mapping.mjs';

// The storefront is the local mockchannel demo; replace with the deployed channel adapter URL.
const channelBase = 'http://host.docker.internal:2325/channel';
const node = (id, name, type, version, x, y, parameters, extra = {}) => ({
  id,
  name,
  type: `n8n-nodes-base.${type}`,
  typeVersion: version,
  position: [x, y],
  parameters,
  ...extra,
});
const target = (name) => ({ node: name, type: 'main', index: 0 });
const main = (...names) => ({ main: names.map((name) => [target(name)]) });
const code = (id, name, x, y, jsCode) =>
  node(id, name, 'code', 2, x, y, { mode: 'runOnceForAllItems', jsCode });
const condition = (id, name, x, y, expression) =>
  node(id, name, 'if', 2.2, x, y, {
    conditions: {
      options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
      conditions: [
        {
          id: `${id}-condition`,
          leftValue: expression,
          rightValue: true,
          operator: { type: 'boolean', operation: 'true', singleValue: true },
        },
      ],
      combinator: 'and',
    },
    options: {},
  });
const respond = (id, name, x, y, status, body) =>
  node(id, name, 'respondToWebhook', 1.4, x, y, {
    respondWith: 'json',
    responseBody: body,
    options: { responseCode: status },
  });

function channelWorkflow({
  id,
  name,
  path,
  webhookId,
  hmacCredential,
  validator,
  validatorName,
  errorPrefix,
  channelPath,
}) {
  const verifyName = `Verify signed ${errorPrefix} event`;
  return {
    id,
    name,
    active: false,
    nodes: [
      node(
        'webhook',
        'Signed ORCA event',
        'webhook',
        2,
        0,
        0,
        {
          httpMethod: 'POST',
          path,
          responseMode: 'responseNode',
          options: { rawBody: true },
        },
        { webhookId },
      ),
      code(
        'raw',
        'Capture raw event bytes',
        220,
        0,
        `const items=$input.all(); for(let i=0;i<items.length;i++){ const bytes=await this.helpers.getBinaryDataBuffer(i,'data'); const raw=bytes.toString('utf8'); if(bytes.length>65536 || !Buffer.from(raw,'utf8').equals(bytes)) throw new Error('${errorPrefix}.INVALID_RAW_EVENT'); items[i].json.rawBody=raw; } return items;`,
      ),
      node(
        'hmac',
        'HMAC raw bytes',
        'crypto',
        2,
        440,
        0,
        {
          action: 'hmac',
          type: 'SHA256',
          binaryData: true,
          binaryPropertyName: 'data',
          dataPropertyName: 'computedHmac',
          encoding: 'hex',
        },
        { credentials: { crypto: hmacCredential } },
      ),
      code(
        'verify',
        verifyName,
        660,
        0,
        `${validator.toString()}\nconst items=$input.all();\nconst output=[];\nfor(let i=0;i<items.length;i++){\n try { output.push({json:{valid:true,update:${validatorName}(items[i].json.headers,items[i].json.rawBody,items[i].json.computedHmac)}}); }\n catch { output.push({json:{valid:false}}); }\n}\nreturn output;`,
      ),
      condition(
        'valid',
        'Valid signature and projection?',
        880,
        0,
        '={{ $json.valid === true }}',
      ),
      respond(
        'reject',
        'Reject invalid event',
        1100,
        180,
        401,
        `{"code":"${errorPrefix}.INVALID_SIGNED_EVENT"}`,
      ),
      node(
        'channel',
        'Apply versioned update on channel',
        'httpRequest',
        4.2,
        1100,
        -50,
        {
          method: 'POST',
          url: `${channelBase}/${channelPath}`,
          authentication: 'genericCredentialType',
          genericAuthType: 'httpHeaderAuth',
          sendBody: true,
          specifyBody: 'json',
          jsonBody: '={{ JSON.stringify($json.update) }}',
          options: {
            timeout: 5000,
            redirect: { redirect: { followRedirects: false } },
            response: { response: { fullResponse: true, neverError: true } },
          },
        },
        {
          credentials: {
            httpHeaderAuth: {
              id: 'orca-mockchannel-header',
              name: 'ORCA Mockchannel Header',
            },
          },
          retryOnFail: true,
          maxTries: 3,
          waitBetweenTries: 500,
          onError: 'continueRegularOutput',
        },
      ),
      code(
        'ack',
        'Channel acknowledged?',
        1320,
        -50,
        `${channelAcknowledged.toString()}\nreturn $input.all().map((item)=>({json:{acknowledged:channelAcknowledged(item.json.statusCode,item.json.body)}}));`,
      ),
      condition(
        'is-ack',
        'Durable channel ACK?',
        1540,
        -50,
        '={{ $json.acknowledged === true }}',
      ),
      respond(
        'accepted',
        'Acknowledge ORCA delivery',
        1760,
        -130,
        200,
        '{"accepted":true}',
      ),
      // 503 makes ORCA fanout retry with backoff; the channel itself deduplicates by eventId/version.
      respond(
        'retry',
        'Ask ORCA to retry',
        1760,
        40,
        503,
        `{"code":"${errorPrefix}.CHANNEL_UNAVAILABLE"}`,
      ),
    ],
    connections: {
      'Signed ORCA event': main('Capture raw event bytes'),
      'Capture raw event bytes': main('HMAC raw bytes'),
      'HMAC raw bytes': main(verifyName),
      [verifyName]: main('Valid signature and projection?'),
      'Valid signature and projection?': main(
        'Apply versioned update on channel',
        'Reject invalid event',
      ),
      'Apply versioned update on channel': main('Channel acknowledged?'),
      'Channel acknowledged?': main('Durable channel ACK?'),
      'Durable channel ACK?': main(
        'Acknowledge ORCA delivery',
        'Ask ORCA to retry',
      ),
    },
    settings: {
      executionOrder: 'v1',
      timezone: 'Asia/Ho_Chi_Minh',
      saveDataErrorExecution: 'none',
      saveDataSuccessExecution: 'none',
      saveManualExecutions: false,
      executionTimeout: 60,
    },
    pinData: {},
  };
}

const workflows = {
  'orca-wf07-shipment-status.json': channelWorkflow({
    id: 'orcaShipmentStatusV1',
    name: 'ORCA WF-07 — shipment status to sales channel',
    path: 'orca/shipment-status',
    webhookId: 'orca-wf07-shipment-status',
    hmacCredential: {
      id: 'orca-shipment-webhook-hmac',
      name: 'ORCA Shipment Webhook HMAC',
    },
    validator: validateShipmentWebhook,
    validatorName: 'validateShipmentWebhook',
    errorPrefix: 'WF07',
    channelPath: 'shipment-events',
  }),
  'orca-wf08-available-stock.json': channelWorkflow({
    id: 'orcaAvailableStockV1',
    name: 'ORCA WF-08 — available stock to sales channel (UC-70)',
    path: 'orca/available-stock',
    webhookId: 'orca-wf08-available-stock',
    hmacCredential: {
      id: 'orca-stock-webhook-hmac',
      name: 'ORCA Stock Webhook HMAC',
    },
    validator: validateStockWebhook,
    validatorName: 'validateStockWebhook',
    errorPrefix: 'WF08',
    channelPath: 'stock-events',
  }),
};

for (const [file, wf] of Object.entries(workflows)) {
  await writeFile(
    new URL(`./workflows/${file}`, import.meta.url),
    await format(JSON.stringify(wf), { parser: 'json' }),
  );
}
