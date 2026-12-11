import { buildDynamicBrCode, crc16, hasValidCrc } from './brcode';

describe('BR Code', () => {
  it('computes CRC-16/CCITT-FALSE with the standard check value', () => {
    expect(crc16('123456789')).toBe('29B1');
  });

  it('builds a dynamic BR Code with a valid CRC', () => {
    const code = buildDynamicBrCode({
      location: 'https://psp.example.com/qr/v2/abc123',
      merchantName: 'Clube Atlético São José',
      merchantCity: 'Brasília',
    });

    expect(code.startsWith('000201010212')).toBe(true);
    expect(code).toContain('0014br.gov.bcb.pix');
    expect(code).toContain('psp.example.com/qr/v2/abc123');
    expect(code).toContain('5923CLUBE ATLETICO SAO JOSE');
    expect(code).toContain('6008BRASILIA');
    expect(hasValidCrc(code)).toBe(true);
  });

  it('detects a tampered payload', () => {
    const code = buildDynamicBrCode({ location: 'psp.example.com/qr/1', merchantName: 'A', merchantCity: 'B' });
    const tampered = code.replace('psp.example.com', 'evil.example.com');
    expect(hasValidCrc(tampered)).toBe(false);
  });
});
