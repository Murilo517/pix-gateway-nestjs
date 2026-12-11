import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { ApiKeyGuard, AuthenticatedRequest } from '../common/api-key.guard';
import { IdempotencyInterceptor } from '../idempotency/idempotency.interceptor';
import { ChargesService } from './charges.service';
import { ChargeResponseDto } from './dto/charge-response.dto';
import { CreateChargeDto } from './dto/create-charge.dto';

@ApiTags('charges')
@ApiSecurity('api-key')
@UseGuards(ApiKeyGuard)
@Controller('v1/charges')
export class ChargesController {
  constructor(private readonly charges: ChargesService) {}

  @Post()
  @HttpCode(201)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Create a PIX charge and get its QR code payload' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique per logical request (e.g. a UUID). Retrying with the same key never creates a second charge.',
  })
  @ApiCreatedResponse({ type: ChargeResponseDto })
  async create(@Body() body: CreateChargeDto, @Req() request: AuthenticatedRequest): Promise<ChargeResponseDto> {
    const charge = await this.charges.create(
      { ...body, expiresInSeconds: body.expiresInSeconds ?? 3600 },
      { clientId: request.clientId!, idempotencyKey: request.header('idempotency-key')! },
    );
    return ChargeResponseDto.from(charge);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a charge by id' })
  @ApiOkResponse({ type: ChargeResponseDto })
  async get(@Param('id') id: string): Promise<ChargeResponseDto> {
    return ChargeResponseDto.from(await this.charges.getById(id));
  }
}
