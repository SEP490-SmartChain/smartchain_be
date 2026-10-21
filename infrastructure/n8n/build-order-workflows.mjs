import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import { mapOrderRow, sheetOrderResult } from './order-mapping.mjs';
import {
  mapSellerSheetRow,
  mapSellerSheetRows,
  sellerSheetResult,
  sellerSheetResults,
} from './seller-sheet-mapping.mjs';

const api = 'https://api.orcaaxis.tech/api/v1/ingest/orders';
const apiCredentials = {
  httpHeaderAuth: {
    id: 'orca-seller-order-key',
    name: 'ORCA Seller Order API Key',
  },
};
const sheetCredentials = {
  googleSheetsOAuth2Api: { id: 'orca-order-sheets', name: 'ORCA Order Sheets' },
};
const documentId = {
  __rl: true,
  value: 'REPLACE_WITH_TEST_SPREADSHEET_ID',
  mode: 'id',
};
const sheetName = { __rl: true, value: 'Orders', mode: 'name' };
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
const edge = (...names) => ({ main: names.map((name) => [target(name)]) });
const code = (id, name, x, jsCode) =>
  node(id, name, 'code', 2, x, 0, { mode: 'runOnceForAllItems', jsCode });
const valid = node('valid', 'Valid mapping?', 'if', 2.2, 500, 0, {
  conditions: {
    options: {
      caseSensitive: true,
      leftValue: '',
      typeValidation: 'strict',
      version: 2,
    },
    conditions: [
      {
        id: 'valid-condition',
        leftValue: '={{ $json.valid }}',
        rightValue: true,
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      },
    ],
    combinator: 'and',
  },
  options: {},
});
const ingest = node(
  'ingest',
  'Durably accept in ORCA',
  'httpRequest',
  4.2,
  750,
  -100,
  {
    method: 'POST',
    url: api,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendHeaders: true,
    headerParameters: {
      parameters: [{ name: 'X-Idempotency-Key', value: '={{ $json.rowId }}' }],
    },
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.payload) }}',
    options: {
      timeout: 5000,
      redirect: { redirect: { followRedirects: false } },
      response: {
        response: {
          fullResponse: true,
          responseFormat: 'json',
          neverError: true,
        },
      },
    },
  },
  {
    credentials: apiCredentials,
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 1000,
    onError: 'continueRegularOutput',
  },
);
const settings = {
  executionOrder: 'v1',
  saveDataErrorExecution: 'none',
  saveDataSuccessExecution: 'none',
  saveManualExecutions: false,
  executionTimeout: 120,
};

const wf01 = {
  id: 'orcaWf01Storefront',
  name: 'ORCA WF-01 mock storefront order intake',
  active: false,
  nodes: [
    node(
      'webhook',
      'Authenticated storefront',
      'webhook',
      2.1,
      0,
      0,
      {
        httpMethod: 'POST',
        path: 'orca/mockchannel/orders',
        authentication: 'headerAuth',
        responseMode: 'responseNode',
        options: {},
      },
      {
        webhookId: 'orca-wf01-storefront',
        credentials: {
          httpHeaderAuth: {
            id: 'orca-mockchannel-header',
            name: 'ORCA Mockchannel Header',
          },
        },
      },
    ),
    code(
      'map',
      'Map storefront order',
      250,
      `${mapOrderRow.toString()}\nreturn $input.all().map((item, index) => ({json: mapOrderRow(item.json.body, true), pairedItem: {item:index}}));`,
    ),
    valid,
    {
      ...ingest,
      parameters: {
        ...ingest.parameters,
        url: `={{ $json.entry ? '${api}/entry' : '${api}' }}`,
      },
    },
    node(
      'accepted-response',
      'Return actual API outcome',
      'respondToWebhook',
      1.4,
      1000,
      -100,
      {
        respondWith: 'json',
        responseBody:
          '={{ $json.statusCode ? $json.body : {success:false,error:{code:"INGEST_NOT_CONFIRMED"}} }}',
        options: {
          responseCode:
            '={{ $json.statusCode >= 400 ? $json.statusCode : ($json.statusCode === 202 && $json.body?.success === true && $json.body?.data?.status === "RECEIVED" ? 202 : 502) }}',
        },
      },
    ),
    node(
      'invalid-response',
      'Reject invalid mapping',
      'respondToWebhook',
      1.4,
      750,
      120,
      {
        respondWith: 'json',
        responseBody: '={{ {success:false,error:{code:$json.code}} }}',
        options: { responseCode: 400 },
      },
    ),
  ],
  connections: {
    'Authenticated storefront': edge('Map storefront order'),
    'Map storefront order': edge('Valid mapping?'),
    'Valid mapping?': edge('Durably accept in ORCA', 'Reject invalid mapping'),
    'Durably accept in ORCA': edge('Return actual API outcome'),
  },
  settings,
  pinData: {},
  tags: [],
};

