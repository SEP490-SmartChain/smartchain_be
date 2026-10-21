import { ApplicationError } from '@orca/shared';

/**
 * SS-1288 / UC-137: supported carrier settlement file schemas. Only the ORCA carrier simulator's
 * CSV format version 1 is documented in this repository; GHN/GHTK settlement exports are not, so
 * they are rejected rather than parsed by guesswork.
 */
export const SETTLEMENT_CSV_V1_HEADER =
  'format_version,batch_id,waybill,status,cod_collected_vnd,shipping_fee_vnd,return_fee_vnd,net_vnd';
export const MAX_SETTLEMENT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SETTLEMENT_ROWS = 200_000;

export type SettlementRowStatus = 'DELIVERED' | 'RETURNED';

export interface SettlementRow {
  readonly rowNumber: number;
  readonly waybill: string;
  readonly status: SettlementRowStatus;
  readonly codCollectedVnd: string;
  readonly shippingFeeVnd: string;
  readonly returnFeeVnd: string;
  /** Carrier net remittance; negative when fees exceed collected COD (returns). */
  readonly netVnd: string;
}

const WAYBILL = /^[A-Za-z0-9._-]{1,64}$/;
const VND = /^(0|[1-9]\d{0,19})$/;
const SIGNED_VND = /^(0|-?[1-9]\d{0,19})$/;

function invalid(reason: string, rowNumber?: number): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
    message: 'The settlement file does not match a supported schema.',
    details: rowNumber === undefined ? { reason } : { reason, rowNumber },
  });
}

/**
 * Validates the whole file before anything is stored: a partially valid settlement file is rejected
 * so the Accountant can fix the source instead of reconciling an incomplete batch. Row numbers are
 * 1-based data rows (the header is not counted) and are the resumable idempotency key.
 */
export function parseSettlementCsv(bytes: Uint8Array): SettlementRow[] {
  if (bytes.length === 0 || bytes.length > MAX_SETTLEMENT_FILE_BYTES)
    throw invalid('FILE_SIZE');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid('ENCODING');
  }
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== SETTLEMENT_CSV_V1_HEADER)
    throw invalid('UNSUPPORTED_HEADER');
  const rows: SettlementRow[] = [];
  const seen = new Set<string>();
  for (let index = 1; index < lines.length; index++) {
    const rowNumber = index;
    const cells = (lines[index] ?? '').split(',');
    if (cells.length !== 8) throw invalid('COLUMN_COUNT', rowNumber);
    const [version, , waybill, status, cod, shipping, returned, net] =
      cells as [string, string, string, string, string, string, string, string];
    if (version !== '1') throw invalid('FORMAT_VERSION', rowNumber);
    if (!WAYBILL.test(waybill)) throw invalid('WAYBILL', rowNumber);
    if (status !== 'DELIVERED' && status !== 'RETURNED')
      throw invalid('STATUS', rowNumber);
    if (![cod, shipping, returned].every((v) => VND.test(v)))
      throw invalid('AMOUNT', rowNumber);
    if (!SIGNED_VND.test(net)) throw invalid('NET_AMOUNT', rowNumber);
    if (BigInt(cod) - BigInt(shipping) - BigInt(returned) !== BigInt(net))
      throw invalid('NET_ARITHMETIC', rowNumber);
    if (status === 'RETURNED' && cod !== '0')
      throw invalid('RETURN_WITH_COD', rowNumber);
    // The same waybill twice in one file would double count one parcel's money.
    if (seen.has(waybill)) throw invalid('DUPLICATE_WAYBILL', rowNumber);
    seen.add(waybill);
    rows.push({
      rowNumber,
      waybill,
      status,
      codCollectedVnd: cod,
      shippingFeeVnd: shipping,
      returnFeeVnd: returned,
      netVnd: net,
    });
  }
  if (rows.length === 0) throw invalid('NO_ROWS');
  if (rows.length > MAX_SETTLEMENT_ROWS) throw invalid('TOO_MANY_ROWS');
  return rows;
}
