import { probeServiceEndpoint } from './prober.js';

/**
 * Data access layer for Tier 3 (PostgreSQL) plus an in-memory adapter
 * with identical behavior for unit tests and zero-dependency local demos.
 */

function nextUptimePct(prevUptime, status) {
  const base = Number(prevUptime ?? 99.9);
  const delta = status === 'healthy' ? 0.02 : status === 'degraded' ? -0.15 : -0.8;
  return Number(Math.min(100, Math.max(50, base + delta)).toFixed(2));
}

function summarize(services, incidents) {
  const totalServices = services.length;
  const healthyCount = services.filter((s) => s.status === 'healthy').length;
  const degradedCount = services.filter((s) => s.status === 'degraded').length;
  const downCount = services.filter((s) => s.status === 'down').length;
  const openIncidents = incidents.filter((i) => i.status === 'open').length;
  const avgLatencyMs = totalServices
    ? Math.round(services.reduce((sum, s) => sum + Number(s.latency_ms), 0) / totalServices)
    : 0;
  const overallUptimePct = totalServices
    ? Number((services.reduce((sum, s) => sum + Number(s.uptime_pct), 0) / totalServices).toFixed(2))
    : 100;

  return {
    totalServices,
    healthyCount,
    degradedCount,
    downCount,
    openIncidents,
    avgLatencyMs,
    overallUptimePct,
  };
}

