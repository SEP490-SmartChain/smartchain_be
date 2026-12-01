import { bankTransferQr } from './bank-transfer-qr';

const bank = {
  bankCode: 'MB',
  bankBin: '970422',
  accountNumber: '000123456789',
};

describe('invoice bank transfer QR', () => {
  it('matches a fixed NAPAS account-transfer vector including CRC, amount and invoice content', () => {
    const qr = bankTransferQr(bank, 'ONB-synthetic-1', '750');
    expect(qr).toEqual({
      ...bank,
      content: 'ORCAONBSYNTHETIC1',
      qrPayload:
        '00020101021238560010A0000007270126000697042201120001234567890208QRIBFTTA530370454037505802VN62210817ORCAONBSYNTHETIC163046C69',
    });
    expect(qr?.accountNumber).toBe('000123456789');
  });
  it.each([
    {},
    { ...bank, bankBin: '' },
    { ...bank, bankBin: '97042a' },
    { ...bank, accountNumber: '1; DROP TABLE' },
    { ...bank, accountNumber: '1'.repeat(20) },
    { ...bank, bankCode: 'MB\nINVALID' },
    { ...bank, accountName: 'x'.repeat(101) },
  ])(
    'does not offer a QR for partial or invalid receiving configuration %#',
    (config) => {
      expect(bankTransferQr(config, 'ONB-synthetic-1', '750')).toBeUndefined();
    },
  );
  it.each(['0', '-1', '01', '1.5', '10000000000000', 'NaN'])(
    'rejects invalid QR amount %s',
    (amount) => {
      expect(bankTransferQr(bank, 'ONB-synthetic-1', amount)).toBeUndefined();
    },
  );
  it.each(['PLAN-1', 'SERVICE-1', 'ONB-;', `ONB-${'x'.repeat(50)}`])(
    'does not encode unsupported or overlong reference %s',
    (reference) => {
      expect(bankTransferQr(bank, reference, '750')).toBeUndefined();
    },
  );
  it('encodes subscription (SUB-) invoices into a valid VietQR payload', () => {
    const qr = bankTransferQr(
      bank,
      'SUB-2026-12-10e4fc08-6068-47c7-bf97-5937568f5336',
      '4000000',
    );
    expect(qr?.content).toBe('ORCASUB20261210E4FC08606847C7BF975937568F5336');
    expect(qr?.qrPayload).toContain('54074000000');
  });
  it('preserves a maximum 13-digit amount as a string', () => {
    expect(
      bankTransferQr(bank, 'ONB-synthetic-1', '9999999999999')?.qrPayload,
    ).toContain('54139999999999999');
  });
});
