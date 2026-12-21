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
const admin = { email: 'admin@tringflow.com', password: 'tringflow-demo' };
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie']).split(';')[0]!;

describe('Logins', () => {
  it('lets an admin give credits that the customer then sees', async () => {
    const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' });
    const { app, db } = await buildApp({ config });
    const post = (url: string, payload: object, cookie = '') =>
      app.inject({ method: 'POST', url, payload, headers: { cookie } });
    const get = (url: string, cookie = '') => app.inject({ method: 'GET', url, headers: { cookie } });

    try {
      const created = await post('/orgs/signup', signup);
      const customer = cookieOf(created);
      const { orgId } = created.json();
      const grant = { orgId, minutes: 500 };

      expect((await post('/billing/minutes', grant)).statusCode).toBe(401);
      expect((await post('/billing/minutes', grant, customer)).statusCode).toBe(401);
      expect((await post('/billing/lines', { orgId, lines: 1 }, customer)).statusCode).toBe(401);
      expect((await get('/admin/overview', customer)).statusCode).toBe(401);
      expect((await get('/me')).statusCode).toBe(401);

      const credentials = { email: signup.ownerEmail, password: signup.password };
      expect((await post('/auth/login', { ...credentials, password: 'wrong' })).statusCode).toBe(401);
      expect((await post('/auth/admin/login', { ...admin, password: 'wrong' })).statusCode).toBe(401);
      expect((await post('/auth/login', credentials)).statusCode).toBe(200);

      const adminCookie = cookieOf(await post('/auth/admin/login', admin));
      expect((await post('/billing/minutes', grant, adminCookie)).statusCode).toBe(200);
      expect((await post('/billing/lines', { orgId, lines: 4 }, adminCookie)).statusCode).toBe(200);
      expect((await get('/admin/overview', adminCookie)).json().pool.sold).toBe(4);

      const me = (await get('/me', customer)).json();
      expect(me.account).toMatchObject({ name: 'Acme Voice', minutes: 510, lines: 4 });
      expect(me.history).toHaveLength(2);

      // No API key here, so a call is refused and nothing is sent to the provider.
      expect((await post('/agent/session', {})).statusCode).toBe(401);
      expect((await post('/agent/session', {}, customer)).statusCode).toBe(503);

      const stored = await db.query<{ password_hash: string }>('SELECT password_hash FROM users');
      expect(stored.rows[0]?.password_hash).not.toContain(signup.password);

      await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie: customer } });
      expect((await get('/me', customer)).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('has no screens and no built-in admin in production', async () => {
    const config = loadConfig({ NODE_ENV: 'production', OMNIDIMENSION_MOCK: 'true' });
    const { app } = await buildApp({ config });
    try {
      expect((await app.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(404);
      const login = await app.inject({ method: 'POST', url: '/auth/admin/login', payload: admin });
      expect(login.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
