import { centsToDecimalString, decimalStringToCents } from './money';

describe('money', () => {
  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [1050, '10.50'],
    [123456789, '1234567.89'],
  ])('converts %i cents to "%s" and back', (cents, decimal) => {
    expect(centsToDecimalString(cents)).toBe(decimal);
    expect(decimalStringToCents(decimal)).toBe(cents);
  });

  it('rejects amounts that are not integer cents', () => {
    expect(() => centsToDecimalString(10.5)).toThrow();
    expect(() => decimalStringToCents('10.5')).toThrow();
    expect(() => decimalStringToCents('abc')).toThrow();
  });
});
