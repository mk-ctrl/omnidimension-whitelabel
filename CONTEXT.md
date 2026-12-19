# Tringflow on OmniDimension — Context

> Living summary for Gemini Pro & development. Keep updated after each milestone.

## 1. Goal & Architecture
- **Tringflow** is a white-label voice-AI platform; **OmniDimension** runs the voice infrastructure in the background via a single parent (reseller) API key.
- Customers never see or log in to OmniDimension. Each customer organization maps 1:1 to an OmniDimension child organization + user (`user_id`).
- Built in `R2` to be integrated into `tringflow/unified_platform`.

## 2. Tech Stack (Matched to `unified_platform`)
- **Runtime:** Node `>=22.19`, TypeScript (ESM), `tsx`
- **Backend:** `fastify` (v5), `pg` + `@electric-sql/pglite` (local/test Postgres), `zod`
- **Frontend (planned):** `react` (19), `react-router`, `@tanstack/react-query`, `tailwindcss` (v4), `vite`
- **Testing:** `vitest`
- **OmniDimension:** `@omnidim-ai/client` (wrapped behind our own `OmniDimensionClient` adapter)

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
