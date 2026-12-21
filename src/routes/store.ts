import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { findSession } from '../auth.js';
import type { AppConfig } from '../config.js';
import { addLines, addMinutes, freeLines } from '../credits.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/index.js';

// Customer checkout with a SIMULATED payment: it credits the account without charging anyone.
// server.ts registers it only in demo mode. A real gateway must confirm payment before crediting.

// Sample prices for the prototype. None are agreed yet.
const CATALOG = {
  INR: {
    packs: [
      { id: 'starter', name: 'Starter', minutes: 500, price: 2500 },
      { id: 'growth', name: 'Growth', minutes: 2000, price: 9000 },
      { id: 'scale', name: 'Scale', minutes: 5000, price: 20000 },
    ],
    linePrice: 500,
    taxName: 'GST',
    taxRate: 0.18,
  },
  USD: {
    packs: [
      { id: 'starter', name: 'Starter', minutes: 500, price: 60 },
      { id: 'growth', name: 'Growth', minutes: 2000, price: 220 },
      { id: 'scale', name: 'Scale', minutes: 5000, price: 500 },
    ],
    linePrice: 10,
    taxName: 'Tax',
    taxRate: 0,
  },
};

const checkoutSchema = z
  .object({ pack: z.string().optional(), lines: z.number().int().min(0).max(1000).default(0) })
  .refine((order) => order.pack || order.lines > 0, 'Choose minutes or lines');

export function registerStoreRoutes(
  app: FastifyInstance,
  deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig },
) {
  async function customerOrg(request: FastifyRequest) {
    const session = await findSession(deps.db, request, 'customer');
    const { rows } = await deps.db.query<{ id: string; currency: 'INR' | 'USD' }>(
      'SELECT o.id, o.currency FROM organizations o JOIN users u ON u.org_id = o.id WHERE u.id = $1',
      [session?.user_id ?? ''],
    );
    return rows[0];
  }

  app.get('/store/catalog', async (request, reply) => {
    const org = await customerOrg(request);
    if (!org) return reply.status(401).send({ error: 'Login required' });
    return { currency: org.currency, ...CATALOG[org.currency], freeLines: await freeLines(deps) };
  });

  app.post('/store/checkout', async (request, reply) => {
    const org = await customerOrg(request);
    if (!org) return reply.status(401).send({ error: 'Login required' });

    const parsed = checkoutSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Choose minutes or lines' });

    // Prices come from the server; the browser only says what it wants.
    const catalog = CATALOG[org.currency];
    const { lines } = parsed.data;
    const pack = catalog.packs.find((p) => p.id === parsed.data.pack);
    if (parsed.data.pack && !pack) return reply.status(400).send({ error: 'Unknown pack' });

    const withTax = (value: number) => Math.round(value * (1 + catalog.taxRate) * 100) / 100;
    const invoiceId = `INV-${randomBytes(4).toString('hex').toUpperCase()}`;

    // Lines go first: they can be refused, and then nothing at all is added.
    if (lines > 0) {
      const result = await addLines(deps, {
        orgId: org.id,
        lines,
        amount: withTax(lines * catalog.linePrice),
        invoiceId,
      });
      if (!result.ok) {
        const { ok, status, ...body } = result;
        return reply.status(status).send(body);
      }
    }
    if (pack) {
      const result = await addMinutes(deps, {
        orgId: org.id,
        minutes: pack.minutes,
        amount: withTax(pack.price),
        invoiceId,
      });
      if (!result.ok) return reply.status(result.status).send({ error: result.error });
    }

    return {
      invoiceId,
      currency: org.currency,
      total: withTax((pack?.price ?? 0) + lines * catalog.linePrice),
      minutes: pack?.minutes ?? 0,
      lines,
    };
  });
}
