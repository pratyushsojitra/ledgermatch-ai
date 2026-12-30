import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

/**
 * Global error & 404 handler.
 * Never leaks stack traces, SQL errors, or internal paths in responses.
 */
function formatValidationMessage(issues: ZodError['issues']): string {
  const first = issues[0];
  if (!first) return 'Please check your input and try again.';
  const field = first.path.join('.');
  if (field === 'email') return 'Please enter a valid email address.';
  if (field === 'password' || field === 'newPassword') {
    return first.message || 'Password must be at least 8 characters long.';
  }
  if (field === 'token') return 'Please enter a valid verification or reset token.';
  if (field === 'firmName') return 'Please enter your bookkeeping firm or company name.';
  if (field === 'fullName') return 'Please enter your full name.';
  return field ? `${field}: ${first.message}` : first.message;
}

export function registerErrorHandlers(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: 'NOT_FOUND',
      message: 'The requested endpoint does not exist.',
      requestId: request.id,
    });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: formatValidationMessage(error.issues),
        issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        requestId: request.id,
      });
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (statusCode === 429) {
      return reply.code(429).send({
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Please slow down.',
        requestId: request.id,
      });
    }

    if (statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: 'BAD_REQUEST',
        message: error instanceof Error ? error.message : 'Invalid request.',
        requestId: request.id,
      });
    }

    request.log.error({ err: error, reqId: request.id }, 'unhandled_api_error');
    return reply.code(500).send({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
      requestId: request.id,
    });
  });
}
