import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { isUniqueViolation, type DbClient } from '../db/client.js';
import { emailSchema, generateToken, hashPassword, hashToken, passwordSchema } from '../auth/credentials.js';
import { authenticate, consumeAuthAttempt, createSession, type Role } from '../auth/sessions.js';

const signupOrgSchema = z.object({
  companyName: z.string().min(1),
  country: z.enum(['IN', 'US']),
  currency: z.enum(['INR', 'USD']),
  ownerEmail: emailSchema,
  ownerPassword: passwordSchema,
  ownerPhone: z.string().regex(/^\+[1-9]\d{6,14}$/).optional(),
  sellRate: z.number().positive().default(0.05),
});

const invitationSchema = z.object({ email: emailSchema, role: z.enum(['owner', 'editor']).default('editor') });

export function registerOrgRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; config: AppConfig },
) {
  app.post('/orgs/signup', async (request, reply) => {
    const parsed = signupOrgSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const { companyName, country, currency, ownerEmail, ownerPassword, ownerPhone, sellRate } = parsed.data;
    if (!deps.config.OMNIDIMENSION_MOCK && deps.config.OMNIDIMENSION_API_KEY && !ownerPhone) {
      return reply.status(400).send({ error: 'ownerPhone is required for live provisioning' });
    }
    if (!await consumeAuthAttempt(deps.db, `signup-ip:${request.ip}`, 30)) {
      return reply.header('Retry-After', '900').status(429).send({ error: 'Too many signup attempts' });
    }
    const orgId = `org_${randomUUID()}`;
    const userId = `usr_${randomUUID()}`;
    const passwordHash = await hashPassword(ownerPassword);

    try {
      const session = await deps.db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO organizations (id, name, country, currency, status, sell_rate, minutes_balance)
           VALUES ($1, $2, $3, $4, 'provisioning', $5, $6)`,
          [orgId, companyName, country, currency, sellRate, deps.config.DEFAULT_WELCOME_MINUTES],
        );

        await tx.query(
          `INSERT INTO users (id, org_id, email, role, password_hash) VALUES ($1, $2, $3, 'owner', $4)`,
          [userId, orgId, ownerEmail, passwordHash],
        );

        await tx.query('INSERT INTO provisioning_jobs (org_id, phone) VALUES ($1, $2)', [orgId, ownerPhone ?? null]);
        return createSession(tx, userId);
      });

      return reply.header('Cache-Control', 'no-store').status(201).send({ orgId, userId, role: 'owner', status: 'provisioning', ...session });
    } catch (error) {
      if (isUniqueViolation(error)) return reply.status(409).send({ error: 'Account already exists' });
      throw error;
    }
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/status', { preHandler: authenticate(deps.db) }, async (request, reply) => {
    if (request.params.orgId !== request.auth?.orgId) return reply.status(404).send({ error: 'Organization not found' });
    const { rows } = await deps.db.query<{ status: string }>(
      `SELECT CASE WHEN j.failed_at IS NOT NULL AND o.status = 'provisioning'
                   THEN 'provisioning_failed' ELSE o.status END AS status
       FROM organizations o
       LEFT JOIN provisioning_jobs j ON j.org_id = o.id
       WHERE o.id = $1`,
      [request.params.orgId],
    );
    if (!rows[0]) return reply.status(404).send({ error: 'Organization not found' });
    return rows[0];
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/members', { preHandler: authenticate(deps.db) }, async (request, reply) => {
    if (request.params.orgId !== request.auth?.orgId) return reply.status(404).send({ error: 'Organization not found' });
    const { rows } = await deps.db.query<{ userId: string; email: string; role: Role }>(
      `SELECT id AS "userId", email, role FROM users WHERE org_id = $1 ORDER BY created_at, id`,
      [request.auth.orgId],
    );
    return { members: rows };
  });

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/invitations', { preHandler: authenticate(deps.db) }, async (request, reply) => {
    if (request.params.orgId !== request.auth?.orgId) return reply.status(404).send({ error: 'Organization not found' });
    if (request.auth.role !== 'owner') return reply.status(403).send({ error: 'Owner access required' });
    const parsed = invitationSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    const { email, role } = parsed.data;

    const account = await deps.db.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
    if (account.rows.length) return reply.status(409).send({ error: 'Account already exists' });

    const token = generateToken();
    const { rows } = await deps.db.query<{ expires_at: string }>(
      `INSERT INTO invitations (org_id, email, role, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '24 hours')
       ON CONFLICT (org_id, email) DO UPDATE SET role = EXCLUDED.role,
         token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at
       WHERE invitations.accepted_at IS NULL RETURNING expires_at`,
      [request.auth.orgId, email, role, hashToken(token)],
    );
    if (!rows[0]) return reply.status(409).send({ error: 'Invitation already accepted' });
    return reply.header('Cache-Control', 'no-store').status(201).send({ token, email, role, expiresAt: rows[0].expires_at });
  });
}
