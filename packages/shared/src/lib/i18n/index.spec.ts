import { i18nMessage, parseI18nMessage } from './index';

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
});
