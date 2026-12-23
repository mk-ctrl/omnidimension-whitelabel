import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { idempotencySchema, installVoiceScope, paginationSchema, providerIdSchema } from './voice-scope.js';

const carrierSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const purchaseSchema = z.object({ region: z.enum(['IN', 'US']), carrier: carrierSchema,
  phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/) }).strict();
const searchSchema = paginationSchema.extend({ region: z.enum(['IN', 'US']), carrier: carrierSchema,
  pattern: z.string().regex(/^\+?\d{1,15}$/).optional() });

interface NumberOrder {
  id: string;
  region: string;
  carrier: string;
  phone_number: string;
  amount_usd: string | null;
  completed_at: string | null;
}

function orderView(order: NumberOrder) {
  return { id: order.id, region: order.region, carrier: order.carrier, phoneNumber: order.phone_number,
    amountUsd: order.amount_usd === null ? null : Number(order.amount_usd), status: order.completed_at ? 'completed' : 'pending' };
}

export function registerNumberRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db);

    routes.get('/numbers', async (request, reply) => {
      const input = paginationSchema.safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Invalid pagination' });
      const numbers = await deps.omni.listPhoneNumbers(request.agentAccount!, input.data.page, input.data.pageSize);
      return { numbers, ...input.data, hasMore: numbers.length === input.data.pageSize };
    });

    routes.get('/numbers/search', async (request, reply) => {
      const input = searchSchema.safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Valid region, carrier, and pagination are required' });
      return { ...await deps.omni.searchPhoneNumbers(request.agentAccount!, input.data), region: input.data.region,
        carrier: input.data.carrier, page: input.data.page, pageSize: input.data.pageSize };
    });

    routes.get('/numbers/verification', async (request) => ({ carriers: await deps.omni.getVerificationStatus(request.agentAccount!) }));

    routes.post('/numbers/purchase', async (request, reply) => {
      const input = purchaseSchema.safeParse(request.body);
      const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
      if (!input.success || !key.success) return reply.status(400).send({ error: 'Valid purchase details and Idempotency-Key are required' });
      const account = request.agentAccount!;
      const purchase = input.data;
      const id = `number_order_${randomUUID()}`;
      await deps.db.query(
        `INSERT INTO phone_number_orders (id, org_id, idempotency_key, region, carrier, phone_number)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
        [id, account.orgId, key.data, purchase.region, purchase.carrier, purchase.phoneNumber],
      );
      const findOrder = async () => (await deps.db.query<NumberOrder>(
        `SELECT id, region, carrier, phone_number, amount_usd, completed_at FROM phone_number_orders
         WHERE org_id = $1 AND idempotency_key = $2`, [account.orgId, key.data],
      )).rows[0];
      const order = await findOrder();
      if (order.region !== purchase.region || order.carrier !== purchase.carrier || order.phone_number !== purchase.phoneNumber) {
        return reply.status(409).send({ error: 'Idempotency key was used for another purchase' });
      }
      if (order.completed_at) return orderView(order);

      const lease = randomUUID();
      const claimed = await deps.db.query(
        `UPDATE phone_number_orders SET lease_token = $1, locked_until = NOW() + INTERVAL '60 seconds'
         WHERE id = $2 AND org_id = $3 AND completed_at IS NULL AND (locked_until IS NULL OR locked_until <= NOW()) RETURNING id`,
        [lease, order.id, account.orgId],
      );
      if (!claimed.rows.length) return reply.status(202).send(orderView(await findOrder()));

      // The provider explicitly supports replaying the same purchase key after timeouts.
      const providerKey = createHash('sha256').update(`number:${account.orgId}:${key.data}`).digest('hex');
      try {
        const result = await deps.omni.purchasePhoneNumber(account, purchase, providerKey);
        const complete = await deps.db.query<NumberOrder>(
          `UPDATE phone_number_orders SET provider_order_id = $1, amount_usd = $2, completed_at = NOW(),
                  lease_token = NULL, locked_until = NULL WHERE id = $3 AND org_id = $4 AND lease_token = $5
           RETURNING id, region, carrier, phone_number, amount_usd, completed_at`,
          [result.orderId, result.amountUsd, order.id, account.orgId, lease],
        );
        return reply.status(complete.rows.length ? 201 : 202).send(orderView(complete.rows[0] ?? await findOrder()));
      } catch (error) {
        await deps.db.query('UPDATE phone_number_orders SET lease_token = NULL, locked_until = NULL WHERE id = $1 AND lease_token = $2', [order.id, lease]);
        throw error;
      }
    });

    routes.get<{ Params: { orderId: string } }>('/numbers/orders/:orderId', async (request, reply) => {
      const { rows } = await deps.db.query<NumberOrder>(
        `SELECT id, region, carrier, phone_number, amount_usd, completed_at FROM phone_number_orders WHERE id = $1 AND org_id = $2`,
        [request.params.orderId, request.agentAccount!.orgId],
      );
      if (!rows[0]) return reply.status(404).send({ error: 'Number order not found' });
      return orderView(rows[0]);
    });

    routes.put<{ Params: { numberId: string } }>('/numbers/:numberId/agent', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.numberId);
      const input = z.object({ agentId: providerIdSchema }).strict().safeParse(request.body);
      if (!id.success || !input.success) return reply.status(400).send({ error: 'Valid number and agent IDs are required' });
      const account = request.agentAccount!;
      if (!await deps.omni.getAgent(account, input.data.agentId)) return reply.status(404).send({ error: 'Agent not found' });
      await deps.omni.attachPhoneNumber(account, id.data, input.data.agentId);
      return reply.status(204).send();
    });

    routes.delete<{ Params: { numberId: string } }>('/numbers/:numberId/agent', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.numberId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid phone number ID' });
      await deps.omni.detachPhoneNumber(request.agentAccount!, id.data);
      return reply.status(204).send();
    });

    routes.delete<{ Params: { numberId: string } }>('/numbers/:numberId', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.numberId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid phone number ID' });
      await deps.omni.releasePhoneNumber(request.agentAccount!, id.data);
      return reply.status(204).send();
    });
  });
}
