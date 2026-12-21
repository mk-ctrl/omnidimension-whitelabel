import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminCredentials, endSession, startSession, verifyPassword } from '../auth.js';
import type { AppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';

const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
const WRONG = { error: 'Wrong email or password' };

export function registerAuthRoutes(app: FastifyInstance, deps: { db: DbClient; config: AppConfig }) {
  app.post('/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });

    const { rows } = await deps.db.query<{ id: string; password_hash: string | null }>(
      'SELECT id, password_hash FROM users WHERE email = $1',
      [parsed.data.email],
    );
    const user = rows[0];
    if (!user?.password_hash || !verifyPassword(parsed.data.password, user.password_hash)) {
      return reply.status(401).send(WRONG);
    }
    await startSession(deps.db, deps.config, reply, 'customer', user.id);
    return { ok: true };
  });

  app.post('/auth/admin/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid input' });

    const admin = adminCredentials(deps.config);
    if (!admin || parsed.data.email !== admin.email || parsed.data.password !== admin.password) {
      return reply.status(401).send(WRONG);
    }
    await startSession(deps.db, deps.config, reply, 'admin', null);
    return { ok: true };
  });

  app.post('/auth/logout', async (request, reply) => {
    await endSession(deps.db, deps.config, request, reply, 'customer');
    return { ok: true };
  });

  app.post('/auth/admin/logout', async (request, reply) => {
    await endSession(deps.db, deps.config, request, reply, 'admin');
    return { ok: true };
  });
}