const columns = ['rowId', 'orcaOrderId', 'orcaStatus', 'orcaError'];
const writeback = node(
  'writeback',
  'Write processing reference by rowId',
  'googleSheets',
  4.6,
  1250,
  0,
  {
    operation: 'update',
    documentId,
    sheetName,
    columns: {
      mappingMode: 'defineBelow',
      value: Object.fromEntries(
        columns.map((field) => [field, `={{ $json.${field} }}`]),
      ),
      matchingColumns: ['rowId'],
      schema: columns.map((field) => ({
        id: field,
        displayName: field,
        required: false,
        defaultMatch: field === 'rowId',
        display: true,
        type: 'string',
        canBeUsedToMatch: true,
      })),
      attemptToConvertTypes: false,
      convertFieldsToString: false,
    },
    options: { cellFormat: 'RAW' },
  },
  {
    credentials: sheetCredentials,
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 1000,
  },
);
const wf02 = {
  id: 'orcaWf02Sheets',
  name: 'ORCA WF-02 Google Sheets order push',
  active: false,
  nodes: [
    node(
      'trigger',
      'New order row',
      'googleSheetsTrigger',
      1,
      0,
      0,
      {
        pollTimes: { item: [{ mode: 'everyMinute' }] },
        documentId,
        sheetName,
        event: 'rowAdded',
        options: {},
      },
      {
        credentials: {
          googleSheetsTriggerOAuth2Api: {
            id: 'orca-order-sheets-trigger',
            name: 'ORCA Order Sheets Trigger',
          },
        },
      },
    ),
    code(
      'map',
      'Map eligible order rows',
      250,
      `${mapOrderRow.toString()}\nreturn $input.all().flatMap((item,index) => {const mapped=mapOrderRow(item.json); return mapped?.writeback ? [{json:mapped,pairedItem:{item:index}}] : [];});`,
    ),
    valid,
    ingest,
    code(
      'result',
      'Record durable API result',
      1000,
      `${sheetOrderResult.toString()}\nreturn $input.all().map((item,index)=>({json:sheetOrderResult($('Map eligible order rows').itemMatching(index).json,item.json),pairedItem:{item:index}}));`,
    ),
    code(
      'reject',
      'Record mapping rejection',
      750,
      `${sheetOrderResult.toString()}\nreturn $input.all().map((item,index)=>({json:sheetOrderResult(item.json,null),pairedItem:{item:index}}));`,
    ),
    writeback,
  ],
  connections: {
    'New order row': edge('Map eligible order rows'),
    'Map eligible order rows': edge('Valid mapping?'),
    'Valid mapping?': edge(
      'Durably accept in ORCA',
      'Record mapping rejection',
    ),
    'Durably accept in ORCA': edge('Record durable API result'),
    'Record durable API result': edge('Write processing reference by rowId'),
    'Record mapping rejection': edge('Write processing reference by rowId'),
  },
  settings,
  pinData: {},
  tags: [],
};
await writeFile(
  new URL('./workflows/orca-wf01-storefront.json', import.meta.url),
  await format(JSON.stringify(wf01), { parser: 'json' }),
);
await writeFile(
  new URL('./workflows/orca-wf02-google-sheets.json', import.meta.url),
  await format(JSON.stringify(wf02), { parser: 'json' }),
);

