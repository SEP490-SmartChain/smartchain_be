import { ApplicationError } from '@orca/shared';

/**
 * SS-1288 / UC-137: supported carrier settlement file schemas. Only the ORCA carrier simulator's
 * CSV format version 1 is documented in this repository; GHN/GHTK settlement exports are not, so
 * their headers are rejected rather than parsed by guesswork.
 */
export const SETTLEMENT_CSV_V1_HEADER =
  'format_version,batch_id,waybill,status,cod_collected_vnd,shipping_fee_vnd,return_fee_vnd,net_vnd';
/** NFR-11 sizes a one-million-row file at roughly 70 MB. */
export const MAX_SETTLEMENT_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_SETTLEMENT_ROWS = 2_000_000;
export const MAX_SETTLEMENT_LINE_BYTES = 1024;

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

export type ParsedSettlementLine =
  | { readonly ok: true; readonly row: SettlementRow }
  | {
      readonly ok: false;
      readonly rowNumber: number;
      readonly reason: string;
      readonly waybill: string;
      readonly raw: string;
    };

export interface SettlementFileSummary {
  /** Byte offset of the first data row (after the header line). */
  readonly dataStartByte: number;
  /** Non-empty data lines; row numbers are 1-based over these lines. */
  readonly totalRows: number;
  readonly fileBytes: number;
}

const WAYBILL = /^[A-Za-z0-9._-]{1,64}$/;
const VND = /^(0|[1-9]\d{0,19})$/;
const SIGNED_VND = /^(0|-?[1-9]\d{0,19})$/;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

function invalidFile(reason: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
    message: 'The settlement file does not match a supported schema.',
    details: { reason },
  });
}

function isBlank(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i++)
    if (bytes[i] !== CARRIAGE_RETURN && bytes[i] !== 0x20) return false;
  return true;
}

/**
 * Upload-time check: only the header is decoded and rows are counted by scanning bytes, so the
 * API never builds a string of the whole file. Row content is validated by the worker, where a
 * malformed row becomes an INVALID record instead of rejecting the file.
 */
export function inspectSettlementFile(
  bytes: Uint8Array,
): SettlementFileSummary {
  if (bytes.length === 0 || bytes.length > MAX_SETTLEMENT_FILE_BYTES)
    throw invalidFile('FILE_SIZE');
  const bom =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const headerEnd = bytes.indexOf(NEWLINE, bom);
  if (headerEnd < 0) throw invalidFile('NO_ROWS');
  let header: string;
  try {
    header = UTF8.decode(bytes.subarray(bom, headerEnd)).replace(/\r$/, '');
  } catch {
    throw invalidFile('ENCODING');
  }
  if (header !== SETTLEMENT_CSV_V1_HEADER)
    throw invalidFile('UNSUPPORTED_HEADER');
  let totalRows = 0;
  let lineStart = headerEnd + 1;
  while (lineStart < bytes.length) {
    const newline = bytes.indexOf(NEWLINE, lineStart);
    const lineEnd = newline < 0 ? bytes.length : newline;
    if (!isBlank(bytes, lineStart, lineEnd)) totalRows++;
    lineStart = lineEnd + 1;
  }
  if (totalRows === 0) throw invalidFile('NO_ROWS');
  if (totalRows > MAX_SETTLEMENT_ROWS) throw invalidFile('TOO_MANY_ROWS');
  return { dataStartByte: headerEnd + 1, totalRows, fileBytes: bytes.length };
}

/**
 * Narrows a stored `raw_data` value back to a valid row (manual match re-classifies it). The stored
 * evidence is re-validated with the same arithmetic as the parser instead of being trusted.
 */
