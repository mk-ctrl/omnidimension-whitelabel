import { z } from 'zod';
import type { Campaign } from './types.js';

const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const count = z.number().int().nonnegative();
const campaign = z.object({
  id, user_id: id, name: z.string(), bot_id: id, status: z.string(),
  concurrent_call_limit: count, total_calls: count, completed_calls: count,
});

export const campaignListSchema = z.object({ status: z.literal('success'), records: z.array(campaign), total_records: count });
export const campaignDetailSchema = z.object({ status: z.literal('success'), details: campaign });
export const campaignCreateSchema = z.object({ status: z.literal('success'), id, current_status: z.string() });
export const campaignActionSchema = z.object({ status: z.literal('success'), current_status: z.string() });
export const campaignProgressSchema = z.object({
  status: z.literal('success'), bulk_call_id: id, campaign_status: z.string(), summary: z.object({
    total_contacts: count, queued: count, in_progress: count, completed: count, failed: count, busy: count, no_answer: count,
  }),
});

const optionalText = z.union([z.string(), z.null(), z.literal(false)]).optional();
export const campaignContactsSchema = z.object({ status: z.literal('success'), bulk_call_id: id,
  records: z.array(z.object({ id, to_number: z.string(), from_number: optionalText, call_status: z.string(),
    interaction_status: optionalText, dispatched_at: optionalText, retry_attempt: count,
    call: z.object({ recording_id: id, duration_seconds: count }).nullable(),
  })), next_cursor: z.string().nullable(), has_more: z.boolean(),
});

export function mapCampaign(value: z.infer<typeof campaign>): Campaign {
  return { id: value.id, name: value.name, agentId: value.bot_id, status: value.status,
    concurrency: value.concurrent_call_limit, totalCalls: value.total_calls, completedCalls: value.completed_calls };
}
