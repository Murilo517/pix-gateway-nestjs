/** Money is stored as integer cents. The PIX API uses decimal strings ("10.50"). */
export function centsToDecimalString(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`Invalid amount in cents: ${cents}`);
  const reais = Math.trunc(cents / 100);
  const rest = cents % 100;
  return `${reais}.${rest.toString().padStart(2, '0')}`;
}

export function decimalStringToCents(value: string): number {
  const match = /^(\d+)\.(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid PIX amount: "${value}"`);
  return Number(match[1]) * 100 + Number(match[2]);
}
