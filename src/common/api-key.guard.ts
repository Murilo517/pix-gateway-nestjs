import { createHash, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, AppConfig } from '../config/app-config';

export interface AuthenticatedRequest extends Request {
  /** Stable, non-secret identifier of the API key: scopes idempotency keys per client. */
  clientId?: string;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly keys: Buffer[];

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.keys = config.API_KEYS.map(digest);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const provided = request.header('x-api-key');
    if (!provided) throw new UnauthorizedException('Missing x-api-key header');
    const candidate = digest(provided);
    // Hash then compare in constant time: no timing leak, no length leak.
    if (!this.keys.some((key) => timingSafeEqual(key, candidate))) throw new UnauthorizedException('Invalid API key');
    request.clientId = `key_${candidate.toString('hex').slice(0, 16)}`;
    return true;
  }
}
