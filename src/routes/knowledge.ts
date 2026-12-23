import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbClient } from '../db/client.js';
import { ProviderRequestError } from '../omnidimension/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { idempotencySchema, installVoiceScope, providerIdSchema } from './voice-scope.js';

const maxBytes = 10 * 1024 * 1024;
const filename = z.string().trim().min(5).max(180).refine((name) => !/[\\/:\x00-\x1f]/.test(name) && /\.pdf$/i.test(name));
const catalogQuery = z.object({ provider: z.enum(['eleven_labs', 'google', 'deepgram', 'cartesia', 'sarvam']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30) });

interface Upload {
  id: string;
  fingerprint: string;
  state: string;
  provider_file_id: string | null;
}
const uploadColumns = `id, fingerprint, provider_file_id, CASE WHEN state = 'pending' AND created_at < NOW() - INTERVAL '60 seconds' THEN 'unknown' ELSE state END AS state`;
const uploadView = (upload: Upload) => ({ uploadId: upload.id, fileId: upload.provider_file_id, status: upload.state });

export function registerKnowledgeRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db);
    routes.addContentTypeParser('application/pdf', { parseAs: 'buffer', bodyLimit: maxBytes }, (_request, body, done) => done(null, body));

    routes.get('/catalog/voices', async (request, reply) => {
      const query = catalogQuery.safeParse(request.query);
      if (!query.success) return reply.status(400).send({ error: 'Invalid voice catalog query' });
      return { ...await deps.omni.listCatalogVoices(query.data.page, query.data.pageSize, query.data.provider), ...query.data };
    });

    routes.get('/knowledge/files', async (request) => ({ files: await deps.omni.listKnowledgeFiles(request.agentAccount!) }));

    routes.post('/knowledge/files', { bodyLimit: maxBytes }, async (request, reply) => {
      const input = z.object({ filename }).strict().safeParse(request.query);
      const key = idempotencySchema.safeParse(request.headers['idempotency-key']);
      if (!input.success || !key.success || !Buffer.isBuffer(request.body) || request.body.subarray(0, 5).toString() !== '%PDF-') {
        return reply.status(400).send({ error: 'A valid PDF, filename and Idempotency-Key are required' });
      }
      const account = request.agentAccount!;
      const fingerprint = createHash('sha256').update(input.data.filename).update('\0').update(request.body).digest('hex');
      const id = randomUUID();
      const claimed = await deps.db.query(`INSERT INTO knowledge_uploads (id, org_id, idempotency_key, fingerprint, state)
        VALUES ($1,$2,$3,$4,'pending') ON CONFLICT (org_id, idempotency_key) DO NOTHING RETURNING id`, [id, account.orgId, key.data, fingerprint]);
      const find = async () => (await deps.db.query<Upload>(`SELECT ${uploadColumns} FROM knowledge_uploads WHERE org_id = $1 AND idempotency_key = $2`, [account.orgId, key.data])).rows[0];
      if (!claimed.rows.length) {
        const existing = await find();
        if (existing.fingerprint !== fingerprint) return reply.status(409).send({ error: 'Idempotency key was used for a different file' });
        return reply.status(existing.state === 'pending' ? 202 : 200).send(uploadView(existing));
      }
      try {
        const uploaded = await deps.omni.uploadKnowledgeFile(account, input.data.filename, request.body);
        await deps.db.query("UPDATE knowledge_uploads SET state = 'uploaded', provider_file_id = $1 WHERE id = $2", [uploaded.id, id]);
        return reply.status(201).send(uploadView(await find()));
      } catch (error) {
        const state = error instanceof ProviderRequestError && [400, 401, 403, 404, 422].includes(error.status) ? 'failed' : 'unknown';
        await deps.db.query('UPDATE knowledge_uploads SET state = $1 WHERE id = $2', [state, id]);
        throw error;
      }
    });

    routes.get<{ Params: { uploadId: string } }>('/knowledge/uploads/:uploadId', async (request, reply) => {
      const { rows } = await deps.db.query<Upload>(`SELECT ${uploadColumns} FROM knowledge_uploads WHERE org_id = $1 AND id = $2`, [request.agentAccount!.orgId, request.params.uploadId]);
      if (!rows[0]) return reply.status(404).send({ error: 'Upload not found' });
      return uploadView(rows[0]);
    });

    routes.delete<{ Params: { fileId: string } }>('/knowledge/files/:fileId', async (request, reply) => {
      const id = providerIdSchema.safeParse(request.params.fileId);
      if (!id.success) return reply.status(400).send({ error: 'Invalid file ID' });
      const account = request.agentAccount!;
      if (!(await deps.omni.listKnowledgeFiles(account)).some((file) => file.id === id.data)) return reply.status(404).send({ error: 'File not found' });
      await deps.omni.deleteKnowledgeFile(account, id.data);
      return reply.status(204).send();
    });

    routes.post<{ Params: { agentId: string; fileId: string } }>('/agents/:agentId/knowledge/:fileId', async (request, reply) => {
      const ids = z.object({ agentId: providerIdSchema, fileId: providerIdSchema }).safeParse(request.params);
      const input = z.object({ action: z.enum(['attach', 'detach']), whenToUse: z.string().trim().min(1).max(2000).optional() }).strict().safeParse(request.body);
      if (!ids.success || !input.success || (input.data.action === 'detach' && input.data.whenToUse)) return reply.status(400).send({ error: 'Invalid file, agent or action' });
      const account = request.agentAccount!;
      const { agentId, fileId } = ids.data;
      const agent = await deps.omni.getAgent(account, agentId);
      if (!agent || !(await deps.omni.listKnowledgeFiles(account)).some((file) => file.id === fileId)) return reply.status(404).send({ error: 'File or agent not found' });
      await deps.omni.changeKnowledgeAttachment(account, agentId, fileId, input.data.action, input.data.whenToUse);
      return reply.status(204).send();
    });
  });
}
