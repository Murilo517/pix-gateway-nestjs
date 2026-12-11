import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConcurrentUpdateError } from '../charges/domain/charge.repository';
import { ProviderError } from '../pix-provider/pix-provider';

interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance: string;
  errors?: string[];
}

/**
 * Every error leaves the API in the same shape: RFC 9457 "Problem Details"
 * (application/problem+json). Partners can handle errors generically, and
 * internal details (stack traces, PSP payloads) never leak.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const problem = this.toProblem(exception, request.originalUrl);

    if (problem.status === 500) this.logger.error(`${request.method} ${request.originalUrl}: ${String(exception)}`, (exception as Error)?.stack);
    else if (problem.status > 500) this.logger.warn(`${request.method} ${request.originalUrl}: ${String(exception)}`);
    if (problem.status === HttpStatus.SERVICE_UNAVAILABLE) response.setHeader('Retry-After', '5');
    response.status(problem.status).type('application/problem+json').send(problem);
  }

  private toProblem(exception: unknown, instance: string): ProblemDetails {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : body;
      const errors = Array.isArray(message) ? message.map(String) : undefined;
      return {
        type: `https://httpstatuses.io/${status}`,
        title: HttpStatus[status]?.replace(/_/g, ' ').toLowerCase() ?? 'error',
        status,
        detail: errors ? 'Request validation failed' : String(message ?? exception.message),
        instance,
        ...(errors && { errors }),
      };
    }
    if (exception instanceof ProviderError) {
      const status = exception.retryable ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.BAD_GATEWAY;
      return {
        type: 'https://pix-gateway.dev/problems/payment-provider',
        title: 'payment provider error',
        status,
        detail: exception.retryable
          ? 'The payment provider is temporarily unavailable. Retry with the same Idempotency-Key.'
          : 'The payment provider rejected the request.',
        instance,
      };
    }
    if (exception instanceof ConcurrentUpdateError) {
      return { type: 'https://httpstatuses.io/409', title: 'conflict', status: 409, detail: exception.message, instance };
    }
    return {
      type: 'https://httpstatuses.io/500',
      title: 'internal server error',
      status: 500,
      detail: 'Unexpected error',
      instance,
    };
  }
}
