import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { emailSchema, hashPassword, hashToken, passwordSchema, tokenSchema, verifyPassword } from '../auth/credentials.js';
import { authenticate, consumeAuthAttempt, createSession, refreshSession, type AuthUser, type Role } from '../auth/sessions.js';
import { isUniqueViolation, type DbClient } from '../db/client.js';

const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
const refreshSchema = z.object({ refreshToken: tokenSchema });
const acceptInvitationSchema = z.object({ token: tokenSchema, password: passwordSchema });

export function registerAuthRoutes(app: FastifyInstance, db: DbClient) {
  app.post('/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    const { email, password } = parsed.data;

    if (!await consumeAuthAttempt(db, `login-ip:${request.ip}`, 60)
        || !await consumeAuthAttempt(db, `login-email:${email}`, 10)) {
      return reply.header('Retry-After', '900').status(429).send({ error: 'Too many login attempts' });
    }

    const { rows } = await db.query<AuthUser & { password_hash: string | null }>(
      `SELECT u.id AS "userId", u.org_id AS "orgId", u.email, u.role, u.password_hash
       FROM users u JOIN organizations o ON o.id = u.org_id
       WHERE LOWER(u.email) = $1 AND o.status IN ('provisioning', 'active')`,
      [email],
    );
    const account = rows[0];
    const valid = await verifyPassword(password, account?.password_hash ?? null);
    if (!account || !valid) return reply.status(401).send({ error: 'Invalid email or password' });

    const session = await createSession(db, account.userId);
    const { userId, orgId, role } = account;
    return reply.header('Cache-Control', 'no-store').send({ userId, orgId, email: account.email, role, ...session });
  });

  app.post('/auth/refresh', async (request, reply) => {
    const parsed = refreshSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    const session = await refreshSession(db, parsed.data.refreshToken);
    if (!session) return reply.status(401).send({ error: 'Invalid or expired refresh token' });
    return reply.header('Cache-Control', 'no-store').send(session);
  });

  app.post('/auth/logout', async (request, reply) => {
    const parsed = refreshSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    await db.query('UPDATE auth_sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1 AND revoked_at IS NULL',
      [hashToken(parsed.data.refreshToken)]);
    return reply.status(204).send();
  });

  app.get('/auth/me', { preHandler: authenticate(db) }, async (request, reply) => {
    return reply.header('Cache-Control', 'no-store').send(request.auth);
  });

  app.post('/auth/accept-invitation', async (request, reply) => {
    const parsed = acceptInvitationSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    if (!await consumeAuthAttempt(db, `invitation-ip:${request.ip}`, 30)) {
      return reply.header('Retry-After', '900').status(429).send({ error: 'Too many attempts' });
    }
    const tokenHash = hashToken(parsed.data.token);
    const pending = await db.query(
      `SELECT 1 FROM invitations WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > NOW()`, [tokenHash],
    );
    if (!pending.rows.length) return reply.status(400).send({ error: 'Invalid or expired invitation' });

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const result = await db.transaction(async (tx) => {
        const { rows } = await tx.query<{ org_id: string; email: string; role: Role }>(
          `UPDATE invitations SET accepted_at = NOW()
           WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > NOW()
             AND EXISTS (SELECT 1 FROM organizations o WHERE o.id = invitations.org_id
                         AND o.status IN ('provisioning', 'active'))
           RETURNING org_id, email, role`, [tokenHash],
        );
        const invitation = rows[0];
        if (!invitation) return null;

        const userId = `usr_${randomUUID()}`;
        await tx.query('INSERT INTO users (id, org_id, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)',
          [userId, invitation.org_id, invitation.email, invitation.role, passwordHash]);
        const session = await createSession(tx, userId);
        return { userId, orgId: invitation.org_id, email: invitation.email, role: invitation.role, ...session };
      });
      if (!result) return reply.status(400).send({ error: 'Invalid or expired invitation' });
      return reply.header('Cache-Control', 'no-store').status(201).send(result);
    } catch (error) {
      if (isUniqueViolation(error)) return reply.status(409).send({ error: 'Account already exists' });
      throw error;
    }
  });
}
