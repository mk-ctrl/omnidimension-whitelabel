import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../auth.js';
import type { AppConfig } from '../config.js';
import { addLines, addMinutes } from '../credits.js';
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

    const result = await addMinutes(deps, parsed.data);
    if (!result.ok) return reply.status(result.status).send({ error: result.error });
    return reply.status(200).send({ txId: result.txId, minutes: parsed.data.minutes });
  });

  app.post('/billing/lines', adminOnly, async (request, reply) => {
    const parsed = buyLinesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const result = await addLines(deps, parsed.data);
    if (!result.ok) {
      const { ok, status, ...body } = result;
      return reply.status(status).send(body);
    }
    return reply.status(200).send({ txId: result.txId, linesPurchased: result.linesPurchased });
  });
}
