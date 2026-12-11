import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Charge, ChargeStatus } from '../domain/charge';

export class ChargeResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'PIX transaction id (BACEN)', example: '3f1c9a7e0b2d4c6e8a1b3d5f7e9c0a2b' }) txid!: string;
  @ApiProperty({ enum: ['PENDING', 'PAID', 'EXPIRED', 'CANCELLED'] }) status!: ChargeStatus;
  @ApiProperty({ example: 1050 }) amountCents!: number;
  @ApiPropertyOptional({ type: String, nullable: true }) description!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'BR Code ("PIX copia e cola"); render it as a QR code' })
  pixCopyPaste!: string | null;
  @ApiProperty() expiresAt!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) paidAt!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) endToEndId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Masked: only the last digits are returned' })
  payerDocument!: string | null;
  @ApiProperty() createdAt!: string;

  static from(charge: Charge): ChargeResponseDto {
    return {
      id: charge.id,
      txid: charge.txid,
      status: charge.status,
      amountCents: charge.amountCents,
      description: charge.description,
      pixCopyPaste: charge.pixCopyPaste,
      expiresAt: charge.expiresAt.toISOString(),
      paidAt: charge.paidAt?.toISOString() ?? null,
      endToEndId: charge.endToEndId,
      payerDocument: charge.payerDocument ? `***${charge.payerDocument.slice(-4)}` : null,
      createdAt: charge.createdAt.toISOString(),
    };
  }
}
