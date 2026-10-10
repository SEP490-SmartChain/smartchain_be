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

function paginatedMetaSchema() {
  const base = metaSchema();
  return {
    ...base,
    required: [...base.required, 'pagination'],
    properties: {
      ...base.properties,
      pagination: {
        type: 'object',
        required: ['limit', 'hasNext', 'nextCursor'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          hasNext: { type: 'boolean' },
          nextCursor: { type: 'string', nullable: true },
        },
      },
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

export function ApiAcceptedEnvelope(
  model: Type<unknown>,
  description?: string,
) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: 202,
      description,
      schema: successSchema(model, false),
    }),
  );
}

export function ApiCreatedEnvelope(model: Type<unknown>, description?: string) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: 201,
      description,
      schema: successSchema(model, false),
    }),
  );
}

export function ApiPaginatedEnvelope(
  model: Type<unknown>,
  description?: string,
) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: 200,
      description,
      schema: {
        type: 'object',
        required: ['success', 'data', 'meta'],
        properties: {
          success: { type: 'boolean', enum: [true] },
          data: {
            type: 'array',
            items: { $ref: getSchemaPath(model) },
          },
          meta: paginatedMetaSchema(),
        },
      },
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

/** Operations without a payload still return the standard JSON envelope. */
export function ApiOkNullEnvelope(description?: string) {
  return applyDecorators(
    ApiResponse({
      status: 200,
      description,
      schema: {
        type: 'object',
        required: ['success', 'data', 'meta'],
        properties: {
          success: { type: 'boolean', enum: [true] },
          data: { type: 'object', nullable: true, enum: [null] },
          meta: metaSchema(),
        },
      },
    }),
  );
}
