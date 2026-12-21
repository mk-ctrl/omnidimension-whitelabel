import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

afterEach(() => vi.unstubAllGlobals());

describe('Agent instructions', () => {
  it('creates the agent with the saved instructions and updates it when they change', async () => {
    const sent: { method: string; path: string; body?: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = url.replace('https://omnidim.io/api/v1', '');
      sent.push({ method: init.method!, path, body: init.body && JSON.parse(init.body as string) });
      const reply = path.startsWith('/sessions') ? { ws_url: 'wss://example.test' } : { bots: [], id: 7 };
      return new Response(JSON.stringify(reply));
    });
    const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true', OMNIDIMENSION_API_KEY: 'test-key' });
    const { app, db } = await buildApp({ config });

    try {
      const created = await app.inject({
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
      const headers = { cookie: String(created.headers['set-cookie']).split(';')[0]! };
      await db.query('UPDATE organizations SET lines_purchased = 1');
      const save = (instructions: string) =>
        app.inject({ method: 'PUT', url: '/agent/settings', headers, payload: { greeting: 'Hi', instructions } });
      const call = () => app.inject({ method: 'POST', url: '/agent/session', headers });

      expect((await save('  ')).statusCode).toBe(400);
      expect((await save('We open at 9.')).statusCode).toBe(200);
      expect((await call()).statusCode).toBe(200);
      const createdAgent = sent.find((r) => r.path === '/agents/create')!.body;
      expect(createdAgent.context_breakdown[0].body).toBe('We open at 9.');
      expect(createdAgent.name).not.toContain('owner@acme.test');

      await save('We open at 10.');
      await call();
      const update = sent.find((r) => r.method === 'PUT')!;
      expect(update.path).toBe('/agents/7');
      expect(update.body.context_breakdown[0].body).toBe('We open at 10.');
    } finally {
      await app.close();
    }
  });
});
