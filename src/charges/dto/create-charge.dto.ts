import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class PayerDto {
  @ApiProperty({ example: 'Maria Silva', maxLength: 200 })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ description: 'CPF (11 digits) or CNPJ (14 digits), numbers only', example: '12345678909' })
  @Matches(/^(\d{11}|\d{14})$/, { message: 'document must be a CPF (11 digits) or CNPJ (14 digits)' })
  document!: string;
}

export class CreateChargeDto {
  @ApiProperty({ description: 'Amount in cents (BRL). 1050 = R$ 10,50', example: 1050, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  amountCents!: number;

  @ApiPropertyOptional({ description: 'Message shown to the payer', maxLength: 140, example: 'Monthly membership - June' })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  description?: string;

  @ApiPropertyOptional({ description: 'Seconds until the QR code expires', default: 3600, minimum: 60, maximum: 86400 })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(86_400)
  expiresInSeconds?: number;

  @ApiPropertyOptional({ type: PayerDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PayerDto)
  payer?: PayerDto;
}
