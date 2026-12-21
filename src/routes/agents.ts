import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/sessions.js';
import type { DbClient } from '../db/client.js';
import { ProviderRequestError } from '../omnidimension/client.js';
import type { AgentAccount, OmniDimensionClient, TestCallResult } from '../omnidimension/types.js';

const instructionsSchema = z.array(z.object({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(10_000),
  enabled: z.boolean().default(true),
}).strict()).min(1).max(20).refine((sections) => sections.some((section) => section.enabled), 'Enable at least one instruction');

const agentSchema = z.object({
  name: z.string().trim().min(1).max(100),
  instructions: instructionsSchema,
  welcomeMessage: z.string().max(2_000).optional(),
  languages: z.array(z.string().trim().min(1).max(60)).min(1).max(10).optional(),
  voice: z.object({
    provider: z.string().trim().min(1).max(100),
    voiceId: z.string().trim().min(1).max(255),
    speechSpeed: z.number().min(0.5).max(2).optional(),
  }).strict().optional(),
  callType: z.enum(['incoming', 'outgoing']).optional(),
}).strict();

const updateSchema = agentSchema.partial().refine((settings) => Object.keys(settings).length > 0, 'At least one setting is required');
const paginationSchema = z.object({
  page: z.coerce.number().int().positive().max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(150).default(30),
});
const agentIdSchema = z.string().regex(/^[1-9]\d*$/).refine((value) => Number.isSafeInteger(Number(value)));
const idempotencySchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
const testCallSchema = z.object({ phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/) }).strict();

interface ActiveAccount extends AgentAccount {
  orgId: string;
  linesPurchased: number;
  minutesBalance: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    agentAccount: ActiveAccount | null;
  }
}

interface TestCallRow {
  id: string;
  agent_id: string;
  phone_number: string;
  status: 'dispatching' | 'dispatched' | 'failed' | 'unknown';
  provider_request_id: string | null;
  created_at: string;
}

const callColumns = `id, agent_id, phone_number, provider_request_id, created_at,
  CASE WHEN status = 'dispatching' AND created_at < NOW() - INTERVAL '60 seconds'
       THEN 'unknown' ELSE status END AS status`;

function callView(call: TestCallRow, result: TestCallResult | null = null) {
  return { id: call.id, agentId: call.agent_id, phoneNumber: call.phone_number, status: call.status, createdAt: call.created_at, result };
}

function replayCall(reply: FastifyReply, call: TestCallRow, agentId: string, phoneNumber: string) {
  if (call.agent_id !== agentId || call.phone_number !== phoneNumber) {
    return reply.status(409).send({ error: 'Idempotency key was used for another test call' });
  }
  return reply.status(200).send(callView(call));
}

