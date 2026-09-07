import { applyDecorators, type Type } from '@nestjs/common';
import { ApiExtraModels, ApiResponse, getSchemaPath } from '@nestjs/swagger';

function metaSchema() {
  return {
    type: 'object',
    required: ['timestamp', 'path', 'requestId'],
    properties: {
      timestamp: { type: 'string', format: 'date-time' },
      path: { type: 'string' },
      requestId: { type: 'string' },
    },
  };
}

function successSchema(model: Type<unknown>, isArray: boolean) {
  const modelSchema = { $ref: getSchemaPath(model) };
  return {
    type: 'object',
    required: ['success', 'data', 'meta'],
    properties: {
      success: { type: 'boolean', enum: [true] },
      data: isArray ? { type: 'array', items: modelSchema } : modelSchema,
      meta: metaSchema(),
    },
  };
}

export function ApiOkEnvelope(
  model: Type<unknown>,
  options: { description?: string; isArray?: boolean } = {},
) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: 200,
      description: options.description,
      schema: successSchema(model, options.isArray ?? false),
    }),
  );
}

export function ApiErrorEnvelope(status: number, description: string) {
  return applyDecorators(
    ApiResponse({
      status,
      description,
      schema: {
        type: 'object',
        required: ['success', 'error', 'meta'],
        properties: {
          success: { type: 'boolean', enum: [false] },
          error: {
            type: 'object',
            required: ['code', 'message', 'statusCode'],
            properties: {
              code: { type: 'string', example: 'VALIDATION.INVALID_REQUEST' },
              message: { type: 'string' },
              statusCode: { type: 'integer', example: status },
              details: { type: 'object', additionalProperties: true },
            },
          },
          meta: metaSchema(),
        },
      },
    }),
  );
}
