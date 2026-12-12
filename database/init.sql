-- PulseOps Tier 3 Schema (PostgreSQL 16)
-- Enforces strict constraints, indexes, and idempotent seed data.

CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  tier VARCHAR(24) NOT NULL CHECK (tier IN ('presentation', 'application', 'data', 'edge')),
  endpoint VARCHAR(255) NOT NULL,
  probe_mode VARCHAR(16) NOT NULL DEFAULT 'real' CHECK (probe_mode IN ('real', 'simulated')),
  status VARCHAR(16) NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'degraded', 'down')),
  latency_ms INTEGER NOT NULL DEFAULT 12 CHECK (latency_ms >= 0),
  target_latency_ms INTEGER NOT NULL DEFAULT 150 CHECK (target_latency_ms > 0),
  uptime_pct NUMERIC(5, 2) NOT NULL DEFAULT 99.95 CHECK (uptime_pct >= 0 AND uptime_pct <= 100),
  last_http_status INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS health_checks (
  id BIGSERIAL PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  status VARCHAR(16) NOT NULL CHECK (status IN ('healthy', 'degraded', 'down')),
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  http_status INTEGER,
  error_message TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_health_checks_service_time
  ON health_checks (service_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id SERIAL PRIMARY KEY,
  service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
  title VARCHAR(140) NOT NULL,
  severity VARCHAR(16) NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
  status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  auto_created BOOLEAN NOT NULL DEFAULT FALSE,
  summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_incidents_status_created
  ON incidents (status, created_at DESC);

INSERT INTO services (name, tier, endpoint, probe_mode, status, latency_ms, target_latency_ms, uptime_pct)
VALUES
  ('nginx-edge-gateway', 'presentation', 'http://frontend:8080/nginx-healthz', 'real', 'healthy', 6, 80, 99.99),
  ('pulseops-api-core', 'application', 'http://127.0.0.1:3000/healthz', 'real', 'healthy', 4, 80, 99.98),
  ('postgres-primary-db', 'data', 'postgres://database:5432/pulseops', 'real', 'healthy', 4, 50, 100.00),
  ('github-api-upstream', 'edge', 'https://api.github.com/zen', 'real', 'healthy', 95, 600, 99.90),
  ('ci-artifact-cache', 'edge', 'https://registry.internal/v2/', 'simulated', 'degraded', 185, 150, 98.40)
ON CONFLICT (name) DO NOTHING;

INSERT INTO incidents (service_id, title, severity, status, auto_created, summary)
SELECT id, 'Elevated latency on artifact cache mirror', 'warning', 'open', FALSE,
       'Response time crossed 150ms SLO threshold during scheduled sync.'
FROM services
WHERE name = 'ci-artifact-cache'
  AND NOT EXISTS (SELECT 1 FROM incidents WHERE title = 'Elevated latency on artifact cache mirror');
