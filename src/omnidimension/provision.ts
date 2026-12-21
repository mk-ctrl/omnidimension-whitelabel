import { randomUUID } from 'node:crypto';
import type { DbClient } from '../db/client.js';
import type { OmniDimensionClient } from './types.js';

export async function provisionOrganization(
  deps: { db: DbClient; omni: OmniDimensionClient },
  org: {
    id: string;
    companyName: string;
    currency: 'INR' | 'USD';
    phone: string;
    sellRate: number;
    welcomeMinutes: number;
    validityDays?: number;
  },
) {
  const child = await deps.omni.createChildUser({
    name: org.companyName,
    email: `${org.id}@mail.tringflow.com`,
    phone: org.phone,
    password: randomUUID(),
    cost_per_min: org.sellRate,
    concurrent_call_limit: 0,
    user_currency: org.currency,
    welcome_minutes_to_credit: org.welcomeMinutes,
    ...(org.validityDays && {
      expiry_date: new Date(Date.now() + org.validityDays * 86_400_000).toISOString().slice(0, 10),
    }),
  });

  await deps.omni.disableDashboardMenus(child.user_id);

  await deps.db.transaction(async (tx) => {
    await tx.query(
      `UPDATE organizations
       SET omni_user_id = $1, omni_org_id = $2, status = 'active'
       WHERE id = $3`,
      [child.user_id, child.organization_id, org.id],
    );

    await tx.query('UPDATE provisioning_jobs SET completed_at = NOW() WHERE org_id = $1', [org.id]);
  });

  return child;
}
