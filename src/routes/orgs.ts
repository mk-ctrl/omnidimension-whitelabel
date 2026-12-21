import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

const signupOrgSchema = z.object({
  companyName: z.string().min(1),
  country: z.enum(['IN', 'US']),
  currency: z.enum(['INR', 'USD']),
  ownerEmail: z.string().email(),
  ownerPhone: z.string().regex(/^\+[1-9]\d{6,14}$/).optional(),
  sellRate: z.number().positive().default(0.05),
});

export function registerOrgRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; config: AppConfig },
) {
  app.post('/orgs/signup', async (request, reply) => {
    const parsed = signupOrgSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const { companyName, country, currency, ownerEmail, ownerPhone, sellRate } = parsed.data;
    if (!deps.config.OMNIDIMENSION_MOCK && deps.config.OMNIDIMENSION_API_KEY && !ownerPhone) {
      return reply.status(400).send({ error: 'ownerPhone is required for live provisioning' });
    }
    const orgId = `org_${randomUUID().slice(0, 12)}`;
    const userId = `usr_${randomUUID().slice(0, 12)}`;

    await deps.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO organizations (id, name, country, currency, status, sell_rate, minutes_balance)
         VALUES ($1, $2, $3, $4, 'provisioning', $5, $6)`,
        [orgId, companyName, country, currency, sellRate, deps.config.DEFAULT_WELCOME_MINUTES],
      );

      await tx.query(
        `INSERT INTO users (id, org_id, email, role) VALUES ($1, $2, $3, 'owner')`,
        [userId, orgId, ownerEmail],
      );

      await tx.query('INSERT INTO provisioning_jobs (org_id, phone) VALUES ($1, $2)', [orgId, ownerPhone ?? null]);
    });

    return reply.status(201).send({ orgId, userId, status: 'provisioning' });
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/status', async (request, reply) => {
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
}
