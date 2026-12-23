import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';

describe('Campaign lifecycle', () => {
  it('creates drafts once, scopes access, and checks balance before start or resume', async () => {
    const { app, db, omni, worker } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Campaign test', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-test-password',
      } })).json();
      const first = await signup('first@campaigns.test');
      const second = await signup('second@campaigns.test');
      await worker.runOnce();
      await worker.runOnce();
      const headers = (token: string, key?: string) => ({ authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) });
      const own = headers(first.accessToken);
      const other = headers(second.accessToken);
      const number = await app.inject({ method: 'POST', url: '/numbers/purchase', headers: headers(first.accessToken, 'number'), payload: {
        region: 'US', carrier: 'carrier-us', phoneNumber: '+15550100101',
      } });
      expect(number.statusCode).toBe(201);
      const numberId = (await app.inject({ method: 'GET', url: '/numbers', headers: own })).json().numbers[0].id;
      const agent = await app.inject({ method: 'POST', url: '/agents', headers: headers(first.accessToken, 'agent'), payload: {
        name: 'Reception', instructions: [{ title: 'Purpose', body: 'Help callers.', enabled: true }],
      } });
      expect(agent.statusCode).toBe(201);
      const payload = { name: 'Campaign', agentId: agent.json().id, numberId, concurrency: 2,
        contacts: [{ phoneNumber: '+15550100200', variables: { customer: 'Test', order: 123 } },
          { phoneNumber: '+15550100201', variables: { customer: 'Second' } }] };
      const create = (key: string, body = payload) => app.inject({ method: 'POST', url: '/campaigns', headers: headers(first.accessToken, key), payload: body });
      const real = omni.createCampaign.bind(omni);
      const spy = vi.spyOn(omni, 'createCampaign');
      expect((await create('capacity')).statusCode).toBe(402);
      await db.query('UPDATE organizations SET lines_purchased = 2, minutes_balance = 0 WHERE id = $1', [first.orgId]);
      const [a, b] = await Promise.all([create('campaign'), create('campaign')]);
      expect([a.statusCode, b.statusCode]).toContain(201);
      expect(spy).toHaveBeenCalledTimes(1);
      const replay = await create('campaign');
      expect(replay.json()).toMatchObject({ status: 'created' });
      const id = replay.json().campaignId;
      expect((await create('campaign', { ...payload, name: 'Different' })).statusCode).toBe(409);
      expect((await app.inject({ method: 'GET', url: `/campaigns/${id}`, headers: other })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/campaigns', headers: other })).json().campaigns).toEqual([]);
      const action = (action: string) => app.inject({ method: 'POST', url: `/campaigns/${id}/actions`, headers: own, payload: { action } });
      expect((await action('start')).statusCode).toBe(402);
      await db.query('UPDATE organizations SET lines_purchased = 2, minutes_balance = 10 WHERE id = $1', [first.orgId]);
      expect((await action('start')).json()).toMatchObject({ status: 'in_progress' });
      expect((await action('pause')).json()).toMatchObject({ status: 'paused' });
      expect((await action('resume')).json()).toMatchObject({ status: 'in_progress' });
      expect((await app.inject({ method: 'GET', url: `/campaigns/${id}/progress`, headers: own })).json()).toMatchObject({ totalContacts: 2, queued: 2 });
      const contacts = (await app.inject({ method: 'GET', url: `/campaigns/${id}/contacts?pageSize=1`, headers: own })).json();
      expect(contacts.contacts).toMatchObject([{ phoneNumber: '+15550100200', status: 'Pending' }]);
      expect((await app.inject({ method: 'GET', url: `/campaigns/${id}/contacts?pageSize=1&cursor=${contacts.nextCursor}`, headers: own })).json())
        .toMatchObject({ contacts: [{ phoneNumber: '+15550100201' }], nextCursor: null });
      expect((await app.inject({ method: 'GET', url: `/campaigns/${id}/contacts`, headers: other })).statusCode).toBe(404);
      spy.mockImplementationOnce(async (...args) => { await real(...args); throw new Error('Lost response'); });
      expect((await create('uncertain')).statusCode).toBe(502);
      expect((await create('uncertain')).json()).toMatchObject({ status: 'unknown' });
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { await app.close(); }
  });

  it('maps provider draft creation and progress with explicit child scope', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'success', id: 8, current_status: 'draft' })));
      const client = new HttpOmniDimensionClient('https://example.test/api/v1', 'test');
      const account = { userId: '11', organizationId: '13' };
      expect(await client.createCampaign(account, { name: 'Test', agentId: '3', numberId: '4', concurrency: 2,
        contacts: [{ phoneNumber: '+15550100200', variables: { customer: 'Test' } }] })).toEqual({ id: '8', status: 'draft' });
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ user_id: 11, name: 'Test', bot_id: 3, phone_number_id: '4',
        concurrent_call_limit: 2, save_as_draft: true, contact_list: [{ customer: 'Test', phone_number: '+15550100200' }] });
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'success', bulk_call_id: 8, campaign_status: 'in_progress',
        summary: { total_contacts: 5, queued: 1, in_progress: 1, completed: 2, failed: 1, busy: 0, no_answer: 0 } })));
      expect(await client.getCampaignProgress(account, '8')).toMatchObject({ totalContacts: 5, inProgress: 1 });
      expect(fetch.mock.calls[1][0]).toBe('https://example.test/api/v1/bulk-call/8/live-status?user_id=11');
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'success', bulk_call_id: 8, records: [
        { id: 6, to_number: '+15550100200', from_number: null, call_status: 'completed', retry_attempt: 1,
          call: { recording_id: 9, duration_seconds: 15, recording_url: 'https://example.test/private?token=secret' } },
      ], has_more: true, next_cursor: 'next+page' })));
      expect(await client.listCampaignContacts(account, '8', 1, 'prev+page')).toEqual({ contacts: [
        { id: '6', phoneNumber: '+15550100200', fromNumber: null, status: 'completed', interactionStatus: null,
          dispatchedAt: null, retryAttempt: 1, callId: '9', durationSeconds: 15 },
      ], nextCursor: 'next+page' });
      expect(fetch.mock.calls[2][0]).toBe('https://example.test/api/v1/calls/bulk_call/8/lines?user_id=11&pagesize=1&cursor=prev%2Bpage');
    } finally { fetch.mockRestore(); }
  });
});
