import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';

const account = { userId: '12', organizationId: '34' };
const baseUrl = 'https://voice.example.test/api/v1';
afterEach(() => vi.unstubAllGlobals());

describe('Phone and call provider contracts', () => {
  it('uses child IDs on each operation and excludes internal provider fields', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const client = new HttpOmniDimensionClient(baseUrl, 'test-key');
    const respond = (value: unknown) => fetch.mockResolvedValueOnce(new Response(JSON.stringify(value)));

    respond({ success: true, user_id: 12, regions: [{ region: 'US', carrier: 'carrier-us', carrier_label: 'US', kyc_required: true, can_purchase: false, status: 'not_started', next_step: 'register', review_status: null }] });
    expect(await client.getVerificationStatus(account)).toEqual([{ region: 'US', carrier: 'carrier-us', label: 'US', required: true, canPurchase: false, status: 'not_started', nextStep: 'register', reviewStatus: null }]);
    expect(fetch.mock.calls[0][0]).toBe(`${baseUrl}/reseller/kyc/status?user_id=12`);

    respond({ success: true, region: 'US', carrier: 'carrier-us', numbers: [{ phone_number: '+15550100101', monthly_rental_usd: 5, validity_days: 30, kyc_required: true }], total: 1 });
    expect(await client.searchPhoneNumbers(account, { region: 'US', carrier: 'carrier-us', page: 1, pageSize: 30 })).toMatchObject({ total: 1, numbers: [{ phoneNumber: '+15550100101', monthlyRentalUsd: 5 }] });
    expect(fetch.mock.calls[1][0]).toBe(`${baseUrl}/phone_number/search?user_id=12&region=US&carrier=carrier-us&page=1&limit=30`);

    respond({ success: true, order_id: 54, phone_number: '+15550100101', amount: 5, status: 'completed' });
    expect(await client.purchasePhoneNumber(account, { region: 'US', carrier: 'carrier-us', phoneNumber: '+15550100101' }, 'same-key')).toEqual({ orderId: '54', phoneNumber: '+15550100101', amountUsd: 5 });
    expect(fetch.mock.calls[2][1]?.headers).toMatchObject({ 'Idempotency-Key': 'same-key' });
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ user_id: 12, region: 'US', carrier: 'carrier-us', phone_number: '+15550100101' });

    respond({ success: true, phone_numbers: [{ id: 23, user_id: 12, phone_number: '+15550100101', active_bot_id: false, sip_username: 'private', location: 'US' }] });
    expect(await client.listPhoneNumbers(account, 1, 30)).toEqual([{ id: '23', name: '+15550100101', phoneNumber: '+15550100101', agentId: null, region: 'US', source: null, expiresAt: null }]);
    expect(fetch.mock.calls[3][0]).toBe(`${baseUrl}/phone_number/list?user_id=12&pageno=1&pagesize=30`);

    respond({ phone_number_id: 23, message: 'Attached' });
    await client.attachPhoneNumber(account, '23', '56');
    expect(JSON.parse(String(fetch.mock.calls[4][1]?.body))).toEqual({ user_id: 12, phone_number_id: 23, agent_id: 56 });
    respond({ phone_number_id: 23, message: 'Detached' });
    await client.detachPhoneNumber(account, '23');
    expect(JSON.parse(String(fetch.mock.calls[5][1]?.body))).toEqual({ user_id: 12, phone_number_id: 23 });
    respond({ success: true });
    await client.releasePhoneNumber(account, '23');
    expect(fetch.mock.calls[6][0]).toBe(`${baseUrl}/phone_number/release`);

    const log = { id: 78, bot_name: 'Support', call_status: 'completed', call_direction: 'outbound', to_number: '+15550100101', call_duration_in_seconds: 15,
      interactions: [{ user_query: 'Hi', bot_response: 'Hello' }], internal_recording_url: 'private-url' };
    respond({ call_log_data: [log], total_records: 1 });
    expect(await client.listCallHistory(account, 1, 30, '56')).toMatchObject({ calls: [{ id: '78', status: 'completed', durationSeconds: 15 }], total: 1 });
    expect(fetch.mock.calls[7][0]).toBe(`${baseUrl}/calls/logs?user_id=12&pageno=1&pagesize=30&agentid=56`);
    respond({ call_log_data: [log], total_records: 1 });
    expect(await client.getCallHistoryDetail(account, '78')).toEqual({ id: '78', agentName: 'Support', status: 'completed', direction: 'outbound', fromNumber: null,
      toNumber: '+15550100101', startedAt: null, durationSeconds: 15, transcript: [{ speaker: 'caller', text: 'Hi' }, { speaker: 'agent', text: 'Hello' }], sentiment: null });
    expect(fetch.mock.calls[8][0]).toBe(`${baseUrl}/calls/logs/78?user_id=12`);
  });
});
