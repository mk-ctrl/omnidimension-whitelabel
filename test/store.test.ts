import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

const signup = {
  companyName: 'Acme Voice',
  country: 'IN',
  currency: 'INR',
  ownerEmail: 'owner@acme.test',
  ownerPhone: '+919876543210',
  password: 'customer-pass',
};

describe('Checkout', () => {
  it('prices the order on the server and adds nothing when lines are refused', async () => {
    const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true', OMNIDIMENSION_LINE_POOL_SIZE: '5' });
    const { app } = await buildApp({ config });
    try {
      const created = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signup });
      const cookie = String(created.headers['set-cookie']).split(';')[0]!;
      const buy = (payload: object, headers = { cookie }) =>
        app.inject({ method: 'POST', url: '/store/checkout', payload, headers });
      const me = async () => (await app.inject({ method: 'GET', url: '/me', headers: { cookie } })).json();

      expect((await buy({ pack: 'starter' }, { cookie: '' })).statusCode).toBe(401);
      expect((await buy({})).statusCode).toBe(400);
      expect((await buy({ pack: 'free-money' })).statusCode).toBe(400);
      expect((await buy({ pack: 'starter', lines: 6 })).statusCode).toBe(409);
      expect((await me()).account).toMatchObject({ minutes: 10, lines: 0 });

      const paid = await buy({ pack: 'starter', lines: 2, amount: 1 });
      expect(paid.json()).toMatchObject({ total: 4130, minutes: 500, lines: 2 });
      expect((await me()).account).toMatchObject({ minutes: 510, lines: 2 });
      expect((await me()).history.every((h: { invoice_id: string }) => h.invoice_id === paid.json().invoiceId)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('does not exist in production, where there is no payment gateway', async () => {
    const { app } = await buildApp({ config: loadConfig({ NODE_ENV: 'production', OMNIDIMENSION_MOCK: 'true' }) });
    try {
      expect((await app.inject({ method: 'POST', url: '/store/checkout', payload: {} })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
