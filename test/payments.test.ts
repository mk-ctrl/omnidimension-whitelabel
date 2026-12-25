import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

describe('Verified payment checkout and fulfillment', () => {
  it('prices purchases on the server, reserves capacity and fulfills signed Stripe/Razorpay events once', async () => {
    const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true', OMNIDIMENSION_LINE_POOL_SIZE: '5',
      BILLING_LINE_PRICE_USD_MINOR: '500', BILLING_MINUTE_PRICE_INR_MINOR: '100', BILLING_LINE_PRICE_INR_MINOR: '5000',
      STRIPE_SECRET_KEY: 'sk_test_placeholder', STRIPE_WEBHOOK_SECRET: 'stripe-test-secret',
      RAZORPAY_KEY_ID: 'rzp_test_placeholder', RAZORPAY_KEY_SECRET: 'razorpay-placeholder', RAZORPAY_WEBHOOK_SECRET: 'razorpay-test-secret',
      BILLING_SUCCESS_URL: 'https://tringflow.test/billing', BILLING_CANCEL_URL: 'https://tringflow.test/billing' });
    const { app, db, omni, worker, billingWorker } = await buildApp({ config });
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const signup = async (email: string, country: 'US' | 'IN') => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Payment test', country, currency: country === 'US' ? 'USD' : 'INR', ownerEmail: email, ownerPassword: 'a-long-payment-password',
      } })).json();
      const usd = await signup('usd@payments.test', 'US');
      const inr = await signup('inr@payments.test', 'IN');
      await worker.runOnce(); await worker.runOnce();
      const headers = (token: string, key: string) => ({ authorization: `Bearer ${token}`, 'idempotency-key': key });
      fetch.mockImplementation(async (url, init) => {
        if (String(url).includes('stripe.com')) {
          const form = new URLSearchParams(String(init?.body));
          expect(form.get('line_items[0][price_data][unit_amount]')).toBe('1500');
          expect(new Headers(init?.headers).get('idempotency-key')).toBe(form.get('client_reference_id'));
          return new Response(JSON.stringify({ id: 'cs_test_lines', url: 'https://checkout.stripe.com/test', status: 'open',
            client_reference_id: form.get('client_reference_id'), amount_total: 1500, currency: 'usd' }));
        }
        const body = JSON.parse(String(init?.body));
        expect(body.accept_partial).toBe(false);
        expect(body.currency).toBe('INR');
        return new Response(JSON.stringify({ id: `plink_${body.reference_id}`, short_url: 'https://rzp.io/test', status: 'created',
          reference_id: body.reference_id, amount: body.amount, currency: 'INR' }));
      });
      const open = (token: string, kind: 'lines' | 'minutes', quantity: number, key: string) => app.inject({ method: 'POST', url: '/billing/checkout',
        headers: headers(token, key), payload: { kind, quantity } });
      const [first, replay] = await Promise.all([open(usd.accessToken, 'lines', 3, 'lines'), open(usd.accessToken, 'lines', 3, 'lines')]);
      expect([first.statusCode, replay.statusCode]).toContain(200);
      const checkout = (await open(usd.accessToken, 'lines', 3, 'lines')).json();
      expect(checkout).toMatchObject({ amount: 15, currency: 'USD', status: 'awaiting_payment', checkoutStatus: 'ready', paymentStatus: 'unpaid' });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((await open(inr.accessToken, 'lines', 3, 'overbook')).statusCode).toBe(409);
      expect((await app.inject({ method: 'GET', url: `/billing/checkouts/${checkout.operationId}`, headers: headers(inr.accessToken, 'x') })).statusCode).toBe(404);
      const checkoutHistory = (token: string, query = '') => app.inject({ method: 'GET', url: `/billing/checkouts${query}`, headers: headers(token, 'x') });
      expect((await checkoutHistory(usd.accessToken, '?pageSize=1')).json()).toMatchObject({ checkouts: [{ operationId: checkout.operationId }], hasMore: false });
      expect((await checkoutHistory(usd.accessToken, '?page=2&pageSize=1')).json()).toEqual({ checkouts: [], hasMore: false });
      expect((await checkoutHistory(inr.accessToken)).json()).toEqual({ checkouts: [], hasMore: false });
      expect((await open(usd.accessToken, 'lines', 1, 'lines')).statusCode).toBe(409);

      const setLines = vi.spyOn(omni, 'setChildConcurrencyLimit');
      const timestamp = Math.floor(Date.now() / 1000);
      const stripeEvent = (amount: number, type = 'checkout.session.completed') => JSON.stringify({ id: `evt_${amount}_${type}`, type, livemode: false, data: { object: {
        id: 'cs_test_lines', client_reference_id: checkout.operationId, amount_total: amount, currency: 'usd',
        status: type.endsWith('expired') ? 'expired' : 'complete', payment_status: type.endsWith('expired') ? 'unpaid' : 'paid',
        mode: 'payment', payment_intent: type.endsWith('expired') ? null : 'pi_1',
      } } });
      const stripeWebhook = (raw: string, valid = true) => app.inject({ method: 'POST', url: '/webhooks/payments/stripe', payload: raw,
        headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${createHmac('sha256', valid ? 'stripe-test-secret' : 'wrong').update(`${timestamp}.${raw}`).digest('hex')}` } });
      expect((await stripeWebhook(stripeEvent(1500), false)).statusCode).toBe(400);
      expect((await stripeWebhook(stripeEvent(1499))).statusCode).toBe(409);
      expect(await billingWorker.runOnce()).toBe(false);
      expect((await stripeWebhook(stripeEvent(1500))).statusCode).toBe(200);
      expect((await stripeWebhook(stripeEvent(1500))).statusCode).toBe(200);
      expect(setLines).not.toHaveBeenCalled();
      const before = (await app.inject({ method: 'GET', url: `/billing/checkouts/${checkout.operationId}`, headers: headers(usd.accessToken, 'x') })).json();
      expect(before).toMatchObject({ status: 'paid', paymentStatus: 'paid', checkoutUrl: null });
      await Promise.all([billingWorker.runOnce(), billingWorker.runOnce()]);
      expect(setLines).toHaveBeenCalledTimes(1);
      expect((await app.inject({ method: 'GET', url: `/billing/checkouts/${checkout.operationId}`, headers: headers(usd.accessToken, 'x') })).json()).toMatchObject({ status: 'completed', linesPurchased: 3 });
      expect((await stripeWebhook(stripeEvent(1500, 'checkout.session.expired'))).statusCode).toBe(200);

      const razorpayWebhook = (operationId: string, type: 'paid' | 'expired', amount: number) => {
        const raw = JSON.stringify({ event: `payment_link.${type}`, payload: { payment_link: { entity: { id: `plink_${operationId}`,
          reference_id: operationId, amount, amount_paid: type === 'paid' ? amount : 0, currency: 'INR', status: type } },
          ...(type === 'paid' ? { payment: { entity: { id: `pay_${operationId}`, amount, currency: 'INR', status: 'captured', captured: true } } } : {}) } });
        return app.inject({ method: 'POST', url: '/webhooks/payments/razorpay', payload: raw,
          headers: { 'content-type': 'application/json', 'x-razorpay-signature': createHmac('sha256', 'razorpay-test-secret').update(raw).digest('hex') } });
      };
      const expiring = (await open(inr.accessToken, 'lines', 2, 'expiring')).json();
      expect((await razorpayWebhook(expiring.operationId, 'expired', 10000)).statusCode).toBe(200);
      const renewed = await open(inr.accessToken, 'lines', 2, 'renewed');
      expect(renewed.statusCode).toBe(200);
      const minutes = (await open(inr.accessToken, 'minutes', 20, 'minutes')).json();
      const credits = vi.spyOn(omni, 'transferCredits');
      expect((await razorpayWebhook(minutes.operationId, 'paid', 2000)).statusCode).toBe(200);
      expect((await razorpayWebhook(minutes.operationId, 'paid', 2000)).statusCode).toBe(200);
      expect(await billingWorker.runOnce()).toBe(true);
      expect(credits).toHaveBeenCalledTimes(1);
      expect((await app.inject({ method: 'GET', url: `/billing/checkouts/${minutes.operationId}`, headers: headers(inr.accessToken, 'x') })).json()).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
      expect((await db.query('SELECT id FROM transactions')).rows).toHaveLength(2);
      expect(await billingWorker.runOnce()).toBe(false);

      fetch.mockRejectedValueOnce(new Error('Lost checkout response'));
      const uncertain = (await open(inr.accessToken, 'minutes', 5, 'uncertain')).json();
      expect(uncertain).toMatchObject({ checkoutStatus: 'unknown', paymentStatus: 'unpaid' });
      const fetchCount = fetch.mock.calls.length;
      expect((await open(inr.accessToken, 'minutes', 5, 'uncertain')).json()).toEqual(uncertain);
      expect(fetch).toHaveBeenCalledTimes(fetchCount);
      // A signed provider event can recover a checkout whose creation response was lost.
      expect((await razorpayWebhook(uncertain.operationId, 'paid', 500)).statusCode).toBe(200);
      credits.mockRejectedValueOnce(new Error('Lost credit transfer response'));
      expect(await billingWorker.runOnce()).toBe(true);
      expect((await app.inject({ method: 'GET', url: `/billing/checkouts/${uncertain.operationId}`, headers: headers(inr.accessToken, 'x') })).json())
        .toMatchObject({ status: 'unknown', paymentStatus: 'paid' });
      expect(await billingWorker.runOnce()).toBe(false);
      expect(credits).toHaveBeenCalledTimes(2);
    } finally { fetch.mockRestore(); await app.close(); }
  });
});
