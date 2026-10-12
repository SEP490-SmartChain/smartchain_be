import { commercialError } from '../domain/commercial.errors';

export const ORCA_REFERENCE_16_SHA256 =
  'd401ae4fd0c2dd55fa9ee22a4da9baecbaa1646622c5970b3d1ed7aafd6ca100';

/** Reviewed against the user-selected 16-page PDF: signing is page 11, not its page-16 checklist. */
const SNAPSHOT_LAYOUT = [
  ['seller_name', 'Bên B (Seller)'],
  ['agreement_version', 'Phiên bản điều khoản'],
  ['plan_name', 'Gói dịch vụ'],
  ['monthly_fee_vnd', 'Phí tháng đầu (VND)'],
  ['deposit_required_vnd', 'Tiền cọc (VND)'],
  ['credit_limit_vnd', 'Hạn mức tín dụng (VND)'],
  ['warehouse_allowance', 'Số kho trong gói'],
  ['sales_order_allowance', 'Đơn hàng tháng trong gói'],
  ['contract_id', 'Mã hợp đồng'],
  ['claim_cap_vnd', 'Giới hạn bồi thường (VND)'],
  ['storage_allowance_m3', 'Dung tích lưu trữ trong gói (m³)'],
] as const;

export function referenceTemplateFields(
  values: Readonly<Record<string, string>>,
  role: string,
  pageCount: number,
): Record<string, unknown>[] {
  if (pageCount !== 16)
    throw commercialError(
      'SIGNNOW_TEMPLATE_LAYOUT_MISMATCH',
      'This layout is approved only for the selected 16-page reference PDF.',
      'BUSINESS_RULE',
    );
  const fields: Record<string, unknown>[] = [
    {
      type: 'signature',
      name: 'seller_owner_signature',
      role,
      required: true,
      page_number: 10,
      x: 340,
      y: 125,
      width: 180,
      height: 70,
    },
  ];
  for (const [index, [name, label]] of SNAPSHOT_LAYOUT.entries()) {
    const value = values[name];
    if (!value)
      throw commercialError(
        'SIGNNOW_SNAPSHOT_INVALID',
        'A frozen commercial snapshot field is missing.',
        'VALIDATION',
      );
    fields.push({
      type: 'text',
      name,
      role,
      required: false,
      page_number: 10,
      x: 60,
      y: 330 + index * 24,
      width: 490,
      height: 20,
      font_size: 10,
      prefilled_text: `${label}: ${value}`,
      lock_to_sign_prefill: true,
    });
  }
  return fields;
}

export function expectedSnapshotTexts(
  values: Readonly<Record<string, string>>,
  mode: string,
): Readonly<Record<string, string>> {
  return mode === 'ORCA_REFERENCE_16_V1'
    ? Object.fromEntries(
        SNAPSHOT_LAYOUT.map(([name, label]) => [
          name,
          `${label}: ${values[name] ?? ''}`,
        ]),
      )
    : values;
}
