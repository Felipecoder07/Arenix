import { expect, test } from 'vitest';
import { annualEquivalentFromDiscount, annualPricing } from '../src/utils/annualPricing';

test('calcula o total, a economia e o desconto a partir dos preços em centavos', () => {
  expect(annualPricing(7999, 6399)).toEqual({ total: 76788, savings: 19200, discount: '20%' });
  expect(annualPricing(7999, 6800).discount).toBe('14,9%');
  expect(annualPricing(10000, 9999).discount).toBeNull();
  expect(annualPricing(7999, 7999).discount).toBeNull();
  expect(annualPricing(7999, 8000).discount).toBeNull();
  expect(annualPricing(7999, 0).discount).toBeNull();
  expect(annualPricing(0, 6399).discount).toBeNull();
});

test('aceita desconto com vírgula e arredonda o novo preço em centavos', () => {
  expect(annualEquivalentFromDiscount(7999, '20')).toBe(6399);
  expect(annualEquivalentFromDiscount(7999, '12,5')).toBe(6999);
  expect(annualEquivalentFromDiscount(7999, '0')).toBe(7999);
});

test.each(['', '100', '120', '-1', '10,125', 'texto', '99,99'])(
  'recusa desconto inválido ou que resulte em zero (%s)', value => {
    expect(annualEquivalentFromDiscount(49, value)).toBeNull();
  },
);
