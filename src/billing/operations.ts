import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { DbClient, DbExecutor } from '../db/client.js';
import { ProviderRequestError } from '../omnidimension/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';

export type BillingKind = 'minutes' | 'lines';
export type BillingState = 'awaiting_payment' | 'paid' | 'processing' | 'completed' | 'failed' | 'unknown';
export type PaymentProvider = 'stripe' | 'razorpay';

export interface BillingOperation {
  id: string;
  org_id: string;
  kind: BillingKind;
  units: string;
  amount: string;
  currency: 'USD' | 'INR';
  state: BillingState;
  target_lines: number | null;
  provider_ref: string | null;
  transaction_id: string | null;
  created_at: string;
}

interface ActiveOrganization {
  omni_org_id: string;
  sell_rate: string;
  currency: 'USD' | 'INR';
  lines_purchased: number;
}

export class BillingConflict extends Error {
  constructor(message: string, readonly status: number, readonly available?: number) { super(message); }
}

export const operationColumns = `id, org_id, kind, units, amount, currency, state, target_lines, provider_ref, transaction_id, created_at`;
const reservedStates = "('awaiting_payment', 'paid', 'processing', 'unknown')";

async function lockLinePool(tx: DbExecutor) {
  await tx.query('SELECT id FROM billing_line_pool WHERE id = 1 FOR UPDATE');
}

export async function getBillingOperation(db: DbExecutor, orgId: string, operationId: string) {
  return (await db.query<BillingOperation>(`SELECT ${operationColumns} FROM billing_operations WHERE id = $1 AND org_id = $2`,
    [operationId, orgId])).rows[0];
}

export async function reserveBillingOperation(
  deps: { db: DbClient; config: AppConfig },
  input: { orgId: string; idempotencyKey: string; kind: BillingKind; units: number; amount: number; initialState: 'awaiting_payment' | 'processing'; checkout?: { provider: PaymentProvider; liveMode: boolean } },
) {
  return deps.db.transaction(async (tx) => {
    if (input.kind === 'lines') await lockLinePool(tx);
    const existing = (await tx.query<BillingOperation>(`SELECT ${operationColumns} FROM billing_operations WHERE org_id = $1 AND idempotency_key = $2`,
      [input.orgId, input.idempotencyKey])).rows[0];
    if (existing) {
      if (existing.kind !== input.kind || Number(existing.units) !== input.units || Number(existing.amount) !== input.amount) {
        throw new BillingConflict('Idempotency key was used for another purchase', 409);
      }
      return { operation: existing, created: false };
    }

    const org = (await tx.query<ActiveOrganization>(
      `SELECT omni_org_id, sell_rate, currency, lines_purchased FROM organizations
       WHERE id = $1 AND status = 'active' AND omni_org_id IS NOT NULL FOR UPDATE`, [input.orgId],
    )).rows[0];
    if (!org) throw new BillingConflict('Active organization not found', 404);

    let targetLines: number | null = null;
    if (input.kind === 'lines') {
      const outstanding = await tx.query(`SELECT 1 FROM billing_operations WHERE org_id = $1 AND kind = 'lines' AND state IN ${reservedStates}`, [input.orgId]);
      if (outstanding.rows.length) throw new BillingConflict('Another line purchase is awaiting completion', 409);
      const { rows } = await tx.query<{ allocated: string }>(
        `SELECT (SELECT COALESCE(SUM(lines_purchased), 0) FROM organizations WHERE status != 'closed')
              + (SELECT COALESCE(SUM(b.units), 0) FROM billing_operations b JOIN organizations o ON o.id = b.org_id
                 WHERE b.kind = 'lines' AND b.state IN ${reservedStates} AND o.status != 'closed') AS allocated`,
      );
      const available = Math.max(0, deps.config.OMNIDIMENSION_LINE_POOL_SIZE - Number(rows[0].allocated));
      if (input.units > available) throw new BillingConflict('Line pool capacity exceeded', 409, available);
      targetLines = org.lines_purchased + input.units;
    }
    const id = randomUUID();
    const created = (await tx.query<BillingOperation>(
      `INSERT INTO billing_operations (id, org_id, idempotency_key, kind, units, amount, currency, state, target_lines)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (org_id, idempotency_key) DO NOTHING RETURNING ${operationColumns}`,
      [id, input.orgId, input.idempotencyKey, input.kind, input.units, input.amount, org.currency, input.initialState, targetLines],
    )).rows[0];
    if (created) {
      if (input.checkout) await tx.query('INSERT INTO payment_checkouts (operation_id, provider, live_mode) VALUES ($1,$2,$3)', [created.id, input.checkout.provider, input.checkout.liveMode]);
      return { operation: created, created: true };
    }
    const concurrent = (await tx.query<BillingOperation>(`SELECT ${operationColumns} FROM billing_operations WHERE org_id = $1 AND idempotency_key = $2`,
      [input.orgId, input.idempotencyKey])).rows[0];
    if (concurrent.kind !== input.kind || Number(concurrent.units) !== input.units || Number(concurrent.amount) !== input.amount) {
      throw new BillingConflict('Idempotency key was used for another purchase', 409);
    }
    return { operation: concurrent, created: false };
  });
}

