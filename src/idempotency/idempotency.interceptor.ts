import { createHash } from 'node:crypto';
import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Response } from 'express';
import { catchError, from, mergeMap, Observable, of, throwError } from 'rxjs';
import { AuthenticatedRequest } from '../common/api-key.guard';
import { IdempotencyStore } from './idempotency-store';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Implements the Idempotency-Key header (IETF draft-ietf-httpapi-idempotency-key-header):
 * - first request with a key runs normally and its response is stored;
 * - same key + same body: the stored response is replayed (header Idempotent-Replayed: true);
 * - same key + different body: 422, it is a client bug;
 * - same key while the first request is still running: 409, retry later.
 * Transient failures (5xx) release the key, so the client can safely retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly store: IdempotencyStore) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const response = http.getResponse<Response>();

    const key = request.header('idempotency-key');
    if (!key) throw new BadRequestException('Idempotency-Key header is required');
    if (!KEY_PATTERN.test(key)) throw new BadRequestException('Idempotency-Key must be 8-64 chars of [A-Za-z0-9_-]');

    const scope = `${request.clientId ?? 'anonymous'}:${request.method} ${request.route?.path ?? request.path}`;
    const hash = createHash('sha256').update(JSON.stringify(request.body ?? null)).digest('hex');

    return from(this.store.begin(scope, key, hash, TTL_MS)).pipe(
      mergeMap((begin) => {
        switch (begin.kind) {
          case 'replay':
            response.status(begin.status).setHeader('Idempotent-Replayed', 'true');
            return of(begin.body);
          case 'mismatch':
            return throwError(
              () => new UnprocessableEntityException('Idempotency-Key was already used with a different request body'),
            );
          case 'in-progress':
            return throwError(() => new ConflictException('A request with this Idempotency-Key is still being processed'));
          case 'started':
            return next.handle().pipe(
              mergeMap((body) => from(this.store.complete(scope, key, response.statusCode, body)).pipe(mergeMap(() => of(body)))),
              catchError((error: unknown) => {
                const status = error instanceof HttpException ? error.getStatus() : 500;
                // 4xx is a final answer for this request; 5xx/unknown may succeed on retry.
                const settle =
                  status < 500 && error instanceof HttpException
                    ? this.store.complete(scope, key, status, {
                        status,
                        title: 'replayed error',
                        detail: error.message,
                      })
                    : this.store.release(scope, key);
                return from(settle).pipe(mergeMap(() => throwError(() => error)));
              }),
            );
        }
      }),
    );
  }
}
