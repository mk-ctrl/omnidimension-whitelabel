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
- **Provisioning reliability:** Extracted child provisioning into a reusable operation. Signup creates the organization, owner, and a PostgreSQL `provisioning_jobs` row in a single transaction. Successful provisioning activates the organization and completes the queued job atomically; failed attempts leave the job pending. Signup still attempts provisioning synchronously until the background worker is introduced.
- **Next:** Connect frontend (`web/`), background job queue for `users/add` retries, payment webhooks (Razorpay/Stripe), and Phase 2 (Agents & test calls).

## 5. Engineering Documentation Practice

- Every code, schema, test, dependency, configuration, or architecture change must include a corresponding update to `CONTEXT.md` in the same commit.
- Keep the current architecture, implementation status, and next steps accurate.
- Add a dated changelog entry describing the change, the reasoning behind significant decisions, verification performed, and any remaining work.
- Attribute each changelog entry to `@mk-ctrl`.
- Record important design trade-offs and engineering concepts so the reasoning remains available to future contributors and for interview preparation.

## 6. Changelog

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

### 2026-12-21 — Fix server startup on Windows

**Author:** @mk-ctrl

- `npm start` and `npm run dev:api` exited without listening on Windows because the entry-point check built a `file://` URL by string concatenation. It now uses `pathToFileURL`.
- Verified with `npm test`, `npm run typecheck`, and a request to `/health` on a running server.
- Added `npm run dev` as an alias for `dev:api`.
- Known issue: npm 11.6.0 removes platform-specific packages from `package-lock.json` on `npm install`, which breaks `npm test`. npm 11.20.0 did not. Use `npm ci`, or upgrade npm.

### 2026-12-21 — Match the OmniDimension API and fix signup

**Author:** @mk-ctrl

- Checked the adapter against OmniDimension's published OpenAPI spec. Fixed the base URL (`https://omnidim.io/api/v1`), the access-control and concurrency paths and bodies, integer IDs, and response shapes. A `success: false` response is now an error.
- Signup requires `ownerPhone` (stored on `users`), because `users/add` requires a phone and a retry worker will need it.
- The customer's price now comes from `SELL_RATE_INR` / `SELL_RATE_USD`, not from the signup request. The 0.05 defaults are placeholders. Optional `ACCOUNT_VALIDITY_DAYS` sets account expiry.
- Minutes and welcome minutes must be whole numbers. Line purchases update the child organization's limit.
- The transfer response has no reference, so `transactions.omni_transfer_ref` is left empty and `/billing/minutes` no longer returns `transferRef`.
- Verified with `npm test` and `npm run typecheck` against mocks and a stubbed `fetch`. Not yet run against the live API.
- Remaining: authentication, payment verification, duplicate-transfer protection (record the attempt, check the credit ledger before retrying), background retry worker, KYC and phone numbers.

### 2026-12-21 — Add a demo page for the prototype review

**Author:** @mk-ctrl

- Added a single-page demo at `/` (`src/demo/index.html`, `src/routes/demo.ts`): signup, add minutes, buy call lines, and a view of the shared line pool.
- The page has no login, so it is registered only in mock mode outside production. No build step or new dependencies.
- A duplicate signup email now returns 409 instead of 500.
- Verified with `npm test`, `npm run typecheck`, and a click-through in headless Edge at 1280px and 390px.
- This is a prototype, not the planned React frontend.

### 2026-12-21 — Customer and admin logins

**Author:** @mk-ctrl

- Customers sign up with a password, log in, and see minutes, call lines and credit history at `/`. An admin logs in at `/admin` and gives minutes and lines.
- `/billing/minutes` and `/billing/lines` now require an admin session. `amount` defaults to 0 for a free grant.
- Passwords are hashed with scrypt. Sessions are stored in the database and sent as HttpOnly, SameSite=Strict cookies, with a separate cookie per role. No new dependencies.
- Admin login comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. A built-in demo admin exists only in mock mode outside production.
- Verified with `npm test`, `npm run typecheck` and a browser click-through of both sides.
- Remaining: login rate limiting, password reset, email verification, and login or bot protection on `/orgs/signup`.

### 2026-12-21 — Voice agent web calls in the demo

**Author:** @mk-ctrl

- A customer with a call line and minutes can talk to a real voice agent from their dashboard (`src/routes/agent.ts`). The server creates one agent per company name and a one-time call session; the API key stays on the server.
- Added `@omnidim-ai/client` 0.1.0 for the browser audio, served from `node_modules` without a build step.
- With `OMNIDIMENSION_MOCK=true` and a key set, only the agent is real: accounts and credits stay mocked, and a call does not reduce the customer's demo minutes. It does spend the real account's balance.
- In demo mode with a real key the server listens on `localhost` only, because of the built-in admin password.
- Verified with `npm test`, `npm run typecheck`, and one short live call from headless Edge with a fake microphone (greeting received). Two-way speech has not been checked by a person.
- Remaining: per-customer agents under real child accounts, call logs, usage deduction, phone numbers and KYC.

### 2026-12-21 — Buy credits flow with a simulated payment

**Author:** @mk-ctrl

- Customers pick a minutes pack and/or call lines, review the order with tax, pay, and get an invoice number. The admin page lists recent payments.
- The payment is simulated and collects no card details. `/store` routes exist only in demo mode, because they credit accounts without taking money.
- Prices are computed on the server from sample values in `src/routes/store.ts`. None are agreed yet.
- Moved crediting logic into `src/credits.ts`, shared by admin grants and checkout.
- Verified with `npm test`, `npm run typecheck` and a browser click-through of the purchase.
- Remaining before real payments: a gateway (Razorpay/Stripe) with verified webhooks, crediting only after confirmation, proper tax invoices, and duplicate-order protection.

### 2026-12-21 — Customer-written agent instructions

**Author:** @mk-ctrl

- Customers edit their agent's greeting and instructions on the dashboard. They are stored on `organizations` and applied when the next call starts, through agent create or update.
- Each customer now has their own agent, named with a hash of the owner's email. Before, two companies with the same name would have shared one.
- Verified with `npm test`, `npm run typecheck`, and against the live API: create, update and replaced instructions, with no call placed.
- Remaining: knowledge base uploads, voice and language choice, and removing unused demo agents.

### 2026-12-21 — Deduct minutes after each web call

**Author:** @mk-ctrl

- Each web call's session ID is stored in `agent_calls`. When a dashboard or the admin page loads, finished calls are matched to OmniDimension's call logs (`call_request_id.id`) and their length is deducted once, to the second (`src/usage.ts`).
- The length comes from the provider, not the browser.
- Verified with `npm test`, `npm run typecheck`, and one live 6-second call that reduced the balance from 10 to 9.9 minutes.
- Limitations: usage is read only while a page is open, a call can run past the remaining balance (which stops at 0), and sessions are checked for one day. Production needs a post-call webhook or a background job.

### 2026-12-21 — Merge plan and MVP preview for the unified platform

**Author:** @mk-ctrl

- Added `docs/MERGE_PLAN.md`: how reselling moves into `tringflow/unified_platform`, in phases.
- Added `docs/mvp-preview.html`: a clickable mockup of the planned screens with sample data. Open it directly in a browser.
- Based on reading the unified platform's main branch; nothing was changed or run there.
