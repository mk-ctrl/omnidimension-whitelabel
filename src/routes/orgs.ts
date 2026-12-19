import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/index.js';
import { provisionOrganization } from '../omnidimension/provision.js';

const signupOrgSchema = z.object({
  companyName: z.string().min(1),
  country: z.enum(['IN', 'US']),
  currency: z.enum(['INR', 'USD']),
  ownerEmail: z.string().email(),
  sellRate: z.number().positive().default(0.05),
});

export function registerOrgRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig },
) {
  app.post('/orgs/signup', async (request, reply) => {
    const parsed = signupOrgSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const { companyName, country, currency, ownerEmail, sellRate } = parsed.data;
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

      await tx.query('INSERT INTO provisioning_jobs (org_id) VALUES ($1)', [orgId]);
    });

    try {
      const child = await provisionOrganization(deps, {
        id: orgId,
        companyName,
        currency,
        sellRate,
        welcomeMinutes: deps.config.DEFAULT_WELCOME_MINUTES,
      });

      return reply.status(201).send({
        orgId,
        userId,
        status: 'active',
        omniUserId: child.user_id,
        omniOrgId: child.organization_id,
      });
    } catch (err) {
      request.log.error(err, 'OmniDimension child provisioning failed; org remains in provisioning');
      return reply.status(201).send({
        orgId,
        userId,
        status: 'provisioning',
      });
    }
  });
}
