import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';
import { buildApp } from '../src/server.js';

const BASE = 'https://omnidim.io/api/v1';

function stubFetch(body: unknown = { success: true }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return () => {
    const [url, init] = fetchMock.mock.lastCall as unknown as [string, RequestInit];
    return { url, body: JSON.parse(init.body as string) };
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OmniDimension HTTP client', () => {
  const client = new HttpOmniDimensionClient(BASE, 'test-key');

  it('sends the documented paths and bodies', async () => {
    const sent = stubFetch();

    await client.disableDashboardMenus(12);
    expect(sent().url).toBe(`${BASE}/reseller/users/access-control`);
    expect(sent().body.user_id).toBe(12);
    expect(Object.values(sent().body.dashboard_menu_access)).toEqual(Array(17).fill(false));

    await client.setChildConcurrencyLimit({ child_organization_id: 34, new_limit: 3 });
    expect(sent()).toEqual({
      url: `${BASE}/reseller/concurrency`,
      body: { child_organization_id: 34, new_limit: 3 },
    });
  });

  it('treats success: false as a failure', async () => {
    stubFetch({ success: false, error: 'Insufficient balance' });
    await expect(
      client.transferCredits({ to_organization_id: 34, minutes: 10, cost_per_min: 0.2 }),
    ).rejects.toThrow('Insufficient balance');
  });
});

describe('Signup', () => {
  const payload = {
    companyName: 'Acme Voice',
    country: 'US',
    currency: 'USD',
    ownerEmail: 'owner@acme.test',
    ownerPhone: '+15551234567',
  };

  it('sends phone, server-side price and expiry, ignoring a price from the caller', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      OMNIDIMENSION_MOCK: 'true',
      SELL_RATE_USD: '0.2',
      ACCOUNT_VALIDITY_DAYS: '30',
    });
    const { app, omni } = await buildApp({ config });
    const create = vi.spyOn(omni, 'createChildUser');

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/orgs/signup',
        payload: { ...payload, sellRate: 0.0001 },
      });
      expect(res.json().status).toBe('active');
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          phone: '+15551234567',
          cost_per_min: 0.2,
          expiry_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        }),
      );

      const noPhone = await app.inject({
        method: 'POST',
        url: '/orgs/signup',
        payload: { ...payload, ownerPhone: undefined },
      });
      expect(noPhone.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('Demo page', () => {
  it('is served in mock mode and hidden in production', async () => {
    for (const [NODE_ENV, expected] of [['test', 200], ['production', 404]] as const) {
      const { app } = await buildApp({ config: loadConfig({ NODE_ENV, OMNIDIMENSION_MOCK: 'true' }) });
      try {
        expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(expected);
      } finally {
        await app.close();
      }
    }
  });
});
