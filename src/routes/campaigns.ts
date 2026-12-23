import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { ProviderRequestError } from '../omnidimension/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { idempotencySchema, installVoiceScope, paginationSchema, providerIdSchema } from './voice-scope.js';

const variableKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  .refine((name) => !['phone_number', 'constructor', 'prototype'].includes(name));
const variablesSchema = z.record(variableKey, z.union([z.string().max(1000), z.number().finite(), z.boolean()]))
  .refine((variables) => Object.keys(variables).length <= 30).default({});
const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120), agentId: providerIdSchema, numberId: providerIdSchema,
  concurrency: z.number().int().min(1).max(10000),
  contacts: z.array(z.object({ phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/), variables: variablesSchema }).strict()).min(1).max(1000),
}).strict();

interface CampaignCreation {
  id: string;
  fingerprint: string;
  state: 'pending' | 'created' | 'failed' | 'unknown';
  provider_campaign_id: string | null;
}

function creationView(creation: CampaignCreation) {
  return { creationId: creation.id, campaignId: creation.provider_campaign_id, status: creation.state };
}

export function registerCampaignRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db);

    routes.post('/campaigns', { bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
      const input = campaignSchema.safeParse(request.body);
      const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
      if (!input.success || !key.success) return reply.status(400).send({ error: 'Valid campaign details and Idempotency-Key are required' });
      const account = request.agentAccount!;
      const settings = input.data;
      const normalized = { ...settings, contacts: settings.contacts.map((contact) => ({ ...contact,
        variables: Object.fromEntries(Object.entries(contact.variables).sort(([left], [right]) => left.localeCompare(right))) })) };
      const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
      const findCreation = async () => (await deps.db.query<CampaignCreation>(
        'SELECT id, fingerprint, state, provider_campaign_id FROM campaign_creations WHERE org_id = $1 AND idempotency_key = $2',
        [account.orgId, key.data],
      )).rows[0];
      const replay = (creation: CampaignCreation) => creation.fingerprint !== fingerprint
        ? reply.status(409).send({ error: 'Idempotency key was used for another campaign' })
        : reply.status(creation.state === 'pending' ? 202 : 200).send(creationView(creation));
      const existing = await findCreation();
      if (existing) return replay(existing);
      if (settings.concurrency > account.linesPurchased) return reply.status(402).send({ error: 'Campaign concurrency exceeds purchased lines' });
      if (!await deps.omni.getAgent(account, settings.agentId)) return reply.status(404).send({ error: 'Agent not found' });
      let numberFound = false;
      for (let page = 1; !numberFound; page++) {
        const numbers = await deps.omni.listPhoneNumbers(account, page, 150);
        numberFound = numbers.some((number) => number.id === settings.numberId);
        if (numbers.length < 150) break;
      }
      if (!numberFound) return reply.status(404).send({ error: 'Phone number not found' });
      const id = randomUUID();
      const claim = await deps.db.query(`INSERT INTO campaign_creations (id, org_id, idempotency_key, fingerprint, state)
        VALUES ($1,$2,$3,$4,'pending') ON CONFLICT (org_id, idempotency_key) DO NOTHING RETURNING id`, [id, account.orgId, key.data, fingerprint]);
      if (!claim.rows.length) return replay(await findCreation());
      try {
        const created = await deps.omni.createCampaign(account, settings);
        await deps.db.query("UPDATE campaign_creations SET state = 'created', provider_campaign_id = $1 WHERE id = $2", [created.id, id]);
        return reply.status(201).send(creationView(await findCreation()));
      } catch (error) {
        const state = error instanceof ProviderRequestError && [400, 401, 403, 404, 422].includes(error.status) ? 'failed' : 'unknown';
        await deps.db.query('UPDATE campaign_creations SET state = $1 WHERE id = $2', [state, id]);
        throw error;
      }
    });

    routes.get('/campaigns', async (request, reply) => {
      const input = paginationSchema.safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Invalid pagination' });
      return { ...await deps.omni.listCampaigns(request.agentAccount!, input.data.page, input.data.pageSize), ...input.data };
    });

    routes.get<{ Params: { creationId: string } }>('/campaigns/creations/:creationId', async (request, reply) => {
      const { rows } = await deps.db.query<CampaignCreation>('SELECT id, fingerprint, state, provider_campaign_id FROM campaign_creations WHERE org_id = $1 AND id = $2',
        [request.agentAccount!.orgId, request.params.creationId]);
      if (!rows[0]) return reply.status(404).send({ error: 'Campaign creation not found' });
      return creationView(rows[0]);
    });

    routes.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.campaignId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid campaign ID' });
      const campaign = await deps.omni.getCampaign(request.agentAccount!, id.data);
      if (!campaign) return reply.status(404).send({ error: 'Campaign not found' });
      return campaign;
    });

    routes.post<{ Params: { campaignId: string } }>('/campaigns/:campaignId/actions', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.campaignId);
      const input = z.object({ action: z.enum(['start', 'pause', 'resume']) }).strict().safeParse(request.body);
      if (!id.success || !input.success) return reply.status(400).send({ error: 'Invalid campaign ID or action' });
      const account = request.agentAccount!;
      const campaign = await deps.omni.getCampaign(account, id.data);
      if (!campaign) return reply.status(404).send({ error: 'Campaign not found' });
      const action = input.data.action;
      const target = action === 'pause' ? 'paused' : 'in_progress';
      if (campaign.status === target) return { id: id.data, status: target };
      const expected = { start: 'draft', pause: 'in_progress', resume: 'paused' }[action];
      if (campaign.status !== expected) return reply.status(409).send({ error: 'Invalid campaign status transition' });
      if (action !== 'pause' && (campaign.concurrency > account.linesPurchased || Number(account.minutesBalance) <= 0)) {
        return reply.status(402).send({ error: 'Purchased lines and available minutes are required to run this campaign' });
      }
      return { id: id.data, status: await deps.omni.changeCampaign(account, id.data, action) };
    });

    routes.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/progress', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.campaignId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid campaign ID' });
      if (!await deps.omni.getCampaign(request.agentAccount!, id.data)) return reply.status(404).send({ error: 'Campaign not found' });
      return deps.omni.getCampaignProgress(request.agentAccount!, id.data);
    });

    routes.get<{ Params: { campaignId: string } }>('/campaigns/:campaignId/contacts', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.campaignId);
      const query = z.object({ pageSize: z.coerce.number().int().min(1).max(150).default(30), cursor: z.string().min(1).max(2000).optional() }).safeParse(request.query);
      if (!id.success || !query.success) return reply.status(400).send({ error: 'Invalid campaign ID or pagination' });
      const account = request.agentAccount!;
      if (!await deps.omni.getCampaign(account, id.data)) return reply.status(404).send({ error: 'Campaign not found' });
      return deps.omni.listCampaignContacts(account, id.data, query.data.pageSize, query.data.cursor);
    });
  });
}
