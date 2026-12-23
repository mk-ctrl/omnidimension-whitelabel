import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { installVoiceScope } from './voice-scope.js';

const maxDocumentBytes = 10 * 1024 * 1024;
const carrierSchema = z.object({ region: z.enum(['IN', 'US']), carrier: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/) }).strict();
const stepName = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const stepInput = carrierSchema.extend({ fields: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.string().max(2000))
  .refine((fields) => Object.keys(fields).length <= 40).default({}) });
const documentTypes = ['application/pdf', 'image/png', 'image/jpeg'];

function documentFilename(content: Buffer, type: string) {
  if (type === 'application/pdf' && content.subarray(0, 5).toString() === '%PDF-') return 'document.pdf';
  if (type === 'image/png' && content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'document.png';
  if (type === 'image/jpeg' && content.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'document.jpg';
  return null;
}

function verificationReturnUrl(config: AppConfig) {
  if (!config.KYC_RETURN_URL) return null;
  const url = new URL(config.KYC_RETURN_URL);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash && url.href.length <= 2000 ? url.href : null;
}

export function registerVerificationRoutes(app: FastifyInstance, deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig }) {
  app.register(async (routes) => {
    installVoiceScope(routes, deps.db, true);
    routes.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });
    routes.addContentTypeParser(documentTypes, { parseAs: 'buffer', bodyLimit: maxDocumentBytes }, (_request, body, done) => done(null, body));

    routes.get('/numbers/verification/requirements', async (request, reply) => {
      const input = carrierSchema.safeParse(request.query);
      if (!input.success) return reply.status(400).send({ error: 'Valid region and carrier are required' });
      const steps = await deps.omni.getVerificationRequirements(input.data.region, input.data.carrier);
      return { ...input.data, steps };
    });

    routes.post<{ Params: { step: string } }>('/numbers/verification/:step', async (request, reply) => {
      const step = stepName.safeParse(request.params.step);
      const input = stepInput.safeParse(request.body);
      if (!step.success || !input.success) return reply.status(400).send({ error: 'Valid region, carrier and fields are required' });
      const { region, carrier, fields } = input.data;
      const requirements = await deps.omni.getVerificationRequirements(region, carrier);
      const requirement = requirements.find((item) => item.step === step.data);
      if (!requirement) return reply.status(404).send({ error: 'Verification step not found' });
      if (requirement.method === 'upload') return reply.status(400).send({ error: 'Use the document upload endpoint' });
      const accepted = new Set([...requirement.required, ...requirement.optional, ...Object.keys(requirement.requiredIf ?? {})]);
      if (Object.keys(fields).some((key) => !accepted.has(key) || ['user_id', 'region', 'carrier', 'return_url'].includes(key))) {
        return reply.status(400).send({ error: 'Unexpected verification field' });
      }
      if (requirement.method === 'redirect') {
        const returnUrl = verificationReturnUrl(deps.config);
        if (!returnUrl) return reply.status(503).send({ error: 'Verification return page is not configured' });
        fields.return_url = returnUrl;
      }
      if (requirement.required.some((key) => !fields[key]?.trim())) return reply.status(400).send({ error: 'Required verification fields are missing' });
      const result = await deps.omni.submitVerificationStep(request.agentAccount!, region, carrier, step.data, fields);
      return reply.status(result.success ? 200 : 422).send(result);
    });

    routes.post<{ Params: { step: string } }>('/numbers/verification/:step/document', { bodyLimit: maxDocumentBytes }, async (request, reply) => {
      const step = stepName.safeParse(request.params.step);
      const input = carrierSchema.safeParse(request.query);
      if (!step.success || !input.success) return reply.status(400).send({ error: 'Valid region, carrier and step are required' });
      const type = request.headers['content-type']?.split(';')[0] ?? '';
      if (!Buffer.isBuffer(request.body)) return reply.status(415).send({ error: 'PDF, PNG or JPEG document is required' });
      const filename = documentFilename(request.body, type);
      if (!filename || request.body.length > maxDocumentBytes) return reply.status(400).send({ error: 'Invalid verification document' });
      const { region, carrier } = input.data;
      const requirements = await deps.omni.getVerificationRequirements(region, carrier);
      if (!requirements.some((item) => item.step === step.data && item.method === 'upload')) return reply.status(400).send({ error: 'Step does not accept a document' });
      const document = new Blob([new Uint8Array(request.body)], { type });
      const result = await deps.omni.uploadVerificationDocument(request.agentAccount!, region, carrier, step.data, document, filename);
      return reply.status(result.success ? 200 : 422).send(result);
    });
  });
}
