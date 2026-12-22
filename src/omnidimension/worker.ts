import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { DbClient } from '../db/client.js';
import { provisionOrganization, type ProvisioningJob } from './provision.js';
import type { OmniDimensionClient } from './types.js';

const MAX_ATTEMPTS = 5;
const LEASE_MS = 60_000;
const HEARTBEAT_MS = 20_000;
const POLL_MS = 1_000;

export function retryDelayMs(attempt: number): number {
  const exponential = Math.min(60_000, 5_000 * 2 ** (attempt - 1));
  return Math.floor(exponential / 2 + Math.random() * exponential / 2);
}

export class ProvisioningWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = true;

  constructor(
    private readonly deps: { db: DbClient; omni: OmniDimensionClient; logger: FastifyBaseLogger },
  ) {}

  async claim(): Promise<ProvisioningJob | undefined> {
    const { rows } = await this.deps.db.query<ProvisioningJob>(
      `WITH candidate AS (
         SELECT j.org_id FROM provisioning_jobs j
         JOIN organizations o ON o.id = j.org_id
         WHERE j.completed_at IS NULL AND j.failed_at IS NULL
           AND o.status = 'provisioning' AND j.available_at <= NOW()
           AND (j.locked_until IS NULL OR j.locked_until <= NOW())
         ORDER BY j.available_at, j.created_at, j.org_id
         LIMIT 1 FOR UPDATE OF j SKIP LOCKED
       )
       UPDATE provisioning_jobs j SET lease_token = $1,
         locked_until = NOW() + $2 * INTERVAL '1 millisecond', attempts = attempts + 1
       FROM candidate WHERE j.org_id = candidate.org_id
       RETURNING j.org_id, j.lease_token, j.attempts, j.creation_started_at, j.phone`,
      [randomUUID(), LEASE_MS],
    );
    return rows[0];
  }

  async renew(job: ProvisioningJob): Promise<boolean> {
    const { rows } = await this.deps.db.query(
      `UPDATE provisioning_jobs SET locked_until = NOW() + $3 * INTERVAL '1 millisecond'
       WHERE org_id = $1 AND lease_token = $2 AND locked_until > NOW()
         AND completed_at IS NULL AND failed_at IS NULL RETURNING org_id`,
      [job.org_id, job.lease_token, LEASE_MS],
    );
    return rows.length === 1;
  }

  async runOnce(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;

    let heartbeat: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (heartbeat) return;
      heartbeat = this.renew(job)
        .then((renewed) => {
          if (!renewed) this.deps.logger.warn({ orgId: job.org_id }, 'Provisioning lease expired');
        })
        .catch((error) => this.deps.logger.error({ err: error, orgId: job.org_id }, 'Provisioning heartbeat failed'))
        .finally(() => { heartbeat = undefined; });
    }, HEARTBEAT_MS);

    try {
      if (job.attempts > MAX_ATTEMPTS) throw new Error('Provisioning attempts exhausted');
      await provisionOrganization(this.deps, job);
    } catch (error) {
      this.deps.logger.error({ orgId: job.org_id, attempt: job.attempts }, 'Provisioning attempt failed');
      await this.deps.db.query(
        `UPDATE provisioning_jobs SET lease_token = NULL, locked_until = NULL,
           last_error = $3, available_at = NOW() + $4 * INTERVAL '1 millisecond',
           failed_at = CASE WHEN attempts >= $5 THEN NOW() ELSE NULL END
         WHERE org_id = $1 AND lease_token = $2 AND locked_until > NOW()
           AND completed_at IS NULL AND failed_at IS NULL`,
        [job.org_id, job.lease_token, error instanceof Error ? error.message.slice(0, 500) : 'Unknown provisioning error',
          retryDelayMs(job.attempts), MAX_ATTEMPTS],
      );
    } finally {
      clearInterval(timer);
      await heartbeat;
    }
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
      this.running = this.runOnce()
        .then((worked) => {
          if (!this.stopped) this.schedule(worked ? 0 : POLL_MS);
        })
        .catch((error) => {
          this.deps.logger.error({ err: error }, 'Provisioning worker failed');
          if (!this.stopped) this.schedule(POLL_MS);
        });
    }, delay);
    this.timer.unref();
  }
}
