import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import {
  validateAsnWebhook,
  matchAsnNotice,
} from './asn-notification-mapping.mjs';
const base = 'https://api.orcaaxis.tech/api/v1/asn-notifications';
const credentials = {
  httpHeaderAuth: { id: 'orca-seller-jwt', name: 'ORCA Seller JWT' },
};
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
const http = (id, name, x, y, url, method = 'GET', jsonBody) =>
  node(
    id,
    name,
    'httpRequest',
    4.2,
    x,
    y,
    {
      method,
      url,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      ...(jsonBody ? { sendBody: true, specifyBody: 'json', jsonBody } : {}),
      options: {
        timeout: 5000,
        redirect: { redirect: { followRedirects: false } },
      },
    },
    { credentials, retryOnFail: true, maxTries: 3, waitBetweenTries: 500 },
  );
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
const wf = {
  id: 'orcaAsnReceivedV1',
  name: 'ORCA WF-05 — reviewed ASN receipt notification',
  active: false,
  nodes: [
    node(
      'webhook',
      'Signed ASN event',
      'webhook',
      2,
      0,
      0,
      {
        httpMethod: 'POST',
        path: 'orca/asn-received',
        responseMode: 'responseNode',
        options: { rawBody: true },
      },
      { webhookId: 'orca-wf05-asn-received' },
    ),
    code(
      'raw',
      'Capture raw event bytes',
      120,
      0,
      "const items=$input.all(); for(let i=0;i<items.length;i++){ const bytes=await this.helpers.getBinaryDataBuffer(i,'data'); const raw=bytes.toString('utf8'); if(bytes.length>65536 || !Buffer.from(raw,'utf8').equals(bytes)) throw new Error('WF05.INVALID_RAW_EVENT'); items[i].json.rawBody=raw; } return items;",
    ),
    node(
      'hmac',
      'HMAC raw bytes',
      'crypto',
      2,
      220,
      0,
      {
        action: 'hmac',
        type: 'SHA256',
        binaryData: true,
        binaryPropertyName: 'data',
        dataPropertyName: 'computedHmac',
        encoding: 'hex',
      },
      {
        credentials: {
          crypto: {
            id: 'orca-asn-webhook-hmac',
            name: 'ORCA ASN Webhook HMAC',
          },
        },
      },
    ),
    code(
      'verify',
      'Verify signed ASN event',
      440,
      0,
      `${validateAsnWebhook.toString()}\nconst items=$input.all();\nconst output=[];\nfor(let i=0;i<items.length;i++){\n try { const raw=items[i].json.rawBody;\n output.push({json:{valid:true,...validateAsnWebhook(items[i].json.headers,raw,items[i].json.computedHmac)}}); }\n catch { output.push({json:{valid:false}}); }\n}\nreturn output;`,
    ),
    condition(
      'valid',
      'Valid signature and projection?',
      650,
      0,
      '={{ $json.valid === true }}',
    ),
    node('reject', 'Reject invalid event', 'respondToWebhook', 1.4, 880, 180, {
      respondWith: 'json',
      responseBody: '{"code":"WF05.INVALID_SIGNED_EVENT"}',
      options: { responseCode: 401 },
    }),
    http(
      'read',
      'Read authoritative seller notice',
      880,
      -50,
      `${base}/{{ $json.id }}`.replace('https:', '=https:'),
    ),
    code(
      'match',
      'Match authoritative notice',
      1100,
      -50,
      `${matchAsnNotice.toString()}\nreturn $input.all().map((item,index)=>({json:matchAsnNotice(item.json,$('Verify signed ASN event').all()[index].json),pairedItem:{item:index}}));`,
    ),
    node(
      'ack',
      'Acknowledge durable notice',
      'respondToWebhook',
      1.4,
      1320,
      -50,
      {
        respondWith: 'json',
        responseBody: '{"accepted":true}',
        options: { responseCode: 200 },
      },
    ),
    node(
      'poll',
      'Recover pending seller notices',
      'scheduleTrigger',
      1.2,
      880,
      360,
      { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } },
    ),
    http('pending', 'Read pending seller notices', 1100, 360, base),
    code(
      'expand',
      'Expand pending notices',
      1320,
      360,
      "const response=$input.first().json; if(response.success!==true || !Array.isArray(response.data?.items)) throw new Error('WF05.INVALID_PENDING_RESPONSE'); return response.data.items.map(item=>({json:item}));",
    ),
    condition(
      'is-pending',
      'Notice is pending?',
      1550,
      0,
      "={{ $json.status === 'PENDING' }}",
    ),
    node('reference', 'Generate delivery claim', 'crypto', 2, 1780, 0, {
      action: 'generate',
      encodingType: 'uuid',
      dataPropertyName: 'claimRef',
    }),
    http(
      'claim',
      'Claim receipt delivery',
      2000,
      0,
      `=${base}/{{ $json.id }}/claim`,
      'POST',
      '={{ JSON.stringify({claimRef:$json.claimRef}) }}',
    ),
    condition(
      'should-send',
      'First confirmed claim?',
      2220,
      0,
      '={{ $json.success === true && $json.data?.shouldSend === true }}',
    ),
    node(
      'email',
      'Send receipt email',
      'emailSend',
      2.1,
      2450,
      0,
      {
        fromEmail: 'notifications@example.invalid',
        toEmail: '={{ $json.data.recipient }}',
        subject: 'ORCA — Kết quả nhận hàng',
        emailFormat: 'text',
        text: '=ASN: {{ $json.data.payload.asnCode }}\nĐã kiểm đếm: {{ $json.data.payload.receivedQty }}\nChấp nhận: {{ $json.data.payload.acceptedQty }}\nCách ly: {{ $json.data.payload.quarantinedQty }}\nTừ chối: {{ $json.data.payload.rejectedQty }}\nSố lượng chấp nhận sẽ có thể bán sau khi nhân viên xác nhận cất hàng. Xem ASN trong tài khoản ORCA của bạn.',
        options: {},
      },
      {
        credentials: {
          smtp: { id: 'orca-smtp-placeholder', name: 'ORCA SMTP' },
        },
        onError: 'continueErrorOutput',
      },
    ),
    http(
      'delivered',
      'Record SMTP acknowledgement',
      2700,
      -70,
      `=${base}/{{ $('Claim receipt delivery').item.json.data.id }}/outcome`,
      'POST',
      "={{ JSON.stringify({claimRef:$('Claim receipt delivery').item.json.data.claimRef,status:'DELIVERED'}) }}",
    ),
    http(
      'unknown',
      'Record uncertain provider outcome',
      2700,
      130,
      `=${base}/{{ $('Claim receipt delivery').item.json.data.id }}/outcome`,
      'POST',
      "={{ JSON.stringify({claimRef:$('Claim receipt delivery').item.json.data.claimRef,status:'UNKNOWN'}) }}",
    ),
  ],
  connections: {
    'Signed ASN event': main('Capture raw event bytes'),
    'Capture raw event bytes': main('HMAC raw bytes'),
    'HMAC raw bytes': main('Verify signed ASN event'),
    'Verify signed ASN event': main('Valid signature and projection?'),
    'Valid signature and projection?': main(
      'Read authoritative seller notice',
      'Reject invalid event',
    ),
    'Read authoritative seller notice': main('Match authoritative notice'),
    'Match authoritative notice': main('Acknowledge durable notice'),
    'Acknowledge durable notice': main('Notice is pending?'),
    'Recover pending seller notices': main('Read pending seller notices'),
    'Read pending seller notices': main('Expand pending notices'),
    'Expand pending notices': main('Notice is pending?'),
    'Notice is pending?': { main: [[target('Generate delivery claim')], []] },
    'Generate delivery claim': main('Claim receipt delivery'),
    'Claim receipt delivery': main('First confirmed claim?'),
    'First confirmed claim?': { main: [[target('Send receipt email')], []] },
    'Send receipt email': main(
      'Record SMTP acknowledgement',
      'Record uncertain provider outcome',
    ),
  },
  settings: {
    executionOrder: 'v1',
    timezone: 'Asia/Ho_Chi_Minh',
    saveDataErrorExecution: 'none',
    saveDataSuccessExecution: 'none',
    saveManualExecutions: false,
    executionTimeout: 120,
  },
  pinData: {},
};
await writeFile(
  new URL('./workflows/orca-wf05-asn-received.json', import.meta.url),
  await format(JSON.stringify(wf), { parser: 'json' }),
);

