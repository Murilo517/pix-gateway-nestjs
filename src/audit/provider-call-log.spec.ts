import { redact } from './provider-call-log';

describe('redact', () => {
  it('hides tokens, secrets and personal documents at any depth', () => {
    const input = {
      access_token: 'abc',
      devedor: { cpf: '12345678909', nome: 'Fulano' },
      list: [{ client_secret: 'x', ok: 1 }],
      valor: { original: '10.00' },
    };
    expect(redact(input)).toEqual({
      access_token: '[REDACTED]',
      devedor: { cpf: '[REDACTED]', nome: 'Fulano' },
      list: [{ client_secret: '[REDACTED]', ok: 1 }],
      valor: { original: '10.00' },
    });
  });

  it('leaves primitives and null untouched', () => {
    expect(redact(null)).toBeNull();
    expect(redact('text')).toBe('text');
  });
});
