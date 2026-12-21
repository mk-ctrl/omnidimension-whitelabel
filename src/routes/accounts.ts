import type { FastifyInstance } from 'fastify';
import { findSession, requireAdmin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { SyncUsage } from '../usage.js';

interface AccountRow {
  id: string;
  name: string;
  email: string;
  status: string;
  currency: string;
  minutes_balance: string;
  lines_purchased: number;
}

const ACCOUNTS = `SELECT o.id, o.name, u.email, o.status, o.currency, o.minutes_balance, o.lines_purchased
  FROM organizations o JOIN users u ON u.org_id = o.id AND u.role = 'owner'`;

const toAccount = (row: AccountRow) => ({
  orgId: row.id,
  name: row.name,
  email: row.email,
  status: row.status,
  currency: row.currency,
  minutes: Number(row.minutes_balance),
  lines: row.lines_purchased,
});

export function registerAccountRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig; syncUsage: SyncUsage }) {
  app.get('/me', async (request, reply) => {
    const session = await findSession(deps.db, request, 'customer');
    const own = await deps.db.query<{ org_id: string }>('SELECT org_id FROM users WHERE id = $1', [
      session?.user_id ?? '',
    ]);
    if (own.rows[0]) await deps.syncUsage(request.log, own.rows[0].org_id);

    const { rows } = await deps.db.query<AccountRow>(`${ACCOUNTS} WHERE u.id = $1`, [session?.user_id ?? '']);
    const account = rows[0];
    if (!account) return reply.status(401).send({ error: 'Login required' });

    const history = await deps.db.query(
      'SELECT type, minutes, lines, amount, invoice_id, created_at FROM transactions WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20',
      [account.id],
    );
    const calls = await deps.db.query(
      'SELECT seconds, created_at FROM agent_calls WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20',
      [account.id],
    );
    return {
      calls: calls.rows,
      account: toAccount(account),
      history: history.rows,
      agent: Boolean(deps.config.OMNIDIMENSION_API_KEY),
    };
  });

  app.get('/admin/overview', { preHandler: requireAdmin(deps.db) }, async (request) => {
    await deps.syncUsage(request.log);
    const { rows } = await deps.db.query<AccountRow>(`${ACCOUNTS} ORDER BY o.created_at DESC`);
    const sold = rows.filter((r) => r.status !== 'closed').reduce((sum, r) => sum + r.lines_purchased, 0);
    // Only customer checkouts have an invoice; admin grants are not payments.
    const payments = await deps.db.query(
      `SELECT t.invoice_id, o.name, o.currency, SUM(t.amount) AS amount, MAX(t.created_at) AS created_at
       FROM transactions t JOIN organizations o ON o.id = t.org_id
       WHERE t.invoice_id IS NOT NULL
       GROUP BY t.invoice_id, o.name, o.currency
       ORDER BY MAX(t.created_at) DESC LIMIT 20`,
    );
    return {
      payments: payments.rows,
      pool: { size: deps.config.OMNIDIMENSION_LINE_POOL_SIZE, sold },
      customers: rows.map(toAccount),
    };
  });
}
