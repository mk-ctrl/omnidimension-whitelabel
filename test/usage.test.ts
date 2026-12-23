import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';

describe('Organization usage', () => {
  it('uses only the authenticated account and validates the requested period', async () => {
    const { app, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Usage test', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-usage-password',
      } })).json();
      const owner = await signup('one@usage.test');
      const other = await signup('two@usage.test');
      await worker.runOnce(); await worker.runOnce();
      const auth = (token: string, key?: string) => ({ authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) });
      const agent = await app.inject({ method: 'POST', url: '/agents', headers: auth(owner.accessToken, 'agent'), payload: {
        name: 'Reception', instructions: [{ title: 'Purpose', body: 'Help callers.', enabled: true }],
      } });
      const lines = await app.inject({ method: 'POST', url: '/billing/lines', headers: auth(owner.accessToken, 'lines'), payload: { orgId: owner.orgId, lines: 1, amount: 1 } });
      expect(lines.statusCode).toBe(200);
      const testCall = await app.inject({ method: 'POST', url: `/agents/${agent.json().id}/test-calls`, headers: auth(owner.accessToken, 'call'), payload: { phoneNumber: '+15550100199' } });
      expect(testCall.statusCode).toBe(202);
      const get = (token: string, query = '') => app.inject({ method: 'GET', url: `/billing/usage${query}`, headers: auth(token) });
      expect((await get(owner.accessToken)).json()).toMatchObject({ calls: 1, voiceMinutes: 10 / 60, balanceUsd: null });
      expect((await get(other.accessToken)).json()).toMatchObject({ calls: 0, voiceMinutes: 0 });
      expect((await get(owner.accessToken, '?month=2026-02&dateFrom=2026-02-01')).statusCode).toBe(400);
      expect((await get(owner.accessToken, '?dateFrom=2024-01-01&dateTo=2025-01-02')).statusCode).toBe(400);
      expect((await get(owner.accessToken, '?dateFrom=2025-02-30&dateTo=2025-03-01')).statusCode).toBe(400);
      expect((await get(owner.accessToken, '?organizationId=99')).statusCode).toBe(400);
    } finally { await app.close(); }
  });

  it('returns provider usage without margin or unrelated tenant data', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const response = (id: number) => new Response(JSON.stringify({ organization_id: id, currency: 'USD', date_from: '2026-12-01',
      date_to: '2026-12-31', timezone: 'UTC', balance: 8.5, calls: 7, summary: { voice_ai: { minutes: 5, amount: 2 },
        telephony: { minutes: 4, amount: 1 }, total_amount: 3 }, margin: { reseller_profit: 99 } }));
    try {
      fetch.mockResolvedValueOnce(response(13));
      const client = new HttpOmniDimensionClient('https://example.test/api/v1', 'test');
      const account = { userId: '11', organizationId: '13' };
      expect(await client.getOrganizationUsage(account, { month: '2026-12' })).toEqual({ currency: 'USD', dateFrom: '2026-12-01',
        dateTo: '2026-12-31', timezone: 'UTC', balanceUsd: 8.5, calls: 7, voiceMinutes: 5, telephonyMinutes: 4, totalSpendUsd: 3 });
      expect(fetch.mock.calls[0][0]).toBe('https://example.test/api/v1/reseller/usage/clients/13?month=2026-12');
      fetch.mockResolvedValueOnce(response(14));
      await expect(client.getOrganizationUsage(account, {})).rejects.toThrow('Unexpected usage organization');
    } finally { fetch.mockRestore(); }
  });
});
