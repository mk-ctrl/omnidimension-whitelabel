import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

describe('Phone number ownership and purchase recovery', () => {
  it('scopes inventory and purchases, replays a lost response, and attaches and releases numbers', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Number test', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-test-password',
      } })).json();
      const first = await signup('first@numbers.test');
      const second = await signup('second@numbers.test');
      const headers = (token: string, key?: string) => ({ authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) });
      expect(await app.inject({ method: 'GET', url: '/numbers', headers: headers(first.accessToken) })).toMatchObject({ statusCode: 409 });
      await worker.runOnce();
      await worker.runOnce();
      const carriers = await app.inject({ method: 'GET', url: '/numbers/verification', headers: headers(first.accessToken) });
      expect(carriers.json().carriers).toContainEqual(expect.objectContaining({ region: 'US', carrier: 'carrier-us', canPurchase: true }));
      const search = await app.inject({ method: 'GET', url: '/numbers/search?region=US&carrier=carrier-us', headers: headers(first.accessToken) });
      expect(search.statusCode).toBe(200);
      const number = search.json().numbers[0].phoneNumber;
      const purchase = { region: 'US', carrier: 'carrier-us', phoneNumber: number };
      const buy = () => app.inject({ method: 'POST', url: '/numbers/purchase', headers: headers(first.accessToken, 'purchase-1'), payload: purchase });
      const realPurchase = omni.purchasePhoneNumber.bind(omni);
      const spy = vi.spyOn(omni, 'purchasePhoneNumber').mockImplementationOnce(async (...args) => {
        await realPurchase(...args);
        throw new Error('Response lost');
      });
      expect((await buy()).statusCode).toBe(502);
      const order = await buy();
      expect(order.statusCode).toBe(201);
      expect(order.json()).toMatchObject({ status: 'completed', phoneNumber: number, amountUsd: 5 });
      expect(spy).toHaveBeenCalledTimes(2);
      expect((await buy()).json()).toEqual(order.json());
      expect(spy).toHaveBeenCalledTimes(2);
      expect(await app.inject({ method: 'POST', url: '/numbers/purchase', headers: headers(first.accessToken, 'purchase-1'), payload: { ...purchase, phoneNumber: '+15550100102' } })).toMatchObject({ statusCode: 409 });
      expect(await app.inject({ method: 'GET', url: `/numbers/orders/${order.json().id}`, headers: headers(second.accessToken) })).toMatchObject({ statusCode: 404 });

      const list = (token: string) => app.inject({ method: 'GET', url: '/numbers', headers: headers(token) });
      const numberId = (await list(first.accessToken)).json().numbers[0].id;
      expect((await list(second.accessToken)).json().numbers).toEqual([]);
      const create = await app.inject({ method: 'POST', url: '/agents', headers: headers(first.accessToken, 'agent-1'), payload: {
        name: 'Reception', instructions: [{ title: 'Purpose', body: 'Help callers.', enabled: true }],
      } });
      const agentId = create.json().id;
      expect(await app.inject({ method: 'PUT', url: `/numbers/${numberId}/agent`, headers: headers(first.accessToken), payload: { agentId } })).toMatchObject({ statusCode: 204 });
      expect((await list(first.accessToken)).json().numbers[0]).toMatchObject({ agentId });
      expect(await app.inject({ method: 'DELETE', url: `/numbers/${numberId}`, headers: headers(second.accessToken) })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'DELETE', url: `/numbers/${numberId}/agent`, headers: headers(first.accessToken) })).toMatchObject({ statusCode: 204 });
      expect((await list(first.accessToken)).json().numbers[0]).toMatchObject({ agentId: null });
      expect(await app.inject({ method: 'DELETE', url: `/numbers/${numberId}`, headers: headers(first.accessToken) })).toMatchObject({ statusCode: 204 });
      expect((await list(first.accessToken)).json().numbers).toEqual([]);
      expect((await db.query('SELECT id FROM phone_number_orders')).rows).toHaveLength(1);
    } finally { await app.close(); }
  });
});
