import { randomUUID } from 'node:crypto';
import type { AppConfig } from './config.js';
import type { DbClient } from './db/client.js';
import type { OmniDimensionClient } from './omnidimension/index.js';

// Adding minutes and lines, shared by admin grants and customer checkout.

interface Deps {
  db: DbClient;
  omni: OmniDimensionClient;
  config: AppConfig;
}

interface Sale {
  orgId: string;
  amount: number;
  invoiceId?: string;
}

const NOT_FOUND = { ok: false, status: 404, error: 'Active organization not found' } as const;

export async function freeLines(deps: Deps) {
  const { rows } = await deps.db.query<{ total_sold: string }>(
    `SELECT COALESCE(SUM(lines_purchased), 0) AS total_sold FROM organizations WHERE status != 'closed'`,
  );
  return Math.max(0, deps.config.OMNIDIMENSION_LINE_POOL_SIZE - Number(rows[0]?.total_sold ?? 0));
}

export async function addMinutes(deps: Deps, { orgId, amount, invoiceId, minutes }: Sale & { minutes: number }) {
  const { rows } = await deps.db.query<{ omni_org_id: string | null; sell_rate: string }>(
    'SELECT omni_org_id, sell_rate FROM organizations WHERE id = $1',
    [orgId],
  );
  const org = rows[0];
  if (!org?.omni_org_id) return NOT_FOUND;

  await deps.omni.transferCredits({
    to_organization_id: Number(org.omni_org_id),
    minutes,
    cost_per_min: Number(org.sell_rate),
  });

  const txId = `tx_${randomUUID().slice(0, 12)}`;
  // The transfer response has no reference; OmniDimension only lists it in the credit ledger.
  await deps.db.query(
    `INSERT INTO transactions (id, org_id, type, amount, minutes, invoice_id)
     VALUES ($1, $2, 'minutes', $3, $4, $5)`,
    [txId, orgId, amount, minutes, invoiceId ?? null],
  );
  await deps.db.query('UPDATE organizations SET minutes_balance = minutes_balance + $1 WHERE id = $2', [
    minutes,
    orgId,
  ]);
  return { ok: true, txId } as const;
}

export async function addLines(deps: Deps, { orgId, amount, invoiceId, lines }: Sale & { lines: number }) {
  // Oversell guard: sum(lines sold to all customers) + new lines <= pool
  const available = await freeLines(deps);
  if (lines > available) {
    return { ok: false, status: 409, error: 'Line pool capacity exceeded', available } as const;
  }

  const { rows } = await deps.db.query<{ omni_org_id: string | null; lines_purchased: number }>(
    'SELECT omni_org_id, lines_purchased FROM organizations WHERE id = $1',
    [orgId],
  );
  const org = rows[0];
  if (!org?.omni_org_id) return NOT_FOUND;

  const newLimit = org.lines_purchased + lines;
  await deps.omni.setChildConcurrencyLimit({
    child_organization_id: Number(org.omni_org_id),
    new_limit: newLimit,
  });

  const txId = `tx_${randomUUID().slice(0, 12)}`;
  await deps.db.query(
    `INSERT INTO transactions (id, org_id, type, amount, lines, invoice_id)
     VALUES ($1, $2, 'lines', $3, $4, $5)`,
    [txId, orgId, amount, lines, invoiceId ?? null],
  );
  await deps.db.query('UPDATE organizations SET lines_purchased = $1 WHERE id = $2', [newLimit, orgId]);
  return { ok: true, txId, linesPurchased: newLimit } as const;
}