const edgeBase = new URL('/api/v1/asn-notification-edge/', base);
const edgePath = 'orca-wf05-receipt-push';
const edgeCredentials = {
  httpHeaderAuth: {
    id: 'orca-asn-notification-edge-placeholder',
    name: 'ORCA ASN Notification Edge',
  },
};
const edgeHttp = (id, name, x, y, route, body) => ({
  ...http(id, name, x, y, new URL(route, edgeBase).href, 'POST', body),
  credentials: edgeCredentials,
  onError: 'continueErrorOutput',
});
const claimName = 'Generate edge delivery claim';
const outcomeBody = (status) =>
  `={{ JSON.stringify({ticket:$('${claimName}').item.json.ticket, claimRef:$('${claimName}').item.json.claimRef, status:'${status}'}) }}`;
const edge = {
  id: 'orcaWf05ReceiptPushV1',
  name: 'ORCA WF-05 webhook — reviewed ASN receipt notification',
  active: false,
  nodes: [
    node(
      'push',
      'Receive ASN tickets from BE',
      'webhook',
      2,
      0,
      0,
      {
        httpMethod: 'POST',
        path: edgePath,
        authentication: 'headerAuth',
        responseMode: 'responseNode',
        options: {},
      },
      { webhookId: edgePath, credentials: edgeCredentials },
    ),
    code(
      'validate',
      'Validate ASN ticket batch',
      220,
      0,
      `const body = $input.first().json.body;
const items = body?.items;
const valid = body && Object.keys(body).length === 1 &&
  Array.isArray(items) && items.length >= 1 && items.length <= 20 &&
  items.every(item => item && Object.keys(item).length === 1 &&
    typeof item.ticket === 'string' && item.ticket.length <= 1024 &&
    /^[a-zA-Z0-9_-]+\\.[a-zA-Z0-9_-]+$/.test(item.ticket));
return [{json: valid ? {valid: true, items} : {valid: false}}];`,
    ),
    condition(
      'is-batch',
      'Valid ASN ticket batch?',
      440,
      0,
      '={{ $json.valid }}',
    ),
    node('accept', 'Acknowledge ASN batch', 'respondToWebhook', 1.4, 660, -80, {
      respondWith: 'json',
      responseBody: '{"accepted":true}',
      options: { responseCode: 200 },
    }),
    node('reject', 'Reject ASN batch', 'respondToWebhook', 1.4, 660, 120, {
      respondWith: 'json',
      responseBody: '{"code":"WF05.INVALID_TICKET_BATCH"}',
      options: { responseCode: 400 },
    }),
    code(
      'expand',
      'Expand ASN tickets',
      880,
      -80,
      'return $input.first().json.items.map(({ticket}) => ({json:{ticket}}));',
    ),
    node('loop', 'Process one ASN ticket', 'splitInBatches', 3, 1100, -80, {
      batchSize: 1,
      options: {},
    }),
    node('reference', claimName, 'crypto', 2, 1320, -80, {
      action: 'generate',
      encodingType: 'uuid',
      dataPropertyName: 'claimRef',
    }),
    edgeHttp(
      'claim',
      'Claim ASN email',
      1540,
      -80,
      'claim',
      '={{ JSON.stringify({ticket:$json.ticket, claimRef:$json.claimRef}) }}',
    ),
    condition(
      'first',
      'First ASN email claim?',
      1760,
      -80,
      '={{ $json.success === true && $json.data?.shouldSend === true }}',
    ),
    node(
      'send',
      'Send reviewed ASN email',
      'emailSend',
      2.1,
      1980,
      -80,
      {
        fromEmail: 'notifications@example.invalid',
        toEmail: '={{ $json.data.notice.recipient }}',
        subject: 'ORCA — Kết quả nhận hàng',
        emailFormat: 'text',
        text: '=ASN: {{ $json.data.notice.payload.asnCode }}\nĐã kiểm đếm: {{ $json.data.notice.payload.receivedQty }}\nChấp nhận: {{ $json.data.notice.payload.acceptedQty }}\nCách ly: {{ $json.data.notice.payload.quarantinedQty }}\nTừ chối: {{ $json.data.notice.payload.rejectedQty }}\nSố lượng chấp nhận sẽ có thể bán sau khi nhân viên xác nhận cất hàng. Xem ASN trong tài khoản ORCA của bạn.',
        options: {},
      },
      {
        credentials: {
          smtp: { id: 'orca-smtp-placeholder', name: 'ORCA SMTP' },
        },
        retryOnFail: false,
        onError: 'continueErrorOutput',
      },
    ),
    edgeHttp(
      'delivered',
      'Record ASN SMTP acknowledgement',
      2200,
      -160,
      'outcome',
      outcomeBody('DELIVERED'),
    ),
    edgeHttp(
      'unknown',
      'Record ASN SMTP uncertainty',
      2200,
      40,
      'outcome',
      outcomeBody('UNKNOWN'),
    ),
    code(
      'error',
      'Report ASN delivery API error',
      2460,
      180,
      "console.warn('WF05.EDGE_DELIVERY_API_FAILED'); return [{json:{failed:true}}];",
    ),
  ],
  connections: {
    'Receive ASN tickets from BE': main('Validate ASN ticket batch'),
    'Validate ASN ticket batch': main('Valid ASN ticket batch?'),
    'Valid ASN ticket batch?': main(
      'Acknowledge ASN batch',
      'Reject ASN batch',
    ),
    'Acknowledge ASN batch': main('Expand ASN tickets'),
    'Expand ASN tickets': main('Process one ASN ticket'),
    'Process one ASN ticket': { main: [[], [target(claimName)]] },
    [claimName]: main('Claim ASN email'),
    'Claim ASN email': main(
      'First ASN email claim?',
      'Report ASN delivery API error',
    ),
    'First ASN email claim?': main(
      'Send reviewed ASN email',
      'Process one ASN ticket',
    ),
    'Send reviewed ASN email': main(
      'Record ASN SMTP acknowledgement',
      'Record ASN SMTP uncertainty',
    ),
    'Record ASN SMTP acknowledgement': main(
      'Process one ASN ticket',
      'Report ASN delivery API error',
    ),
    'Record ASN SMTP uncertainty': main(
      'Process one ASN ticket',
      'Report ASN delivery API error',
    ),
    'Report ASN delivery API error': main('Process one ASN ticket'),
  },
  settings: wf.settings,
  pinData: {},
};

await writeFile(
  new URL('./workflows/orca-wf05-webhook-asn-received.json', import.meta.url),
  await format(JSON.stringify(edge), { parser: 'json' }),
);
