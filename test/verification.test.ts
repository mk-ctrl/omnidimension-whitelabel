import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { HttpOmniDimensionClient } from '../src/omnidimension/client.js';

describe('Carrier verification', () => {
  it('follows carrier steps, validates fields and documents, and isolates verification state', async () => {
    const { app, worker, omni } = await buildApp({ config: loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true',
      KYC_RETURN_URL: 'https://tringflow.test/verification' }) });
    try {
      const signup = async (email: string) => (await app.inject({ method: 'POST', url: '/orgs/signup', payload: { companyName: 'Verify test',
        country: 'IN', currency: 'INR', ownerEmail: email, ownerPassword: 'a-long-verification-password' } })).json();
      const first = await signup('first@verification.test');
      const second = await signup('second@verification.test');
      await worker.runOnce(); await worker.runOnce();
      const auth = (token: string) => ({ authorization: `Bearer ${token}` });
      const carrier = { region: 'IN', carrier: 'carrier-2-new' };
      const query = 'region=IN&carrier=carrier-2-new';
      const status = async (token: string) => (await app.inject({ method: 'GET', url: '/numbers/verification', headers: auth(token) })).json()
        .carriers.find((item: { carrier: string }) => item.carrier === carrier.carrier);
      const requirements = await app.inject({ method: 'GET', url: `/numbers/verification/requirements?${query}`, headers: auth(first.accessToken) });
      expect(requirements.statusCode).toBe(200);
      expect(requirements.headers['cache-control']).toBe('no-store');
      expect(requirements.json().steps).toContainEqual(expect.objectContaining({ step: 'upload-pan', method: 'upload' }));
      const submit = (step: string, fields: Record<string, string> = {}, token = first.accessToken) => app.inject({ method: 'POST',
        url: `/numbers/verification/${step}`, headers: auth(token), payload: { ...carrier, fields } });
      const upload = (step: string, payload: Buffer, type: string) => app.inject({ method: 'POST',
        url: `/numbers/verification/${step}/document?${query}`, headers: { ...auth(first.accessToken), 'content-type': type }, payload });
      expect(await status(first.accessToken)).toMatchObject({ canPurchase: false, nextStep: 'register' });
      expect((await submit('register', { name: 'Test', user_id: '123' })).statusCode).toBe(400);
      expect((await submit('register', { name: 'Test' })).statusCode).toBe(400);
      expect((await submit('verify-pan', { pan: 'TEST', pan_holder_name: 'Test' })).statusCode).toBe(409);
      expect((await submit('register', { name: 'Test', email: 'test@example.test', phone: '+91115550100', state: 'Test', district: 'Test', pincode: '123456' })).json())
        .toMatchObject({ nextStep: 'verify-pan' });
      expect(await status(second.accessToken)).toMatchObject({ canPurchase: false, nextStep: 'register' });
      expect((await submit('verify-pan', { pan: 'TEST', pan_holder_name: 'Test' })).json()).toMatchObject({ nextStep: 'upload-pan' });
      expect((await submit('upload-pan')).statusCode).toBe(400);
      expect((await upload('upload-pan', Buffer.from('invalid'), 'application/pdf')).statusCode).toBe(400);
      expect((await upload('upload-pan', Buffer.from('%PDF-1.7\n%%EOF'), 'application/pdf')).json()).toMatchObject({ nextStep: 'verify-aadhaar' });
      const submitSpy = vi.spyOn(omni, 'submitVerificationStep');
      expect((await submit('verify-aadhaar', { return_url: 'https://malicious.test' })).statusCode).toBe(400);
      const redirect = await submit('verify-aadhaar');
      expect(redirect.json()).toMatchObject({ nextStep: 'aadhaar-status', pollStep: 'aadhaar-status' });
      expect(redirect.headers['cache-control']).toBe('no-store');
      expect(submitSpy.mock.calls[0][4]).toEqual({ return_url: 'https://tringflow.test/verification' });
      expect((await submit('aadhaar-status')).json()).toMatchObject({ nextStep: 'upload-aadhaar' });
      expect((await upload('upload-aadhaar', Buffer.from('%PDF-1.7\n%%EOF'), 'application/pdf')).json()).toMatchObject({ nextStep: 'confirm' });
      expect((await submit('confirm')).json()).toMatchObject({ status: 'completed', nextStep: null });
      expect(await status(first.accessToken)).toMatchObject({ canPurchase: true, nextStep: null });
      expect(await status(second.accessToken)).toMatchObject({ canPurchase: false, nextStep: 'register' });
    } finally { await app.close(); }
  });

  it('maps provider requirements and sends scoped multipart documents', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const client = new HttpOmniDimensionClient('https://example.test/api/v1', 'test');
      const account = { userId: '11', organizationId: '13' };
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, region: 'IN', steps: [
        { step: 'register', required: ['name'], method: 'submit', choices: {}, required_if: { business_name: { account_type: 'business' } } },
        { step: 'upload-pan', method: 'upload', document: { field: 'document' } },
      ] })));
      expect(await client.getVerificationRequirements('IN', 'carrier-2-new')).toMatchObject([{ step: 'register', required: ['name'],
        requiredIf: { business_name: { account_type: 'business' } } }, { step: 'upload-pan', method: 'upload' }]);
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, status: 'uploaded', next_step: 'verify-aadhaar' })));
      expect(await client.uploadVerificationDocument(account, 'IN', 'carrier-2-new', 'upload-pan', new Blob(['%PDF-1.7']), 'document.pdf'))
        .toMatchObject({ success: true, nextStep: 'verify-aadhaar' });
      const request = fetch.mock.calls[1][1];
      expect(new Headers(request?.headers).has('Content-Type')).toBe(false);
      const form = request?.body as FormData;
      expect(form.get('user_id')).toBe('11');
      expect(form.get('region')).toBe('IN');
      expect(form.get('carrier')).toBe('carrier-2-new');
      expect((form.get('document') as File).name).toBe('document.pdf');
    } finally { fetch.mockRestore(); }
  });
});
