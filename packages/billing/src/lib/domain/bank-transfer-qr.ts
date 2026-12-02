export interface BankTransferQr {
  readonly bankCode: string;
  readonly bankBin: string;
  readonly accountNumber: string;
  readonly accountName?: string;
  readonly content: string;
  readonly qrPayload: string;
}

interface ReceivingBank {
  readonly bankCode?: string;
  readonly bankBin?: string;
  readonly accountNumber?: string;
  readonly accountName?: string;
}

function field(tag: string, value: string): string {
  return `${tag}${String(value.length).padStart(2, '0')}${value}`;
}

/** NAPAS account transfer (QRIBFTTA), encoded locally; contains no webhook credential. */
export function bankTransferQr(
  bank: ReceivingBank,
  reference: string,
  amountVnd: string,
): BankTransferQr | undefined {
  const bankCode = bank.bankCode?.trim();
  const bankBin = bank.bankBin?.trim();
  const accountNumber = bank.accountNumber?.trim();
  const accountName = bank.accountName?.trim();
  const content = `ORCA${reference.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;
  // Invalid/partial configuration has no QR; legacy manual instructions remain available.
  if (
    !bankCode ||
    !/^[A-Za-z0-9_-]{2,20}$/.test(bankCode) ||
    !bankBin ||
    !/^\d{6}$/.test(bankBin) ||
    !accountNumber ||
    !/^[A-Za-z0-9]{1,19}$/.test(accountNumber) ||
    !/^(?:(?:ONB|SUB)-[A-Za-z0-9-]{1,80}|DBT-[0-9A-F]{32})$/.test(reference) ||
    content.length > 50 ||
    !/^[1-9]\d{0,12}$/.test(amountVnd) ||
    (accountName !== undefined && accountName.length > 100)
  )
    return undefined;
  const beneficiary = field('00', bankBin) + field('01', accountNumber);
  const merchant =
    field('00', 'A000000727') +
    field('01', beneficiary) +
    field('02', 'QRIBFTTA');
  const body =
    field('00', '01') +
    field('01', '12') +
    field('38', merchant) +
    field('53', '704') +
    field('54', amountVnd) +
    field('58', 'VN') +
    field('62', field('08', content)) +
    '6304';
  let crc = 0xffff;
  for (const byte of Buffer.from(body, 'ascii')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++)
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return {
    bankCode,
    bankBin,
    accountNumber,
    ...(accountName ? { accountName } : {}),
    content,
    qrPayload: body + crc.toString(16).toUpperCase().padStart(4, '0'),
  };
}
