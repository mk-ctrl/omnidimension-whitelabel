import { z } from 'zod';
import type { AgentDetail, AgentSettings, CallDetail, CallSummary, TestCallResult } from './types.js';

const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const optionalText = z.union([z.string(), z.literal(false), z.null()]).optional();

export function numericId(value: string): number {
  const number = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number)) throw new Error('Invalid provider identifier');
  return number;
}

export function agentRequest(settings: Partial<AgentSettings>) {
  return {
    name: settings.name,
    context_breakdown: settings.instructions?.map(({ title, body, enabled }) => ({ title, body, is_enabled: enabled })),
    welcome_message: settings.welcomeMessage,
    languages: settings.languages,
    voice: settings.voice && {
      provider: settings.voice.provider,
      voice_id: settings.voice.voiceId,
      speech_speed: settings.voice.speechSpeed,
    },
    call_type: settings.callType && (settings.callType === 'incoming' ? 'Incoming' : 'Outgoing'),
  };
}

export const agentMutationSchema = z.object({ id, name: z.string(), status: z.string() });

export const agentListSchema = z.object({
  bots: z.array(z.object({ id, name: z.string(), user_id: id, status_of_building_flow: optionalText })),
  total_records: z.number().int().nonnegative(),
});

export const agentDetailSchema = z.object({
  id,
  organization_id: id,
  name: z.string(),
  status_of_building_flow: optionalText,
  context: optionalText,
  context_breakdown: z.union([
    z.array(z.object({ context_title: z.string(), context_body: z.string(), is_enabled: z.boolean().default(true) })),
    z.literal(false), z.null(),
  ]).optional(),
  welcome_message: optionalText,
  languages: z.array(z.object({ label: z.string() })).optional(),
  language: z.array(z.string()).optional(),
  voice_provider: optionalText,
  voice_external_id: optionalText,
  speech_speed: z.number().optional(),
  call_type: optionalText,
  bot_call_type: optionalText,
  attach_file_ids: z.union([z.array(id), z.literal(false), z.null()]).optional(),
});

export function mapAgentDetail(data: z.infer<typeof agentDetailSchema>): AgentDetail {
  const instructions = Array.isArray(data.context_breakdown)
    ? data.context_breakdown.map((section) => ({ title: section.context_title, body: section.context_body, enabled: section.is_enabled }))
    : typeof data.context === 'string' && data.context
      ? [{ title: 'Instructions', body: data.context, enabled: true }]
      : [];

  const callType = data.bot_call_type || data.call_type;
  return {
    id: data.id,
    name: data.name,
    status: typeof data.status_of_building_flow === 'string' ? data.status_of_building_flow : 'unknown',
    instructions,
    welcomeMessage: data.welcome_message || '',
    languages: data.languages?.map((language) => language.label) ?? data.language ?? [],
    voice: data.voice_provider && data.voice_external_id
      ? { provider: data.voice_provider, voiceId: data.voice_external_id, speechSpeed: data.speech_speed }
      : null,
    callType: callType === 'Incoming' ? 'incoming' : callType === 'Outgoing' ? 'outgoing' : null,
    knowledgeFileIds: data.attach_file_ids || [],
  };
}

export const dispatchSchema = z.object({ success: z.literal(true), requestId: id });

export const callLogListSchema = z.object({
  call_log_data: z.array(z.object({
    call_request_id: z.union([z.object({ id: z.union([id, z.literal(0), z.literal(false), z.null()]) }), id, z.literal(0), z.literal(false), z.null()]).optional(),
    call_status: z.string(),
    call_duration_in_seconds: z.number().nonnegative().nullable().optional(),
    interactions: z.union([z.array(z.object({ user_query: optionalText, bot_response: optionalText })), z.literal(false), z.null()]).optional(),
  })),
  total_records: z.number().int().nonnegative(),
});

const callHistoryEntry = callLogListSchema.shape.call_log_data.element.extend({
  id, bot_name: optionalText, call_direction: optionalText, from_number: optionalText,
  to_number: optionalText, time_of_call: optionalText, sentiment_score: optionalText,
});

export const callHistorySchema = z.object({
  call_log_data: z.array(callHistoryEntry), total_records: z.number().int().nonnegative(),
});

export function mapCallSummary(log: z.infer<typeof callHistoryEntry>): CallSummary {
  return { id: log.id, agentName: log.bot_name || '', status: log.call_status, direction: log.call_direction || null,
    fromNumber: log.from_number || null, toNumber: log.to_number || null, startedAt: log.time_of_call || null,
    durationSeconds: log.call_duration_in_seconds ?? null };
}

export function mapCallDetail(log: z.infer<typeof callHistoryEntry>): CallDetail {
  return { ...mapCallSummary(log), transcript: mapCallResult(log).transcript, sentiment: log.sentiment_score || null };
}

export function mapCallResult(log: z.infer<typeof callLogListSchema>['call_log_data'][number]): TestCallResult {
  const transcript: TestCallResult['transcript'] = [];
  for (const turn of Array.isArray(log.interactions) ? log.interactions : []) {
    if (turn.user_query) transcript.push({ speaker: 'caller', text: turn.user_query });
    if (turn.bot_response) transcript.push({ speaker: 'agent', text: turn.bot_response });
  }
  return { status: log.call_status, durationSeconds: log.call_duration_in_seconds ?? null, transcript };
}
