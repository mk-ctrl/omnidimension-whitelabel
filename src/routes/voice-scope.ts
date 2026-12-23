import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/sessions.js';
import type { DbClient } from '../db/client.js';
import { ProviderRequestError } from '../omnidimension/client.js';
import type { AgentAccount } from '../omnidimension/types.js';

export interface ActiveVoiceAccount extends AgentAccount {
  orgId: string;
  linesPurchased: number;
  minutesBalance: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    agentAccount: ActiveVoiceAccount | null;
  }
}

export const providerIdSchema = z.string().regex(/^[1-9]\d*$/).refine((value) => Number.isSafeInteger(Number(value)));
export const idempotencySchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(150).default(30),
});

export function installVoiceScope(routes: FastifyInstance, db: DbClient, sensitive = false) {
  routes.decorateRequest('agentAccount', null);
  routes.addHook('preHandler', authenticate(db));
  routes.addHook('preHandler', async (request, reply) => {
    const { rows } = await db.query<ActiveVoiceAccount>(
      `SELECT id AS "orgId", omni_user_id AS "userId", omni_org_id AS "organizationId",
              lines_purchased AS "linesPurchased", minutes_balance AS "minutesBalance"
       FROM organizations WHERE id = $1 AND status = 'active'
         AND omni_user_id IS NOT NULL AND omni_org_id IS NOT NULL`,
      [request.auth!.orgId],
    );
    if (!rows[0]) return reply.status(409).send({ error: 'Organization provisioning is incomplete' });
    request.agentAccount = rows[0];
  });

  routes.setErrorHandler((error, request, reply) => {
    if (sensitive) {
      // Verification payloads and provider validation errors may include personal identifiers.
      const status = error instanceof ProviderRequestError ? error.status : error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 502;
      if ([400, 401, 403, 404, 409, 413, 415, 422, 429].includes(status)) {
        return reply.status(status).send({ error: 'Verification request was rejected' });
      }
      request.log.warn({ status }, 'Verification service operation failed');
      return reply.status(502).send({ error: 'Verification service is temporarily unavailable' });
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.status(error.statusCode).send({ error: 'Invalid request' });
    }
    if (error instanceof ProviderRequestError) {
      if (error.status === 404) return reply.status(404).send({ error: 'Resource not found' });
      if (error.status === 409) return reply.status(409).send({ error: 'Request conflicts with an existing operation' });
      if (error.status === 400 || error.status === 422) return reply.status(400).send({ error: 'Request was rejected' });
      if (error.status === 402) return reply.status(402).send({ error: 'Insufficient balance' });
      if (error.status === 429) return reply.status(429).send({ error: 'Too many requests' });
    }
    request.log.error({ err: error }, 'Voice service operation failed');
    return reply.status(502).send({ error: 'Voice service is temporarily unavailable' });
  });
}
