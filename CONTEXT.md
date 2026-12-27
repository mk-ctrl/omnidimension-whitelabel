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
- **Frontend:** `react` (19), `react-router`, `@tanstack/react-query`, `tailwindcss` (v4), `vite`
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
│   ├── billing/
│   │   ├── operations.ts       # Atomic capacity reservation and provider fulfillment
│   │   ├── payment-provider.ts # Hosted checkout contracts and signature validation
│   │   ├── payments.ts         # Durable checkout and payment-event state transitions
│   │   └── worker.ts           # Background fulfillment of verified payments
│   ├── omnidimension/
│   │   ├── types.ts            # Typed request/response contracts
│   │   ├── agent-contracts.ts  # Provider agent and call payload validation/mapping
│   │   ├── number-contracts.ts # Number inventory, purchases and verification contracts
│   │   ├── campaign-contracts.ts # Bulk campaign payloads and progress mapping
│   │   ├── usage-contracts.ts  # Customer-facing usage and wallet mapping
│   │   ├── verification-contracts.ts # Carrier step definitions and response validation
│   │   ├── knowledge-contracts.ts # PDF library and voice catalog mapping
│   │   ├── client.ts           # OmniDimensionClient interface + HTTP & Mock implementations
│   │   ├── provision.ts        # Reusable organization provisioning operation
│   │   ├── worker.ts           # PostgreSQL job claiming, lease renewal, and retries
│   │   └── index.ts            # Factory selecting HTTP vs Mock based on env
│   └── routes/
│       ├── agents.ts           # Tenant-scoped agent CRUD and test calls
│       ├── numbers.ts          # Phone number search, purchase and assignment
│       ├── calls.ts            # Paginated call history and transcripts
│       ├── campaigns.ts        # Draft creation, campaign actions and progress
│       ├── payments.ts         # Hosted checkout and signed webhooks
│       ├── usage.ts            # Tenant-scoped provider usage
│       ├── verification.ts     # KYC requirements, submissions and document relay
│       ├── knowledge.ts        # PDF library and voice catalog
│       ├── voice-scope.ts      # Shared authentication and child account scope
│       ├── auth.ts             # Login, refresh, logout, identity and invitation acceptance
│       ├── health.ts           # GET /health
│       ├── orgs.ts             # Stage 1: Signup & org setup + child provisioning
│       └── billing.ts          # Stage 3: Minute transfers & call line (concurrency) updates
└── test/
    ├── agents.test.ts          # Agent lifecycle, tenant isolation and call deduplication
    ├── auth.test.ts            # Authentication, token rotation, membership and tenant isolation
    ├── billing.test.ts         # Concurrent reservation and provider uncertainty
    ├── campaigns.test.ts       # Draft lifecycle, isolation and contact pagination
    ├── knowledge.test.ts       # Library and attachment lifecycle
    ├── numbers.test.ts         # Number ownership, purchase and recovery
    ├── omnidimension-agents.test.ts # HTTP adapter contract tests
    ├── omnidimension-numbers.test.ts # Number/call HTTP adapter contracts
    ├── payments.test.ts        # Hosted checkout, signature and worker fulfillment
    ├── postgres.integration.test.ts # Optional standalone PostgreSQL integration
    ├── usage.test.ts           # Scoped usage reports
    ├── verification.test.ts    # Carrier verification and document forwarding
    └── phase1.test.ts          # Org setup, background provisioning and billing/oversell guard
