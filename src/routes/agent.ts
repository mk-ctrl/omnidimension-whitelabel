import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { findSession } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

// Web calls with a real voice agent on our own OmniDimension account. Accounts and
// credits may still be mocked, so a call does not reduce the customer's minutes.
export function registerAgentRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  const { OMNIDIMENSION_API_KEY: apiKey, OMNIDIMENSION_BASE_URL: baseUrl } = deps.config;
  const sdkDir = dirname(createRequire(import.meta.url).resolve('@omnidim-ai/client'));
  const sdk = readFileSync(join(sdkDir, 'index.global.js'), 'utf-8');
  const agentIds = new Map<string, number>();

  app.get('/vendor/omnidim.js', async (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').send(sdk),
  );

  async function omni<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`OmniDimension ${path} failed (${res.status}): ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  // One agent per company name, reused across restarts.
  async function findOrCreateAgent(company: string) {
    const cached = agentIds.get(company);
    if (cached) return cached;

    const name = `Tringflow demo: ${company}`;
    const { bots } = await omni<{ bots: { id: number; name: string }[] }>('/agents?pagesize=100');
    const existing = bots.find((agent) => agent.name === name);
    const id =
      existing?.id ??
      (
        await omni<{ id: number }>('/agents/create', {
          name,
          welcome_message: `Hello, thank you for calling ${company}. How can I help you?`,
          context_breakdown: [
            {
              title: 'Purpose',
              body: `You are the phone receptionist for ${company}. Answer politely and briefly. Help callers ask questions or request an appointment. If you do not know something, say someone from ${company} will call back.`,
            },
          ],
        })
      ).id;
    agentIds.set(company, id);
    return id;
  }

  app.post('/agent/session', async (request, reply) => {
    const session = await findSession(deps.db, request, 'customer');
    const { rows } = await deps.db.query<{ name: string; minutes_balance: string; lines_purchased: number }>(
      `SELECT o.name, o.minutes_balance, o.lines_purchased
       FROM organizations o JOIN users u ON u.org_id = o.id WHERE u.id = $1`,
      [session?.user_id ?? ''],
    );
    const org = rows[0];
    if (!org) return reply.status(401).send({ error: 'Login required' });
    if (!apiKey) return reply.status(503).send({ error: 'The voice agent is not connected' });
    if (org.lines_purchased < 1 || Number(org.minutes_balance) <= 0) {
      return reply.status(403).send({ error: 'You need a call line and minutes first' });
    }

    try {
      const agentId = await findOrCreateAgent(org.name);
      const { ws_url } = await omni<{ ws_url: string }>('/sessions/create', {
        agent_id: agentId,
        type: 'voice',
      });
      return { wsUrl: ws_url };
    } catch (err) {
      request.log.error(err, 'Could not start a web call');
      return reply.status(502).send({ error: 'The call could not be started' });
    }
  });
}
