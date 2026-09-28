import { I18nContext } from 'nestjs-i18n';

import { i18nMessage } from '@smartchain/shared';

import { I18nMessageService } from './i18n-message.service';

describe('I18nMessageService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the safe fallback outside an HTTP request context', () => {
    const service = new I18nMessageService();

    expect(service.translate('common.notFound', 'Not found')).toBe('Not found');
  });

  it('translates a validation marker with request-scoped arguments', () => {
    const translate = jest.fn().mockReturnValue('Giá trị tối đa là 100.');
    jest.spyOn(I18nContext, 'current').mockReturnValue({
      t: translate,
    } as unknown as I18nContext);
    const service = new I18nMessageService();

    const result = service.translateText(
      i18nMessage('validation.maximum', { max: 100 }),
    );

    expect(result).toBe('Giá trị tối đa là 100.');
    expect(translate).toHaveBeenCalledWith('validation.maximum', {
      args: { max: 100 },
      defaultValue: 'validation.maximum',
    });
  });

  it('keeps the field path of a nested validation marker in front of the translation', () => {
    const translate = jest.fn().mockReturnValue('Giá trị phải lớn hơn 0.');
    jest.spyOn(I18nContext, 'current').mockReturnValue({
      t: translate,
    } as unknown as I18nContext);
    const service = new I18nMessageService();

    const result = service.translateText(
      'items.3.weightG.i18n::validation.positive',
    );

    expect(result).toBe('items.3.weightG: Giá trị phải lớn hơn 0.');
    expect(translate).toHaveBeenCalledWith('validation.positive', {
      defaultValue: 'validation.positive',
    });
  });
});
