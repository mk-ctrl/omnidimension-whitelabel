# Tringflow on OmniDimension — Context

> Living engineering record for Tringflow. Update this file alongside every development change and commit.

**Author:** [@mk-ctrl](https://github.com/mk-ctrl)

## 1. Goal & Architecture
- **Tringflow** is a white-label voice-AI platform; **OmniDimension** runs the voice infrastructure in the background via a single parent (reseller) API key.
- Customers never see or log in to OmniDimension. Each customer organization maps 1:1 to an OmniDimension child organization + user (`user_id`).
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
│       ├── health.ts           # GET /health
│       ├── orgs.ts             # Stage 1: Signup & org setup + child provisioning
│       └── billing.ts          # Stage 3: Minute transfers & call line (concurrency) updates
└── test/
    └── phase1.test.ts          # Tests for org setup, roles, and billing/oversell guard
```

## 4. Current Status
- **Phase 1 (Base):** Scaffolding project config, DB schema, `OmniDimensionClient` adapter (with mock mode for running without a live master key), and Stage 1/3 core routes.
- **Provisioning reliability:** Signup atomically creates the organization, owner, and job, then returns `201` with `provisioning`. A background worker claims jobs using row locks, maintains a renewable lease and retries with backoff and jitter. `GET /orgs/:orgId/status` reports `provisioning`, `active`, or `provisioning_failed` for the provisioning lifecycle.
- **Next:** Add authenticated organization access and operational recovery for exhausted provisioning jobs. Validate the real reseller API, connect the frontend (`web/`), integrate payment webhooks, and build Phase 2 (Agents & test calls).

## 5. Engineering Documentation Practice

- Every code, schema, test, dependency, configuration, or architecture change must include a corresponding update to `CONTEXT.md` in the same commit.
- Keep the current architecture, implementation status, and next steps accurate.
- Add a dated changelog entry describing the change, the reasoning behind significant decisions, verification performed, and any remaining work.
- Attribute each changelog entry to `@mk-ctrl`.
- Record important design trade-offs and engineering concepts so the reasoning remains available to future contributors and for interview preparation.

## 6. Changelog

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
