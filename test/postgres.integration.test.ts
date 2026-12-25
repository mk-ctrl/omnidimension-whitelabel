import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { recordPaymentEvent } from '../src/billing/payments.js';
import { BillingWorker } from '../src/billing/worker.js';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

const databaseUrl = process.env.TRINGFLOW_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('Standalone PostgreSQL integration', () => {
  it('serializes real concurrent reservations and claims paid work once', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: databaseUrl, OMNIDIMENSION_MOCK: 'true', OMNIDIMENSION_LINE_POOL_SIZE: '5',
      STRIPE_SECRET_KEY: 'sk_test_placeholder', STRIPE_WEBHOOK_SECRET: 'test', BILLING_LINE_PRICE_USD_MINOR: '500',
      BILLING_SUCCESS_URL: 'https://example.test/success', BILLING_CANCEL_URL: 'https://example.test/cancel' });
    const { app, db, omni, worker, billingWorker } = await buildApp({ config });
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const signup = async () => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Postgres verification', country: 'US', currency: 'USD', ownerEmail: `${randomUUID()}@postgres.test`, ownerPassword: 'a-long-postgres-password',
      } })).json();
      const [first, second] = await Promise.all([signup(), signup()]);
      expect(await Promise.all([worker.runOnce(), worker.runOnce()])).toEqual([true, true]);
      const status = (account: { orgId: string; accessToken: string }) => app.inject({ method: 'GET', url: `/orgs/${account.orgId}/status`, headers: { authorization: `Bearer ${account.accessToken}` } });
      expect((await status(first)).json().status).toBe('active');
      expect((await status(second)).json().status).toBe('active');

      fetch.mockImplementation(async (_url, init) => {
        const form = new URLSearchParams(String(init?.body));
        return new Response(JSON.stringify({ id: `cs_${form.get('client_reference_id')}`, client_reference_id: form.get('client_reference_id'),
          url: 'https://checkout.stripe.com/test', amount_total: 1500, currency: 'usd', status: 'open' }));
      });
      const buy = (account: { accessToken: string }) => app.inject({ method: 'POST', url: '/billing/checkout',
        headers: { authorization: `Bearer ${account.accessToken}`, 'idempotency-key': 'lines' }, payload: { kind: 'lines', quantity: 3 } });
      const requests = await Promise.all([buy(first), buy(second)]);
      expect(requests.map((request) => request.statusCode).sort()).toEqual([200, 409]);
      expect(requests.find((request) => request.statusCode === 409)!.json().available).toBe(2);
      expect(fetch).toHaveBeenCalledTimes(1);
      const checkout = requests.find((request) => request.statusCode === 200)!.json();
      const event = { provider: 'stripe' as const, liveMode: false, eventId: 'evt_pg', operationId: checkout.operationId,
        externalId: `cs_${checkout.operationId}`, paymentId: 'pi_pg', amountMinor: 1500, currency: 'USD' as const, type: 'paid' as const };
      await expect(recordPaymentEvent(db, { ...event, liveMode: true })).rejects.toThrow('does not match');
      expect((await Promise.all([recordPaymentEvent(db, event), recordPaymentEvent(db, event)])).sort()).toEqual(['duplicate', 'recorded']);
      const mismatchedWorker = new BillingWorker({ db, omni, logger: app.log, config: { ...config, OMNIDIMENSION_MOCK: false, OMNIDIMENSION_API_KEY: 'live-placeholder' } });
      expect(await mismatchedWorker.runOnce()).toBe(false);
      const complete = vi.spyOn(omni, 'setChildConcurrencyLimit');
      expect((await Promise.all([billingWorker.runOnce(), billingWorker.runOnce()])).sort()).toEqual([false, true]);
      expect(complete).toHaveBeenCalledTimes(1);
      expect((await db.query('SELECT id FROM transactions')).rows).toHaveLength(1);
      expect((await db.query<{ state: string }>('SELECT state FROM billing_operations WHERE id = $1', [checkout.operationId])).rows[0].state).toBe('completed');
    } finally { fetch.mockRestore(); await app.close(); }
  });
});

describe('Production configuration', () => {
  it('requires a persistent database and explicit provider configuration', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow('DATABASE_URL');
    expect(() => loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://test' })).toThrow('OMNIDIMENSION_API_KEY');
    expect(loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://test', OMNIDIMENSION_MOCK: 'true' }).OMNIDIMENSION_MOCK).toBe(true);
  });
  it('rejects explicit local live mode without a reseller key', () => {
    expect(() => loadConfig({ NODE_ENV: 'development', OMNIDIMENSION_MOCK: 'false' })).toThrow('OMNIDIMENSION_API_KEY');
    expect(loadConfig({ NODE_ENV: 'development', OMNIDIMENSION_MOCK: 'false', OMNIDIMENSION_API_KEY: 'test-placeholder' }).OMNIDIMENSION_MOCK).toBe(false);
  });
});