const sellerSheet = structuredClone(wf02);
sellerSheet.id = 'orcaWf02SellerSheet';
sellerSheet.name = 'ORCA WF-02 Seller sheet with ordinary Vietnamese columns';
const sellerTrigger = sellerSheet.nodes.find((n) => n.id === 'trigger');
sellerTrigger.name = 'Poll ready seller orders';
sellerTrigger.type = 'n8n-nodes-base.scheduleTrigger';
sellerTrigger.typeVersion = 1.2;
sellerTrigger.parameters = {
  rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] },
};
delete sellerTrigger.credentials;
sellerSheet.nodes.splice(
  1,
  0,
  node(
    'read-ready',
    'Read ready order rows',
    'googleSheets',
    4.6,
    250,
    0,
    {
      operation: 'read',
      documentId,
      sheetName,
      options: { returnFirstMatch: false },
    },
    {
      credentials: sheetCredentials,
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 1000,
    },
  ),
);
for (const sellerNode of sellerSheet.nodes.slice(2)) {
  sellerNode.position[0] += 250;
}
delete sellerSheet.connections['New order row'];
sellerSheet.connections['Poll ready seller orders'] = edge(
  'Read ready order rows',
);
sellerSheet.connections['Read ready order rows'] = edge(
  'Map eligible order rows',
);
sellerSheet.nodes.find((n) => n.id === 'map').parameters.jsCode =
  `${mapSellerSheetRow.toString()}\n${mapSellerSheetRows.toString()}\nreturn mapSellerSheetRows($input.all().map(item=>item.json)).filter(mapped=>mapped.writeback).map(mapped=>({json:mapped,pairedItem:{item:mapped.inputIndex}}));`;
sellerSheet.nodes.find((n) => n.id === 'ingest').parameters.url =
  `${api}/entry`;
sellerSheet.nodes.find((n) => n.id === 'result').parameters.jsCode =
  `${sellerSheetResult.toString()}\n${sellerSheetResults.toString()}\nreturn $input.all().flatMap((item,index)=>sellerSheetResults($('Map eligible order rows').itemMatching(index).json,item.json).map(json=>({json,pairedItem:{item:index}})));`;
sellerSheet.nodes.find((n) => n.id === 'reject').parameters.jsCode =
  `${sellerSheetResult.toString()}\n${sellerSheetResults.toString()}\nreturn $input.all().flatMap((item,index)=>sellerSheetResults(item.json,null).map(json=>({json,pairedItem:{item:index}})));`;
const sellerWrite = sellerSheet.nodes.find((n) => n.id === 'writeback');
sellerWrite.name = 'Write results to product rows';
sellerSheet.connections['Record durable API result'] = edge(sellerWrite.name);
sellerSheet.connections['Record mapping rejection'] = edge(sellerWrite.name);
const sellerColumns = [
  'row_number',
  'Gửi đơn',
  'Tham chiếu ORCA',
  'Trạng thái ORCA',
  'Thông báo',
];
sellerWrite.parameters.columns = {
  mappingMode: 'defineBelow',
  value: Object.fromEntries(
    sellerColumns.map((field) => [
      field,
      `={{ $json[${JSON.stringify(field)}] }}`,
    ]),
  ),
  matchingColumns: ['row_number'],
  schema: sellerColumns.map((field) => ({
    id: field,
    displayName: field,
    required: false,
    defaultMatch: field === 'row_number',
    display: true,
    type: 'string',
    canBeUsedToMatch: true,
  })),
  attemptToConvertTypes: false,
  convertFieldsToString: false,
};
await writeFile(
  new URL('./workflows/orca-wf02-seller-sheet.json', import.meta.url),
  await format(JSON.stringify(sellerSheet), { parser: 'json' }),
);

// Bundle the same reviewed mapper in API-managed feeds; deployment cannot retain an old remote template.
await writeFile(
  new URL(
    '../../packages/orders/src/lib/adapters/seller-sheet-feed.generated.ts',
    import.meta.url,
  ),
  await format(
    '// Generated by infrastructure/n8n/build-order-workflows.mjs. Do not edit manually.\n' +
      'export const sellerSheetFeed: { nodes: Record<string, unknown>[]; connections: Record<string, unknown> } = ' +
      JSON.stringify({
        nodes: sellerSheet.nodes,
        connections: sellerSheet.connections,
      }) +
      ';\n',
    { parser: 'typescript', singleQuote: true },
  ),
);
