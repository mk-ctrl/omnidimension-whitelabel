# Adding reselling to the unified platform

**Status:** proposal, 21 December 2026. Preview of the screens: [mvp-preview.html](mvp-preview.html).

## The idea

The unified platform stays the only product customers see. We add a reselling layer to it: each customer workspace gets its own hidden OmniDimension account, minutes and call lines.

## What it looks like

| Who | Screen | What they do |
|---|---|---|
| Customer (workspace admin) | **Usage & billing** (new) | See minutes and lines, buy more, see calls and payments |
| Customer | **Voice** (exists) | Edit their agent and test it |
| Customer | **Integrations** (exists) | Choose where call results go (new section) |
| TringFlow (`default` workspace) | **Reselling** (new) | See all customers, give minutes and lines, watch the line pool |

A customer is a **workspace** (`tenants` table). There is no public signup today: a TringFlow admin creates the workspace, and reselling is set up at that moment. Public signup can come later.

## What already exists and what we add

| Need | Unified platform | This repo |
|---|---|---|
| Logins, roles, workspaces | Yes | Replaced by theirs |
| Voice agent settings, test calls, call import | Yes (`src/integrations/omnidim.ts`, `voice-calls.ts`) | Replaced by theirs |
| CRM connections | Yes, through Composio | None |
| OmniDimension child accounts | No | `provision.ts`, `client.ts` |
| Minutes, lines, line pool | No | `credits.ts`, `billing.ts` |
| Usage deduction | No | `usage.ts` |
| Checkout | No | `store.ts` (simulated payment only) |

## Changes in the unified platform

- **Database** (`src/store/db.ts`, append-only migration):
  - `tenant_billing`: workspace, OmniDimension user and organization IDs, currency, sell rate, minutes, lines
  - `billing_transactions`: type, amount, minutes or lines, invoice number
  - `provisioning_jobs`: retries when account creation fails
- **OmniDimension reseller calls:** new `src/integrations/omnidim-reseller.ts`.
- **Child accounts:** `omnidim.ts` sends no `user_id` today. It must, for workspaces that have a child account. This is the riskiest change, because agents would belong to the child account and not be assigned from our one account (`voice_agent_access`).
- **Routes:** `src/api/billing-routes.ts`, with each route listed in `src/auth/rbac.ts` under a new `billing` permission (admin only). Giving credits is allowed only from the `default` workspace.
- **Web:** `web/src/pages/Billing.tsx` and `Reselling.tsx`, plus entries in `components/Layout.tsx`.

## Phases

| Phase | Contents | Done when | Needs |
|---|---|---|---|
| **0. Decide** | Billing lives in the unified platform; who creates accounts; prices | Owner agrees | Owner |
| **1. MVP** | Both new screens, admin gives credits, usage deducted from imported calls. Mock reseller client | A workspace gets minutes, makes a test call, and the balance drops | Nothing external |
| **2. Real reselling** | Child accounts, real transfers and line limits, retry job | One dummy customer works end to end | Reseller plan and key |
| **3. Payments** | Razorpay checkout; credit only after a verified webhook; tax invoices | A test payment adds credits once | Razorpay account |
| **4. Call results** | Send each call's summary to the connected CRM, then Slack and Google Sheets | A call creates a CRM note | Composio setup; public URL |
| **5. Phone numbers** | KYC, buying numbers, inbound calls | A customer's number is answered | KYC access |

## Do not carry over

- The demo pages, demo admin login and cookie sessions: the platform has its own.
- The simulated payment and sample prices.

## Risks

- **Money moving twice.** The transfer call has no duplicate protection. Record each attempt first and check the credit ledger before retrying.
- **Usage gaps.** Import runs on demand today. Billing needs a post-call webhook or a scheduled job.
- **Overselling lines.** The pool check must run in one locked transaction.
- **White-labelling.** Sign-in screens through Composio may not show TringFlow's name. Test with your own OAuth app.

## Questions

1. Does the unified platform owner agree that billing lives there?
2. Do customers ever sign up themselves, or does TringFlow create them?
3. What are the prices in INR and USD?
4. Who gets the Reseller plan, and by when?
