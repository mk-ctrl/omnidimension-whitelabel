# Tringflow on OmniDimension — Context

> Living engineering record for Tringflow. Update this file alongside every development change and commit.

**Author:** [@mk-ctrl](https://github.com/mk-ctrl)

## 1. Goal & Architecture
- **Tringflow** is a white-label voice-AI platform; **OmniDimension** runs the voice infrastructure in the background via a single parent (reseller) API key.
- Customers never see or log in to OmniDimension. Each customer organization maps 1:1 to an OmniDimension child organization + user (`user_id`).
- Each Tringflow organization can have multiple independent Tringflow user accounts. Each user belongs to one organization, and the team shares its single OmniDimension child account.
- Built in `R2` to be integrated into `tringflow/unified_platform`.

## 2. Tech Stack (Matched to `unified_platform`)
- **Runtime:** Node `>=22.19`, TypeScript (ESM), `tsx`
- **Backend:** `fastify` (v5), `pg` + `@electric-sql/pglite` (local/test Postgres), `zod`
- **Frontend (planned):** `react` (19), `react-router`, `@tanstack/react-query`, `tailwindcss` (v4), `vite`
- **Testing:** `vitest`
- **OmniDimension:** HTTP requests using `fetch`, wrapped behind our own `OmniDimensionClient` adapter with a mock implementation for local development and testing.

## 3. Folder Structure
```
R2/
├── CONTEXT.md                  # This file
├── package.json                # Dependencies & scripts
├── tsconfig.json               # TypeScript config
├── vitest.config.ts            # Vitest config
├── .env.example                # Required env vars (OMNIDIMENSION_API_KEY, etc.)
├── src/
│   ├── server.ts               # Fastify app & route registration
│   ├── config.ts               # Env config (Zod-validated)
│   ├── auth/
│   │   ├── credentials.ts       # Password hashing and random token utilities
│   │   └── sessions.ts          # Session creation, rotation, authentication and throttling
│   ├── db/
│   │   ├── client.ts           # PGlite (dev/test) & pg (prod) connection
│   │   └── schema.sql          # Core tables (orgs, users, transactions, audit_log, etc.)
│   ├── omnidimension/
│   │   ├── types.ts            # Typed request/response contracts
│   │   ├── client.ts           # OmniDimensionClient interface + HTTP & Mock implementations
│   │   ├── provision.ts        # Reusable organization provisioning operation
│   │   ├── worker.ts           # PostgreSQL job claiming, lease renewal, and retries
│   │   └── index.ts            # Factory selecting HTTP vs Mock based on env
│   └── routes/
│       ├── auth.ts             # Login, refresh, logout, identity and invitation acceptance
│       ├── health.ts           # GET /health
│       ├── orgs.ts             # Stage 1: Signup & org setup + child provisioning
│       └── billing.ts          # Stage 3: Minute transfers & call line (concurrency) updates
└── test/
    ├── auth.test.ts            # Authentication, token rotation, membership and tenant isolation
    └── phase1.test.ts          # Org setup, background provisioning and billing/oversell guard
```

## 4. Current Status
- **Phase 1 (Base):** Scaffolding project config, DB schema, `OmniDimensionClient` adapter (with mock mode for running without a live master key), and Stage 1/3 core routes.
- **Provisioning reliability:** Signup atomically creates the organization, owner, and job, then returns `201` with `provisioning`. A background worker claims jobs using row locks, maintains a renewable lease and retries with backoff and jitter. `GET /orgs/:orgId/status` reports `provisioning`, `active`, or `provisioning_failed` for the provisioning lifecycle.
- **Authentication and tenant access:** Signup requires an owner password and creates a session. Users log in with email and password, authenticate using bearer access tokens, rotate refresh tokens, and log out. Organization and billing endpoints enforce the authenticated organization. Owners can invite additional owners or editors with independent credentials; both roles share the same customer organization.
- **Next:** Build the login/team frontend, add verified email delivery and credential recovery, and operational recovery for exhausted provisioning jobs. Validate the real reseller API, integrate payment webhooks, and build Phase 2 (Agents & test calls).

### Authentication and team API

| Method | Route | Access and purpose |
| --- | --- | --- |
| POST | `/orgs/signup` | Public; existing signup fields plus `ownerPassword` (15–128 characters). Returns organization/user IDs and session tokens. |
| POST | `/auth/login` | Public; `email` and `password`. Returns identity and session tokens. |
| POST | `/auth/refresh` | `refreshToken`; rotates both tokens and returns the replacement pair. |
| POST | `/auth/logout` | `refreshToken`; revokes the associated session. |
| GET | `/auth/me` | Bearer access token; returns `userId`, `orgId`, `email` and `role`. |
| GET | `/orgs/:orgId/status` | Same-organization bearer access token; returns provisioning status. |
| GET | `/orgs/:orgId/members` | Same-organization bearer access token; lists users and roles. |
| POST | `/orgs/:orgId/invitations` | Same-organization owner; `email` and optional `role` (`editor` by default). Returns a one-time `token` valid for 24 hours. |
| POST | `/auth/accept-invitation` | Public; `token` and new `password`. Creates team membership and returns session tokens. |
| POST | `/billing/minutes`, `/billing/lines` | Same-organization bearer access token; require an active organization. |

Protected requests send `Authorization: Bearer <accessToken>`. Invitations are returned to the owner for private delivery. Access tokens last 15 minutes and sessions expire after 30 days from login or signup. Refresh rotation invalidates both the previous access and refresh tokens.

## 5. Engineering Documentation Practice

- Every code, schema, test, dependency, configuration, or architecture change must include a corresponding update to `CONTEXT.md` in the same commit.
- Keep the current architecture, implementation status, and next steps accurate.
- Add a dated changelog entry describing the change, the reasoning behind significant decisions, verification performed, and any remaining work.
- Attribute each changelog entry to `@mk-ctrl`.
- Record important design trade-offs and engineering concepts so the reasoning remains available to future contributors and for interview preparation.

## 6. Changelog

### 2026-12-21 — Authentication and organization team accounts

**Author:** @mk-ctrl

- Added salted scrypt password hashing using Node's crypto module. Login normalizes email addresses and provides generic errors for invalid credentials; new passwords require 15–128 characters.
- Added random opaque access and refresh tokens, stored only as SHA-256 hashes in PostgreSQL. Database-backed sessions allow immediate revocation and current membership checks. Refresh rotates both tokens through a conditional atomic update so simultaneous refresh attempts cannot both succeed.
- Signup now atomically creates the organization, first owner with password hash, provisioning job and login session. The client can check its provisioning status immediately with the access token.
- Simplified roles to owner and editor. Owners can invite teammates, and both roles have the same organization and billing access at this stage. Existing developer, campaign manager and viewer roles migrate to editor. Each user has an independent login and belongs to one organization.
- Added one-time 24-hour invitations. Accepting an invitation creates the user and session transactionally without scheduling a second OmniDimension child account. Owners share the invitation token privately until email delivery is integrated.
- Protected all organization reads, invitation operations and billing routes by using the authenticated membership as the tenant boundary. Added fixed-window database-backed throttling for password login, signup and invitation acceptance attempts.
- Existing accounts created before password support retain their records but require verified password enrollment before login. Case-insensitive email uniqueness is enforced; any legacy accounts whose emails differ only by letter case need resolution before applying that index. Application deployment still needs TLS, verified email delivery, account recovery, trusted proxy configuration for IP throttling, and cleanup of expired session/throttling records.
- Run integration suites sequentially with an increased timeout to accommodate embedded PostgreSQL and real scrypt hashing on resource-constrained machines.
- Verified TypeScript and all seven integration tests, covering successful login, incorrect credentials, token rotation and expiration, logout, rate limiting, invitation expiry and single-use acceptance, shared team access, cross-tenant rejection, and the existing provisioning and billing workflow.
- Security references: [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [OWASP authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html), and [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

### 2026-12-21 — Asynchronous provisioning worker

**Author:** @mk-ctrl

- Moved remote provisioning out of the signup request. The worker starts with the Fastify application and stops before the database closes. Tests can drive it explicitly.
- Extended the PostgreSQL job table with attempt counts, availability, a lease token, expiry, terminal failure and creation-attempt tracking. Existing pending jobs are treated as potentially attempted so the upgrade remains safe.
- Claim one available job atomically using `FOR UPDATE SKIP LOCKED`. Use a 60-second lease, a heartbeat every 20 seconds, and a unique token to reject writes by stale workers. Network calls occur outside the claiming transaction.
- Schedule retries using capped exponential backoff with jitter and a maximum of five attempts. After exhaustion the status endpoint reports `provisioning_failed`.
- Reconcile provider accounts using the deterministic email alias and `GET /reseller/organizations`. Persist a creation-attempt marker before issuing `POST /reseller/users/add`. If the result is uncertain and the subsequent lookup is empty, only reconciliation is retried until failure; a second create could duplicate an account. Provider-side idempotency and consistency guarantees have yet to be established.
- Updated the live provisioning adapter to use the documented API base URL, numeric identifiers, account listing, and dashboard access-control request. Live signup requires an E.164 `ownerPhone` because the provider requires a phone number. Mock signup can omit it.
- Verified the TypeScript check, five integration tests for successful background provisioning, signup rollback, retry scheduling, lease renewal and takeover, response-loss reconciliation, and bounded retry exhaustion, plus a development-mode smoke test of automatic worker startup.
- Remaining work includes an authenticated status API and administrator recovery after terminal failure, live credential-based integration testing, and validation against a standalone PostgreSQL instance. The embedded local database and mock provider are in-memory; production durability depends on configuring PostgreSQL and the live provider.
- Provider references: [account listing](https://docs.omnidim.io/docs/api-reference/reseller-clients/listChildOrganizations), [child creation](https://docs.omnidim.io/docs/api-reference/reseller-clients/addUser), [dashboard access](https://docs.omnidim.io/docs/api-reference/reseller-clients/setUserAccessControl).

### 2026-12-19 — Establish project documentation convention

**Author:** @mk-ctrl

- Established `CONTEXT.md` as the required living engineering record for all future commits.
- Updated the OmniDimension integration description to reflect the current HTTP and mock adapters.

### 2026-12-19 — Initial backend and durable provisioning queue (`10944f6`)

**Author:** @mk-ctrl

- Established the Fastify backend, PostgreSQL schema, OmniDimension adapter, organization signup, and billing endpoints.
- Extracted provisioning into a reusable operation and introduced the `provisioning_jobs` table.
- Enclosed organization, owner, and provisioning job creation in one database transaction to prevent partial signup records.
- Chose PostgreSQL for the job queue because enqueueing can be committed atomically with signup. Redis and BullMQ remain options as workload and queue requirements grow.
- Verified TypeScript compilation and both integration tests, including rollback after a duplicate signup and retention of pending jobs after provider failure.
- Remaining work includes background job claiming, lease expiration and renewal, retry scheduling, and remote account reconciliation. Provisioning currently executes synchronously during signup.
