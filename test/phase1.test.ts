import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { ProvisioningWorker } from '../src/omnidimension/worker.js';
import { provisionOrganization } from '../src/omnidimension/provision.js';

const ownerPassword = 'a-test-password-for-owner';

describe('Phase 1: Orgs, OmniDimension mock provisioning, and Billing', () => {
  it('creates an org, provisions OmniDimension child in mock mode, and enforces line pool oversell guard', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      OMNIDIMENSION_MOCK: 'true',
      OMNIDIMENSION_LINE_POOL_SIZE: '5',
      DEFAULT_WELCOME_MINUTES: '10',
    });

    const { app, db, worker } = await buildApp({ config });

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
          ownerPassword,
        },
      });

      expect(signup.statusCode).toBe(201);
      const signupBody = signup.json();
      const headers = { authorization: `Bearer ${signupBody.accessToken}` };
      expect(signupBody.status).toBe('provisioning');
      expect(await worker.runOnce()).toBe(true);
      const status = await app.inject({ method: 'GET', url: `/orgs/${signupBody.orgId}/status`, headers });
      expect(status.json()).toEqual({ status: 'active' });
      const org = await db.query<{ omni_user_id: string; omni_org_id: string }>(
        'SELECT omni_user_id, omni_org_id FROM organizations WHERE id = $1', [signupBody.orgId],
      );
      expect(org.rows[0]?.omni_user_id).toMatch(/^omni_usr_/);
      expect(org.rows[0]?.omni_org_id).toMatch(/^omni_org_/);
      const job = await db.query<{ completed_at: string | null }>(
        'SELECT completed_at FROM provisioning_jobs WHERE org_id = $1',
        [signupBody.orgId],
      );
      expect(job.rows[0]?.completed_at).toBeTruthy();

      const buyMinutes = await app.inject({
        method: 'POST',
        url: '/billing/minutes',
        headers,
        payload: {
          orgId: signupBody.orgId,
          minutes: 1000,
          amount: 5000,
        },
      });
      expect(buyMinutes.statusCode).toBe(200);
      expect(buyMinutes.json().minutes).toBe(1000);

      const buyLinesOk = await app.inject({
        method: 'POST',
        url: '/billing/lines',
        headers,
        payload: {
          orgId: signupBody.orgId,
          lines: 3,
          amount: 1500,
        },
      });
      expect(buyLinesOk.statusCode).toBe(200);
      expect(buyLinesOk.json().linesPurchased).toBe(3);

      const buyLinesOversell = await app.inject({
        method: 'POST',
        url: '/billing/lines',
        headers,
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
    const { app, db, omni, worker } = await buildApp({ config });

    try {
      const lookup = vi.spyOn(omni, 'findChildUserByEmail').mockRejectedValueOnce(new Error('Provider unavailable'));
      const payload = {
        companyName: 'Acme Voice',
        country: 'IN',
        currency: 'INR',
        ownerEmail: 'owner@acme.test',
        ownerPassword,
      };
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload });
      expect(signup.statusCode).toBe(201);
      expect(signup.json().status).toBe('provisioning');
      expect(await worker.runOnce()).toBe(true);
      expect(await worker.runOnce()).toBe(false);

      const duplicate = await app.inject({ method: 'POST', url: '/orgs/signup', payload });
      expect(duplicate.statusCode).toBeGreaterThanOrEqual(400);

      const organizations = await db.query('SELECT id FROM organizations');
      const users = await db.query('SELECT id FROM users');
      const jobs = await db.query<{ org_id: string; completed_at: string | null }>(
        'SELECT org_id, completed_at FROM provisioning_jobs',
      );

      expect(organizations.rows).toHaveLength(1);
      expect(users.rows).toHaveLength(1);
      expect(jobs.rows).toEqual([{ org_id: signup.json().orgId, completed_at: null }]);

      await db.query('UPDATE provisioning_jobs SET available_at = NOW()');
      expect(await worker.runOnce()).toBe(true);
      expect(lookup).toHaveBeenCalledTimes(2);
      const status = await app.inject({ method: 'GET', url: `/orgs/${signup.json().orgId}/status`,
        headers: { authorization: `Bearer ${signup.json().accessToken}` } });
      expect(status.json()).toEqual({ status: 'active' });
    } finally {
      await app.close();
    }
  });

  it('renews a lease, prevents another claim, and rejects a stale worker after takeover', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test' }) });
    try {
      await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Lease Test', country: 'US', currency: 'USD', ownerEmail: 'lease@example.test', ownerPassword,
      } });
      const otherWorker = new ProvisioningWorker({ db, omni, logger: app.log });
      const [first, other] = await Promise.all([worker.claim(), otherWorker.claim()]);
      const owner = first ?? other;
      expect(owner).toBeDefined();
      expect([first, other].filter(Boolean)).toHaveLength(1);
      if (!owner) throw new Error('No job claimed');
      expect(await worker.renew(owner)).toBe(true);
      expect(await otherWorker.claim()).toBeUndefined();
      await db.query('UPDATE provisioning_jobs SET locked_until = NOW() - INTERVAL \'1 second\'');
      const reclaimed = await otherWorker.claim();
      expect(reclaimed?.attempts).toBe(2);
      expect(reclaimed?.lease_token).not.toBe(owner.lease_token);
      expect(await worker.renew(owner)).toBe(false);
      await expect(provisionOrganization({ db, omni }, owner)).rejects.toThrow('lease lost');
      if (!reclaimed) throw new Error('No job reclaimed');
      await provisionOrganization({ db, omni }, reclaimed);
      expect(await worker.claim()).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('reconciles an account when the create response is lost', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test' }) });
    try {
      const create = omni.createChildUser.bind(omni);
      const spy = vi.spyOn(omni, 'createChildUser').mockImplementationOnce(async (input) => {
        await create(input);
        throw new Error('Connection lost after creation');
      });
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Recovery Test', country: 'US', currency: 'USD', ownerEmail: 'recovery@example.test', ownerPassword,
      } });
      await worker.runOnce();
      await db.query('UPDATE provisioning_jobs SET available_at = NOW()');
      await worker.runOnce();
      expect(spy).toHaveBeenCalledTimes(1);
      const status = await app.inject({ method: 'GET', url: `/orgs/${signup.json().orgId}/status`,
        headers: { authorization: `Bearer ${signup.json().accessToken}` } });
      expect(status.json()).toEqual({ status: 'active' });
    } finally {
      await app.close();
    }
  });

  it('stops after retry exhaustion without repeating an uncertain creation', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test' }) });
    try {
      const create = vi.spyOn(omni, 'createChildUser').mockRejectedValue(new Error('Request outcome unknown'));
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Failed Provisioning', country: 'US', currency: 'USD', ownerEmail: 'failed@example.test', ownerPassword,
      } });
      for (let attempt = 0; attempt < 5; attempt++) {
        await db.query('UPDATE provisioning_jobs SET available_at = NOW()');
        expect(await worker.runOnce()).toBe(true);
      }
      expect(create).toHaveBeenCalledTimes(1);
      expect(await worker.runOnce()).toBe(false);
      const status = await app.inject({ method: 'GET', url: `/orgs/${signup.json().orgId}/status`,
        headers: { authorization: `Bearer ${signup.json().accessToken}` } });
      expect(status.json()).toEqual({ status: 'provisioning_failed' });
    } finally {
      await app.close();
    }
  });
});
