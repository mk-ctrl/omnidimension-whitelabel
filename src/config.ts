import { z } from 'zod';

const optionalPrice = z.preprocess((value) => value === '' ? undefined : value, z.coerce.number().int().positive().max(99_999_999).optional());
const optionalUrl = z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional());

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().optional(),
  OMNIDIMENSION_MOCK: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  OMNIDIMENSION_BASE_URL: z.string().default('https://omnidim.io/api/v1'),
  OMNIDIMENSION_API_KEY: z.string().optional(),
  OMNIDIMENSION_LINE_POOL_SIZE: z.coerce.number().int().positive().default(50),
  DEFAULT_WELCOME_MINUTES: z.coerce.number().nonnegative().default(10),
  OMNIDIMENSION_CHILD_COST_PER_MIN: z.coerce.number().positive().max(999999).default(0.05),
  BILLING_MINUTE_PRICE_USD_MINOR: optionalPrice,
  BILLING_LINE_PRICE_USD_MINOR: optionalPrice,
  BILLING_MINUTE_PRICE_INR_MINOR: optionalPrice,
  BILLING_LINE_PRICE_INR_MINOR: optionalPrice,
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  BILLING_SUCCESS_URL: optionalUrl,
  BILLING_CANCEL_URL: optionalUrl,
  KYC_RETURN_URL: optionalUrl,
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const config = envSchema.parse(env);
  if (env.OMNIDIMENSION_MOCK === 'false' && !config.OMNIDIMENSION_API_KEY?.trim()) throw new Error('Live OmniDimension mode requires OMNIDIMENSION_API_KEY');
  if (config.NODE_ENV === 'production' && !config.DATABASE_URL) throw new Error('Production requires DATABASE_URL');
  if (config.NODE_ENV === 'production' && !config.OMNIDIMENSION_MOCK && !config.OMNIDIMENSION_API_KEY) {
    throw new Error('Production requires OMNIDIMENSION_API_KEY or explicit mock mode');
  }
  return config;
}
