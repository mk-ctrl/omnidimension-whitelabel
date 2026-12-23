import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { installVoiceScope } from './voice-scope.js';

const periodSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional() }).strict().refine((period) => {
  if (period.month) return !period.dateFrom && !period.dateTo;
  if (!period.dateFrom && !period.dateTo) return true;
  if (!period.dateFrom || !period.dateTo) return false;
  const days = (Date.parse(period.dateTo) - Date.parse(period.dateFrom)) / 86_400_000;
  return days >= 0 && days < 366;
});

export function registerUsageRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db);
    routes.get('/billing/usage', async (request, reply) => {
      const input = periodSchema.safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Supply a month or date range of up to 366 days' });
      return deps.omni.getOrganizationUsage(request.agentAccount!, input.data);
    });
  });
}
