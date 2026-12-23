import { z } from 'zod';
import type { KnowledgeFile } from './types.js';

const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const fileSchema = z.object({ id, name: z.string(), file_size: z.number().int().nonnegative(), mime_type: z.string(), upload_status: z.string(),
  upload_date: z.string().nullable().optional(), user_id: id, organization_id: id });
export const knowledgeListSchema = z.object({ success: z.literal(true), files: z.array(fileSchema) });
export const knowledgeUploadSchema = z.object({ success: z.literal(true), file: fileSchema });
export const knowledgeActionSchema = z.object({ success: z.literal(true) });
export const voiceCatalogSchema = z.object({ voices: z.array(z.object({ id: id.nullable().optional(), name: z.string(),
  display_name: z.string().nullish(), service: z.string(), tags: z.array(z.string()).nullish() })), total: z.number().int().nonnegative() });

export function mapKnowledgeFile(file: z.infer<typeof fileSchema>): KnowledgeFile {
  return { id: file.id, name: file.name, sizeBytes: file.file_size, mimeType: file.mime_type, status: file.upload_status,
    uploadedAt: file.upload_date ?? null };
}
