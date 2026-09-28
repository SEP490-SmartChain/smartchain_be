import 'reflect-metadata';

import { IsPositive, validate } from 'class-validator';

import { i18nFieldMessage, i18nMessage, parseI18nMessage } from './index';

class LineItem {
  @IsPositive({ message: i18nFieldMessage('validation.positive') })
  weightG!: number;
}

describe('i18n message marker', () => {
  it('round-trips a key and interpolation arguments', () => {
    const marker = i18nMessage('validation.maximum', { max: 100 });

    expect(marker).toBe('i18n::validation.maximum::{"max":100}');
    expect(parseI18nMessage(marker)).toEqual({
      key: 'validation.maximum',
      args: { max: 100 },
    });
  });

  it('leaves ordinary messages outside the i18n protocol', () => {
    expect(parseI18nMessage('Database connection failed')).toBeNull();
  });

  it('keeps the key when encoded arguments are malformed', () => {
    expect(parseI18nMessage('i18n::validation.maximum::{invalid')).toEqual({
      key: 'validation.maximum',
    });
  });

  it('lets class-validator name the failing field in a field marker', async () => {
    const item = Object.assign(new LineItem(), { weightG: 0 });

    const [error] = await validate(item);

    expect(error?.constraints).toEqual({
      isPositive: 'weightG.i18n::validation.positive',
    });
  });

  it('parses the field path that prefixes a nested field marker', () => {
    expect(
      parseI18nMessage('items.3.weightG.i18n::validation.maximum::{"max":200}'),
    ).toEqual({
      key: 'validation.maximum',
      args: { max: 200 },
      path: 'items.3.weightG',
    });
  });

  it('parses the array path that ValidationPipe prepends to a plain marker', () => {
    expect(parseI18nMessage('items.i18n::validation.arrayUnique')).toEqual({
      key: 'validation.arrayUnique',
      path: 'items',
    });
  });
});
