import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/index.js';

const buyMinutesSchema = z.object({
  orgId: z.string().min(1),
  minutes: z.number().int().positive(),
  amount: z.number().nonnegative().default(0),
});

const buyLinesSchema = z.object({
  orgId: z.string().min(1),
  lines: z.number().int().positive(),
  amount: z.number().nonnegative().default(0),
});

export function registerBillingRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig },
) {
  const adminOnly = { preHandler: requireAdmin(deps.db) };

  app.post('/billing/minutes', adminOnly, async (request, reply) => {
    const parsed = buyMinutesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const { orgId, minutes, amount } = parsed.data;
    const { rows } = await deps.db.query<{ omni_org_id: string | null; sell_rate: string }>(
      `SELECT omni_org_id, sell_rate FROM organizations WHERE id = $1`,
      [orgId],
    );

    const org = rows[0];
    if (!org || !org.omni_org_id) {
      return reply.status(404).send({ error: 'Active organization not found' });
    }

    await deps.omni.transferCredits({
      to_organization_id: Number(org.omni_org_id),
      minutes,
      cost_per_min: Number(org.sell_rate),
    });

    const txId = `tx_${randomUUID().slice(0, 12)}`;
    // The transfer response has no reference; OmniDimension only lists it in the credit ledger.
    await deps.db.query(
      `INSERT INTO transactions (id, org_id, type, amount, minutes)
       VALUES ($1, $2, 'minutes', $3, $4)`,
      [txId, orgId, amount, minutes],
    );

    await deps.db.query(
      `UPDATE organizations SET minutes_balance = minutes_balance + $1 WHERE id = $2`,
      [minutes, orgId],
    );

    return reply.status(200).send({ txId, minutes });
  });

  app.post('/billing/lines', adminOnly, async (request, reply) => {
    const parsed = buyLinesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const { orgId, lines, amount } = parsed.data;

    // Oversell guard: sum(lines sold to all customers) + new lines <= pool
    const poolRes = await deps.db.query<{ total_sold: string }>(
      `SELECT COALESCE(SUM(lines_purchased), 0) AS total_sold FROM organizations WHERE status != 'closed'`,
    );
    const totalSold = Number(poolRes.rows[0]?.total_sold ?? 0);
    if (totalSold + lines > deps.config.OMNIDIMENSION_LINE_POOL_SIZE) {
      return reply.status(409).send({
        error: 'Line pool capacity exceeded',
        available: Math.max(0, deps.config.OMNIDIMENSION_LINE_POOL_SIZE - totalSold),
      });
    }

    const orgRes = await deps.db.query<{ omni_org_id: string | null; lines_purchased: number }>(
      `SELECT omni_org_id, lines_purchased FROM organizations WHERE id = $1`,
      [orgId],
    );
    const org = orgRes.rows[0];
    if (!org || !org.omni_org_id) {
      return reply.status(404).send({ error: 'Active organization not found' });
    }

    const newLimit = org.lines_purchased + lines;
    await deps.omni.setChildConcurrencyLimit({
      child_organization_id: Number(org.omni_org_id),
      new_limit: newLimit,
    });

    const txId = `tx_${randomUUID().slice(0, 12)}`;
    await deps.db.query(
      `INSERT INTO transactions (id, org_id, type, amount, lines) VALUES ($1, $2, 'lines', $3, $4)`,
      [txId, orgId, amount, lines],
    );

    await deps.db.query(
      `UPDATE organizations SET lines_purchased = $1 WHERE id = $2`,
      [newLimit, orgId],
    );

    return reply.status(200).send({ txId, linesPurchased: newLimit });
  });
}
