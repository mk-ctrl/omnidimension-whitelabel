import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import { BillingConflict, billingOperationView, getBillingOperation, operationColumns, reserveBillingOperation, type BillingKind, type BillingOperation, type PaymentProvider } from './operations.js';
import { CheckoutRequestError, createHostedCheckout, gatewayLiveMode, paymentProviderConfigured, type PaymentEvent } from './payment-provider.js';

interface Checkout {
  provider: PaymentProvider;
  live_mode: boolean | null;
  create_state: 'pending' | 'creating' | 'ready' | 'unknown' | 'failed';
  external_id: string | null;
  checkout_url: string | null;
  provider_payment_id: string | null;
  paid_at: string | null;
  expired_at: string | null;
}

function priceMinor(config: AppConfig, kind: BillingKind, currency: 'USD' | 'INR') {
  if (currency === 'USD') return kind === 'minutes' ? config.BILLING_MINUTE_PRICE_USD_MINOR : config.BILLING_LINE_PRICE_USD_MINOR;
  return kind === 'minutes' ? config.BILLING_MINUTE_PRICE_INR_MINOR : config.BILLING_LINE_PRICE_INR_MINOR;
}

async function getCheckout(db: DbClient, operationId: string) {
  return (await db.query<Checkout>('SELECT * FROM payment_checkouts WHERE operation_id = $1', [operationId])).rows[0];
}

function checkoutView(operation: BillingOperation, checkout: Checkout) {
  return { ...billingOperationView(operation), provider: checkout.provider, checkoutStatus: checkout.create_state,
    checkoutUrl: operation.state === 'awaiting_payment' && checkout.create_state === 'ready' && !checkout.paid_at && !checkout.expired_at ? checkout.checkout_url : null,
    paymentStatus: checkout.paid_at ? 'paid' : checkout.expired_at ? 'expired' : 'unpaid' };
}

export async function getPaymentCheckout(db: DbClient, orgId: string, operationId: string) {
  const operation = await getBillingOperation(db, orgId, operationId);
  if (!operation) return null;
  const checkout = await getCheckout(db, operationId);
  return checkout ? checkoutView(operation, checkout) : null;
}

export async function listPaymentCheckouts(db: DbClient, orgId: string, page: number, pageSize: number) {
  const columns = operationColumns.split(', ').map((column) => `o.${column}`).join(', ');
  const { rows } = await db.query<BillingOperation & Checkout>(
    `SELECT ${columns}, c.provider, c.create_state, c.checkout_url, c.paid_at, c.expired_at
     FROM billing_operations o JOIN payment_checkouts c ON c.operation_id = o.id
     WHERE o.org_id = $1 ORDER BY o.created_at DESC, o.id DESC LIMIT $2 OFFSET $3`,
    [orgId, pageSize + 1, (page - 1) * pageSize],
  );
  return { checkouts: rows.slice(0, pageSize).map((row) => checkoutView(row, row)), hasMore: rows.length > pageSize };
}

