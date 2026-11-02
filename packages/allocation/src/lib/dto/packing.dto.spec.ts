import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SignManifestDto } from './packing.dto';

describe('SignManifestDto physical acknowledgement', () => {
  const valid = {
    operationId: randomUUID(),
    confirmedParcelCount: 1,
    carrierAckRef: 'ACK',
    carrierSignerName: 'Driver',
    evidenceKey: 'warehouses/test/manifests/test/photo.png',
  };
  it.each([undefined, 0, -1, 1.5, 101])(
    'rejects an absent or invalid physical count %s',
    async (count) => {
      const errors = await validate(
        plainToInstance(SignManifestDto, {
          ...valid,
          confirmedParcelCount: count,
        }),
      );
      expect(errors.map((error) => error.property)).toContain(
        'confirmedParcelCount',
      );
    },
  );
  it('rejects a blank signer while allowing an absent carrier receipt', async () => {
    const errors = await validate(
      plainToInstance(SignManifestDto, {
        ...valid,
        carrierAckRef: '   ',
        carrierSignerName: '   ',
      }),
    );
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['carrierSignerName']),
    );
    expect(errors.map((error) => error.property)).not.toContain(
      'carrierAckRef',
    );
  });
  it.each([undefined, '', '   '])(
    'accepts an optional carrier receipt %s',
    async (carrierAckRef) => {
      expect(
        await validate(
          plainToInstance(SignManifestDto, { ...valid, carrierAckRef }),
        ),
      ).toEqual([]);
    },
  );
  it.each([undefined, '', '   '])(
    'rejects missing physical evidence %s',
    async (evidenceKey) => {
      const errors = await validate(
        plainToInstance(SignManifestDto, { ...valid, evidenceKey }),
      );
      expect(errors.map((error) => error.property)).toContain('evidenceKey');
    },
  );
  it('accepts bounded counts and trims human-entered acknowledgement evidence', async () => {
    const command = plainToInstance(SignManifestDto, {
      ...valid,
      confirmedParcelCount: 100,
      carrierAckRef: '  ACK  ',
      carrierSignerName: ' Driver ',
    });
    expect(await validate(command)).toEqual([]);
    expect(command).toMatchObject({
      confirmedParcelCount: 100,
      carrierAckRef: 'ACK',
      carrierSignerName: 'Driver',
    });
  });
});
