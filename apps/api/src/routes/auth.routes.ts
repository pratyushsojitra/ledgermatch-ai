import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthRepositoryPort } from '@ledgermatch/application';
import { EmailAlreadyExistsError } from '@ledgermatch/infrastructure';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { signSessionToken } from '../auth/session.js';
import { makeRequireAuth } from '../plugins/auth-guard.js';

const SESSION_COOKIE = 'lm_session';

const SignupSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  firmName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

function parseJsonBody<T>(raw: unknown, schema: z.ZodSchema<T>): T {
  const buf = Buffer.isBuffer(raw) ? raw.toString('utf8') : JSON.stringify(raw ?? {});
  return schema.parse(JSON.parse(buf || '{}'));
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  deps: { authRepo: AuthRepositoryPort; jwtSecret: string },
) {
  const { authRepo, jwtSecret } = deps;
  const requireAuth = makeRequireAuth(jwtSecret);

  app.post(
    '/v1/auth/signup',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const input = parseJsonBody(request.body, SignupSchema);

      try {
        const created = await authRepo.createTenantWorkspace({
          firmName: input.firmName,
          fullName: input.fullName,
          email: input.email,
          passwordHash: hashPassword(input.password),
        });

        const member = await authRepo.findMemberByEmail(input.email);
        if (!member) {
          return reply.code(500).send({ error: 'SIGNUP_FAILED' });
        }

        const token = signSessionToken(
          {
            userId: created.user.id,
            membershipId: member.id,
            tenantId: created.tenant.id,
            email: created.user.email,
            role: created.user.role,
            exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
          },
          jwtSecret,
        );

        reply.setCookie(SESSION_COOKIE, token, {
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
          secure: process.env.NODE_ENV === 'production',
          maxAge: 7 * 24 * 60 * 60,
        });

        return reply.code(201).send(created);
      } catch (err) {
        if (err instanceof EmailAlreadyExistsError) {
          return reply.code(409).send({ error: 'EMAIL_ALREADY_EXISTS' });
        }
        throw err;
      }
    },
  );

  app.post(
    '/v1/auth/login',
    { config: { rateLimit: { max: 15, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const input = parseJsonBody(request.body, LoginSchema);

      const member = await authRepo.findMemberByEmail(input.email);
      if (!member || !member.passwordHash || !verifyPassword(input.password, member.passwordHash)) {
        return reply.code(401).send({ error: 'INVALID_CREDENTIALS' });
      }
      if (member.status !== 'active') {
        return reply.code(403).send({ error: 'ACCOUNT_DISABLED' });
      }

      const token = signSessionToken(
        {
          userId: member.userId,
          membershipId: member.id,
          tenantId: member.tenantId,
          email: member.email,
          role: member.role,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        },
        jwtSecret,
      );

      reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 7 * 24 * 60 * 60,
      });

      return reply.code(200).send({
        user: {
          id: member.userId,
          email: member.email,
          fullName: member.fullName,
          role: member.role,
        },
        tenantId: member.tenantId,
      });
    },
  );

  app.post('/v1/auth/logout', async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(200).send({ ok: true });
  });

  app.get('/v1/auth/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const ctx = await authRepo.getWorkspaceContext(session.tenantId, session.membershipId);
    return reply.code(200).send({
      user: {
        id: session.userId,
        email: session.email,
        role: session.role,
      },
      tenant: ctx.tenant,
      clients: ctx.clients,
    });
  });
}
