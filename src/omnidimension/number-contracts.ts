import { z } from 'zod';
import type { OwnedNumber, VerificationStatus } from './types.js';

const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const optionalText = z.union([z.string(), z.literal(false), z.null()]).optional();
const region = z.enum(['IN', 'US']);

export const ownedNumbersSchema = z.object({
  success: z.literal(true),
  phone_numbers: z.array(z.object({
    id, user_id: id, name: optionalText, phone_number: z.string(),
    location: optionalText, active_bot_id: z.union([id, z.literal(false), z.literal(0), z.null()]).optional(),
    number_source: optionalText, expiry_date: optionalText,
  })),
});

export function mapOwnedNumber(row: z.infer<typeof ownedNumbersSchema>['phone_numbers'][number]): OwnedNumber {
  return { id: row.id, name: row.name || row.phone_number, phoneNumber: row.phone_number,
    region: row.location || null, agentId: row.active_bot_id || null, source: row.number_source || null, expiresAt: row.expiry_date || null };
}

export const numberSearchSchema = z.object({
  success: z.literal(true), region, carrier: z.string(),
  numbers: z.array(z.object({ phone_number: z.string(), monthly_rental_usd: z.number().nonnegative(), validity_days: z.number().int().positive(), kyc_required: z.boolean() })),
  total: z.number().int().nonnegative(),
});

export const numberPurchaseSchema = z.object({
  success: z.literal(true), order_id: id, phone_number: z.string(), amount: z.number().nonnegative(), status: z.literal('completed'),
});

export const numberAttachmentSchema = z.object({ phone_number_id: id });

export const verificationStatusSchema = z.object({
  success: z.literal(true), user_id: id,
  regions: z.array(z.object({ region, carrier: z.string(), carrier_label: z.string(), kyc_required: z.boolean(),
    can_purchase: z.boolean(), status: z.string(), next_step: optionalText, review_status: optionalText })),
});

export function mapVerification(row: z.infer<typeof verificationStatusSchema>['regions'][number]): VerificationStatus {
  return { region: row.region, carrier: row.carrier, label: row.carrier_label, required: row.kyc_required,
    canPurchase: row.can_purchase, status: row.status, nextStep: row.next_step || null, reviewStatus: row.review_status || null };
}
