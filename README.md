# Tringflow | White-label voice AI workspace

Tringflow gives each customer organization a single workspace for configuring voice agents, managing phone numbers, running outbound campaigns, and reviewing calls and usage. I built the React workspace and Fastify API around OmniDimension's reseller model. Each Tringflow organization has a linked child account, and the API keeps the reseller credential server-side.

## What I built

| Area | Capabilities |
| --- | --- |
| Accounts | Signup, login, session rotation, team invitations, and background child-account provisioning |
| Voice agents | Agent configuration, voice catalog, PDF knowledge files, and test-call dispatch |
| Telephony | Number inventory, purchase and assignment, carrier verification, call history, and transcripts |
| Campaigns | Drafts, start/pause/resume, progress, and per-contact outcomes |
| Billing | Minute and line allocations, Stripe and Razorpay checkout, signed webhooks, transaction history, and checkout recovery after reload |

## Engineering decisions

| Decision | Why I made it |
| --- | --- |
| **PostgreSQL-backed provisioning queue** | Signup creates the organization, first user, and provisioning job in one transaction. A worker claims jobs with row locks and a renewable lease, so a crash can be recovered without losing the job. Keeping the queue in PostgreSQL lets signup and enqueue commit together. |
| **Tenant scope derived from the session** | The API looks up organization membership and the linked provider account server-side. Provider credentials and tenant selection stay off the client. |
| **Verified payment and fulfillment as separate steps** | The webhook verifies the raw-body signature and matches the amount and currency to the checkout. PostgreSQL records payment before the API acknowledges it. A worker fulfills the purchase asynchronously, and Billing can resume tracking it after a reload. |
| **Capacity reservations and conservative retries** | A row lock serializes line reservations so concurrent purchases cannot oversell the shared pool. When a credit transfer may have succeeded but confirmation is lost, the operation is held for reconciliation to avoid double-crediting the customer. |
| **Interchangeable provider adapters** | Fastify uses the same typed interface for the live OmniDimension adapter and the mock. The mock supports local demos and repeatable tests without a reseller credential or phone charges. |

## Run locally in mock mode

You need **Node.js 22.19 or newer**, npm, and Git. Run these commands from a fresh clone in PowerShell.

```powershell
git clone https://github.com/mk-ctrl/omnidimension-whitelabel.git
cd omnidimension-whitelabel
npm.cmd ci
Copy-Item .env.example .env
```

The example config enables `OMNIDIMENSION_MOCK=true` and uses embedded PGlite when `DATABASE_URL` is empty. Keep the reseller and payment keys blank for this demo. The embedded database resets when the API process restarts.

Run the API and frontend in two terminals from the repository root.

```powershell
# Terminal 1
npm.cmd run dev:api
```

```powershell
# Terminal 2
npm.cmd run dev:web
```

Open [http://localhost:5173](http://localhost:5173). Sign up with a demo account, wait for provisioning, create an agent, and browse phone inventory. Use the [frontend walkthrough](web/README.md) to add a simulated line and try a test call. On macOS and Linux, use `cp .env.example .env` and `npm` in place of `npm.cmd`.

## Verification and project status

```sh
npm run typecheck
npm run typecheck:web
npm run build:web
npm test
```

The tests cover tenant isolation, provider request mapping, payment replay, and concurrent line reservations. The concurrency flow was also exercised against standalone PostgreSQL 16. The [engineering log](CONTEXT.md) records the implementation, test results, and trade-offs.

Local mock mode simulates voice operations. Live telephony, carrier verification, and hosted payments require provider configuration and end-to-end validation. Invitations use manually shared tokens. Automated refunds, reconciliation, and account recovery remain open.
