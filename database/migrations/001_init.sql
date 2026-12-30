CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin','staff')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  hashtags TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'educational',
  tone TEXT,
  language TEXT,
  audience TEXT,
  topic TEXT,
  image_brief TEXT,
  target TEXT NOT NULL DEFAULT 'organization' CHECK (target IN ('organization','member')),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('draft','pending_approval','approved','publishing','published','failed','needs_check','rejected')),
  scheduled_at TIMESTAMPTZ,
  approved_by INT REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  linkedin_post_id TEXT,
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  reject_reason TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  dedupe_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX posts_status_idx ON posts(status, scheduled_at);

CREATE TABLE assets (
  id SERIAL PRIMARY KEY,
  post_id INT REFERENCES posts(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INT NOT NULL,
  stored_name TEXT NOT NULL,
  drive_file_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE carousels (
  id SERIAL PRIMARY KEY,
  topic TEXT NOT NULL,
  slides JSONB NOT NULL,
  caption TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE plans (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('weekly','monthly')),
  period_start DATE NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, period_start)
);

CREATE TABLE leads (
  id SERIAL PRIMARY KEY,
  contact_name TEXT NOT NULL,
  company_name TEXT,
  email TEXT,
  phone TEXT,
  job_title TEXT,
  website TEXT,
  industry TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  service TEXT,
  requirement TEXT,
  budget TEXT,
  timeline TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','meeting_scheduled','requirement_received','quotation_sent','negotiation','won','lost')),
  score TEXT CHECK (score IN ('HOT','WARM','COLD')),
  score_reason TEXT,
  meeting_at TIMESTAMPTZ,
  meeting_status TEXT,
  quotation_status TEXT,
  quotation_amount NUMERIC,
  follow_up_date DATE,
  reminded_on DATE,
  assigned_to INT REFERENCES users(id),
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  sheet_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);

CREATE TABLE lead_activities (
  id SERIAL PRIMARY KEY,
  lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id),
  type TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE drafts (
  id SERIAL PRIMARY KEY,
  lead_id INT REFERENCES leads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  incoming TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','discarded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE metrics (
  id SERIAL PRIMARY KEY,
  metric_date DATE NOT NULL,
  scope TEXT NOT NULL,
  post_id INT REFERENCES posts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value NUMERIC NOT NULL,
  source TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (metric_date, scope, name)
);

CREATE TABLE reports (
  id SERIAL PRIMARY KEY,
  week_start DATE NOT NULL UNIQUE,
  data JSONB NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('held','pending','sending','sent','failed')),
  dedupe_key TEXT UNIQUE,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);

CREATE TABLE linkedin_connections (
  target TEXT PRIMARY KEY CHECK (target IN ('member','organization','leads')),
  access_token_enc TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  scopes TEXT,
  author_urn TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE audit_log (
  id SERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workflow_runs (
  id SERIAL PRIMARY KEY,
  workflow TEXT NOT NULL,
  ok BOOLEAN NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
