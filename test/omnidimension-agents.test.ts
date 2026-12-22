import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';
import type { AgentSettings } from '../src/omnidimension/types.js';

const account = { userId: '12', organizationId: '34' };
const baseUrl = 'https://voice.example.test/api/v1';
const settings: AgentSettings = {
  name: 'Support', instructions: [{ title: 'Purpose', body: 'Help customers.', enabled: true }],
  languages: ['English'], welcomeMessage: 'Hello', voice: { provider: 'cartesia', voiceId: 'voice-1', speechSpeed: 1.1 }, callType: 'outgoing',
};

afterEach(() => vi.unstubAllGlobals());

describe('Live adapter request and response contracts', () => {
  it('uses the reseller child user for every agent and call operation and narrows responses', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const client = new HttpOmniDimensionClient(baseUrl, 'test-only-key');
    const answer = (body: unknown) => fetch.mockResolvedValueOnce(new Response(JSON.stringify(body)));

    answer({ id: 56, name: 'Support', status: 'Completed', internal: 'not exposed' });
    expect(await client.createAgent(account, settings, 'unique-key')).toEqual({ id: '56', name: 'Support', status: 'Completed' });
    expect(fetch.mock.calls[0][0]).toBe(`${baseUrl}/agents/create`);
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ 'Idempotency-Key': 'unique-key' });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      name: 'Support', context_breakdown: [{ title: 'Purpose', body: 'Help customers.', is_enabled: true }],
      welcome_message: 'Hello', languages: ['English'], voice: { provider: 'cartesia', voice_id: 'voice-1', speech_speed: 1.1 },
      call_type: 'Outgoing', user_id: 12,
    });

    answer({ bots: [{ id: 56, name: 'Support', user_id: 12, status_of_building_flow: 'Completed', private: 'hidden' }], total_records: 1 });
    expect(await client.listAgents(account, 1, 30)).toEqual({ agents: [{ id: '56', name: 'Support', status: 'Completed' }], total: 1 });
    expect(fetch.mock.calls[1][0]).toBe(`${baseUrl}/agents?user_id=12&pageno=1&pagesize=30`);

    const detail = { id: 56, organization_id: 34, name: 'Support', status_of_building_flow: 'Completed',
      context_breakdown: [{ context_title: 'Purpose', context_body: 'Help customers.', is_enabled: true }],
      languages: [{ label: 'English' }], welcome_message: 'Hello', voice_provider: 'cartesia', voice_external_id: 'voice-1', speech_speed: 1.1, call_type: 'Outgoing' };
    answer(detail);
    expect(await client.getAgent(account, '56')).toMatchObject(settings);
    expect(fetch.mock.calls[2][0]).toBe(`${baseUrl}/agents/56?user_id=12`);
    answer({ ...detail, organization_id: 99 });
    expect(await client.getAgent(account, '56')).toBeNull();

    answer({ id: 56, name: 'Updated', status: 'Completed' });
    await client.updateAgent(account, '56', { name: 'Updated' });
    expect(fetch.mock.calls[4][0]).toBe(`${baseUrl}/agents/56`);
    expect(JSON.parse(String(fetch.mock.calls[4][1]?.body))).toEqual({ name: 'Updated', user_id: 12 });

    answer({ success: true, status: 'dispatched', requestId: 78 });
    expect(await client.dispatchTestCall(account, '56', '+15550100123', 'call-1')).toBe('78');
    expect(JSON.parse(String(fetch.mock.calls[5][1]?.body))).toEqual({ user_id: 12, agent_id: 56, to_number: '+15550100123', metadata: { tringflow_test_call_id: 'call-1' } });
    answer({ call_log_data: [
      { call_request_id: { id: 79 }, call_status: 'failed' },
      { call_request_id: { id: 78 }, call_status: 'completed', call_duration_in_seconds: 12, interactions: [{ user_query: 'Hello', bot_response: 'How can I help?' }], internal_recording_url: 'hidden' },
    ], total_records: 2 });
    expect(await client.getTestCallResult(account, '56', '78')).toEqual({ status: 'completed', durationSeconds: 12, transcript: [{ speaker: 'caller', text: 'Hello' }, { speaker: 'agent', text: 'How can I help?' }] });
    expect(fetch.mock.calls[6][0]).toBe(`${baseUrl}/calls/logs?user_id=12&agentid=56&pageno=1&pagesize=150`);

    answer({ success: true });
    await client.deleteAgent(account, '56');
    expect(fetch.mock.calls[7][0]).toBe(`${baseUrl}/agents/56?user_id=12`);
    expect(fetch.mock.calls[7][1]?.method).toBe('DELETE');

    answer({ success: true });
    await client.setChildConcurrencyLimit({ organization_id: '34', concurrent_call_limit: 1 });
    expect(fetch.mock.calls[8][0]).toBe(`${baseUrl}/reseller/concurrency`);
    expect(JSON.parse(String(fetch.mock.calls[8][1]?.body))).toEqual({ child_organization_id: 34, new_limit: 1 });
  });
});