```

## 4. Current Status
- **Phase 1 (Base):** Scaffolding project config, DB schema, `OmniDimensionClient` adapter (with mock mode for running without a live master key), and Stage 1/3 core routes.
- **Provisioning reliability:** Signup atomically creates the organization, owner, and job, then returns `201` with `provisioning`. A background worker claims jobs using row locks, maintains a renewable lease and retries with backoff and jitter. `GET /orgs/:orgId/status` reports `provisioning`, `active`, or `provisioning_failed` for the provisioning lifecycle.
- **Authentication and tenant access:** Signup requires an owner password and creates a session. Users log in with email and password, authenticate using bearer access tokens, rotate refresh tokens, and log out. Organization and billing endpoints enforce the authenticated organization. Owners can invite additional owners or editors with independent credentials; both roles share the same customer organization.
- **Agent management:** Owners and editors of active organizations can create, list, view, update and delete voice agents and dispatch telephone test calls through Tringflow's authenticated API. The backend selects the matching child account, and the provider holds the agent configuration. PostgreSQL records test call reservations and dispatch outcomes.
- **Agent knowledge and catalog:** Customers can browse the standard voice catalog, upload PDF knowledge files, list their library, attach and detach files from owned agents, and delete files. Agent details show attached file IDs. Document bytes and temporary provider download links are not persisted in Tringflow.
- **Phone numbers and call history:** Customers can discover carrier verification status and requirements, submit verification steps and documents, search and order numbers, attach/detach agents, release numbers, and retrieve scoped call history and transcripts. Provider purchase idempotency is supplemented by a durable local order record.
- **Billing reliability:** Minute/line purchases reserve a durable billing operation; line purchases serialize capacity reservations through a singleton PostgreSQL row. A confirmed provider result updates the ledger and organization atomically. Direct purchases are limited to simulated development/test environments.
- **Verified payments:** USD checkout uses Stripe Checkout and INR uses Razorpay Standard Payment Links. Server-configured integer minor-unit prices determine the quote. Signed webhooks atomically record payment and queue fulfillment, which a separate PostgreSQL-backed worker processes. Gateway configuration and approved prices must be supplied before enabling checkout.
- **Deployment and database:** Production requires an explicit PostgreSQL connection and provider configuration. The standalone PostgreSQL 16 concurrency integration test is opt-in using `TRINGFLOW_TEST_DATABASE_URL` against a dedicated disposable database. Embedded PGlite remains available for local development and the default suite.
- **Campaigns:** Active organizations can create draft outbound campaigns with contact variables, list and inspect campaigns, explicitly start, pause or resume them, and fetch live progress. Draft creation reserves a PostgreSQL idempotency key before contacting the provider.
- **Usage and contact results:** Customers can read their provider-reported USD balance, usage minutes, call count and total spend for a selected period, as well as cursor-paginated campaign contact outcomes linked to scoped call history.
- **Frontend:** The React workspace is integrated into `main`. Mock browser checks covered signup, provisioning, dashboard data, agent creation, number search, and carrier registration fields.
- **Next:** Frontend pagination, checkout return and recovery across reloads, carrier-specific conditional fields, and browser tests for remaining mutations. Backend and deployment work includes payment reconciliation and refunds, campaign scheduling, live reseller and payment validation, account recovery, provisioning operations, and post-call usage reconciliation.

### Campaign API

All endpoints use the authenticated child account. Creating a campaign requires an `Idempotency-Key` and a body containing `name`, `agentId`, `numberId`, `concurrency`, and `contacts` (1–1,000 entries with `phoneNumber` and optional scalar `variables`). Creation always saves a draft. Starting or resuming requires sufficient purchased concurrency and a positive recorded minute balance.

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/campaigns` | Create a draft and return its creation status and provider campaign ID. |
| GET | `/campaigns/creations/:creationId` | Inspect a tenant's recorded creation attempt. |
| GET | `/campaigns` | List campaigns with pagination. |
| GET | `/campaigns/:campaignId` | Read a campaign's details. |
| POST | `/campaigns/:campaignId/actions` | Explicitly start, pause or resume using an `action` field. |
| GET | `/campaigns/:campaignId/progress` | Read aggregate campaign progress. |
| GET | `/campaigns/:campaignId/contacts` | Read per-contact results, up to 150 per page. Supply `cursor` from the previous response to continue. |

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
| GET | `/billing/operations/:operationId` | Inspect a tenant's recorded billing operation. |
| GET | `/billing/summary`, `/billing/transactions` | Read local recorded minutes, allocated lines and transaction history. |
| GET | `/billing/usage?month=2026-12` | Read provider-reported USD wallet balance, calls, voice/telephony minutes and spend. Also accepts `dateFrom` and `dateTo` (up to 366 days), or defaults to the provider's current month. |
| POST | `/billing/checkout` | Create or replay hosted checkout with `{ "kind": "minutes" or "lines", "quantity": positive integer }` and `Idempotency-Key`. |
| GET | `/billing/checkouts/:operationId` | Read checkout, payment and fulfillment status for the authenticated tenant. |
| POST | `/webhooks/payments/stripe`, `/webhooks/payments/razorpay` | Provider-signed webhooks; no customer token. Invalid signatures are rejected. |

