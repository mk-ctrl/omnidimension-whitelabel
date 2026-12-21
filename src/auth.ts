import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from './config.js';
import type { DbExecutor } from './db/client.js';

export type Role = 'admin' | 'customer';

// One cookie per role, so an admin tab and a customer tab can be open in the same browser.
const COOKIE: Record<Role, string> = { admin: 'tf_admin', customer: 'tf_customer' };
const SESSION_SECONDS = 8 * 60 * 60;

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}

export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}

export function isDemoMode(config: AppConfig) {
  const mock = config.OMNIDIMENSION_MOCK || !config.OMNIDIMENSION_API_KEY;
  return mock && config.NODE_ENV !== 'production';
}

/** Admin login from the environment. A built-in one exists only in demo mode. */
export function adminCredentials(config: AppConfig) {
  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) {
    return { email: config.ADMIN_EMAIL, password: config.ADMIN_PASSWORD };
  }
  return isDemoMode(config) ? { email: 'admin@tringflow.com', password: 'tringflow-demo' } : null;
}

function readCookie(request: FastifyRequest, name: string) {
  const match = request.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${name}=`));
  return match?.slice(name.length + 1);
}

function setCookie(reply: FastifyReply, config: AppConfig, role: Role, value: string, maxAge: number) {
  const secure = config.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header(
    'Set-Cookie',
    `${COOKIE[role]}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
  );
}

export async function startSession(
  db: DbExecutor,
  config: AppConfig,
  reply: FastifyReply,
  role: Role,
  userId: string | null,
) {
  const token = randomBytes(32).toString('hex');
  await db.query('INSERT INTO sessions (token, role, user_id, expires_at) VALUES ($1, $2, $3, $4)', [
    token,
    role,
    userId,
    new Date(Date.now() + SESSION_SECONDS * 1000).toISOString(),
  ]);
  setCookie(reply, config, role, token, SESSION_SECONDS);
}

export async function findSession(db: DbExecutor, request: FastifyRequest, role: Role) {
  const token = readCookie(request, COOKIE[role]);
  if (!token) return null;
  const { rows } = await db.query<{ user_id: string | null }>(
    'SELECT user_id FROM sessions WHERE token = $1 AND role = $2 AND expires_at > NOW()',
    [token, role],
  );
  return rows[0] ?? null;
}

export async function endSession(
  db: DbExecutor,
  config: AppConfig,
  request: FastifyRequest,
  reply: FastifyReply,
  role: Role,
) {
  await db.query('DELETE FROM sessions WHERE token = $1', [readCookie(request, COOKIE[role]) ?? '']);
  setCookie(reply, config, role, '', 0);
}

export function requireAdmin(db: DbExecutor) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await findSession(db, request, 'admin'))) {
      return reply.status(401).send({ error: 'Admin login required' });
    }
  };
}
