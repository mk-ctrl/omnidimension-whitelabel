import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { findSession } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

// Web calls with a real voice agent on our own OmniDimension account. Accounts and
// credits may still be mocked, so a call does not reduce the customer's minutes.

interface Org {
  id: string;
  name: string;
  email: string;
  minutes_balance: string;
  lines_purchased: number;
  agent_greeting: string | null;
  agent_instructions: string | null;
}

const settingsSchema = z.object({
  greeting: z.string().trim().min(1).max(300),
  instructions: z.string().trim().min(1).max(4000),
});

/** What the customer saved, or a starting point they can edit. */
function agentSetup(org: Org) {
  return {
    greeting: org.agent_greeting ?? `Hello, thank you for calling ${org.name}. How can I help you?`,
    instructions:
      org.agent_instructions ??
      [
        `You are a friendly, professional receptionist for ${org.name}.`,
        '- Answer common questions about our services.',
        '- Help callers request an appointment: ask for their name and a preferred time.',
        '- Keep answers short and clear.',
        '- If you do not know something, say someone will call back.',
      ].join('\n'),
  };
}

export function registerAgentRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  const { OMNIDIMENSION_API_KEY: apiKey, OMNIDIMENSION_BASE_URL: baseUrl } = deps.config;
  const sdkDir = dirname(createRequire(import.meta.url).resolve('@omnidim-ai/client'));
  const sdk = readFileSync(join(sdkDir, 'index.global.js'), 'utf-8');
  // Remembers each customer's agent and the setup it was last given.
  const agents = new Map<string, { id: number; setup: string }>();

  app.get('/vendor/omnidim.js', async (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').send(sdk),
  );

  async function customerOrg(request: FastifyRequest) {
    const session = await findSession(deps.db, request, 'customer');
    const { rows } = await deps.db.query<Org>(
      `SELECT o.id, o.name, u.email, o.minutes_balance, o.lines_purchased, o.agent_greeting, o.agent_instructions
       FROM organizations o JOIN users u ON u.org_id = o.id WHERE u.id = $1`,
      [session?.user_id ?? ''],
    );
    return rows[0];
  }

  async function omni<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`OmniDimension ${method} ${path} failed (${res.status}): ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  // Each customer gets their own agent. The email hash keeps it theirs, even across restarts
  // and when two companies share a name, without sending the email to the provider.
  async function prepareAgent(org: Org) {
    const { greeting, instructions } = agentSetup(org);
    const config = {
      welcome_message: greeting,
      context_breakdown: [{ title: 'Instructions', body: instructions }],
    };
    const setup = JSON.stringify(config);
    const known = agents.get(org.id);
    if (known?.setup === setup) return known.id;

    const tag = createHash('sha256').update(org.email).digest('hex').slice(0, 8);
    const name = `Tringflow demo: ${org.name} #${tag}`;
    let id = known?.id;
    if (!id) {
      const { bots } = await omni<{ bots: { id: number; name: string }[] }>('/agents?pagesize=100');
      id = bots.find((agent) => agent.name === name)?.id;
    }
    if (id) {
      await omni(`/agents/${id}`, 'PUT', config);
    } else {
      id = (await omni<{ id: number }>('/agents/create', 'POST', { name, ...config })).id;
    }
    agents.set(org.id, { id, setup });
    return id;
  }

  app.get('/agent/settings', async (request, reply) => {
    const org = await customerOrg(request);
    if (!org) return reply.status(401).send({ error: 'Login required' });
    return agentSetup(org);
  });

  app.put('/agent/settings', async (request, reply) => {
    const org = await customerOrg(request);
    if (!org) return reply.status(401).send({ error: 'Login required' });
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Fill in both the greeting and instructions' });

    // The agent picks these up when the next call starts.
    await deps.db.query('UPDATE organizations SET agent_greeting = $1, agent_instructions = $2 WHERE id = $3', [
      parsed.data.greeting,
      parsed.data.instructions,
      org.id,
    ]);
    return parsed.data;
  });

  app.post('/agent/session', async (request, reply) => {
    const org = await customerOrg(request);
    if (!org) return reply.status(401).send({ error: 'Login required' });
    if (!apiKey) return reply.status(503).send({ error: 'The voice agent is not connected' });
    if (org.lines_purchased < 1 || Number(org.minutes_balance) <= 0) {
      return reply.status(403).send({ error: 'You need a call line and minutes first' });
    }

    try {
      const agentId = await prepareAgent(org);
      const { ws_url } = await omni<{ ws_url: string }>('/sessions/create', 'POST', {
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
