import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { LedgerQueryDto } from './ledger-query.dto';

describe('LedgerQueryDto immutable PostgreSQL cursors', () => {
  it.each([
    'd43f6226-3025-c160-73a3-f43e2a695d69',
    'd43f6226-3025-8160-83a3-f43e2a695d69',
  ])('accepts stored cursor %s', async (cursor) => {
    expect(
      await validate(plainToInstance(LedgerQueryDto, { cursor })),
    ).toHaveLength(0);
  });
  it.each(['not-a-uuid', '../ledger', 'd43f6226-3025-c160-73a3-f43e2a695d6z'])(
    'rejects malformed cursor %s',
    async (cursor) => {
      expect(
        await validate(plainToInstance(LedgerQueryDto, { cursor })),
      ).not.toHaveLength(0);
    },
  );
});
