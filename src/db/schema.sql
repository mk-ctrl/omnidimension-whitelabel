CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT NOT NULL CHECK (country IN ('IN', 'US')),
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  omni_user_id TEXT,
  omni_org_id TEXT,
  status TEXT NOT NULL DEFAULT 'provisioning' CHECK (status IN ('provisioning', 'active', 'blocked', 'closed')),
  sell_rate NUMERIC(10, 4) NOT NULL DEFAULT 0,
  lines_purchased INTEGER NOT NULL DEFAULT 0,
  minutes_balance NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor')),
  auth_provider TEXT NOT NULL DEFAULT 'email',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role = 'editor' WHERE role IN ('campaign_manager', 'developer', 'viewer');
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner', 'editor'));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_token_hash TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  access_expires_at TIMESTAMPTZ NOT NULL,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS invitations (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, email)
);

CREATE TABLE IF NOT EXISTS auth_attempt_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS provisioning_jobs (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS lease_token TEXT;
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ;
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS phone TEXT;
-- Existing pending jobs may have attempted creation under the synchronous workflow.
ALTER TABLE provisioning_jobs ADD COLUMN IF NOT EXISTS creation_started_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE provisioning_jobs ALTER COLUMN creation_started_at DROP DEFAULT;

INSERT INTO provisioning_jobs (org_id, creation_started_at)
SELECT id, NOW() FROM organizations WHERE status = 'provisioning'
ON CONFLICT (org_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS provisioning_jobs_pending_idx
  ON provisioning_jobs (available_at, created_at)
  WHERE completed_at IS NULL AND failed_at IS NULL;

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('minutes', 'lines', 'number')),
  amount NUMERIC(12, 2) NOT NULL,
  minutes NUMERIC(12, 2),
  omni_transfer_ref TEXT,
  invoice_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS billing_line_pool (
  id INTEGER PRIMARY KEY CHECK (id = 1)
);
INSERT INTO billing_line_pool (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS billing_operations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('minutes', 'lines')),
  units NUMERIC(12, 2) NOT NULL CHECK (units > 0),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'INR')),
  state TEXT NOT NULL CHECK (state IN ('awaiting_payment', 'paid', 'processing', 'completed', 'failed', 'unknown')),
  target_lines INTEGER,
  provider_ref TEXT,
  transaction_id TEXT REFERENCES transactions(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);
ALTER TABLE billing_operations DROP CONSTRAINT IF EXISTS billing_operations_state_check;
ALTER TABLE billing_operations ADD CONSTRAINT billing_operations_state_check
  CHECK (state IN ('awaiting_payment', 'paid', 'processing', 'completed', 'failed', 'unknown'));
CREATE INDEX IF NOT EXISTS billing_operations_reserved_lines_idx ON billing_operations (org_id)
  WHERE kind = 'lines' AND state IN ('awaiting_payment', 'paid', 'processing', 'unknown');

CREATE TABLE IF NOT EXISTS payment_checkouts (
  operation_id TEXT PRIMARY KEY REFERENCES billing_operations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'razorpay')),
  live_mode BOOLEAN NOT NULL,
  create_state TEXT NOT NULL DEFAULT 'pending' CHECK (create_state IN ('pending', 'creating', 'ready', 'unknown', 'failed')),
  external_id TEXT,
  checkout_url TEXT,
  provider_payment_id TEXT,
  paid_at TIMESTAMPTZ,
  expired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_id),
  UNIQUE (provider, provider_payment_id)
);
-- Pre-existing checkouts have an unknown mode and require reconciliation before fulfillment.
ALTER TABLE payment_checkouts ADD COLUMN IF NOT EXISTS live_mode BOOLEAN;

CREATE TABLE IF NOT EXISTS payment_events (
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'razorpay')),
  event_id TEXT NOT NULL,
  operation_id TEXT NOT NULL REFERENCES billing_operations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE IF NOT EXISTS test_calls (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  agent_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('dispatching', 'dispatched', 'failed', 'unknown')),
  provider_request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS phone_number_orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  region TEXT NOT NULL CHECK (region IN ('IN', 'US')),
  carrier TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  provider_order_id TEXT,
  amount_usd NUMERIC(12, 4),
  lease_token TEXT,
  locked_until TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS campaign_creations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'failed', 'unknown')),
  provider_campaign_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS knowledge_uploads (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'uploaded', 'failed', 'unknown')),
  provider_file_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  cost NUMERIC(12, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
