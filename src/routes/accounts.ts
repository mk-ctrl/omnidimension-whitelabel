import type { FastifyInstance } from 'fastify';
import { findSession, requireAdmin } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

interface AccountRow {
  id: string;
  name: string;
  email: string;
  status: string;
  minutes_balance: string;
  lines_purchased: number;
}

const ACCOUNTS = `SELECT o.id, o.name, u.email, o.status, o.minutes_balance, o.lines_purchased
  FROM organizations o JOIN users u ON u.org_id = o.id AND u.role = 'owner'`;

const toAccount = (row: AccountRow) => ({
  orgId: row.id,
  name: row.name,
  email: row.email,
  status: row.status,
  minutes: Number(row.minutes_balance),
  lines: row.lines_purchased,
});

export function registerAccountRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  app.get('/me', async (request, reply) => {
    const session = await findSession(deps.db, request, 'customer');
    const { rows } = await deps.db.query<AccountRow>(`${ACCOUNTS} WHERE u.id = $1`, [session?.user_id ?? '']);
    const account = rows[0];
    if (!account) return reply.status(401).send({ error: 'Login required' });

    const history = await deps.db.query(
      'SELECT type, minutes, lines, created_at FROM transactions WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20',
      [account.id],
    );
    return {
      account: toAccount(account),
      history: history.rows,
      agent: Boolean(deps.config.OMNIDIMENSION_API_KEY),
    };
  });

  app.get('/admin/overview', { preHandler: requireAdmin(deps.db) }, async () => {
    const { rows } = await deps.db.query<AccountRow>(`${ACCOUNTS} ORDER BY o.created_at DESC`);
    const sold = rows.filter((r) => r.status !== 'closed').reduce((sum, r) => sum + r.lines_purchased, 0);
    return {
      pool: { size: deps.config.OMNIDIMENSION_LINE_POOL_SIZE, sold },
      customers: rows.map(toAccount),
    };
  });
}