### Payment configuration and lifecycle

Set the four `BILLING_*_PRICE_*_MINOR` values to approved retail unit prices in cents or paise. No retail prices are assumed by the backend. Configure Stripe secret and webhook keys plus success/cancel URLs for USD, and Razorpay API and webhook keys for INR. Use gateway test keys with the mock OmniDimension adapter and live keys with the live adapter. The mode is stored with each checkout and checked again at event ingestion and fulfillment. `OMNIDIMENSION_CHILD_COST_PER_MIN` configures the provider-side child rate independently; it preserves the previous default and should be confirmed before live deployment.

1. Checkout reserves capacity and persists the quote in PostgreSQL before obtaining a hosted link. The browser uses the returned `checkoutUrl` and polls the checkout status.
2. Configure Stripe event delivery for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.expired`. Configure Razorpay delivery for `payment_link.paid`, `payment_link.expired`, and `payment_link.cancelled`.
3. Validate the raw body signature, provider, payment ID, local operation reference, exact amount/currency, and final payment status. Record the event and transition to `paid` together. Signed unpaid expiry releases the reserved capacity.
4. The billing worker claims the paid operation once, calls OmniDimension outside a transaction, and atomically commits the ledger and entitlement on success. A paid operation with uncertain fulfillment retains its reservation and remains visible as `unknown` with `paymentStatus: paid` for reconciliation.

Checkout records whose creation outcome is uncertain are retained for review; a signed event matching their reference can later reconcile payment. Refund handling, gateway polling when webhook delivery is missing, and administrative repair of uncertain operations are still required for live operation. Returning to a checkout success URL does not grant entitlements.

Protected requests send `Authorization: Bearer <accessToken>`. Invitations are returned to the owner for private delivery. Access tokens last 15 minutes and sessions expire after 30 days from login or signup. Refresh rotation invalidates both the previous access and refresh tokens.

### Agent and test-call API

Every route requires the access token of an owner or editor in an active organization. The backend resolves both provider identifiers from the authenticated organization.

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/agents` | Create an agent with an `Idempotency-Key` header. |
| GET | `/agents?page=1&pageSize=30` | List agents with pagination. |
| GET | `/agents/:agentId` | Get agent settings and status. |
| GET | `/catalog/voices` | Browse documented standard voice catalog entries with optional provider and pagination. |
| GET | `/knowledge/files` | List the authenticated child's knowledge file metadata. |
| POST | `/knowledge/files?filename=guide.pdf` | Upload raw PDF bytes with `Content-Type: application/pdf` and `Idempotency-Key`, up to 10 MiB. |
| GET | `/knowledge/uploads/:uploadId` | Inspect a recorded upload attempt. |
| POST | `/agents/:agentId/knowledge/:fileId` | Attach or detach an owned file using `{ "action": "attach" or "detach" }`; optional `whenToUse` on attach. |
| DELETE | `/knowledge/files/:fileId` | Explicitly delete an owned file and its provider-side attachments. |
| PATCH | `/agents/:agentId` | Update any supported settings; omitted fields are preserved. |
| DELETE | `/agents/:agentId` | Delete an agent. |
| POST | `/agents/:agentId/test-calls` | Dispatch a phone call with `phoneNumber` in international format and an `Idempotency-Key` header. Requires purchased lines and a positive local minute balance. |
| GET | `/test-calls/:callId` | Read the dispatch state and any available call outcome, duration and transcript. |

Example agent creation body:

```json
{
  "name": "Receptionist",
  "instructions": [{ "title": "Purpose", "body": "Help callers book appointments.", "enabled": true }],
  "welcomeMessage": "Hello, how can I help?",
  "languages": ["English"],
  "callType": "outgoing"
}
```