export function createPostgresStore(pool) {
  const normalizeService = (row, recentLatencies = []) => ({
    ...row,
    id: Number(row.id),
    latency_ms: Number(row.latency_ms),
    target_latency_ms: Number(row.target_latency_ms),
    uptime_pct: Number(row.uptime_pct),
    last_http_status: row.last_http_status == null ? null : Number(row.last_http_status),
    last_error: row.last_error || '',
    probe_mode: row.probe_mode || 'real',
    recent_latencies: recentLatencies.length ? recentLatencies : [Number(row.latency_ms)],
  });

  const normalizeIncident = (row) => ({
    ...row,
    id: Number(row.id),
    service_id: row.service_id === null ? null : Number(row.service_id),
    auto_created: Boolean(row.auto_created),
  });

  return {
    engine: 'postgres',

    async ensureSchema() {
      await pool.query(`
        ALTER TABLE services ADD COLUMN IF NOT EXISTS probe_mode VARCHAR(16) NOT NULL DEFAULT 'real';
        ALTER TABLE services ADD COLUMN IF NOT EXISTS last_http_status INTEGER;
        ALTER TABLE services ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
        ALTER TABLE health_checks ADD COLUMN IF NOT EXISTS http_status INTEGER;
        ALTER TABLE health_checks ADD COLUMN IF NOT EXISTS error_message TEXT NOT NULL DEFAULT '';
        ALTER TABLE incidents ADD COLUMN IF NOT EXISTS auto_created BOOLEAN NOT NULL DEFAULT FALSE;
      `);

      // Keep seeded endpoints aligned with real reachable container probes on upgrades
      await pool.query(`
        UPDATE services SET endpoint = 'http://frontend:8080/nginx-healthz', probe_mode = 'real'
          WHERE name = 'nginx-edge-gateway' AND endpoint = 'http://frontend:8080/healthz';
        UPDATE services SET endpoint = 'http://127.0.0.1:3000/healthz', probe_mode = 'real'
          WHERE name = 'pulseops-api-core' AND endpoint = 'http://backend:3000/healthz';
        UPDATE services SET probe_mode = 'simulated'
          WHERE name IN ('ci-artifact-cache', 'sse-event-broker') AND endpoint LIKE 'https://registry.internal%';
      `);

      await pool.query(`
        INSERT INTO services (name, tier, endpoint, probe_mode, status, latency_ms, target_latency_ms, uptime_pct)
        VALUES ('github-api-upstream', 'edge', 'https://api.github.com/zen', 'real', 'healthy', 95, 600, 99.90)
        ON CONFLICT (name) DO NOTHING;
      `);
    },

    async ping() {
      const started = Date.now();
      await pool.query('SELECT 1');
      return { ok: true, latencyMs: Date.now() - started, engine: 'postgres' };
    },

    async listServices() {
      const [svcRes, histRes] = await Promise.all([
        pool.query(
          `SELECT id, name, tier, endpoint, probe_mode, status, latency_ms, target_latency_ms,
                  uptime_pct, last_http_status, last_error, last_checked_at, created_at
           FROM services ORDER BY id ASC`
        ),
        pool.query(
          `SELECT service_id, latency_ms
           FROM (
             SELECT service_id, latency_ms, checked_at,
                    ROW_NUMBER() OVER (PARTITION BY service_id ORDER BY checked_at DESC, id DESC) AS rn
             FROM health_checks
           ) ranked
           WHERE rn <= 15
           ORDER BY service_id ASC, checked_at ASC`
        ),
      ]);

      const histMap = new Map();
      for (const row of histRes.rows) {
        const sid = Number(row.service_id);
        if (!histMap.has(sid)) histMap.set(sid, []);
        histMap.get(sid).push(Number(row.latency_ms));
      }

      return svcRes.rows.map((row) => normalizeService(row, histMap.get(Number(row.id)) || []));
    },

    async getServiceById(id) {
      const { rows } = await pool.query(
        `SELECT id, name, tier, endpoint, probe_mode, status, latency_ms, target_latency_ms,
                uptime_pct, last_http_status, last_error, last_checked_at, created_at
         FROM services WHERE id = $1`,
        [id]
      );
      if (!rows[0]) return null;
      const hist = await pool.query(
        'SELECT latency_ms FROM health_checks WHERE service_id = $1 ORDER BY checked_at DESC, id DESC LIMIT 15',
        [id]
      );
      const recent = hist.rows.map((r) => Number(r.latency_ms)).reverse();
      return normalizeService(rows[0], recent);
    },

    async getServiceHistory(id, limit = 25) {
      const service = await this.getServiceById(id);
      if (!service) return null;
      const { rows } = await pool.query(
        `SELECT id, service_id, status, latency_ms, http_status, error_message, checked_at
         FROM health_checks
         WHERE service_id = $1
         ORDER BY checked_at DESC, id DESC
         LIMIT $2`,
        [id, limit]
      );
      return {
        service,
        checks: rows.map((r) => ({
          ...r,
          id: Number(r.id),
          service_id: Number(r.service_id),
          latency_ms: Number(r.latency_ms),
          http_status: r.http_status == null ? null : Number(r.http_status),
        })),
      };
    },

    async createService(input) {
      try {
        const { rows } = await pool.query(
          `INSERT INTO services (name, tier, endpoint, probe_mode, target_latency_ms, status, latency_ms, uptime_pct)
           VALUES ($1, $2, $3, $4, $5, 'healthy', $6, 100.00)
           RETURNING id, name, tier, endpoint, probe_mode, status, latency_ms, target_latency_ms,
                     uptime_pct, last_http_status, last_error, last_checked_at, created_at`,
          [
            input.name,
            input.tier,
            input.endpoint,
            input.probe_mode || 'real',
            input.target_latency_ms,
            Math.max(6, Math.round(input.target_latency_ms * 0.2)),
          ]
        );
        return { service: normalizeService(rows[0]) };
      } catch (err) {
        if (err.code === '23505') return { conflict: true };
        throw err;
      }
    },

    async recordProbe(id, { forceStatus } = {}) {
      const service = await this.getServiceById(id);
      if (!service) return null;

      const probe = await probeServiceEndpoint(service, { forceStatus });
      const uptimePct = nextUptimePct(service.uptime_pct, probe.status);

      const client = await pool.connect();
      let autoIncidentCreated = null;
      let autoIncidentsResolved = [];

      try {
        await client.query('BEGIN');
        await client.query(
          'INSERT INTO health_checks (service_id, status, latency_ms, http_status, error_message) VALUES ($1, $2, $3, $4, $5)',
          [id, probe.status, probe.latencyMs, probe.httpStatus ?? null, probe.errorMessage || '']
        );
        await client.query(
          `UPDATE services
           SET status = $1, latency_ms = $2, uptime_pct = $3,
               last_http_status = $4, last_error = $5, last_checked_at = NOW()
           WHERE id = $6`,
          [probe.status, probe.latencyMs, uptimePct, probe.httpStatus ?? null, probe.errorMessage || '', id]
        );

        if (probe.status === 'down') {
          const openExisting = await client.query(
            "SELECT id FROM incidents WHERE service_id = $1 AND status = 'open' LIMIT 1",
            [id]
          );
          if (openExisting.rowCount === 0) {
            const ins = await client.query(
              `INSERT INTO incidents (service_id, title, severity, status, auto_created, summary)
               VALUES ($1, $2, 'critical', 'open', TRUE, $3)
               RETURNING id`,
              [
                id,
                `${service.name} is DOWN`,
                probe.errorMessage || `Health probe failed (${probe.latencyMs}ms).`,
              ]
            );
            const full = await client.query(
              `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.auto_created, i.summary, i.created_at, i.resolved_at
               FROM incidents i LEFT JOIN services s ON s.id = i.service_id WHERE i.id = $1`,
              [ins.rows[0].id]
            );
            autoIncidentCreated = normalizeIncident(full.rows[0]);
          }
        } else if (probe.status === 'healthy') {
          const resolved = await client.query(
            `UPDATE incidents
             SET status = 'resolved',
                 resolved_at = NOW(),
                 summary = CASE WHEN summary = '' THEN 'Auto-resolved after healthy probe.' ELSE summary || ' · Auto-resolved after healthy probe.' END
             WHERE service_id = $1 AND status = 'open' AND auto_created = TRUE
             RETURNING id`,
            [id]
          );
          if (resolved.rowCount > 0) {
            const ids = resolved.rows.map((r) => r.id);
            const full = await client.query(
              `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.auto_created, i.summary, i.created_at, i.resolved_at
               FROM incidents i LEFT JOIN services s ON s.id = i.service_id WHERE i.id = ANY($1::int[])`,
              [ids]
            );
            autoIncidentsResolved = full.rows.map(normalizeIncident);
          }
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      const updatedService = await this.getServiceById(id);
      return {
        service: updatedService,
        autoIncidentCreated,
        autoIncidentsResolved,
      };
    },

    async deleteService(id) {
      const { rowCount } = await pool.query('DELETE FROM services WHERE id = $1', [id]);
      return rowCount > 0;
    },

    async listIncidents() {
      const { rows } = await pool.query(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.auto_created, i.summary, i.created_at, i.resolved_at
         FROM incidents i
         LEFT JOIN services s ON s.id = i.service_id
         ORDER BY CASE WHEN i.status = 'open' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
         LIMIT 50`
      );
      return rows.map(normalizeIncident);
    },

    async createIncident(input) {
      if (input.service_id !== null) {
        const exists = await this.getServiceById(input.service_id);
        if (!exists) return { invalidService: true };
      }
      const { rows } = await pool.query(
        `INSERT INTO incidents (service_id, title, severity, status, auto_created, summary)
         VALUES ($1, $2, $3, 'open', FALSE, $4)
         RETURNING id`,
        [input.service_id, input.title, input.severity, input.summary]
      );
      const { rows: full } = await pool.query(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.auto_created, i.summary, i.created_at, i.resolved_at
         FROM incidents i
         LEFT JOIN services s ON s.id = i.service_id
         WHERE i.id = $1`,
        [rows[0].id]
      );
      return { incident: normalizeIncident(full[0]) };
    },

    async resolveIncident(id) {
      const { rows } = await pool.query(
        `UPDATE incidents
         SET status = 'resolved', resolved_at = COALESCE(resolved_at, NOW())
         WHERE id = $1
         RETURNING id`,
        [id]
      );
      if (!rows[0]) return null;
      const { rows: full } = await pool.query(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.auto_created, i.summary, i.created_at, i.resolved_at
         FROM incidents i
         LEFT JOIN services s ON s.id = i.service_id
         WHERE i.id = $1`,
        [id]
      );
      return normalizeIncident(full[0]);
    },

    async getSnapshot() {
      const [services, incidents] = await Promise.all([this.listServices(), this.listIncidents()]);
      return {
        engine: 'postgres',
        services,
        incidents,
        summary: summarize(services, incidents),
        timestamp: new Date().toISOString(),
      };
    },

    async pulseTick() {
      const services = await this.listServices();
      if (!services.length) {
        return { updatedService: null, autoIncidentCreated: null, autoIncidentsResolved: [], snapshot: await this.getSnapshot() };
      }
      const pick = services[Math.floor(Math.random() * services.length)];
      const probed = await this.recordProbe(pick.id);
      return {
        updatedService: probed?.service || null,
        autoIncidentCreated: probed?.autoIncidentCreated || null,
        autoIncidentsResolved: probed?.autoIncidentsResolved || [],
        snapshot: await this.getSnapshot(),
      };
    },

    async close() {
      await pool.end();
    },
  };
}

export function createMemoryStore() {
  const now = () => new Date().toISOString();
  let nextServiceId = 6;
  let nextCheckId = 1;
  let nextIncidentId = 2;

  const services = [
    { id: 1, name: 'nginx-edge-gateway', tier: 'presentation', endpoint: 'http://frontend:8080/nginx-healthz', probe_mode: 'simulated', status: 'healthy', latency_ms: 6, target_latency_ms: 80, uptime_pct: 99.99, last_http_status: 200, last_error: '', last_checked_at: now(), created_at: now() },
    { id: 2, name: 'pulseops-api-core', tier: 'application', endpoint: 'http://127.0.0.1:3000/healthz', probe_mode: 'simulated', status: 'healthy', latency_ms: 14, target_latency_ms: 120, uptime_pct: 99.97, last_http_status: 200, last_error: '', last_checked_at: now(), created_at: now() },
    { id: 3, name: 'postgres-primary-db', tier: 'data', endpoint: 'postgres://database:5432/pulseops', probe_mode: 'simulated', status: 'healthy', latency_ms: 4, target_latency_ms: 50, uptime_pct: 100, last_http_status: null, last_error: '', last_checked_at: now(), created_at: now() },
    { id: 4, name: 'github-api-upstream', tier: 'edge', endpoint: 'https://api.github.com/zen', probe_mode: 'simulated', status: 'healthy', latency_ms: 82, target_latency_ms: 600, uptime_pct: 99.9, last_http_status: 200, last_error: '', last_checked_at: now(), created_at: now() },
    { id: 5, name: 'ci-artifact-cache', tier: 'edge', endpoint: 'https://registry.internal/v2/', probe_mode: 'simulated', status: 'degraded', latency_ms: 185, target_latency_ms: 150, uptime_pct: 98.4, last_http_status: 200, last_error: 'Simulated latency above SLO threshold', last_checked_at: now(), created_at: now() },
  ];

  const checks = services.map((s) => ({
    id: nextCheckId++,
    service_id: s.id,
    status: s.status,
    latency_ms: s.latency_ms,
    http_status: s.last_http_status,
    error_message: s.last_error,
    checked_at: s.last_checked_at,
  }));

  const incidents = [
    {
      id: 1,
      service_id: 5,
      service_name: 'ci-artifact-cache',
      title: 'Elevated latency on artifact cache mirror',
      severity: 'warning',
      status: 'open',
      auto_created: false,
      summary: 'Response time crossed 150ms SLO threshold during scheduled sync.',
      created_at: now(),
      resolved_at: null,
    },
  ];

  const withHistory = (svc) => {
    const recent = checks.filter((c) => c.service_id === svc.id).slice(-15).map((c) => c.latency_ms);
    return { ...svc, recent_latencies: recent.length ? recent : [svc.latency_ms] };
  };

  return {
    engine: 'memory',

    async ensureSchema() {},

    async ping() {
      return { ok: true, latencyMs: 1, engine: 'memory' };
    },

    async listServices() {
      return services.map(withHistory);
    },

    async getServiceById(id) {
      const found = services.find((s) => s.id === id);
      return found ? withHistory(found) : null;
    },

    async getServiceHistory(id, limit = 25) {
      const found = services.find((s) => s.id === id);
      if (!found) return null;
      const list = checks.filter((c) => c.service_id === id).slice(-limit).reverse().map((c) => ({ ...c }));
      return { service: withHistory(found), checks: list };
    },

    async createService(input) {
      if (services.some((s) => s.name.toLowerCase() === input.name.toLowerCase())) {
        return { conflict: true };
      }
      const latency = Math.max(6, Math.round(input.target_latency_ms * 0.2));
      const created = {
        id: nextServiceId++,
        name: input.name,
        tier: input.tier,
        endpoint: input.endpoint,
        probe_mode: input.probe_mode || 'real',
        status: 'healthy',
        latency_ms: latency,
        target_latency_ms: input.target_latency_ms,
        uptime_pct: 100,
        last_http_status: null,
        last_error: '',
        last_checked_at: now(),
        created_at: now(),
      };
      services.push(created);
      checks.push({
        id: nextCheckId++,
        service_id: created.id,
        status: 'healthy',
        latency_ms: latency,
        http_status: null,
        error_message: '',
        checked_at: created.last_checked_at,
      });
      return { service: withHistory(created) };
    },

    async recordProbe(id, { forceStatus } = {}) {
      const target = services.find((s) => s.id === id);
      if (!target) return null;
      const probe = await probeServiceEndpoint(target, { forceStatus });
      target.status = probe.status;
      target.latency_ms = probe.latencyMs;
      target.uptime_pct = nextUptimePct(target.uptime_pct, probe.status);
      target.last_http_status = probe.httpStatus ?? null;
      target.last_error = probe.errorMessage || '';
      target.last_checked_at = now();

      checks.push({
        id: nextCheckId++,
        service_id: id,
        status: probe.status,
        latency_ms: probe.latencyMs,
        http_status: probe.httpStatus ?? null,
        error_message: probe.errorMessage || '',
        checked_at: target.last_checked_at,
      });

      let autoIncidentCreated = null;
      const autoIncidentsResolved = [];

      if (probe.status === 'down') {
        const hasOpen = incidents.some((i) => i.service_id === id && i.status === 'open');
        if (!hasOpen) {
          autoIncidentCreated = {
            id: nextIncidentId++,
            service_id: id,
            service_name: target.name,
            title: `${target.name} is DOWN`,
            severity: 'critical',
            status: 'open',
            auto_created: true,
            summary: probe.errorMessage || `Health probe failed (${probe.latencyMs}ms).`,
            created_at: now(),
            resolved_at: null,
          };
          incidents.push(autoIncidentCreated);
        }
      } else if (probe.status === 'healthy') {
        for (const inc of incidents) {
          if (inc.service_id === id && inc.status === 'open' && inc.auto_created) {
            inc.status = 'resolved';
            inc.resolved_at = now();
            inc.summary = inc.summary
              ? `${inc.summary} · Auto-resolved after healthy probe.`
              : 'Auto-resolved after healthy probe.';
            autoIncidentsResolved.push({ ...inc });
          }
        }
      }

      return {
        service: withHistory(target),
        autoIncidentCreated: autoIncidentCreated ? { ...autoIncidentCreated } : null,
        autoIncidentsResolved,
      };
    },

    async deleteService(id) {
      const idx = services.findIndex((s) => s.id === id);
      if (idx === -1) return false;
      services.splice(idx, 1);
      for (const inc of incidents) {
        if (inc.service_id === id) {
          inc.service_id = null;
          inc.service_name = null;
        }
      }
      return true;
    },

    async listIncidents() {
      return [...incidents]
        .sort((a, b) => (a.status === b.status ? b.id - a.id : a.status === 'open' ? -1 : 1))
        .map((i) => ({ ...i }));
    },

    async createIncident(input) {
      let serviceName = null;
      if (input.service_id !== null) {
        const svc = services.find((s) => s.id === input.service_id);
        if (!svc) return { invalidService: true };
        serviceName = svc.name;
      }
      const created = {
        id: nextIncidentId++,
        service_id: input.service_id,
        service_name: serviceName,
        title: input.title,
        severity: input.severity,
        status: 'open',
        auto_created: false,
        summary: input.summary,
        created_at: now(),
        resolved_at: null,
      };
      incidents.push(created);
      return { incident: { ...created } };
    },

    async resolveIncident(id) {
      const inc = incidents.find((i) => i.id === id);
      if (!inc) return null;
      inc.status = 'resolved';
      inc.resolved_at = inc.resolved_at || now();
      return { ...inc };
    },

    async getSnapshot() {
      const incList = await this.listIncidents();
      const svcList = await this.listServices();
      return {
        engine: 'memory',
        services: svcList,
        incidents: incList,
        summary: summarize(svcList, incList),
        timestamp: now(),
      };
    },

    async pulseTick() {
      if (!services.length) {
        return { updatedService: null, autoIncidentCreated: null, autoIncidentsResolved: [], snapshot: await this.getSnapshot() };
      }
      const pick = services[Math.floor(Math.random() * services.length)];
      const probed = await this.recordProbe(pick.id);
      return {
        updatedService: probed?.service || null,
        autoIncidentCreated: probed?.autoIncidentCreated || null,
        autoIncidentsResolved: probed?.autoIncidentsResolved || [],
        snapshot: await this.getSnapshot(),
      };
    },

    async close() {},
  };
}
