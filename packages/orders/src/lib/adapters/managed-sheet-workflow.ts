type Json = Record<string, unknown>;
const edge = (name: string) => [{ node: name, type: 'main', index: 0 }];
export function managedSheetWorkflow(
  connectionId: string,
  googleCredentialId: string,
  webhookCredentialId: string,
): Json {
  const google = {
    googleSheetsOAuth2Api: {
      id: googleCredentialId,
      name: 'ORCA managed Google',
    },
  };
  const http = (name: string, parameters: Json) => ({
    id: name,
    name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [400, 0],
    parameters: {
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'googleSheetsOAuth2Api',
      options: {
        timeout: 30000,
        redirect: { redirect: { followRedirects: false } },
      },
      ...parameters,
    },
    credentials: google,
  });
  const code = (name: string, jsCode: string) => ({
    id: name,
    name,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [200, 0],
    parameters: {
      jsCode: `const input = $input.first().json;\n${jsCode.replaceAll('$json', 'input')}`,
    },
  });
  const branch = (name: string, expression: string) => ({
    id: name,
    name,
    type: 'n8n-nodes-base.if',
    typeVersion: 2.2,
    position: [600, 0],
    parameters: {
      conditions: {
        options: { typeValidation: 'strict' },
        conditions: [
          {
            id: name,
            leftValue: expression,
            rightValue: '',
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  });
  return {
    name: `ORCA prepare sheet ${connectionId}`,
    nodes: [
      {
        id: 'start',
        name: 'Authorized setup',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        position: [0, 0],
        parameters: {
          httpMethod: 'POST',
          path: `orca/prepare-sheet/${connectionId}`,
          authentication: 'headerAuth',
          responseMode: 'lastNode',
          options: {},
        },
        credentials: {
          httpHeaderAuth: {
            id: webhookCredentialId,
            name: 'ORCA setup gateway',
          },
        },
      },
      code(
        'Prepare workbook',
        `const b=$json.body; if(b.connectionId!==${JSON.stringify(connectionId)} || typeof b.templateBase64!=='string' || b.templateBase64.length>1500000 || typeof b.ownerEmail!=='string') throw new Error('Invalid setup request'); return [{json:{ownerEmail:b.ownerEmail},binary:{file:{data:b.templateBase64,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',fileName:'orca-orders.xlsx'}}}];`,
      ),
      http('Find existing file', {
        url: 'https://www.googleapis.com/drive/v3/files',
        sendQuery: true,
        queryParameters: {
          parameters: [
            {
              name: 'q',
              value: `trashed = false and appProperties has { key='orcaConnectionId' and value='${connectionId}' }`,
            },
            { name: 'fields', value: 'files(id,mimeType)' },
            { name: 'pageSize', value: '2' },
          ],
        },
      }),
      code(
        'Check unique file',
        `if(!Array.isArray($json.files)||$json.files.length>1)throw new Error('Ambiguous managed sheet'); return [{json:$json}];`,
      ),
      branch('File exists?', '={{ $json.files.length === 1 }}'),
      code('Use existing file', `return [{json:{id:$json.files[0].id}}];`),
      http('Create upload session', {
        method: 'POST',
        url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable',
        sendBody: true,
        specifyBody: 'json',
        jsonBody: JSON.stringify({
          name: 'ORCA - Đơn hàng',
          mimeType: 'application/vnd.google-apps.spreadsheet',
          appProperties: { orcaConnectionId: connectionId },
        }),
        sendHeaders: true,
        headerParameters: {
          parameters: [
            {
              name: 'X-Upload-Content-Type',
              value:
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            },
          ],
        },
        options: {
          timeout: 30000,
          redirect: { redirect: { followRedirects: false } },
          response: { response: { fullResponse: true } },
        },
      }),
      code(
        'Attach workbook',
        `const url=$json.headers?.location; if(typeof url!=='string'||!url.startsWith('https://www.googleapis.com/upload/drive/v3/files?'))throw new Error('Invalid Google upload location'); return [{json:{url},binary:$('Prepare workbook').first().binary}];`,
      ),
      http('Upload workbook', {
        method: 'PUT',
        url: '={{ $json.url }}',
        sendBody: true,
        contentType: 'binaryData',
        inputDataFieldName: 'file',
      }),
      code(
        'Use file',
        `if(typeof $json.id!=='string'||!/^[A-Za-z0-9_-]{20,150}$/.test($json.id))throw new Error('Invalid Google file'); return [{json:{id:$json.id}}];`,
      ),
      http('Find existing sharing', {
        url: "={{ 'https://www.googleapis.com/drive/v3/files/' + $json.id + '/permissions?fields=permissions(emailAddress,role,type)' }}",
      }),
      branch(
        'Already shared?',
        "={{ $json.permissions.some(p => p.type==='user' && p.emailAddress?.toLowerCase() === $('Prepare workbook').first().json.ownerEmail.toLowerCase() && ['owner','writer'].includes(p.role)) }}",
      ),
      http('Share with owner', {
        method: 'POST',
        url: "={{ 'https://www.googleapis.com/drive/v3/files/' + $('Use file').first().json.id + '/permissions?sendNotificationEmail=false' }}",
        sendBody: true,
        specifyBody: 'json',
        jsonBody:
          "={{ {type:'user',role:'writer',emailAddress:$('Prepare workbook').first().json.ownerEmail} }}",
      }),
      http('Read created tabs', {
        url: "={{ 'https://sheets.googleapis.com/v4/spreadsheets/' + $('Use file').first().json.id + '?fields=spreadsheetId,properties.title,sheets.properties' }}",
      }),
      code(
        'Return verified sheet',
        `const tab=$json.sheets?.find(s=>s.properties?.title==='Orders'); if(!tab || !Number.isSafeInteger(tab.properties.sheetId))throw new Error('Missing Orders tab'); return [{json:{spreadsheetId:$json.spreadsheetId,sheetId:String(tab.properties.sheetId),name:$json.properties.title}}];`,
      ),
    ],
    connections: {
      'Authorized setup': { main: [edge('Prepare workbook')] },
      'Prepare workbook': { main: [edge('Find existing file')] },
      'Find existing file': { main: [edge('Check unique file')] },
      'Check unique file': { main: [edge('File exists?')] },
      'File exists?': {
        main: [edge('Use existing file'), edge('Create upload session')],
      },
      'Use existing file': { main: [edge('Use file')] },
      'Create upload session': { main: [edge('Attach workbook')] },
      'Attach workbook': { main: [edge('Upload workbook')] },
      'Upload workbook': { main: [edge('Use file')] },
      'Use file': { main: [edge('Find existing sharing')] },
      'Find existing sharing': { main: [edge('Already shared?')] },
      'Already shared?': {
        main: [edge('Read created tabs'), edge('Share with owner')],
      },
      'Share with owner': { main: [edge('Read created tabs')] },
      'Read created tabs': { main: [edge('Return verified sheet')] },
    },
    settings: {
      executionOrder: 'v1',
      executionTimeout: 110,
      saveDataSuccessExecution: 'none',
      saveDataErrorExecution: 'none',
      saveManualExecutions: false,
      saveExecutionProgress: false,
    },
  };
}
