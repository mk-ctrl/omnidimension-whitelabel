import { randomUUID } from 'node:crypto';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from './types.js';

export interface ProvisioningJob {
  org_id: string;
  lease_token: string;
  attempts: number;
  creation_started_at: string | null;
  phone: string | null;
}

export async function provisionOrganization(
  deps: { db: DbClient; omni: OmniDimensionClient },
  job: ProvisioningJob,
) {
  const { rows } = await deps.db.query<{
    name: string;
    currency: 'INR' | 'USD';
    sell_rate: string;
    minutes_balance: string;
  }>(`SELECT name, currency, sell_rate, minutes_balance
      FROM organizations WHERE id = $1 AND status = 'provisioning'`, [job.org_id]);
  const org = rows[0];
  if (!org) throw new Error('Organization is unavailable for provisioning');

  const email = `${job.org_id}@mail.tringflow.com`;
  let child = await deps.omni.findChildUserByEmail(email);

  if (!child) {
    // A previous request may still have succeeded remotely. Reconcile on later attempts.
    if (job.creation_started_at) throw new Error('Previous child creation has an unknown outcome');

    const started = await deps.db.query(
      `UPDATE provisioning_jobs SET creation_started_at = NOW()
       WHERE org_id = $1 AND lease_token = $2 AND locked_until > NOW()
         AND creation_started_at IS NULL AND completed_at IS NULL AND failed_at IS NULL
       RETURNING org_id`,
      [job.org_id, job.lease_token],
    );
    if (!started.rows.length) throw new Error('Provisioning lease lost');

    child = await deps.omni.createChildUser({
      name: org.name,
      email,
      phone: job.phone ?? undefined,
      password: randomUUID(),
      cost_per_min: Number(org.sell_rate),
      concurrent_call_limit: 0,
      user_currency: org.currency,
      welcome_minutes_to_credit: Number(org.minutes_balance),
    });
  }

  // Setting the same permissions again is safe after a partially successful attempt.
  await deps.omni.disableDashboardMenus(child.user_id);

  await deps.db.transaction(async (tx) => {
    const completed = await tx.query(
      `UPDATE provisioning_jobs
       SET completed_at = NOW(), lease_token = NULL, locked_until = NULL, last_error = NULL
       WHERE org_id = $1 AND lease_token = $2 AND locked_until > NOW()
         AND completed_at IS NULL AND failed_at IS NULL RETURNING org_id`,
      [job.org_id, job.lease_token],
    );
    if (!completed.rows.length) throw new Error('Provisioning lease lost');

    const activated = await tx.query(
      `UPDATE organizations
       SET omni_user_id = $1, omni_org_id = $2, status = 'active'
       WHERE id = $3 AND status = 'provisioning' RETURNING id`,
      [child.user_id, child.organization_id, job.org_id],
    );
    if (!activated.rows.length) throw new Error('Organization is unavailable for activation');
  });
}
