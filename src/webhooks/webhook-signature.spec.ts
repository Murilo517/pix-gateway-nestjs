import { signWebhook } from '../../mock-provider/mock-psp';
import { verifyWebhookSignature } from './webhook-signature';

const secret = 'a-long-shared-secret';
const body = Buffer.from(JSON.stringify({ pix: [{ endToEndId: 'E1', txid: 't', valor: '1.00' }] }));
const now = 1_800_000_000;

describe('verifyWebhookSignature', () => {
  it('accepts a correctly signed, recent request', () => {
    expect(verifyWebhookSignature(signWebhook(body.toString(), secret, now), body, secret, now)).toBe(true);
  });

  it('rejects a modified body', () => {
    const header = signWebhook(body.toString(), secret, now);
    expect(verifyWebhookSignature(header, Buffer.from(body.toString().replace('1.00', '9.00')), secret, now)).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verifyWebhookSignature(signWebhook(body.toString(), 'other-secret-value', now), body, secret, now)).toBe(false);
  });

  it('rejects old requests (replay protection)', () => {
    const header = signWebhook(body.toString(), secret, now - 301);
    expect(verifyWebhookSignature(header, body, secret, now)).toBe(false);
  });

  it.each([undefined, '', 't=abc,v1=00', 'v1=zz', `t=${now}`])('rejects malformed header %p', (header) => {
    expect(verifyWebhookSignature(header, body, secret, now)).toBe(false);
  });
});
