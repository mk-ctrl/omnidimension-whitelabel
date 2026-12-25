import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/sessions.js';
import { BillingConflict } from '../billing/operations.js';
import { gatewayLiveMode, parsePaymentEvent, verifyPaymentSignature } from '../billing/payment-provider.js';
import { getPaymentCheckout, listPaymentCheckouts, openCheckout, recordPaymentEvent } from '../billing/payments.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import { idempotencySchema, paginationSchema } from './voice-scope.js';

const checkoutSchema = z.object({ kind: z.enum(['minutes', 'lines']), quantity: z.number().int().positive().max(1_000_000) }).strict();

export function registerPaymentRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  const auth = { preHandler: authenticate(deps.db) };
  app.post('/billing/checkout', auth, async (request, reply) => {
    const input = checkoutSchema.safeParse(request.body);
    const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
    if (!input.success || !key.success) return reply.status(400).send({ error: 'Valid purchase details and Idempotency-Key are required' });
    try {
      const result = await openCheckout(deps, { orgId: request.auth!.orgId, key: key.data, ...input.data });
      return reply.status(result.checkoutStatus === 'failed' ? 502 : result.checkoutStatus === 'ready' ? 200 : 202).send(result);
    } catch (error) {
      if (error instanceof BillingConflict) return reply.status(error.status).send({ error: error.message, ...(error.available !== undefined && { available: error.available }) });
      request.log.error({ err: error }, 'Payment checkout failed');
      return reply.status(502).send({ error: 'Checkout could not be confirmed' });
    }
  });

  app.get('/billing/checkouts', auth, async (request, reply) => {
    const input = paginationSchema.safeParse(request.query);
    if (!input.success) return reply.status(400).send({ error: 'Invalid pagination' });
    reply.header('Cache-Control', 'no-store');
    return listPaymentCheckouts(deps.db, request.auth!.orgId, input.data.page, input.data.pageSize);
  });

  app.get<{ Params: { operationId: string } }>('/billing/checkouts/:operationId', auth, async (request, reply) => {
    const checkout = await getPaymentCheckout(deps.db, request.auth!.orgId, request.params.operationId);
    if (!checkout) return reply.status(404).send({ error: 'Checkout not found' });
    return reply.header('Cache-Control', 'no-store').send(checkout);
  });

  app.register(async (routes) => {
    routes.removeContentTypeParser('application/json');
    routes.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

    routes.post<{ Params: { provider: string } }>('/webhooks/payments/:provider', async (request, reply) => {
      const provider = request.params.provider;
      if (provider !== 'stripe' && provider !== 'razorpay') return reply.status(404).send({ error: 'Payment provider not found' });
      const secret = provider === 'stripe' ? deps.config.STRIPE_WEBHOOK_SECRET : deps.config.RAZORPAY_WEBHOOK_SECRET;
      if (!secret) return reply.status(503).send({ error: 'Payment webhook is not configured' });
      const signature = request.headers[provider === 'stripe' ? 'stripe-signature' : 'x-razorpay-signature'];
      if (!Buffer.isBuffer(request.body) || typeof signature !== 'string' || !verifyPaymentSignature(provider, request.body, signature, secret)) {
        return reply.status(400).send({ error: 'Invalid payment signature' });
      }
      let event;
      try { event = parsePaymentEvent(provider, request.body, gatewayLiveMode(deps.config, provider)); }
      catch { return reply.status(400).send({ error: 'Invalid payment event' }); }
      if (!event) return { received: true };
      try {
        await recordPaymentEvent(deps.db, event);
        return { received: true };
      } catch (error) {
        request.log.error({ operationId: event.operationId, provider, err: error }, 'Payment event could not be recorded');
        return reply.status(error instanceof BillingConflict ? error.status : 503).send({ error: 'Payment event could not be recorded' });
      }
    });
  });
}