export async function openCheckout(deps: { db: DbClient; config: AppConfig }, input: {
  orgId: string; key: string; kind: BillingKind; quantity: number;
}) {
  const { db, config } = deps;
  const key = `checkout:${input.key}`;
  const existing = (await db.query<BillingOperation>(`SELECT ${operationColumns} FROM billing_operations WHERE org_id = $1 AND idempotency_key = $2`, [input.orgId, key])).rows[0];
  if (existing && (existing.kind !== input.kind || Number(existing.units) !== input.quantity)) throw new BillingConflict('Idempotency key was used for another checkout', 409);

  let operation = existing;
  if (!operation) {
    const org = (await db.query<{ currency: 'USD' | 'INR' }>("SELECT currency FROM organizations WHERE id = $1 AND status = 'active'", [input.orgId])).rows[0];
    if (!org) throw new BillingConflict('Active organization not found', 404);
    const price = priceMinor(config, input.kind, org.currency);
    const provider = org.currency === 'USD' ? 'stripe' : 'razorpay';
    if (!price || !paymentProviderConfigured(config, provider)) throw new BillingConflict('Payment checkout is not configured', 503);
    const total = price * input.quantity;
    if (!Number.isSafeInteger(total) || total > 99_999_999) throw new BillingConflict('Purchase amount is outside supported limits', 400);
    // Both providers impose minimum charge sizes. Prices must be configured to meet them.
    if (total < (org.currency === 'USD' ? 50 : 100)) throw new BillingConflict('Purchase amount is below the payment minimum', 400);
    const reserved = await reserveBillingOperation(deps, { orgId: input.orgId, idempotencyKey: key, kind: input.kind,
      units: input.quantity, amount: total / 100, initialState: 'awaiting_payment', checkout: { provider, liveMode: gatewayLiveMode(config, provider) } });
    operation = reserved.operation;
  }

  const checkout = await getCheckout(db, operation.id);
  if (!checkout) throw new BillingConflict('Checkout record is unavailable', 409);
  if (checkout.live_mode !== gatewayLiveMode(config, checkout.provider)) throw new BillingConflict('Checkout payment mode requires reconciliation', 409);
  if (operation.state !== 'awaiting_payment' || checkout.create_state !== 'pending') return checkoutView(operation, checkout);
  if (!paymentProviderConfigured(config, checkout.provider)) throw new BillingConflict('Payment checkout is not configured', 503);

  const claimed = await db.query(`UPDATE payment_checkouts SET create_state = 'creating', updated_at = NOW()
    WHERE operation_id = $1 AND create_state = 'pending' RETURNING operation_id`, [operation.id]);
  if (!claimed.rows.length) return (await getPaymentCheckout(db, input.orgId, operation.id))!;
  try {
    const hosted = await createHostedCheckout(config, checkout.provider, operation);
    const result = await db.query(`UPDATE payment_checkouts SET create_state = 'ready', external_id = $1, checkout_url = $2, updated_at = NOW()
      WHERE operation_id = $3 AND (external_id IS NULL OR external_id = $1) RETURNING operation_id`, [hosted.externalId, hosted.url, operation.id]);
    if (!result.rows.length) throw new Error('Checkout reference conflicts with a payment event');
  } catch (error) {
    const rejected = error instanceof CheckoutRequestError && [400, 401, 403, 422].includes(error.status);
    await db.transaction(async (tx) => {
      const current = (await tx.query<{ state: string }>('SELECT state FROM billing_operations WHERE id = $1 FOR UPDATE', [operation.id])).rows[0];
      if (!current || current.state !== 'awaiting_payment') return;
      await tx.query('UPDATE payment_checkouts SET create_state = $1, updated_at = NOW() WHERE operation_id = $2', [rejected ? 'failed' : 'unknown', operation.id]);
      if (rejected) await tx.query("UPDATE billing_operations SET state = 'failed', updated_at = NOW() WHERE id = $1", [operation.id]);
    });
  }
  return (await getPaymentCheckout(db, input.orgId, operation.id))!;
}

export async function recordPaymentEvent(db: DbClient, event: PaymentEvent) {
  return db.transaction(async (tx) => {
    const operation = (await tx.query<BillingOperation>(`SELECT ${operationColumns} FROM billing_operations WHERE id = $1 FOR UPDATE`, [event.operationId])).rows[0];
    if (!operation) return 'ignored';
    const checkout = (await tx.query<Checkout>('SELECT * FROM payment_checkouts WHERE operation_id = $1 FOR UPDATE', [operation.id])).rows[0];
    if (!checkout) return 'ignored';
    if (checkout.provider !== event.provider || checkout.live_mode !== event.liveMode || operation.currency !== event.currency ||
        Math.round(Number(operation.amount) * 100) !== event.amountMinor || (checkout.external_id && checkout.external_id !== event.externalId)) {
      throw new BillingConflict('Payment event does not match recorded checkout', 409);
    }
    if (checkout.create_state === 'pending') throw new BillingConflict('Payment event arrived before checkout was initiated', 409);
    if (checkout.provider_payment_id && event.paymentId && checkout.provider_payment_id !== event.paymentId) {
      throw new BillingConflict('Payment identifier conflicts with recorded checkout', 409);
    }
    const inserted = await tx.query(`INSERT INTO payment_events (provider, event_id, operation_id, event_type)
      VALUES ($1,$2,$3,$4) ON CONFLICT (provider,event_id) DO NOTHING RETURNING event_id`, [event.provider, event.eventId, operation.id, event.type]);
    if (!inserted.rows.length) return 'duplicate';

    if (event.type === 'paid') {
      if (checkout.paid_at) return 'duplicate';
      // A payment after expiry or a rejected checkout requires review before allocating capacity again.
      if (operation.state !== 'awaiting_payment') throw new BillingConflict('Payment requires reconciliation', 409);
      await tx.query(`UPDATE payment_checkouts SET external_id = $1, provider_payment_id = $2, paid_at = NOW()
        WHERE operation_id = $3`, [event.externalId, event.paymentId, operation.id]);
      await tx.query("UPDATE billing_operations SET state = 'paid', updated_at = NOW() WHERE id = $1", [operation.id]);
    } else if (operation.state === 'awaiting_payment' && !checkout.paid_at) {
      await tx.query('UPDATE payment_checkouts SET external_id = $1, expired_at = NOW() WHERE operation_id = $2', [event.externalId, operation.id]);
      await tx.query("UPDATE billing_operations SET state = 'failed', updated_at = NOW() WHERE id = $1", [operation.id]);
    }
    return 'recorded';
  });
}