export function isSettlementRow(value: unknown): value is SettlementRow {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const row = value as Record<string, unknown>;
  const { rowNumber, waybill, status } = row;
  const amounts = [
    row['codCollectedVnd'],
    row['shippingFeeVnd'],
    row['returnFeeVnd'],
  ];
  const net = row['netVnd'];
  if (
    typeof rowNumber !== 'number' ||
    !Number.isSafeInteger(rowNumber) ||
    rowNumber < 1 ||
    typeof waybill !== 'string' ||
    !WAYBILL.test(waybill) ||
    (status !== 'DELIVERED' && status !== 'RETURNED') ||
    !amounts.every((v) => typeof v === 'string' && VND.test(v)) ||
    typeof net !== 'string' ||
    !SIGNED_VND.test(net)
  )
    return false;
  const [cod, shipping, returned] = amounts as [string, string, string];
  return BigInt(cod) - BigInt(shipping) - BigInt(returned) === BigInt(net);
}

/** Validates one data line; failures are returned, never thrown, so the batch keeps going. */
export function parseSettlementLine(
  line: string,
  rowNumber: number,
): ParsedSettlementLine {
  const cells = line.split(',');
  const waybill = cells[2] ?? '';
  const fail = (reason: string): ParsedSettlementLine => ({
    ok: false,
    rowNumber,
    reason,
    waybill: WAYBILL.test(waybill) ? waybill : '',
    raw: line.slice(0, 200),
  });
  if (cells.length !== 8) return fail('COLUMN_COUNT');
  const [version, , , status, cod, shipping, returned, net] = cells as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (version !== '1') return fail('FORMAT_VERSION');
  if (!WAYBILL.test(waybill)) return fail('WAYBILL');
  if (status !== 'DELIVERED' && status !== 'RETURNED') return fail('STATUS');
  if (![cod, shipping, returned].every((v) => VND.test(v)))
    return fail('AMOUNT');
  if (!SIGNED_VND.test(net)) return fail('NET_AMOUNT');
  if (BigInt(cod) - BigInt(shipping) - BigInt(returned) !== BigInt(net))
    return fail('NET_ARITHMETIC');
  if (status === 'RETURNED' && cod !== '0') return fail('RETURN_WITH_COD');
  return {
    ok: true,
    row: {
      rowNumber,
      waybill,
      status,
      codCollectedVnd: cod,
      shippingFeeVnd: shipping,
      returnFeeVnd: returned,
      netVnd: net,
    },
  };
}

export interface SettlementChunk {
  readonly lines: readonly ParsedSettlementLine[];
  /** Bytes consumed from the start of `bytes`, including skipped blank lines and newlines. */
  readonly consumedBytes: number;
}

/**
 * Splits a byte range into at most `maxRows` complete data lines. A trailing partial line is left
 * for the next range unless the range ends the file. Blank lines are skipped consistently with
 * `inspectSettlementFile` so row numbers match the upload count.
 */
export function readSettlementChunk(
  bytes: Uint8Array,
  firstRowNumber: number,
  maxRows: number,
  isEndOfFile: boolean,
): SettlementChunk {
  const lines: ParsedSettlementLine[] = [];
  let lineStart = 0;
  let rowNumber = firstRowNumber;
  while (lineStart < bytes.length && lines.length < maxRows) {
    const newline = bytes.indexOf(NEWLINE, lineStart);
    if (newline < 0 && !isEndOfFile) break;
    const lineEnd = newline < 0 ? bytes.length : newline;
    const next = newline < 0 ? bytes.length : newline + 1;
    if (!isBlank(bytes, lineStart, lineEnd)) {
      const slice = bytes.subarray(lineStart, lineEnd);
      let text: string | null = null;
      if (slice.length <= MAX_SETTLEMENT_LINE_BYTES) {
        try {
          text = UTF8.decode(slice).replace(/\r$/, '');
        } catch {
          text = null;
        }
      }
      lines.push(
        text === null
          ? {
              ok: false,
              rowNumber,
              reason:
                slice.length > MAX_SETTLEMENT_LINE_BYTES
                  ? 'LINE_TOO_LONG'
                  : 'ENCODING',
              waybill: '',
              raw: '',
            }
          : parseSettlementLine(text, rowNumber),
      );
      rowNumber++;
    }
    lineStart = next;
  }
  return { lines, consumedBytes: lineStart };
}
