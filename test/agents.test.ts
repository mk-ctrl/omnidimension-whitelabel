import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' });
const signup = (email: string) => ({
  companyName: 'Voice Team', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-team-password',
});
const settings = {
  name: 'Receptionist', instructions: [{ title: 'Purpose', body: 'Help callers book an appointment.', enabled: true }],
  welcomeMessage: 'Hello, how can I help?', languages: ['English'],
  voice: { provider: 'cartesia', voiceId: 'example-voice', speechSpeed: 1 }, callType: 'outgoing',
};
const auth = (token: string, key?: string) => ({ authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) });

describe('Tenant-scoped agent management and test calls', () => {
  it('manages agents and protects both agents and call reservations across organizations', async () => {
    const { app, db, omni, worker } = await buildApp({ config });
    try {
      const firstSignup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signup('owner@first.test') });
      expect(firstSignup.statusCode).toBe(201);
      const first = firstSignup.json();
      const secondSignup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signup('owner@second.test') });
      expect(secondSignup.statusCode).toBe(201);
      const second = secondSignup.json();
      expect(await app.inject({ method: 'GET', url: '/agents' })).toMatchObject({ statusCode: 401 });
      expect(await app.inject({ method: 'GET', url: '/agents', headers: auth(first.accessToken) })).toMatchObject({ statusCode: 409 });
      await worker.runOnce();
      await worker.runOnce();

      const create = (payload = settings) => app.inject({ method: 'POST', url: '/agents', headers: auth(first.accessToken, 'agent-create'), payload });
      expect(await app.inject({ method: 'POST', url: '/agents', headers: auth(first.accessToken, 'spoof'), payload: { ...settings, user_id: 1234 } })).toMatchObject({ statusCode: 400 });
      const created = await create();
      expect(created.statusCode).toBe(201);
      const agent = created.json();
      expect((await create()).json()).toEqual(agent);
      expect(await create({ ...settings, name: 'Different name' })).toMatchObject({ statusCode: 409 });

      const agentUrl = `/agents/${agent.id}`;
      const list = await app.inject({ method: 'GET', url: '/agents?page=1&pageSize=1', headers: auth(first.accessToken) });
      expect(list.json()).toMatchObject({ agents: [agent], total: 1, page: 1, pageSize: 1 });
      const otherList = await app.inject({ method: 'GET', url: '/agents', headers: auth(second.accessToken) });
      expect(otherList.json()).toMatchObject({ agents: [], total: 0 });
      const detail = await app.inject({ method: 'GET', url: agentUrl, headers: auth(first.accessToken) });
      expect(detail.json()).toMatchObject(settings);

      expect(await app.inject({ method: 'GET', url: agentUrl, headers: auth(second.accessToken) })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'PATCH', url: agentUrl, headers: auth(second.accessToken), payload: { name: 'Unauthorized' } })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'DELETE', url: agentUrl, headers: auth(second.accessToken) })).toMatchObject({ statusCode: 404 });
      const edited = await app.inject({ method: 'PATCH', url: agentUrl, headers: auth(first.accessToken), payload: { name: 'Updated Receptionist', languages: ['English', 'Hindi'] } });
      expect(edited.statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: agentUrl, headers: auth(first.accessToken) })).json()).toMatchObject({ ...settings, name: 'Updated Receptionist', languages: ['English', 'Hindi'] });

      const callUrl = `${agentUrl}/test-calls`;
      const callPayload = { phoneNumber: '+15550100123' };
      const dispatch = vi.spyOn(omni, 'dispatchTestCall');
      expect(await app.inject({ method: 'POST', url: callUrl, headers: auth(first.accessToken, 'no-line'), payload: callPayload })).toMatchObject({ statusCode: 409 });
      expect(await app.inject({ method: 'POST', url: callUrl, headers: auth(second.accessToken, 'other-call'), payload: callPayload })).toMatchObject({ statusCode: 404 });
      expect(dispatch).not.toHaveBeenCalled();
      expect(await app.inject({ method: 'POST', url: '/billing/lines', headers: auth(first.accessToken), payload: { orgId: first.orgId, lines: 1, amount: 10 } })).toMatchObject({ statusCode: 200 });

      const makeCall = (key: string) => app.inject({ method: 'POST', url: callUrl, headers: auth(first.accessToken, key), payload: callPayload });
      const calls = await Promise.all([makeCall('first-test'), makeCall('first-test')]);
      expect(calls.map((call) => call.statusCode).sort()).toEqual([200, 202]);
      expect(calls[0].json().id).toEqual(calls[1].json().id);
      expect(dispatch).toHaveBeenCalledTimes(1);
      const callId = calls[0].json().id;
      const call = await app.inject({ method: 'GET', url: `/test-calls/${callId}`, headers: auth(first.accessToken) });
      expect(call.json()).toMatchObject({ status: 'dispatched', result: { status: 'completed', durationSeconds: 10 } });
      expect(await app.inject({ method: 'GET', url: `/test-calls/${callId}`, headers: auth(second.accessToken) })).toMatchObject({ statusCode: 404 });
      const history = await app.inject({ method: 'GET', url: `/calls?agentId=${agent.id}`, headers: auth(first.accessToken) });
      expect(history.json()).toMatchObject({ total: 1, calls: [{ status: 'completed', toNumber: callPayload.phoneNumber }] });
      const historyId = history.json().calls[0].id;
      expect((await app.inject({ method: 'GET', url: `/calls/${historyId}`, headers: auth(first.accessToken) })).json()).toMatchObject({ transcript: [{ speaker: 'agent' }] });
      expect(await app.inject({ method: 'GET', url: `/calls/${historyId}`, headers: auth(second.accessToken) })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'POST', url: callUrl, headers: auth(first.accessToken, 'first-test'), payload: { phoneNumber: '+15550100456' } })).toMatchObject({ statusCode: 409 });

      dispatch.mockRejectedValueOnce(new Error('Connection lost'));
      const uncertain = await makeCall('uncertain-test');
      expect(uncertain.statusCode).toBe(202);
      expect(uncertain.json().status).toBe('unknown');
      expect((await makeCall('uncertain-test')).json().id).toBe(uncertain.json().id);
      expect(dispatch).toHaveBeenCalledTimes(2);
      await db.query(`UPDATE test_calls SET status = 'dispatching', created_at = NOW() - INTERVAL '90 seconds' WHERE id = $1`, [uncertain.json().id]);
      const interrupted = await makeCall('uncertain-test');
      expect(interrupted.json()).toMatchObject({ id: uncertain.json().id, status: 'unknown' });
      expect(dispatch).toHaveBeenCalledTimes(2);
      const savedCalls = await db.query('SELECT id FROM test_calls WHERE org_id = $1', [first.orgId]);
      expect(savedCalls.rows).toHaveLength(2);

      expect(await app.inject({ method: 'DELETE', url: agentUrl, headers: auth(first.accessToken) })).toMatchObject({ statusCode: 204 });
      expect(await app.inject({ method: 'GET', url: agentUrl, headers: auth(first.accessToken) })).toMatchObject({ statusCode: 404 });
    } finally {
      await app.close();
    }
  });
});
