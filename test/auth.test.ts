import { describe, expect, it } from 'vitest';
import { hashToken } from '../src/auth/credentials.js';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

const password = 'a-long-test-password';
const config = loadConfig({ NODE_ENV: 'test', OMNIDIMENSION_MOCK: 'true' });
const signupPayload = (email: string) => ({
  companyName: 'Test Team', country: 'US', currency: 'USD', ownerEmail: email, ownerPassword: password,
});
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('Authentication and organization membership', () => {
  it('hashes credentials, rotates sessions atomically, enforces expiration and supports logout', async () => {
    const { app, db } = await buildApp({ config });
    try {
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signupPayload('OWNER@team.test') });
      expect(signup.statusCode).toBe(201);
      const account = signup.json();
      const record = await db.query<{ password_hash: string; access_token_hash: string; refresh_token_hash: string }>(
        'SELECT u.password_hash, s.access_token_hash, s.refresh_token_hash FROM users u JOIN auth_sessions s ON s.user_id = u.id',
      );
      expect(record.rows[0].password_hash).toMatch(/^scrypt-v1:/);
      expect(record.rows[0].password_hash).not.toContain(password);
      expect(record.rows[0].access_token_hash).toBe(hashToken(account.accessToken));
      expect(record.rows[0].refresh_token_hash).toBe(hashToken(account.refreshToken));

      const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'Owner@team.test', password } });
      expect(login.statusCode).toBe(200);
      expect(login.json().userId).toBe(account.userId);

      const wrong = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'owner@team.test', password: 'incorrect' } });
      expect(wrong.statusCode).toBe(401);
      const unknown = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'missing@team.test', password } });
      expect(unknown.json()).toEqual(wrong.json());

      const refreshPayload = { refreshToken: account.refreshToken };
      const refreshes = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', url: '/auth/refresh', payload: refreshPayload })));
      expect(refreshes.map((r) => r.statusCode).sort()).toEqual([200, 401]);
      const rotated = refreshes.find((r) => r.statusCode === 200)!.json();
      expect(rotated.accessToken).not.toBe(account.accessToken);
      expect(await app.inject({ method: 'GET', url: '/auth/me', headers: bearer(account.accessToken) })).toMatchObject({ statusCode: 401 });
      const me = await app.inject({ method: 'GET', url: '/auth/me', headers: bearer(rotated.accessToken) });
      expect(me.json()).toEqual({ userId: account.userId, orgId: account.orgId, email: 'owner@team.test', role: 'owner' });

      await db.query(`UPDATE auth_sessions SET access_expires_at = NOW() - INTERVAL '1 second' WHERE access_token_hash = $1`, [hashToken(rotated.accessToken)]);
      expect(await app.inject({ method: 'GET', url: '/auth/me', headers: bearer(rotated.accessToken) })).toMatchObject({ statusCode: 401 });
      const renewed = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: rotated.refreshToken } });
      expect(renewed.statusCode).toBe(200);
      const current = renewed.json();
      expect(await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: current.refreshToken } })).toMatchObject({ statusCode: 204 });
      expect(await app.inject({ method: 'GET', url: '/auth/me', headers: bearer(current.accessToken) })).toMatchObject({ statusCode: 401 });
      expect(await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: current.refreshToken } })).toMatchObject({ statusCode: 401 });

      await db.query(`UPDATE auth_sessions SET refresh_expires_at = NOW() - INTERVAL '1 second' WHERE refresh_token_hash = $1`, [hashToken(login.json().refreshToken)]);
      expect(await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: login.json().refreshToken } })).toMatchObject({ statusCode: 401 });
      await db.query('UPDATE auth_attempt_limits SET attempts = 10 WHERE key = $1', [hashToken('login-email:owner@team.test')]);
      expect(await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'owner@team.test', password } })).toMatchObject({ statusCode: 429 });
    } finally {
      await app.close();
    }
  });

  it('allows invited editors to share one organization and prevents cross-tenant access', async () => {
    const { app, db, worker } = await buildApp({ config });
    try {
      const signup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signupPayload('owner@one.test') });
      const owner = signup.json();
      const secondSignup = await app.inject({ method: 'POST', url: '/orgs/signup', payload: signupPayload('owner@two.test') });
      expect(secondSignup.statusCode).toBe(201);
      const second = secondSignup.json();

      expect(await app.inject({ method: 'GET', url: `/orgs/${owner.orgId}/status` })).toMatchObject({ statusCode: 401 });
      expect(await app.inject({ method: 'GET', url: `/orgs/${second.orgId}/status`, headers: bearer(owner.accessToken) })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'POST', url: '/billing/minutes', headers: bearer(owner.accessToken), payload: { orgId: second.orgId, minutes: 1, amount: 1 } })).toMatchObject({ statusCode: 404 });
      expect(await app.inject({ method: 'POST', url: '/billing/lines', headers: bearer(owner.accessToken), payload: { orgId: second.orgId, lines: 1, amount: 1 } })).toMatchObject({ statusCode: 404 });

      const inviteUrl = `/orgs/${owner.orgId}/invitations`;
      const invitation = await app.inject({ method: 'POST', url: inviteUrl, headers: bearer(owner.accessToken), payload: { email: 'Editor@one.test' } });
      expect(invitation.statusCode).toBe(201);
      await db.query(`UPDATE invitations SET expires_at = NOW() - INTERVAL '1 second' WHERE org_id = $1`, [owner.orgId]);
      expect(await app.inject({ method: 'POST', url: '/auth/accept-invitation', payload: { token: invitation.json().token, password } })).toMatchObject({ statusCode: 400 });
      const reissued = await app.inject({ method: 'POST', url: inviteUrl, headers: bearer(owner.accessToken), payload: { email: 'editor@one.test' } });
      expect(reissued.statusCode).toBe(201);
      const inviteToken = reissued.json().token;
      expect(inviteToken).not.toBe(invitation.json().token);
      const acceptance = await app.inject({ method: 'POST', url: '/auth/accept-invitation', payload: { token: inviteToken, password } });
      expect(acceptance.statusCode).toBe(201);
      const member = acceptance.json();
      expect(member).toMatchObject({ orgId: owner.orgId, role: 'editor', email: 'editor@one.test' });
      expect(member.userId).not.toBe(owner.userId);
      expect(await app.inject({ method: 'POST', url: '/auth/accept-invitation', payload: { token: inviteToken, password } })).toMatchObject({ statusCode: 400 });
      expect(await app.inject({ method: 'POST', url: inviteUrl, headers: bearer(member.accessToken), payload: { email: 'another@one.test' } })).toMatchObject({ statusCode: 403 });
      expect(await app.inject({ method: 'GET', url: `/orgs/${second.orgId}/members`, headers: bearer(member.accessToken) })).toMatchObject({ statusCode: 404 });

      const members = await app.inject({ method: 'GET', url: `/orgs/${owner.orgId}/members`, headers: bearer(member.accessToken) });
      expect(members.json().members).toEqual(expect.arrayContaining([
        { userId: owner.userId, email: 'owner@one.test', role: 'owner' },
        { userId: member.userId, email: 'editor@one.test', role: 'editor' },
      ]));
      const jobs = await db.query('SELECT org_id FROM provisioning_jobs');
      expect(jobs.rows).toHaveLength(2);
      await worker.runOnce();
      await worker.runOnce();
      expect(await app.inject({ method: 'POST', url: '/billing/minutes', headers: bearer(member.accessToken), payload: { orgId: owner.orgId, minutes: 10, amount: 10 } })).toMatchObject({ statusCode: 200 });
      const memberLogin = await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'editor@one.test', password } });
      expect(memberLogin.json()).toMatchObject({ orgId: owner.orgId, role: 'editor' });
    } finally {
      await app.close();
    }
  });
});
