import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword, startSession } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/index.js';
import { provisionOrganization } from '../omnidimension/provision.js';

const signupOrgSchema = z.object({
  companyName: z.string().min(1),
  country: z.enum(['IN', 'US']),
  currency: z.enum(['INR', 'USD']),
  ownerEmail: z.string().email(),
  password: z.string().min(8).max(200),
  ownerPhone: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +919876543210'),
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

    const { companyName, country, currency, ownerEmail, ownerPhone, password } = parsed.data;
    const sellRate = currency === 'INR' ? deps.config.SELL_RATE_INR : deps.config.SELL_RATE_USD;
    const orgId = `org_${randomUUID().slice(0, 12)}`;
    const userId = `usr_${randomUUID().slice(0, 12)}`;

    const saved = deps.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO organizations (id, name, country, currency, status, sell_rate, minutes_balance)
         VALUES ($1, $2, $3, $4, 'provisioning', $5, $6)`,
        [orgId, companyName, country, currency, sellRate, deps.config.DEFAULT_WELCOME_MINUTES],
      );

      await tx.query(
        `INSERT INTO users (id, org_id, email, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5, 'owner')`,
        [userId, orgId, ownerEmail, ownerPhone, hashPassword(password)],
      );

      await tx.query('INSERT INTO provisioning_jobs (org_id) VALUES ($1)', [orgId]);
    });

    try {
      await saved;
    } catch (err) {
      // 23505 is Postgres "unique violation"; the only unique user input is the email.
      if ((err as { code?: string }).code !== '23505') throw err;
      return reply.status(409).send({ error: 'That email already has an account' });
    }

    await startSession(deps.db, deps.config, reply, 'customer', userId);

    try {
      const child = await provisionOrganization(deps, {
        id: orgId,
        companyName,
        currency,
        phone: ownerPhone,
        sellRate,
        validityDays: deps.config.ACCOUNT_VALIDITY_DAYS,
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
