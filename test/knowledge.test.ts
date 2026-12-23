import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';

describe('Knowledge library and voice catalog', () => {
  it('uploads once, attaches tenant-owned files, and removes deleted attachments', async () => {
    const { app, worker, omni } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: {
        companyName: 'Knowledge test', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: 'a-long-knowledge-password',
      } })).json();
      const first = await signup('first@knowledge.test');
      const second = await signup('second@knowledge.test');
      await worker.runOnce(); await worker.runOnce();
      const headers = (token: string, key?: string) => ({ authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) });
      const own = headers(first.accessToken);
      const other = headers(second.accessToken);
      const pdf = Buffer.from('%PDF-1.7\n%%EOF');
      const upload = (key: string, content = pdf) => app.inject({ method: 'POST', url: '/knowledge/files?filename=guide.pdf',
        headers: { ...headers(first.accessToken, key), 'content-type': 'application/pdf' }, payload: content });
      const realUpload = omni.uploadKnowledgeFile.bind(omni);
      const spy = vi.spyOn(omni, 'uploadKnowledgeFile');
      expect((await upload('bad', Buffer.from('invalid'))).statusCode).toBe(400);
      const [one, two] = await Promise.all([upload('upload'), upload('upload')]);
      expect([one.statusCode, two.statusCode]).toContain(201);
      expect(spy).toHaveBeenCalledTimes(1);
      const created = (await upload('upload')).json();
      expect(created).toMatchObject({ status: 'uploaded' });
      expect((await upload('upload', Buffer.concat([pdf, Buffer.from('different')]))).statusCode).toBe(409);
      expect((await app.inject({ method: 'GET', url: '/knowledge/files', headers: other })).json().files).toEqual([]);
      expect((await app.inject({ method: 'GET', url: `/knowledge/uploads/${created.uploadId}`, headers: other })).statusCode).toBe(404);
      const agent = (await app.inject({ method: 'POST', url: '/agents', headers: headers(first.accessToken, 'agent'), payload: {
        name: 'Reception', instructions: [{ title: 'Purpose', body: 'Help callers.', enabled: true }],
      } })).json();
      const attach = (action: 'attach' | 'detach', auth = own) => app.inject({ method: 'POST', url: `/agents/${agent.id}/knowledge/${created.fileId}`, headers: auth, payload: { action } });
      const detail = () => app.inject({ method: 'GET', url: `/agents/${agent.id}`, headers: own });
      expect((await attach('attach', other)).statusCode).toBe(404);
      expect((await attach('attach')).statusCode).toBe(204);
      expect((await detail()).json().knowledgeFileIds).toEqual([created.fileId]);
      expect((await attach('detach')).statusCode).toBe(204);
      expect((await detail()).json().knowledgeFileIds).toEqual([]);
      expect((await attach('attach')).statusCode).toBe(204);
      expect((await app.inject({ method: 'DELETE', url: `/knowledge/files/${created.fileId}`, headers: other })).statusCode).toBe(404);
      expect((await app.inject({ method: 'DELETE', url: `/knowledge/files/${created.fileId}`, headers: own })).statusCode).toBe(204);
      expect((await detail()).json().knowledgeFileIds).toEqual([]);
      spy.mockImplementationOnce(async (...args) => { await realUpload(...args); throw new Error('Response lost'); });
      expect((await upload('uncertain')).statusCode).toBe(502);
      expect((await upload('uncertain')).json().status).toBe('unknown');
      expect(spy).toHaveBeenCalledTimes(2);
      expect((await app.inject({ method: 'GET', url: '/catalog/voices?provider=deepgram', headers: own })).json()).toMatchObject({ total: 1, voices: [{ provider: 'deepgram' }] });
    } finally { await app.close(); }
  });

  it('uses the provider child scope and omits temporary storage URLs', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const file = { id: 5, name: 'guide.pdf', file_size: 14, mime_type: 'application/pdf', upload_status: 'uploaded',
      upload_date: '2026-12-01', user_id: 11, organization_id: 13, download_url: 'https://example.test/private?token=secret' };
    try {
      const client = new HttpOmniDimensionClient('https://example.test/api/v1', 'test');
      const account = { userId: '11', organizationId: '13' };
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, file })));
      const data = Buffer.from('%PDF-1.7\n%%EOF');
      expect(await client.uploadKnowledgeFile(account, 'guide.pdf', data)).toEqual({ id: '5', name: 'guide.pdf', sizeBytes: 14,
        mimeType: 'application/pdf', status: 'uploaded', uploadedAt: '2026-12-01' });
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ user_id: 11, filename: 'guide.pdf', file: data.toString('base64') });
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, files: [{ ...file, organization_id: 99 }] })));
      await expect(client.listKnowledgeFiles(account)).rejects.toThrow('Unexpected knowledge file ownership');
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true })));
      await client.changeKnowledgeAttachment(account, '7', '5', 'attach', 'Use when asked');
      expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ user_id: 11, agent_id: 7, file_ids: [5], when_to_use: 'Use when asked' });
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ voices: [{ id: 1, name: 'aura-luna-en', display_name: 'Luna', service: 'deepgram', tags: ['English'] }], total: 1 })));
      expect(await client.listCatalogVoices(1, 30, 'deepgram')).toMatchObject({ total: 1, voices: [{ name: 'aura-luna-en', provider: 'deepgram' }] });
    } finally { fetch.mockRestore(); }
  });
});
