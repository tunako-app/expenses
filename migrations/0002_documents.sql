-- Reports, expenses, receipts, history.

-- A period with no row is open. A row exists once it is closed.
CREATE TABLE periods (
  period text PRIMARY KEY CHECK (period ~ '^\d{4}-\d{2}$'),
  closed_at timestamptz NOT NULL,
  closed_by text NOT NULL,
  moved_to_next int NOT NULL DEFAULT 0
);

CREATE TABLE reports (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  owner_name text NOT NULL,
  title text NOT NULL,
  period text NOT NULL,
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft', 'submitted', 'changes_requested', 'approved', 'refused', 'reimbursed', 'closed')),
  approver_id text,
  approver_name text,
  reason text,
  resubmission boolean NOT NULL DEFAULT false,
  leaving boolean NOT NULL DEFAULT false,
  -- Total and count at the moment of a refusal: the expenses go back to unattached, the report keeps its figures.
  snapshot jsonb,
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by text,
  planned_reimbursement_on date,
  reimbursed_on date,
  reimbursed_by text,
  receipts_checked_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_owner ON reports (owner_id, created_at DESC);
CREATE INDEX reports_approver ON reports (approver_id) WHERE state IN ('submitted', 'changes_requested');
CREATE INDEX reports_period ON reports (period);

CREATE TABLE expenses (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  owner_name text NOT NULL,
  report_id uuid REFERENCES reports (id) ON DELETE SET NULL,
  date date NOT NULL,
  merchant text NOT NULL,
  merchant_norm text NOT NULL,
  description text,
  category_id uuid NOT NULL REFERENCES categories (id),
  category_name text NOT NULL,
  account_code text NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL,
  amount_base numeric(14,2) NOT NULL,
  fx jsonb,
  tax_rate numeric(5,2) NOT NULL DEFAULT 0,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  tax_amount_base numeric(14,2) NOT NULL DEFAULT 0,
  tax_recoverable boolean NOT NULL DEFAULT true,
  payment_means text NOT NULL CHECK (payment_means IN ('employee_advance', 'company_paid')),
  units int,
  comment text,
  cap_reason text,
  -- The cap in force when the expense was entered: a later change of the category does not move it.
  cap_amount numeric(12,2),
  cap_unit text,
  dup_ack boolean NOT NULL DEFAULT false,
  read_fields text[] NOT NULL DEFAULT '{}',
  account_urn text,
  rebillable boolean NOT NULL DEFAULT false,
  rebill_customer_ref text,
  rebill_customer_name text,
  rebill_invoice_ref text,
  rebill_invoice_url text,
  rebill_billed_at timestamptz,
  check_status text NOT NULL DEFAULT 'pending' CHECK (check_status IN ('pending', 'ok', 'to_review', 'returned')),
  check_note text,
  check_by text,
  check_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX expenses_owner ON expenses (owner_id, date DESC);
CREATE INDEX expenses_report ON expenses (report_id);
-- The duplicate search: same owner, same day, same amount.
CREATE INDEX expenses_dup ON expenses (owner_id, date, amount);

CREATE TABLE receipts (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  expense_id uuid REFERENCES expenses (id) ON DELETE SET NULL,
  file_id text NOT NULL,
  file_urn text NOT NULL UNIQUE,
  name text NOT NULL,
  mime_type text NOT NULL,
  size int NOT NULL DEFAULT 0,
  page int NOT NULL DEFAULT 1,
  client_id text,
  reading jsonb NOT NULL DEFAULT '{"status":"pending"}',
  drive_folder_urn text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, client_id)
);
CREATE INDEX receipts_expense ON receipts (expense_id);

-- Append only: what happened to a report, shown on its page.
CREATE TABLE report_history (
  id uuid PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL,
  actor_id text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX report_history_report ON report_history (report_id, at);

CREATE TABLE report_comments (
  id uuid PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  author_id text NOT NULL,
  author_name text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_comments_report ON report_comments (report_id, created_at);
