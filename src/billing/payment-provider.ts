import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { BillingOperation, PaymentProvider } from './operations.js';

export interface PaymentEvent {
  provider: PaymentProvider;
  liveMode: boolean;
  eventId: string;
  operationId: string;
  externalId: string;
  paymentId: string | null;
  amountMinor: number;
  currency: 'USD' | 'INR';
  type: 'paid' | 'expired';
}

const amount = z.number().int().positive().max(99_999_999);
const httpsUrl = z.string().url().refine((url) => new URL(url).protocol === 'https:');
const stripeCheckout = z.object({ id: z.string().startsWith('cs_'), url: httpsUrl, client_reference_id: z.string(),
  amount_total: amount, currency: z.literal('usd'), status: z.literal('open') });
const razorpayCheckout = z.object({ id: z.string().startsWith('plink_'), short_url: httpsUrl, reference_id: z.string(),
  amount, currency: z.literal('INR'), status: z.literal('created') });

export function omniLiveMode(config: AppConfig) {
  return !config.OMNIDIMENSION_MOCK && !!config.OMNIDIMENSION_API_KEY;
}

export function gatewayLiveMode(config: AppConfig, provider: PaymentProvider) {
  return provider === 'stripe' ? /^(sk|rk)_live_/.test(config.STRIPE_SECRET_KEY ?? '') : !!config.RAZORPAY_KEY_ID?.startsWith('rzp_live_');
}

export function paymentProviderConfigured(config: AppConfig, provider: PaymentProvider) {
  const liveOmni = omniLiveMode(config);
  const livePayment = gatewayLiveMode(config, provider);
  if (liveOmni !== livePayment) return false;
  return provider === 'stripe'
    ? !!(config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET && config.BILLING_SUCCESS_URL && config.BILLING_CANCEL_URL)
    : !!(config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET && config.RAZORPAY_WEBHOOK_SECRET);
}

export class CheckoutRequestError extends Error {
  constructor(readonly status: number) { super(`Payment checkout returned HTTP ${status}`); }
}

export async function createHostedCheckout(config: AppConfig, provider: PaymentProvider, operation: BillingOperation) {
  const amountMinor = Math.round(Number(operation.amount) * 100);
  const description = `Tringflow ${operation.units} ${operation.kind}`;
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60;
  if (provider === 'stripe') {
    const body = new URLSearchParams({ mode: 'payment', client_reference_id: operation.id, success_url: config.BILLING_SUCCESS_URL!,
      cancel_url: config.BILLING_CANCEL_URL!, 'payment_method_types[0]': 'card', 'adaptive_pricing[enabled]': 'false',
      'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(amountMinor),
      'line_items[0][price_data][product_data][name]': description, 'line_items[0][quantity]': '1', expires_at: String(expiresAt) });
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', body,
      headers: { Authorization: `Bearer ${config.STRIPE_SECRET_KEY}`, 'Idempotency-Key': operation.id }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new CheckoutRequestError(response.status);
    const session = stripeCheckout.parse(await response.json());
    if (session.client_reference_id !== operation.id || session.amount_total !== amountMinor) throw new Error('Unexpected checkout details');
    return { externalId: session.id, url: session.url };
  }

  const credentials = Buffer.from(`${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/payment_links', { method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ amount: amountMinor, currency: 'INR', accept_partial: false, reference_id: operation.id,
      description, notify: { sms: false, email: false }, reminder_enable: false, expire_by: expiresAt }) });
  if (!response.ok) throw new CheckoutRequestError(response.status);
  const link = razorpayCheckout.parse(await response.json());
  if (link.reference_id !== operation.id || link.amount !== amountMinor) throw new Error('Unexpected payment link details');
  return { externalId: link.id, url: link.short_url };
}

function matchesSignature(expected: Buffer, received: string) {
  return /^[a-f0-9]{64}$/i.test(received) && timingSafeEqual(expected, Buffer.from(received, 'hex'));
}

export function verifyPaymentSignature(provider: PaymentProvider, raw: Buffer, signature: string, secret: string, now = Date.now()) {
  if (provider === 'razorpay') return matchesSignature(createHmac('sha256', secret).update(raw).digest(), signature);
  const fields = signature.split(',').map((part) => part.trim());
  const timestamps = fields.filter((part) => part.startsWith('t='));
  if (timestamps.length !== 1) return false;
  const timestamp = timestamps[0].slice(2);
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  return fields.some((part) => part.startsWith('v1=') && matchesSignature(expected, part.slice(3)));
}

const stripeEnvelope = z.object({ id: z.string().min(1), type: z.string(), livemode: z.boolean(), data: z.object({ object: z.unknown() }) });
const stripeSession = z.object({ id: z.string().startsWith('cs_'), client_reference_id: z.string().nullable(), amount_total: amount,
  currency: z.literal('usd'), status: z.string(), payment_status: z.string(), mode: z.literal('payment'), payment_intent: z.string().nullable() });
const razorpayEnvelope = z.object({ event: z.string(), payload: z.record(z.string(), z.unknown()) });
const razorpayLink = z.object({ entity: z.object({ id: z.string().startsWith('plink_'), reference_id: z.string().nullable(),
  amount, amount_paid: z.number().int().nonnegative(), currency: z.literal('INR'), status: z.string() }) });
const razorpayPayment = z.object({ entity: z.object({ id: z.string().startsWith('pay_'), amount, currency: z.literal('INR'),
  status: z.literal('captured'), captured: z.literal(true) }) });

export function parsePaymentEvent(provider: PaymentProvider, raw: Buffer, liveMode = false): PaymentEvent | null {
  const body: unknown = JSON.parse(raw.toString('utf8'));
  if (provider === 'stripe') {
    const event = stripeEnvelope.parse(body);
    if (event.livemode !== liveMode) throw new Error('Unexpected Stripe payment mode');
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type)) return null;
    const session = stripeSession.parse(event.data.object);
    if (!session.client_reference_id) return null;
    const base = { provider, liveMode, eventId: event.id, operationId: session.client_reference_id, externalId: session.id,
      amountMinor: session.amount_total, currency: 'USD' as const };
    if (event.type === 'checkout.session.expired' && session.status === 'expired' && session.payment_status === 'unpaid') {
      return { ...base, type: 'expired', paymentId: null };
    }
    if (event.type !== 'checkout.session.expired' && session.status === 'complete' && session.payment_status === 'paid' && session.payment_intent) {
      return { ...base, type: 'paid', paymentId: session.payment_intent };
    }
    return null;
  }

  const event = razorpayEnvelope.parse(body);
  if (!['payment_link.paid', 'payment_link.expired', 'payment_link.cancelled'].includes(event.event)) return null;
  const { entity: link } = razorpayLink.parse(event.payload.payment_link);
  if (!link.reference_id) return null;
  // Hash the signed payload so replay protection does not rely on an unsigned header.
  const base = { provider, liveMode, eventId: createHash('sha256').update(raw).digest('hex'), operationId: link.reference_id,
    externalId: link.id, amountMinor: link.amount, currency: 'INR' as const };
  if (event.event === 'payment_link.paid' && link.status === 'paid' && link.amount_paid === link.amount) {
    const { entity: payment } = razorpayPayment.parse(event.payload.payment);
    if (payment.amount !== link.amount) throw new Error('Payment amount does not match link');
    return { ...base, type: 'paid', paymentId: payment.id };
  }
  if (['payment_link.expired', 'payment_link.cancelled'].includes(event.event) &&
      ['expired', 'cancelled'].includes(link.status) && link.amount_paid === 0) return { ...base, type: 'expired', paymentId: null };
  return null;
}
