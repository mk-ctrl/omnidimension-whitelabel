import { z } from 'zod';
import type { VerificationStep, VerificationStepResult } from './types.js';

const field = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const step = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const details = z.record(z.string(), z.unknown());
const optionalDetails = details.optional();
export const verificationRequirementsSchema = z.object({ success: z.literal(true), region: z.enum(['IN', 'US']), steps: z.array(z.object({
  step, method: z.enum(['submit', 'otp', 'redirect', 'upload']).default('submit'), required: z.array(field).default([]),
  optional: z.array(field).default([]), choices: optionalDetails, patterns: optionalDetails, required_if: optionalDetails,
  cooldown: z.union([z.number().nonnegative(), z.boolean()]).optional(), document: optionalDetails,
})) });

export function mapVerificationStep(value: z.infer<typeof verificationRequirementsSchema>['steps'][number]): VerificationStep {
  return { step: value.step, method: value.method, required: value.required, optional: value.optional,
    choices: value.choices, patterns: value.patterns, requiredIf: value.required_if, cooldown: value.cooldown, document: value.document };
}

const maybeText = z.string().nullable().optional();
const preview = z.object({ client: z.object({ name: maybeText, email: maybeText, mobile: maybeText, country_code: maybeText }).optional(),
  pan: z.object({ pan: maybeText, business_type: maybeText }).optional(),
  aadhar: z.object({ name: maybeText, address: maybeText }).optional(),
  gst: z.object({ gst_num: maybeText, gstin: maybeText }).optional(),
});
export const verificationStepResultSchema = z.object({ success: z.boolean(), status: z.string(), next_step: step.nullable().optional(),
  redirect_url: z.string().url().refine((url) => new URL(url).protocol === 'https:').nullable().optional(),
  poll_step: step.nullable().optional(), preview: preview.optional(),
});

export function mapVerificationStepResult(value: z.infer<typeof verificationStepResultSchema>): VerificationStepResult {
  return { success: value.success, status: value.status, nextStep: value.next_step ?? null,
    redirectUrl: value.redirect_url ?? null, pollStep: value.poll_step ?? null, preview: value.preview ?? null };
}