An optional `voice` object takes `provider`, `voiceId`, and optional `speechSpeed` (0.5–2). Omitting voice settings uses the child's provider defaults. Language names and voice identifiers must be supported by the provider. Clients should reuse the same idempotency key for retries of an operation and generate a new key for intentional new actions. Agent creation uses the provider's documented 24-hour idempotency window. Test-call reservations persist in PostgreSQL. A call status of `unknown` means dispatch was uncertain; it must be checked before intentionally starting another call. `result` is `null` while a matching call log is unavailable.

### Phone numbers and call history API

All endpoints require an authenticated active organization. Number rentals are charged by OmniDimension against the linked child balance in USD.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/numbers/verification` | Carrier discovery, verification status and whether purchasing is allowed. |
| GET | `/numbers/verification/requirements?region=IN&carrier=carrier-2-new` | Read carrier-provided verification steps and field requirements. |
| POST | `/numbers/verification/:step` | Submit a JSON step with `region`, `carrier`, and `fields` containing the values requested by the carrier. |
| POST | `/numbers/verification/:step/document?region=IN&carrier=carrier-2-new` | Submit raw PDF, PNG or JPEG bytes with the corresponding `Content-Type` (up to 10 MiB). The backend forwards multipart data. |
| GET | `/numbers/search?region=US&carrier=carrier-us` | Search the carrier's inventory; optional `pattern`, `page`, `pageSize`. |
| GET | `/numbers` | List owned numbers with pagination. |
| POST | `/numbers/purchase` | Buy `{region, carrier, phoneNumber}` with `Idempotency-Key`; replay the same key and payload after a timeout. |
| GET | `/numbers/orders/:orderId` | Inspect a local order by its ID. |
| PUT | `/numbers/:numberId/agent` | Attach `{agentId}` to the number. |
| DELETE | `/numbers/:numberId/agent` | Detach the number from its agent. |
| DELETE | `/numbers/:numberId` | Release the purchased number back to the provider. |
| GET | `/calls` | Paginated call logs; optional `agentId`, `page`, `pageSize`. |
| GET | `/calls/:callId` | Call outcome, direction, duration and structured transcript. |

Carrier verification requirements and document submission need additional implementation before an unverified customer can complete KYC solely through Tringflow. The provider itself enforces the verification and wallet checks on purchase.

## 5. Engineering Documentation Practice

- Every code, schema, test, dependency, configuration, or architecture change must include a corresponding update to `CONTEXT.md` in the same commit.
- Keep the current architecture, implementation status, and next steps accurate.
- Add a dated changelog entry describing the change, the reasoning behind significant decisions, verification performed, and any remaining work.
- Attribute each changelog entry to `@mk-ctrl`.
- Record important design trade-offs and engineering concepts so the reasoning remains available to future contributors and for interview preparation.

## 6. Changelog

### 2026-12-27 — Portfolio README and mock demo walkthrough

**Author:** @mk-ctrl

- Replaced the placeholder root README with a project overview, engineering decisions, local mock setup, and verified versus pending integration work. Expanded the frontend guide with a simulated test-call walkthrough using the existing development billing endpoint.

### 2026-12-25 — Local reseller trial preparation and checkout recovery

**Author:** @mk-ctrl

- Scoped the trial to the local API and frontend with manual invitation tokens. Documented separate mock and live database state, key configuration and the order of provider checks in `web/README.md`. Explicit live mode now rejects a missing API key.
- Added an authenticated, paginated checkout history so Billing can recover the recorded checkout and fulfillment state after a return or reload. Billing updates the balance and transaction views after observed fulfillment. Hosted payment and live carrier redirect configuration still depend on their respective providers.
- Added pagination to the main agent, number, campaign, call and billing lists, with cursor navigation for campaign contacts. Provider-specific carrier forms, advanced campaign scheduling and payment reconciliation still require further work.
- Both TypeScript checks and the production web build passed. The default suite passed 26 tests, with the standalone PostgreSQL case skipped. Checkout recovery tests checked tenant isolation and pagination.

### 2026-12-24 — Merge frontend workspace into main

**Author:** @mk-ctrl

- Integrated the React workspace and expanded agent controls from `feature/frontend` (`8066102`, `f1ffc88`). Updated the project status to reflect the frontend now on `main` and the remaining browser and live integration work.

### 2026-12-23 — Synchronize backend with the Tringflow repository

**Author:** @mk-ctrl

- Merged the organization repository's existing `main` history with the latest eight backend milestones and preserved its README.
- Established [tringflow/omni-reseller-master-child](https://github.com/tringflow/omni-reseller-master-child) as the upstream for ongoing development on `main`. The backend code and tests are unchanged by the merge.

### 2026-12-23 — Production configuration and standalone PostgreSQL verification

**Author:** @mk-ctrl

- Production now refuses to start without a PostgreSQL connection or with an implicit mock provider. Explicit mock mode remains available for demos with a persistent database.
- Persisted the gateway test/live mode alongside each payment checkout. Verify the mode again when receiving payment events and when the billing worker claims a paid operation, preventing a test payment from allocating live OmniDimension resources after a configuration change. Existing checkout rows without a recorded mode need operational reconciliation before fulfillment.
- Added an opt-in standalone PostgreSQL integration suite. It runs against an empty disposable database supplied with `TRINGFLOW_TEST_DATABASE_URL` and creates test organizations; keep it separate from any working database.
- Ran the standalone integration against PostgreSQL 16 in a temporary local Docker container. Both tests passed, including concurrent signup provisioning, simultaneous capacity reservations for two organizations, duplicate signed-event recording, test/live mode rejection, and competing billing worker claims using actual PostgreSQL row locks. Removed the disposable container after testing.
- TypeScript and the default full suite passed (22 tests across 13 files, with the external-database case skipped by default and verified separately as described above).

### 2026-12-23 — Agent knowledge library and voice catalog

**Author:** @mk-ctrl

- Added authenticated standard voice catalog browsing with bounded pagination and provider filter. The catalog exposes the documented name, display name, service, catalog identifier and tags. Availability of specific catalog voices for a live child account still needs verification.
- Added tenant-scoped PDF upload, listing, attachment, detachment and deletion. Provider file IDs and agent ownership are checked before mutations; agent details include provider-reported attached file IDs and support the documented `bot_call_type` field. Temporary storage download links are omitted.
- Uploads store a payload fingerprint and durable unique organization/key reservation before sending Base64 document content to the provider. A duplicate key replays its result; an uncertain upload is not automatically reissued. Document content is not stored in the Tringflow database.
- TypeScript and all 21 tests across 12 files passed, including concurrent upload replay, lost-response recovery, scope checks on files and agents, attachment state and provider payload mapping. The mock stores file metadata and attachment state without retaining document bytes. Live storage quotas, processing and voice catalog compatibility require a reseller account to confirm.
- Provider references: [voice catalog](https://docs.omnidim.io/docs/api-reference/providers/listVoices), [knowledge upload](https://origin-docs.omnidim.io/docs/api-reference/knowledge-base/uploadKnowledgeBaseFile), [knowledge listing](https://origin-docs.omnidim.io/docs/api-reference/knowledge-base/listKnowledgeBaseFiles), [agent details](https://origin-docs.omnidim.io/docs/api-reference/agents/getAgent).

### 2026-12-23 — Carrier verification steps and document relay

**Author:** @mk-ctrl

- Added dynamic carrier requirements, submission/OTP/redirect steps, and document uploads using the provider's published flow. The backend resolves the child user from the authenticated session, verifies submitted fields against the carrier's requirements, and leaves step ordering and conditional identity checks to the provider.
- The frontend supplies a raw PDF, PNG or JPEG document. The backend validates the declared type, file signature and 10 MiB limit and forwards it as multipart data with the scoped user ID. Identity values, codes, document bytes and one-time redirect links are not written to PostgreSQL or application logs. Verification responses use `Cache-Control: no-store` and generic error reporting.
- Redirect verification requires `KYC_RETURN_URL` to be a configured HTTPS page on Tringflow. The frontend opens the provider's short-lived link and polls the named step; the return page itself does not establish verification.
- Mock mode simulates the new Indian carrier verification sequence per child account, without retaining submitted identity values or documents. Existing mock carrier workflows remain preverified. Real provider credentials, carrier-specific response variations, frontend form construction and end-to-end verification with authorized test identities remain outstanding.
- TypeScript and targeted verification/number tests passed, including field injection rejection, invalid document rejection, safe redirect configuration, tenant isolation and multipart upload mapping.
- Provider references: [carrier verification guide](https://docs.omnidim.io/docs/reseller/your-clients/verification), [requirements endpoint](https://docs.omnidim.io/docs/api-reference/reseller-verification/getResellerKycRequirements), [step submission](https://docs.omnidim.io/docs/api-reference/reseller-verification/submitResellerKycStep).

### 2026-12-23 — Customer usage and campaign contact results

**Author:** @mk-ctrl

- Added `/billing/usage` using the provider's single-client usage endpoint. The server resolves the organization ID from authenticated membership, validates a month or bounded custom date range, and returns only customer-facing usage and balance figures. Parent margin and other reseller data are omitted; the local transaction ledger remains the purchase record. Mock mode counts simulated calls and leaves unavailable provider financial figures null.
- Added cursor pagination for campaign contacts, including individual outcomes, retry attempt, call log ID and duration. The client can request a transcript through the existing scoped call-details endpoint. Provider recording URLs containing temporary tokens are omitted.
- Enforced the provider's campaign concurrency ceiling at draft creation, as well as start/resume. Verified the scoped API, two-page traversal, HTTP payload mapping, date range validation, and rejection of another organization's records and provider margin data. TypeScript and the targeted four tests passed.
- Provider references: [single-client usage](https://docs.omnidim.io/docs/api-reference/reseller-usage/getResellerClientUsage), [campaign contact results](https://origin-docs.omnidim.io/docs/api-reference/bulk-calls/listBulkCallLines), [campaign concurrency](https://origin-docs.omnidim.io/docs/bulk-calls/api).

### 2026-12-23 — Hosted checkout and signed payment fulfillment

**Author:** @mk-ctrl

- Implemented currency-specific hosted checkout using Stripe and Razorpay, with prices configured exclusively on the backend in integer minor units. Signup also uses a server-configured provider child rate instead of accepting a customer-supplied rate. No live retail prices or credentials were assumed.
- Quote and capacity reservation are persisted together with the checkout record. Unique organization/key constraints prevent multiple links for a retried request. Checkout creation failures distinguish definitive rejection from an uncertain result, and gateway/OmniDimension test and live modes must match.
- Added raw-body signature validation using HMAC and constant-time comparison, Stripe timestamp and live-mode checks, and exact checkout/amount/currency matching. Payment events and the `paid` state are written in one transaction. Repeated or out-of-order notifications cannot allocate credits or lines twice.
- A billing worker claims paid operations with `FOR UPDATE SKIP LOCKED`, then performs remote fulfillment outside the transaction. The provider's credit transfer lacks documented idempotency, so interrupted or uncertain operations are marked unknown and held for reconciliation instead of reissuing the purchase. An expired checkout releases capacity only after signed provider confirmation or if its local reservation was never claimed.
- TypeScript and all 15 tests across nine files passed, exercising both gateway request payloads, signature rejection, conflicting amounts, duplicate checkout/webhook events, competing line reservations, expiry, and uncertain checkout/fulfillment recovery using mocked responses. Real gateway accounts, sandbox verification, refunds, event polling/reconciliation, invoice issuance and tax configuration remain outstanding. No real payments were made.
- Provider references: [Stripe Checkout API](https://docs.stripe.com/api/checkout/sessions/create), [Stripe fulfillment](https://docs.stripe.com/checkout/fulfillment), [Razorpay payment links API](https://razorpay.com/docs/api/payments/payment-links/create-standard), [Razorpay payment link events](https://razorpay.com/docs/webhooks/payment-links).

### 2026-12-23 — Draft campaigns and live progress

**Author:** @mk-ctrl

- Added scoped campaign creation, listing, details, start/pause/resume and aggregated progress to the HTTP and mock adapters, using the provider's documented bulk-call contracts. Draft creation checks agent and number ownership and never starts calls automatically.
- A unique PostgreSQL reservation per organization and idempotency key stores the normalized request fingerprint; contact lists remain with the provider. Duplicate requests replay the original attempt, while a lost provider response is marked unknown and is deliberately not sent again. A crash leaving a pending reservation needs operational reconciliation before another campaign can be created safely.
- Starting and resuming validate recorded minutes and purchased concurrency; the provider enforces actual runtime limits. Mock mode simulates state transitions without dialing.
- TypeScript and two campaign tests passed, including concurrent creation, replay, tenant isolation, action transitions, lost response recovery, and HTTP draft/progress payload mapping. Scheduled campaigns, per-contact cursor results, additional campaign controls and live reseller verification remain outstanding.
- Provider references: [campaign API guide](https://docs.omnidim.io/docs/bulk-calls/api), [campaign listing](https://origin-docs.omnidim.io/docs/api-reference/bulk-calls/fetchBulkCalls), [start draft](https://docs.omnidim.io/docs/api-reference/bulk-calls/startBulkCall), [live progress](https://docs.omnidim.io/docs/api-reference/realtime).

### 2026-12-23 — Atomic capacity reservations and billing operations

**Author:** @mk-ctrl

- Fixed concurrent line-purchase overselling by serializing the short reservation transaction with `SELECT ... FOR UPDATE` on a singleton pool row. Pending and uncertain reservations count against the pool, and one unresolved line addition per organization avoids competing absolute concurrency updates.
- Provider network calls execute outside the database transaction. Confirmed operations atomically write the local transaction, update the organization, and mark the operation complete. Uncertain requests retain their reservation; duplicate keys replay the local operation without contacting the provider again.
- Corrected credit-transfer request and response mapping against the documented API; the provider's successful response may omit a transfer reference, which is stored as null.
- Added local billing summary, operation status and transaction history. The local minutes figure tracks recorded allocations until call-usage reconciliation is implemented.
- Direct minute and line purchase routes remain available for local mock testing. Live-provider and production requests require verified payment, since a client-supplied amount does not establish that payment occurred.
- TypeScript and the targeted eight tests passed, including the two-tenant concurrent reservation race, same-key replay, uncertain provider response, and existing authentication/provisioning/billing flows. Remaining work is payment checkout and signed event ingestion, operational reconciliation of held reservations, and actual live-provider verification.

### 2026-12-23 — Phone number lifecycle and call history

**Author:** @mk-ctrl

- Added tenant-scoped carrier verification status, number inventory search, purchase, listing, attachment, detachment and release. Responses exclude provider credentials and internal fields.
- Record number purchase requests in PostgreSQL, enforce one key per organization/payload, and claim in-flight orders with a lease. A lost response can retry with the same provider idempotency key; a completed local order is replayed without another charge.
- Added paginated call history and detailed structured transcripts using the authenticated organization scope. Reused the existing agent and call integration, and extracted shared voice route authentication/pagination.
- Verified TypeScript and all 11 tests, including the provider HTTP request contracts, lost purchase response recovery, cross-tenant access rejection, and existing agent/auth/provisioning/billing behavior.
- Live reseller credentials, full carrier verification submission (including sensitive documents), auto-renew settings, provider-specific number ownership edge cases and billing reconciliation remain to be validated. No live numbers were purchased and no calls were placed.
- Provider references: [number shop](https://docs.omnidim.io/docs/reseller/your-clients/numbers), [number list](https://docs.omnidim.io/docs/api-reference/phone-numbers/listPhoneNumbers), [purchase](https://docs.omnidim.io/docs/api-reference/phone-numbers/purchasePhoneNumber), [verification](https://docs.omnidim.io/docs/reseller/your-clients/verification), [call logs](https://docs.omnidim.io/docs/api-reference/calls/listCallLogs).

### 2026-12-21 — White-label agent management and telephone test calls

**Author:** @mk-ctrl

- Added authenticated agent CRUD with validated names, instruction sections, greetings, languages, voices, speech speed, and call direction. Both owners and editors can operate the shared customer account.
- Choose OmniDimension as the authoritative agent configuration store to avoid synchronizing a redundant local copy. Tringflow returns its own limited response shape and resolves child user and organization IDs from PostgreSQL, never from caller-supplied data. Provider reads include explicit ownership checks.
- Map create/update settings to the documented provider request format and restrict every agent/call operation by the child account. Scope agent creation idempotency keys by organization.
- Added PostgreSQL `test_calls` reservations with a unique organization/idempotency key. Record dispatch before contacting the provider to prevent duplicate dialing when concurrent calls or timeouts occur. Replays return the existing call; conflicting payloads return `409`. The provider's dispatch endpoint does not document idempotency, so uncertain responses are recorded and are not automatically redialed.
- Test calls use the authenticated child account's purchased lines and balance. The status API correlates the provider's request ID with recent scoped call logs and returns only outcome, duration and structured transcript. Fixed the live line-purchase adapter to send the child organization ID to the documented concurrency endpoint.
- The mock adapter simulates agent CRUD and completed calls; it does not place real calls. Live provider verification, tenant-scoped voice catalog discovery, call-log reconciliation beyond the latest 150 records, recovery of uncertain dispatch outcomes, usage accounting, and the frontend remain outstanding.
- Verified TypeScript and all nine tests across four files, including agent CRUD, client-scoped HTTP contracts, tenant isolation, idempotent creation and concurrent test-call retries, uncertain dispatch recovery, and the previous authentication, provisioning, and billing flows.
- Provider references: [client scoping](https://docs.omnidim.io/docs/reseller/your-clients/acting-as-clients), [agent creation](https://docs.omnidim.io/docs/api-reference/agents/createAgent), [agent details](https://docs.omnidim.io/docs/api-reference/agents/getAgent), [agent update](https://docs.omnidim.io/docs/api-reference/agents/updateAgent), [dispatch call](https://docs.omnidim.io/docs/api-reference/calls/dispatchCall), [call logs](https://docs.omnidim.io/docs/api-reference/calls/listCallLogs), [concurrency](https://docs.omnidim.io/docs/api-reference/reseller-clients/setChildConcurrency).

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

### 2026-12-23 — Frontend workspace foundation

**Author:** @mk-ctrl

- Added React 19, TypeScript, Vite, Tailwind CSS v4, React Router, TanStack Query, and Lucide under web/. The authorized unified_platform reference uses a charcoal sidebar, indigo highlights, compact panels, and the TringFlow mark; the voice workspace follows that visual language.
- Implemented login, signup, invitations, provisioning polling, logout, and bearer authentication with a shared token refresh. Sessions use per-tab session storage.
- Added initial API-backed overview, agent lifecycle, phone inventory and assignment, carrier verification and document submission, campaigns and progress, usage, PDF library/attachments, call history and hosted checkout screens. No live calls, purchases, or payments were performed.
- Vite forwards /api to port 3000; no backend route contracts changed. Production hosting needs a same-origin proxy and SPA fallback.
- Verified frontend TypeScript and production build, plus the backend suite (22 passing, 1 skipped standalone PostgreSQL test; 2 frontend API client tests passing). Localhost access from the sandbox could not reach separately started Vite/Fastify processes; full browser workflow verification remains outstanding.
- Next milestone: voice and test-call controls, pagination, carrier-specific conditional fields, durable retries and uncertain-operation recovery, checkout return experience, and mock browser verification.

### 2026-12-23 — Agent controls and mock browser verification

**Author:** @mk-ctrl

- Added voice catalog selection, speech-speed editing, explicit test-call dispatch with destination confirmation, and polling for call status and available transcripts. Carrier forms now expose documented string choices and input patterns and omit the server-owned redirect return URL.
- Checkout displays the server-reported amount, currency, payment and fulfillment status and uses the latest available hosted URL.
- Added in-session request fingerprinting to reuse idempotency keys after transport failures or uncertain operation responses, a live session generation check on refresh replay, and a synchronous duplicate-submission guard. Pending keys are kept in browser memory; persistent recovery and full operation tracking are still needed.
- Verified frontend TypeScript, production build, and three frontend API tests including key reuse after a network failure. With the mock Fastify server and Vite proxy running locally, browser smoke testing confirmed signup, background provisioning, dashboard data, creation and retrieval of a demo agent with catalog voice, US inventory search, and carrier registration fields. No calls, purchases, or payments were performed.
- Remaining work includes list pagination and campaign contact cursor navigation, richer carrier conditional rules and hosted verification configuration, checkout return and recovery across reload, and browser validation of all mutation workflows.
