import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/index.js';
import { authenticate } from '../auth/sessions.js';
import { BillingConflict, billingOperationView, fulfillBillingOperation, getBillingOperation, reserveBillingOperation, type BillingKind, type BillingOperation } from '../billing/operations.js';
import { idempotencySchema, paginationSchema } from './voice-scope.js';

const decimal = z.number().positive().max(9_999_999_999).refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 0.00001);
const buyMinutesSchema = z.object({ orgId: z.string().min(1), minutes: decimal, amount: decimal });
const buyLinesSchema = z.object({ orgId: z.string().min(1), lines: z.number().int().positive().max(1_000_000), amount: decimal });

function sendOperation(reply: FastifyReply, operation: BillingOperation) {
  const status = operation.state === 'completed' ? 200 : operation.state === 'failed' ? 502 : 202;
  return reply.status(status).send(billingOperationView(operation));
}

export function registerBillingRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig }) {
  const auth = { preHandler: authenticate(deps.db) };

  async function purchase(request: FastifyRequest, reply: FastifyReply, input: { orgId: string; kind: BillingKind; units: number; amount: number }) {
    if (input.orgId !== request.auth?.orgId) return reply.status(404).send({ error: 'Organization not found' });
    // Legacy direct purchases exist only for simulated development/test billing.
    if (deps.config.NODE_ENV === 'production' || (!deps.config.OMNIDIMENSION_MOCK && deps.config.OMNIDIMENSION_API_KEY)) {
      return reply.status(409).send({ error: 'Verified payment is required' });
    }
    const key = idempotencySchema.safeParse(request.headers['idempotency-key'] ?? randomUUID());
    if (!key.success) return reply.status(400).send({ error: 'Invalid Idempotency-Key' });
    try {
      const reserved = await reserveBillingOperation(deps, { ...input, idempotencyKey: key.data, initialState: 'processing' });
      const operation = reserved.created ? await fulfillBillingOperation(deps, reserved.operation) : reserved.operation;
      return sendOperation(reply, operation);
    } catch (error) {
      if (error instanceof BillingConflict) return reply.status(error.status).send({ error: error.message, ...(error.available !== undefined && { available: error.available }) });
      request.log.error({ err: error, orgId: input.orgId }, 'Billing operation failed');
      return reply.status(502).send({ error: 'Billing operation could not be confirmed' });
    }
  }

  app.post('/billing/minutes', auth, async (request, reply) => {
    const parsed = buyMinutesSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    return purchase(request, reply, { orgId: parsed.data.orgId, kind: 'minutes', units: parsed.data.minutes, amount: parsed.data.amount });
  });

  app.post('/billing/lines', auth, async (request, reply) => {
    const parsed = buyLinesSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });
    return purchase(request, reply, { orgId: parsed.data.orgId, kind: 'lines', units: parsed.data.lines, amount: parsed.data.amount });
  });

  app.get<{ Params: { operationId: string } }>('/billing/operations/:operationId', auth, async (request, reply) => {
    const operation = await getBillingOperation(deps.db, request.auth!.orgId, request.params.operationId);
    if (!operation) return reply.status(404).send({ error: 'Billing operation not found' });
    return billingOperationView(operation);
  });

  app.get('/billing/summary', auth, async (request, reply) => {
    const { rows } = await deps.db.query<{ currency: string; minutes_balance: string; lines_purchased: number }>(
      'SELECT currency, minutes_balance, lines_purchased FROM organizations WHERE id = $1', [request.auth!.orgId],
    );
    if (!rows[0]) return reply.status(404).send({ error: 'Organization not found' });
    return { currency: rows[0].currency, recordedMinutes: Number(rows[0].minutes_balance), linesPurchased: rows[0].lines_purchased };
  });

  app.get('/billing/transactions', auth, async (request, reply) => {
    const input = paginationSchema.safeParse(request.query);
    if (!input.success) return reply.status(400).send({ error: 'Invalid pagination' });
    const { page, pageSize } = input.data;
    const { rows } = await deps.db.query<{ id: string; type: BillingKind; amount: string; minutes: string | null; created_at: string }>(
      `SELECT id, type, amount, minutes, created_at FROM transactions WHERE org_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [request.auth!.orgId, pageSize, (page - 1) * pageSize],
    );
    return { transactions: rows.map((row) => ({ id: row.id, type: row.type, amount: Number(row.amount), minutes: row.minutes === null ? null : Number(row.minutes), createdAt: row.created_at })),
      page, pageSize, hasMore: rows.length === pageSize };
  });
}
