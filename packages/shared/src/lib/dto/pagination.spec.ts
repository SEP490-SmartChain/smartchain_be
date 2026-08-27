import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CursorPaginationQueryDto } from '.';

describe('CursorPaginationQueryDto', () => {
  it('applies the default limit', async () => {
    const query = plainToInstance(CursorPaginationQueryDto, {});

    await expect(validate(query)).resolves.toHaveLength(0);
    expect(query.limit).toBe(20);
  });

  it('coerces a valid limit and trims the cursor', async () => {
    const query = plainToInstance(CursorPaginationQueryDto, {
      limit: '50',
      cursor: ' next-page ',
    });

    await expect(validate(query)).resolves.toHaveLength(0);
    expect(query).toMatchObject({ limit: 50, cursor: 'next-page' });
  });

  it('rejects limits outside the shared contract', async () => {
    const query = plainToInstance(CursorPaginationQueryDto, { limit: 101 });

    await expect(validate(query)).resolves.not.toHaveLength(0);
  });
});
