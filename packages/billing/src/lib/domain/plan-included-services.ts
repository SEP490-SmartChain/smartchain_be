import type { Prisma } from '@prisma/client';

import { ApplicationError, type ServiceFeeType } from '@orca/shared';

export interface PlanServiceLabels {
  labelVi: string;
  labelEn: string;
}

export interface PlanServiceSelection extends PlanServiceLabels {
  code: string;
}

export const PLAN_INCLUDED_SERVICE_OPTIONS = [
  {
    code: 'PICK_PACK_ORDER',
    labelVi: 'Soạn và đóng gói đơn hàng',
    labelEn: 'Order picking and packing',
  },
  {
    code: 'INBOUND_CARTON',
    labelVi: 'Tiếp nhận thùng hàng nhập kho',
    labelEn: 'Inbound carton receiving',
  },
  {
    code: 'STORAGE_M3_DAY',
    labelVi: 'Lưu kho hàng hóa',
    labelEn: 'Inventory storage',
  },
  {
    code: 'RETURN_HANDLING',
    labelVi: 'Xử lý hàng hoàn',
    labelEn: 'Return handling',
  },
] as const satisfies readonly (PlanServiceLabels & { code: ServiceFeeType })[];

const optionsByCode = new Map<string, PlanServiceSelection>(
  PLAN_INCLUDED_SERVICE_OPTIONS.map((option) => [option.code, option]),
);

export function selectPlanServices(
  codes: readonly string[],
): PlanServiceSelection[] {
  return [...new Set(codes)].sort().map((code) => {
    const option = optionsByCode.get(code);
    if (option) return option;
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'COMMERCIAL.INVALID_INCLUDED_SERVICE_CODE',
      message:
        'includedServices contains an unknown service code. Reload the service options and select again.',
      messageKey: 'commercial.INVALID_INCLUDED_SERVICE_CODE',
      details: { field: 'includedServices' },
    });
  });
}

function jsonObject(
  value: Prisma.JsonValue | undefined,
): Prisma.JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

export function storePlanServices(
  previous: Prisma.JsonValue | undefined,
  selections: readonly PlanServiceSelection[],
): Prisma.InputJsonObject {
  return {
    ...jsonObject(previous),
    planServiceDisplay: {
      version: 1,
      selections: selections.map(({ code, labelVi, labelEn }) => ({
        code,
        labelVi,
        labelEn,
      })),
    },
  };
}

export function readPlanServiceSelections(
  value: Prisma.JsonValue | undefined,
): PlanServiceSelection[] | undefined {
  const display = jsonObject(jsonObject(value)?.['planServiceDisplay']);
  const selections = display?.['selections'];
  if (display?.['version'] !== 1 || !Array.isArray(selections))
    return undefined;

  const result: PlanServiceSelection[] = [];
  for (const entry of selections) {
    const item = jsonObject(entry);
    const code = item?.['code'];
    const labelVi = item?.['labelVi'];
    const labelEn = item?.['labelEn'];
    if (
      typeof code !== 'string' ||
      typeof labelVi !== 'string' ||
      typeof labelEn !== 'string'
    ) {
      return undefined;
    }
    result.push({ code, labelVi, labelEn });
  }
  return result;
}

export function readPlanServiceLabels(
  value: Prisma.JsonValue | undefined,
): PlanServiceLabels[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) =>
      typeof entry === 'string' ? [{ labelVi: entry, labelEn: entry }] : [],
    );
  }
  return (readPlanServiceSelections(value) ?? []).map(
    ({ labelVi, labelEn }) => ({ labelVi, labelEn }),
  );
}
