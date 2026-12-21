import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

// Meeting prototype. It has no login, so server.ts only registers it in mock mode.
export function registerDemoRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  const page = readFileSync(new URL('../demo/index.html', import.meta.url), 'utf-8');

  app.get('/', async (_request, reply) => reply.type('text/html; charset=utf-8').send(page));

  app.get<{ Querystring: { orgId?: string } }>('/demo/state', async (request) => {
    const pool = await deps.db.query<{ sold: string }>(
      `SELECT COALESCE(SUM(lines_purchased), 0) AS sold FROM organizations WHERE status != 'closed'`,
    );
    const org = await deps.db.query<{ minutes_balance: string; lines_purchased: number }>(
      `SELECT minutes_balance, lines_purchased FROM organizations WHERE id = $1`,
      [request.query.orgId ?? ''],
    );
    return {
      pool: { size: deps.config.OMNIDIMENSION_LINE_POOL_SIZE, sold: Number(pool.rows[0]?.sold ?? 0) },
      account: org.rows[0]
        ? { minutes: Number(org.rows[0].minutes_balance), lines: org.rows[0].lines_purchased }
        : null,
    };
  });
}
