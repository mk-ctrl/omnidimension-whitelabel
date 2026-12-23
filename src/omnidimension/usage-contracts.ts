import { z } from 'zod';
import type { OrganizationUsage } from './types.js';

export const usageSchema = z.object({ organization_id: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String),
  date_from: z.iso.date(), date_to: z.iso.date(), timezone: z.string(), currency: z.literal('USD'), balance: z.number().finite(),
  calls: z.number().int().nonnegative(), summary: z.object({
    voice_ai: z.object({ minutes: z.number().nonnegative() }).optional(),
    telephony: z.object({ minutes: z.number().nonnegative() }).optional(),
    total_amount: z.number().finite().optional(),
  }),
});

export function mapUsage(usage: z.infer<typeof usageSchema>): OrganizationUsage {
  return { dateFrom: usage.date_from, dateTo: usage.date_to, timezone: usage.timezone, currency: usage.currency,
    balanceUsd: usage.balance, calls: usage.calls, voiceMinutes: usage.summary.voice_ai?.minutes ?? null,
    telephonyMinutes: usage.summary.telephony?.minutes ?? null, totalSpendUsd: usage.summary.total_amount ?? null };
}
