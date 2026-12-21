import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DbExecutor } from '../db/client.js';
import { generateToken, hashToken, tokenSchema } from './credentials.js';

export type Role = 'owner' | 'editor';

export interface AuthUser {
  userId: string;
  orgId: string;
  email: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthUser | null;
  }
}

function newTokens() {
  return { accessToken: generateToken(), refreshToken: generateToken(), accessExpiresIn: 900 };
}

export async function createSession(db: DbExecutor, userId: string) {
  const tokens = newTokens();
  await db.query(
    `INSERT INTO auth_sessions (id, user_id, access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at)
     VALUES ($1, $2, $3, $4, NOW() + INTERVAL '15 minutes', NOW() + INTERVAL '30 days')`,
    [randomUUID(), userId, hashToken(tokens.accessToken), hashToken(tokens.refreshToken)],
  );
  return tokens;
}

export async function refreshSession(db: DbExecutor, refreshToken: string) {
  const tokens = newTokens();
  const { rows } = await db.query<{ access_expires_in: number }>(
    `UPDATE auth_sessions SET access_token_hash = $2, refresh_token_hash = $3,
       access_expires_at = LEAST(refresh_expires_at, NOW() + INTERVAL '15 minutes')
     WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND refresh_expires_at > NOW()
       AND EXISTS (SELECT 1 FROM users u JOIN organizations o ON o.id = u.org_id
                   WHERE u.id = auth_sessions.user_id AND o.status IN ('provisioning', 'active'))
     RETURNING FLOOR(EXTRACT(EPOCH FROM (access_expires_at - NOW())))::integer AS access_expires_in`,
    [hashToken(refreshToken), hashToken(tokens.accessToken), hashToken(tokens.refreshToken)],
  );
  return rows.length ? { ...tokens, accessExpiresIn: rows[0].access_expires_in } : null;
}

export function authenticate(db: DbExecutor) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!tokenSchema.safeParse(token).success || !token) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    const { rows } = await db.query<AuthUser>(
      `SELECT u.id AS "userId", u.org_id AS "orgId", u.email, u.role
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
       JOIN organizations o ON o.id = u.org_id
       WHERE s.access_token_hash = $1 AND s.revoked_at IS NULL
         AND s.access_expires_at > NOW() AND s.refresh_expires_at > NOW()
         AND o.status IN ('provisioning', 'active')`,
      [hashToken(token)],
    );
    if (!rows[0]) return reply.status(401).send({ error: 'Authentication required' });
    request.auth = rows[0];
    reply.header('Cache-Control', 'no-store');
  };
}

export async function consumeAuthAttempt(db: DbExecutor, key: string, limit: number): Promise<boolean> {
  const { rows } = await db.query<{ attempts: number }>(
    `INSERT INTO auth_attempt_limits (key, attempts, expires_at)
     VALUES ($1, 1, NOW() + INTERVAL '15 minutes')
     ON CONFLICT (key) DO UPDATE SET
       attempts = CASE WHEN auth_attempt_limits.expires_at <= NOW() THEN 1
                       ELSE LEAST(auth_attempt_limits.attempts + 1, $2 + 1) END,
       expires_at = CASE WHEN auth_attempt_limits.expires_at <= NOW() THEN EXCLUDED.expires_at
                         ELSE auth_attempt_limits.expires_at END
     RETURNING attempts`,
    [hashToken(key), limit],
  );
  return rows[0].attempts <= limit;
}