export function registerAgentRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    routes.decorateRequest('agentAccount', null);
    routes.addHook('preHandler', authenticate(deps.db));
    routes.addHook('preHandler', async (request, reply) => {
      const { rows } = await deps.db.query<ActiveAccount>(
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
      if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
        return reply.status(error.statusCode).send({ error: 'Invalid request' });
      }
      if (error instanceof ProviderRequestError) {
        if (error.status === 404) return reply.status(404).send({ error: 'Agent not found' });
        if (error.status === 409) return reply.status(409).send({ error: 'Request conflicts with an existing operation' });
        if (error.status === 400 || error.status === 422) return reply.status(400).send({ error: 'Agent settings or request were rejected' });
        if (error.status === 402) return reply.status(402).send({ error: 'Insufficient balance' });
        if (error.status === 429) return reply.status(429).send({ error: 'Too many requests' });
      }
      request.log.error({ err: error }, 'Agent operation failed');
      return reply.status(502).send({ error: 'Voice service is temporarily unavailable' });
    });

    routes.post('/agents', async (request, reply) => {
      const settings = agentSchema.safeParse(request.body);
      const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
      if (!settings.success || !key.success) return reply.status(400).send({ error: 'Valid agent settings and Idempotency-Key are required' });
      const account = request.agentAccount!;
      const scopedKey = createHash('sha256').update(`${account.orgId}:${key.data}`).digest('hex');
      const agent = await deps.omni.createAgent(account, settings.data, scopedKey);
      return reply.status(201).send(agent);
    });

    routes.get('/agents', async (request, reply) => {
      const page = paginationSchema.safeParse(request.query);
      if (!page.success) return reply.status(400).send({ error: 'Invalid pagination' });
      const result = await deps.omni.listAgents(request.agentAccount!, page.data.page, page.data.pageSize);
      return { ...result, ...page.data };
    });

    routes.get<{ Params: { agentId: string } }>('/agents/:agentId', async (request, reply) => {
      const agentId = agentIdSchema.safeParse(request.params.agentId);
      if (!agentId.success) return reply.status(400).send({ error: 'Invalid agent ID' });
      const agent = await deps.omni.getAgent(request.agentAccount!, agentId.data);
      if (!agent) return reply.status(404).send({ error: 'Agent not found' });
      return agent;
    });

    routes.patch<{ Params: { agentId: string } }>('/agents/:agentId', async (request, reply) => {
      const agentId = agentIdSchema.safeParse(request.params.agentId);
      const settings = updateSchema.safeParse(request.body);
      if (!agentId.success || !settings.success) return reply.status(400).send({ error: 'Invalid agent ID or settings' });
      const account = request.agentAccount!;
      if (!await deps.omni.getAgent(account, agentId.data)) return reply.status(404).send({ error: 'Agent not found' });
      return deps.omni.updateAgent(account, agentId.data, settings.data);
    });

    routes.delete<{ Params: { agentId: string } }>('/agents/:agentId', async (request, reply) => {
      const agentId = agentIdSchema.safeParse(request.params.agentId);
      if (!agentId.success) return reply.status(400).send({ error: 'Invalid agent ID' });
      const account = request.agentAccount!;
      if (!await deps.omni.getAgent(account, agentId.data)) return reply.status(404).send({ error: 'Agent not found' });
      await deps.omni.deleteAgent(account, agentId.data);
      return reply.status(204).send();
    });

    routes.post<{ Params: { agentId: string } }>('/agents/:agentId/test-calls', async (request, reply) => {
      const agentId = agentIdSchema.safeParse(request.params.agentId);
      const input = testCallSchema.safeParse(request.body);
      const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
      if (!agentId.success || !input.success || !key.success) {
        return reply.status(400).send({ error: 'Valid agent ID, international phone number and Idempotency-Key are required' });
      }
      const account = request.agentAccount!;
      const { phoneNumber } = input.data;
      const findExisting = async () => (await deps.db.query<TestCallRow>(
        `SELECT ${callColumns} FROM test_calls WHERE org_id = $1 AND idempotency_key = $2`, [account.orgId, key.data],
      )).rows[0];
      const existing = await findExisting();
      if (existing) return replayCall(reply, existing, agentId.data, phoneNumber);
      if (!await deps.omni.getAgent(account, agentId.data)) return reply.status(404).send({ error: 'Agent not found' });
      if (account.linesPurchased < 1 || Number(account.minutesBalance) <= 0) {
        return reply.status(409).send({ error: 'Test calls require an available call line and minute balance' });
      }

      const callId = `call_${randomUUID()}`;
      const { rows } = await deps.db.query<TestCallRow>(
        `INSERT INTO test_calls (id, org_id, requested_by, agent_id, phone_number, idempotency_key, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'dispatching') ON CONFLICT (org_id, idempotency_key) DO NOTHING
         RETURNING ${callColumns}`,
        [callId, account.orgId, request.auth!.userId, agentId.data, phoneNumber, key.data],
      );
      if (!rows[0]) {
        const concurrent = await findExisting();
        if (!concurrent) throw new Error('Test call reservation disappeared');
        return replayCall(reply, concurrent, agentId.data, phoneNumber);
      }

      let status: TestCallRow['status'] = 'dispatched';
      let providerRequestId: string | null = null;
      try {
        providerRequestId = await deps.omni.dispatchTestCall(account, agentId.data, phoneNumber, callId);
      } catch (error) {
        status = error instanceof ProviderRequestError && [400, 401, 402, 403, 404, 422, 429].includes(error.status)
          ? 'failed' : 'unknown';
        request.log.warn({ callId, status }, 'Test call did not return a confirmed dispatch');
      }
      const { rows: updated } = await deps.db.query<TestCallRow>(
        `UPDATE test_calls SET status = $1, provider_request_id = $2 WHERE id = $3 AND org_id = $4 RETURNING ${callColumns}`,
        [status, providerRequestId, callId, account.orgId],
      );
      return reply.status(status === 'failed' ? 502 : 202).send(callView(updated[0]));
    });

    routes.get<{ Params: { callId: string } }>('/test-calls/:callId', async (request, reply) => {
      const account = request.agentAccount!;
      const { rows } = await deps.db.query<TestCallRow>(
        `SELECT ${callColumns} FROM test_calls WHERE id = $1 AND org_id = $2`, [request.params.callId, account.orgId],
      );
      const call = rows[0];
      if (!call) return reply.status(404).send({ error: 'Test call not found' });
      const result = call.provider_request_id
        ? await deps.omni.getTestCallResult(account, call.agent_id, call.provider_request_id)
        : null;
      return callView(call, result);
    });
  });
}
