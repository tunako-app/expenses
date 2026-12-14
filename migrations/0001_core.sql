-- Expenses: settings, categories, expense profiles, roles.

-- One row: the AdminSettings document (policy, reimbursement calendar, currencies, reader, retention, csv).
CREATE TABLE settings (
  id int PRIMARY KEY CHECK (id = 1),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  account_code text NOT NULL,
  vat_rate_percent numeric(5,2) NOT NULL DEFAULT 0,
  vat_recoverable boolean NOT NULL DEFAULT true,
  cap_amount numeric(12,2),
  cap_unit text CHECK (cap_unit IN ('expense', 'night', 'guest', 'day')),
  prior_approval boolean NOT NULL DEFAULT false,
  units text NOT NULL DEFAULT 'none' CHECK (units IN ('none', 'nights', 'guests')),
  active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0,
  CHECK ((cap_amount IS NULL) = (cap_unit IS NULL))
);

-- One profile per employee, made from People. `user_id` stays null until the ID account is known.
CREATE TABLE profiles (
  id uuid PRIMARY KEY,
  employee_urn text NOT NULL UNIQUE,
  user_id text UNIQUE,
  name text NOT NULL,
  job_title text,
  -- People's manager is an employee id; the user behind it is resolved when needed and kept here.
  manager_employee_id text,
  manager_user_id text,
  approver_override_id text,
  cap_overrides jsonb NOT NULL DEFAULT '[]',
  starts_on date,
  ends_on date,
  -- When the leaver's reports were settled and People was told (`lifecycle.reported`, departure).
  departure_settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Which ID groups give which Expenses role, and who is in them (kept from the events, read when the role changes).
CREATE TABLE role_teams (
  team_urn text NOT NULL,
  role text NOT NULL CHECK (role IN ('accountant', 'finance')),
  PRIMARY KEY (team_urn, role)
);
CREATE TABLE team_members (
  team_urn text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (team_urn, user_id)
);
-- The roles as last written to OpenFGA, so a removal knows what to delete.
CREATE TABLE role_members (
  role text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (role, user_id)
);
