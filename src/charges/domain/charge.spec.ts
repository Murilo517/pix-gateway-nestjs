import { AmountMismatchError, applyEvent, Charge, InvalidTransitionError, newTxid, TXID_PATTERN } from './charge';

function charge(overrides: Partial<Charge> = {}): Charge {
  const now = new Date('2026-01-01T12:00:00Z');
  return {
    id: 'c1',
    txid: 'a'.repeat(32),
    amountCents: 1000,
    description: null,
    payerName: null,
    payerDocument: null,
    status: 'PENDING',
    pixCopyPaste: null,
    expiresAt: new Date(now.getTime() + 3600_000),
    paidAt: null,
    endToEndId: null,
    lastCheckedAt: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const paid = { type: 'paid' as const, endToEndId: 'E1', paidAt: new Date('2026-01-01T12:05:00Z'), amountCents: 1000 };

describe('charge state machine', () => {
  it('marks a pending charge as paid', () => {
    const result = applyEvent(charge(), paid);
    expect(result.changed).toBe(true);
    expect(result.charge).toMatchObject({ status: 'PAID', endToEndId: 'E1', paidAt: paid.paidAt });
  });

  it('is idempotent when the same payment arrives twice', () => {
    const once = applyEvent(charge(), paid).charge;
    const twice = applyEvent(once, paid);
    expect(twice.changed).toBe(false);
    expect(twice.charge).toBe(once);
  });

  it('refuses a second, different payment for the same charge', () => {
    const once = applyEvent(charge(), paid).charge;
    expect(() => applyEvent(once, { ...paid, endToEndId: 'E2' })).toThrow(InvalidTransitionError);
  });

  it('refuses a payment with a different amount', () => {
    expect(() => applyEvent(charge(), { ...paid, amountCents: 999 })).toThrow(AmountMismatchError);
  });

  it('accepts a payment that settles after the local expiry', () => {
    const result = applyEvent(charge({ status: 'EXPIRED' }), paid);
    expect(result.charge.status).toBe('PAID');
  });

  it('does not reopen or cancel a paid charge', () => {
    const paidCharge = applyEvent(charge(), paid).charge;
    expect(() => applyEvent(paidCharge, { type: 'expired' })).toThrow(InvalidTransitionError);
    expect(() => applyEvent(paidCharge, { type: 'cancelled' })).toThrow(InvalidTransitionError);
  });

  it('expires and cancels only pending charges, idempotently', () => {
    const expired = applyEvent(charge(), { type: 'expired' });
    expect(expired.charge.status).toBe('EXPIRED');
    expect(applyEvent(expired.charge, { type: 'expired' }).changed).toBe(false);
    expect(() => applyEvent(expired.charge, { type: 'cancelled' })).toThrow(InvalidTransitionError);
  });

  it('never mutates the input', () => {
    const original = charge();
    applyEvent(original, paid);
    expect(original.status).toBe('PENDING');
  });
});

describe('newTxid', () => {
  it('produces BACEN-compliant transaction ids', () => {
    const txid = newTxid(() => 'f'.repeat(32));
    expect(txid).toMatch(TXID_PATTERN);
  });

  it('fails loudly instead of sending an invalid txid', () => {
    expect(() => newTxid(() => 'short')).toThrow();
  });
});
