import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

describe('Phase 1: Orgs, OmniDimension mock provisioning, and Billing', () => {
  it('creates an org, provisions OmniDimension child in mock mode, and enforces line pool oversell guard', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      OMNIDIMENSION_MOCK: 'true',
      OMNIDIMENSION_LINE_POOL_SIZE: '5',
      DEFAULT_WELCOME_MINUTES: '10',
    });

    const { app, db } = await buildApp({ config });

    try {
      const health = await app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual({ status: 'ok' });

      const signup = await app.inject({
        method: 'POST',
        url: '/orgs/signup',
        payload: {
          companyName: 'Acme Voice',
          country: 'IN',
          currency: 'INR',
          ownerEmail: 'owner@acme.test',
          ownerPhone: '+919876543210',
          password: 'customer-pass',
        },
      });

      expect(signup.statusCode).toBe(201);
      const signupBody = signup.json();
      expect(signupBody.status).toBe('active');
      expect(signupBody.omniUserId).toEqual(expect.any(Number));
      expect(signupBody.omniOrgId).toEqual(expect.any(Number));
      const job = await db.query<{ completed_at: string | null }>(
        'SELECT completed_at FROM provisioning_jobs WHERE org_id = $1',
        [signupBody.orgId],
      );
      expect(job.rows[0]?.completed_at).toBeTruthy();

      const login = await app.inject({
        method: 'POST',
        url: '/auth/admin/login',
        payload: { email: 'admin@tringflow.com', password: 'tringflow-demo' },
      });
      const cookie = String(login.headers['set-cookie']).split(';')[0]!;

      const buyMinutes = await app.inject({
        headers: { cookie },
        method: 'POST',
        url: '/billing/minutes',
        payload: {
          orgId: signupBody.orgId,
          minutes: 1000,
          amount: 5000,
        },
      });
      expect(buyMinutes.statusCode).toBe(200);
      expect(buyMinutes.json().minutes).toBe(1000);

      const buyLinesOk = await app.inject({
        headers: { cookie },
        method: 'POST',
        url: '/billing/lines',
        payload: {
          orgId: signupBody.orgId,
          lines: 3,
          amount: 1500,
        },
      });
      expect(buyLinesOk.statusCode).toBe(200);
      expect(buyLinesOk.json().linesPurchased).toBe(3);

      const buyLinesOversell = await app.inject({
        headers: { cookie },
        method: 'POST',
        url: '/billing/lines',
        payload: {
          orgId: signupBody.orgId,
          lines: 3,
          amount: 1500,
        },
      });
      expect(buyLinesOversell.statusCode).toBe(409);
      expect(buyLinesOversell.json().available).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('keeps a pending job after provisioning fails and rolls back a duplicate signup', async () => {
    const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' });
    const { app, db, omni } = await buildApp({ config });

    try {
      vi.spyOn(omni, 'createChildUser').mockRejectedValue(new Error('Provider unavailable'));
      const payload = {
        companyName: 'Acme Voice',
        country: 'IN',
        currency: 'INR',
        ownerEmail: 'owner@acme.test',
        ownerPhone: '+919876543210',
        password: 'customer-pass',
      };
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload });
      expect(signup.statusCode).toBe(201);
      expect(signup.json().status).toBe('provisioning');

      const duplicate = await app.inject({ method: 'POST', url: '/orgs/signup', payload });
      expect(duplicate.statusCode).toBe(409);

      const organizations = await db.query('SELECT id FROM organizations');
      const users = await db.query('SELECT id FROM users');
      const jobs = await db.query<{ org_id: string; completed_at: string | null }>(
        'SELECT org_id, completed_at FROM provisioning_jobs',
      );

      expect(organizations.rows).toHaveLength(1);
      expect(users.rows).toHaveLength(1);
      expect(jobs.rows).toEqual([{ org_id: signup.json().orgId, completed_at: null }]);
    } finally {
      await app.close();
    }
  });
});
