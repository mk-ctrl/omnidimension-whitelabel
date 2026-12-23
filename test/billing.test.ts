import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

describe('Durable billing reservations', () => {
  it('prevents concurrent capacity overselling and retains uncertain reservations', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true', OMNIDIMENSION_LINE_POOL_SIZE: '5' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Billing test', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-billing-password',
      } })).json();
      const first = await signup('first@billing.test');
      const second = await signup('second@billing.test');
      await worker.runOnce();
      await worker.runOnce();
      const buy = (account: { orgId: string; accessToken: string }, lines: number, key: string) => app.inject({ method: 'POST', url: '/billing/lines',
        headers: { authorization: `Bearer ${account.accessToken}`, 'idempotency-key': key }, payload: { orgId: account.orgId, lines, amount: 15 } });

      let release!: () => void;
      let started!: () => void;
      const inProvider = new Promise<void>((resolve) => { started = resolve; });
      const blocker = new Promise<void>((resolve) => { release = resolve; });
      const provider = vi.spyOn(omni, 'setChildConcurrencyLimit').mockImplementationOnce(async () => { started(); await blocker; });
      const pending = buy(first, 3, 'first-order');
      await inProvider;
      try {
        const competing = await buy(second, 3, 'second-order');
        expect(competing.statusCode).toBe(409);
        expect(competing.json().available).toBe(2);
        expect(await buy(first, 3, 'first-order')).toMatchObject({ statusCode: 202 });
        expect(await buy(first, 1, 'other-order')).toMatchObject({ statusCode: 409 });
        expect(provider).toHaveBeenCalledTimes(1);
      } finally { release(); }
      const completed = await pending;
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toMatchObject({ status: 'completed', linesPurchased: 3 });
      expect((await buy(first, 3, 'first-order')).json()).toEqual(completed.json());
      expect(await buy(first, 2, 'first-order')).toMatchObject({ statusCode: 409 });

      provider.mockRejectedValueOnce(new Error('Response lost'));
      const uncertain = await buy(second, 2, 'uncertain-order');
      expect(uncertain.statusCode).toBe(202);
      expect(uncertain.json().status).toBe('unknown');
      expect((await buy(second, 2, 'uncertain-order')).json()).toEqual(uncertain.json());
      expect(provider).toHaveBeenCalledTimes(2);
      const unavailable = await buy(first, 1, 'fourth-order');
      expect(unavailable.statusCode).toBe(409);
      expect(unavailable.json().available).toBe(0);
      expect((await db.query('SELECT id FROM transactions')).rows).toHaveLength(1);

      const tx = await app.inject({ method: 'GET', url: '/billing/transactions', headers: { authorization: `Bearer ${first.accessToken}` } });
      expect(tx.json().transactions).toHaveLength(1);
      const foreign = await app.inject({ method: 'GET', url: `/billing/operations/${completed.json().operationId}`, headers: { authorization: `Bearer ${second.accessToken}` } });
      expect(foreign.statusCode).toBe(404);
    } finally { await app.close(); }
  });
});