export async function fulfillBillingOperation(deps: { db: DbClient; omni: OmniDimensionClient }, operation: BillingOperation, paid = false) {
  const { db, omni } = deps;
  const org = (await db.query<ActiveOrganization>(`SELECT omni_org_id, sell_rate, currency, lines_purchased FROM organizations
     WHERE id = $1 AND status = 'active' AND omni_org_id IS NOT NULL`, [operation.org_id])).rows[0];
  if (!org) {
    await db.query(`UPDATE billing_operations SET state = $1, updated_at = NOW() WHERE id = $2 AND state = 'processing'`, [paid ? 'unknown' : 'failed', operation.id]);
    return (await getBillingOperation(db, operation.org_id, operation.id))!;
  }
  let providerRef: string | null = null;
  try {
    if (operation.kind === 'lines') {
      await omni.setChildConcurrencyLimit({ organization_id: org.omni_org_id, concurrent_call_limit: operation.target_lines! });
    } else {
      const transfer = await omni.transferCredits({ to_organization_id: org.omni_org_id, minutes: Number(operation.units), cost_per_min: Number(org.sell_rate) });
      if (transfer.minutes_credited !== Number(operation.units)) throw new Error('Unexpected credit transfer quantity');
      providerRef = transfer.transfer_ref;
    }
  } catch (error) {
    // A timeout or server error may mean the provider already applied the operation.
    const state = !paid && error instanceof ProviderRequestError && [400, 401, 402, 403, 404, 422].includes(error.status) ? 'failed' : 'unknown';
    await db.query('UPDATE billing_operations SET state = $1, updated_at = NOW() WHERE id = $2 AND state = \'processing\'', [state, operation.id]);
    return (await getBillingOperation(db, operation.org_id, operation.id))!;
  }

  return db.transaction(async (tx) => {
    if (operation.kind === 'lines') await lockLinePool(tx);
    const txId = `tx_${operation.id}`;
    await tx.query(`INSERT INTO transactions (id, org_id, type, amount, minutes, omni_transfer_ref) VALUES ($1,$2,$3,$4,$5,$6)`,
      [txId, operation.org_id, operation.kind, operation.amount, operation.kind === 'minutes' ? operation.units : null, providerRef]);
    if (operation.kind === 'lines') {
      await tx.query('UPDATE organizations SET lines_purchased = $1 WHERE id = $2', [operation.target_lines, operation.org_id]);
    } else {
      await tx.query('UPDATE organizations SET minutes_balance = minutes_balance + $1 WHERE id = $2', [operation.units, operation.org_id]);
    }
    const completed = (await tx.query<BillingOperation>(`UPDATE billing_operations SET state = 'completed', provider_ref = $1,
      transaction_id = $2, updated_at = NOW() WHERE id = $3 AND state = 'processing' RETURNING ${operationColumns}`,
      [providerRef, txId, operation.id])).rows[0];
    if (!completed) throw new Error('Billing operation is no longer processing');
    return completed;
  });
}

export function billingOperationView(operation: BillingOperation) {
  return { operationId: operation.id, kind: operation.kind, quantity: Number(operation.units), amount: Number(operation.amount),
    currency: operation.currency, status: operation.state, txId: operation.transaction_id,
    ...(operation.kind === 'minutes' ? { minutes: Number(operation.units), transferRef: operation.provider_ref } : { linesPurchased: operation.state === 'completed' ? operation.target_lines : null }) };
}
