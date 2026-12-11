/**
 * BR Code ("PIX copia e cola") builder, following the EMV MPM spec as profiled
 * by Banco Central do Brasil. Used by the mock PSP to return realistic payloads
 * and by tests to validate them.
 */

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final XOR. */
export function crc16(payload: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function tlv(id: string, value: string): string {
  const length = Buffer.byteLength(value, 'utf8');
  if (length > 99) throw new Error(`EMV field ${id} is too long (${length} bytes)`);
  return `${id}${length.toString().padStart(2, '0')}${value}`;
}

function normalize(text: string, max: number): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .toUpperCase()
    .slice(0, max)
    .trim();
}

export interface DynamicBrCodeInput {
  /** Payload location URL returned by the PSP, without the scheme. */
  location: string;
  merchantName: string;
  merchantCity: string;
}

/** Dynamic, single-use BR Code (charge data is fetched from `location`). */
export function buildDynamicBrCode(input: DynamicBrCodeInput): string {
  const merchantAccount = tlv('00', 'br.gov.bcb.pix') + tlv('25', input.location.replace(/^https?:\/\//, ''));
  const body =
    tlv('00', '01') +
    tlv('01', '12') +
    tlv('26', merchantAccount) +
    tlv('52', '0000') +
    tlv('53', '986') +
    tlv('58', 'BR') +
    tlv('59', normalize(input.merchantName, 25)) +
    tlv('60', normalize(input.merchantCity, 15)) +
    tlv('62', tlv('05', '***')) +
    '6304';
  return body + crc16(body);
}

/** Checks that the last four characters are the CRC of everything before them. */
export function hasValidCrc(brCode: string): boolean {
  if (brCode.length < 8 || brCode.slice(-8, -4) !== '6304') return false;
  return crc16(brCode.slice(0, -4)) === brCode.slice(-4);
}
