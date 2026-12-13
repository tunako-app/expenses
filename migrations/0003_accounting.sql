-- Exchange rates, exports, the journal, Drive folders, the Invoicerr connector, the mail queue.

CREATE TABLE fx_rates (
  currency text NOT NULL,
  date date NOT NULL,
  rate numeric(18,8) NOT NULL CHECK (rate > 0),
  source text NOT NULL CHECK (source IN ('manual', 'ecb')),
  PRIMARY KEY (currency, date)
);

CREATE TABLE exports (
  id uuid PRIMARY KEY,
  period text NOT NULL,
  format text NOT NULL DEFAULT 'csv',
  line_count int NOT NULL,
  total numeric(14,2) NOT NULL,
  currency text NOT NULL,
  file_urn text NOT NULL,
  file_name text NOT NULL,
  provisional boolean NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The Expenses journal (accountant, finance, admin). Append only.
CREATE TABLE audit (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL,
  actor_id text NOT NULL,
  subject text,
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit (at DESC);

-- Folders made in Drive, by their path, so a receipt does not list Drive each time.
CREATE TABLE drive_folders (
  path text PRIMARY KEY,
  folder_id text NOT NULL,
  urn text NOT NULL
);

-- One row: the connection to Invoicerr. The key is encrypted with EXPENSES_SECRET_KEY, never returned.
CREATE TABLE connector (
  id int PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  base_url text NOT NULL,
  secret_ref text,
  api_key_enc text
);

-- Mails to send (approval, refusal), sent by a worker through Mail's transactional call, retried on failure.
CREATE TABLE mail_queue (
  id uuid PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
