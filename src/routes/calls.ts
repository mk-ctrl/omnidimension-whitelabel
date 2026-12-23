import type { FastifyInstance } from 'fastify';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { installVoiceScope, paginationSchema, providerIdSchema } from './voice-scope.js';

export function registerCallRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db);
    routes.get('/calls', async (request, reply) => {
      const input = paginationSchema.extend({ agentId: providerIdSchema.optional() }).safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Invalid call filter' });
      return { ...await deps.omni.listCallHistory(request.agentAccount!, input.data.page, input.data.pageSize, input.data.agentId),
        page: input.data.page, pageSize: input.data.pageSize };
    });

    routes.get<{ Params: { callId: string } }>('/calls/:callId', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.callId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid call ID' });
      const call = await deps.omni.getCallHistoryDetail(request.agentAccount!, id.data);
      if (!call) return reply.status(404).send({ error: 'Call not found' });
      return call;
    });
  });
}
