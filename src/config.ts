import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().optional(),
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  OMNIDIMENSION_MOCK: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  OMNIDIMENSION_BASE_URL: z.string().default('https://omnidim.io/api/v1'),
  OMNIDIMENSION_API_KEY: z.string().optional(),
  OMNIDIMENSION_LINE_POOL_SIZE: z.coerce.number().int().positive().default(50),
  DEFAULT_WELCOME_MINUTES: z.coerce.number().int().nonnegative().default(10),
  SELL_RATE_INR: z.coerce.number().positive().default(0.05),
  SELL_RATE_USD: z.coerce.number().positive().default(0.05),
  ACCOUNT_VALIDITY_DAYS: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().positive().optional(),
  ),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}
