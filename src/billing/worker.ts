import type { FastifyBaseLogger } from 'fastify';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from '../omnidimension/types.js';
import { fulfillBillingOperation, operationColumns, type BillingOperation } from './operations.js';
import type { AppConfig } from '../config.js';
import { omniLiveMode } from './payment-provider.js';

export class BillingWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = true;

  constructor(private readonly deps: { db: DbClient; omni: OmniDimensionClient; config: AppConfig; logger: FastifyBaseLogger }) {}

  async runOnce() {
    const { db } = this.deps;
    await db.query(`UPDATE payment_checkouts SET create_state = 'unknown', updated_at = NOW()
      WHERE create_state = 'creating' AND updated_at < NOW() - INTERVAL '90 seconds'`);
    // A checkout that was reserved but never claimed has no possible remote side effect.
    await db.transaction(async (tx) => {
      const candidate = (await tx.query<{ id: string }>(`SELECT b.id FROM billing_operations b JOIN payment_checkouts p ON p.operation_id = b.id
        WHERE b.state = 'awaiting_payment' AND p.create_state = 'pending' AND p.created_at < NOW() - INTERVAL '1 hour'
        ORDER BY p.created_at LIMIT 1 FOR UPDATE OF b SKIP LOCKED`)).rows[0];
      if (!candidate) return;
      const expired = await tx.query(`UPDATE payment_checkouts SET create_state = 'failed', expired_at = NOW(), updated_at = NOW()
        WHERE operation_id = $1 AND create_state = 'pending' RETURNING operation_id`, [candidate.id]);
      if (expired.rows.length) await tx.query("UPDATE billing_operations SET state = 'failed', updated_at = NOW() WHERE id = $1", [candidate.id]);
    });
    // The provider does not document idempotency for credit transfer. An abandoned
    // processing operation is retained for reconciliation and is never reissued.
    await db.query(`UPDATE billing_operations b SET state = 'unknown', updated_at = NOW()
      WHERE b.state = 'processing' AND b.updated_at < NOW() - INTERVAL '90 seconds'
        AND EXISTS (SELECT 1 FROM payment_checkouts p WHERE p.operation_id = b.id AND p.paid_at IS NOT NULL)`);
    const { rows } = await db.query<BillingOperation>(`UPDATE billing_operations SET state = 'processing', updated_at = NOW()
      WHERE id = (SELECT b.id FROM billing_operations b JOIN payment_checkouts p ON p.operation_id = b.id
        WHERE b.state = 'paid' AND p.live_mode = $1 AND p.paid_at IS NOT NULL ORDER BY b.updated_at, b.id LIMIT 1 FOR UPDATE OF b SKIP LOCKED)
      RETURNING ${operationColumns}`, [omniLiveMode(this.deps.config)]);
    const operation = rows[0];
    if (!operation) return false;
    await fulfillBillingOperation(this.deps, operation, true);
    return true;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.running = this.runOnce().then((worked) => {
        if (!this.stopped) this.schedule(worked ? 0 : 1000);
      }).catch((error) => {
        this.deps.logger.error({ err: error }, 'Billing worker failed');
        if (!this.stopped) this.schedule(1000);
      });
    }, delay);
    this.timer.unref();
  }
}
