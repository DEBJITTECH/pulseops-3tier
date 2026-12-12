/**
 * Data access layer for Tier 3 (PostgreSQL) plus an in-memory adapter
 * with identical behavior for unit tests and zero-dependency local demos.
 */

function computeProbeResult(service, forceStatus) {
  let status = forceStatus;
  let latencyMs;

  if (!status) {
    const roll = Math.random();
    if (roll < 0.84) {
      status = 'healthy';
      latencyMs = Math.max(4, Math.round(service.target_latency_ms * (0.18 + Math.random() * 0.45)));
    } else if (roll < 0.96) {
      status = 'degraded';
      latencyMs = Math.round(service.target_latency_ms * (1.1 + Math.random() * 0.7));
    } else {
      status = 'down';
      latencyMs = Math.round(service.target_latency_ms * (2.5 + Math.random() * 1.5));
    }
  } else if (status === 'healthy') {
    latencyMs = Math.max(4, Math.round(service.target_latency_ms * (0.2 + Math.random() * 0.35)));
  } else if (status === 'degraded') {
    latencyMs = Math.round(service.target_latency_ms * (1.15 + Math.random() * 0.55));
  } else {
    latencyMs = Math.round(service.target_latency_ms * 3);
  }

  const prevUptime = Number(service.uptime_pct ?? 99.9);
  const delta = status === 'healthy' ? 0.02 : status === 'degraded' ? -0.15 : -0.8;
  const uptimePct = Number(Math.min(100, Math.max(50, prevUptime + delta)).toFixed(2));

  return { status, latencyMs, uptimePct };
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
  const normalizeService = (row) => ({
    ...row,
    id: Number(row.id),
    latency_ms: Number(row.latency_ms),
    target_latency_ms: Number(row.target_latency_ms),
    uptime_pct: Number(row.uptime_pct),
  });

  const normalizeIncident = (row) => ({
    ...row,
    id: Number(row.id),
    service_id: row.service_id === null ? null : Number(row.service_id),
  });

  return {
    engine: 'postgres',

    async ping() {
      const started = Date.now();
      await pool.query('SELECT 1');
      return { ok: true, latencyMs: Date.now() - started, engine: 'postgres' };
    },

    async listServices() {
      const { rows } = await pool.query(
        'SELECT id, name, tier, endpoint, status, latency_ms, target_latency_ms, uptime_pct, last_checked_at, created_at FROM services ORDER BY id ASC'
      );
      return rows.map(normalizeService);
    },

    async getServiceById(id) {
      const { rows } = await pool.query(
        'SELECT id, name, tier, endpoint, status, latency_ms, target_latency_ms, uptime_pct, last_checked_at, created_at FROM services WHERE id = $1',
        [id]
      );
      return rows[0] ? normalizeService(rows[0]) : null;
    },

    async createService(input) {
      try {
        const { rows } = await pool.query(
          `INSERT INTO services (name, tier, endpoint, target_latency_ms, status, latency_ms, uptime_pct)
           VALUES ($1, $2, $3, $4, 'healthy', $5, 100.00)
           RETURNING id, name, tier, endpoint, status, latency_ms, target_latency_ms, uptime_pct, last_checked_at, created_at`,
          [input.name, input.tier, input.endpoint, input.target_latency_ms, Math.max(6, Math.round(input.target_latency_ms * 0.2))]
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

      const probe = computeProbeResult(service, forceStatus);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'INSERT INTO health_checks (service_id, status, latency_ms) VALUES ($1, $2, $3)',
          [id, probe.status, probe.latencyMs]
        );
        const { rows } = await client.query(
          `UPDATE services
           SET status = $1, latency_ms = $2, uptime_pct = $3, last_checked_at = NOW()
           WHERE id = $4
           RETURNING id, name, tier, endpoint, status, latency_ms, target_latency_ms, uptime_pct, last_checked_at, created_at`,
          [probe.status, probe.latencyMs, probe.uptimePct, id]
        );
        await client.query('COMMIT');
        return normalizeService(rows[0]);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async deleteService(id) {
      const { rowCount } = await pool.query('DELETE FROM services WHERE id = $1', [id]);
      return rowCount > 0;
    },

    async listIncidents() {
      const { rows } = await pool.query(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.summary, i.created_at, i.resolved_at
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
        `INSERT INTO incidents (service_id, title, severity, status, summary)
         VALUES ($1, $2, $3, 'open', $4)
         RETURNING id`,
        [input.service_id, input.title, input.severity, input.summary]
      );
      const { rows: full } = await pool.query(
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.summary, i.created_at, i.resolved_at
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
        `SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status, i.summary, i.created_at, i.resolved_at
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
        return { updatedService: null, snapshot: await this.getSnapshot() };
      }
      const pick = services[Math.floor(Math.random() * services.length)];
      const updatedService = await this.recordProbe(pick.id);
      return { updatedService, snapshot: await this.getSnapshot() };
    },

    async close() {
      await pool.end();
    },
  };
}

export function createMemoryStore() {
  const now = () => new Date().toISOString();
  let nextServiceId = 6;
  let nextIncidentId = 2;

  const services = [
    { id: 1, name: 'nginx-edge-gateway', tier: 'presentation', endpoint: 'http://frontend:8080/healthz', status: 'healthy', latency_ms: 6, target_latency_ms: 80, uptime_pct: 99.99, last_checked_at: now(), created_at: now() },
    { id: 2, name: 'pulseops-api-core', tier: 'application', endpoint: 'http://backend:3000/healthz', status: 'healthy', latency_ms: 14, target_latency_ms: 120, uptime_pct: 99.97, last_checked_at: now(), created_at: now() },
    { id: 3, name: 'sse-event-broker', tier: 'application', endpoint: 'http://backend:3000/api/stream', status: 'healthy', latency_ms: 9, target_latency_ms: 100, uptime_pct: 99.98, last_checked_at: now(), created_at: now() },
    { id: 4, name: 'postgres-primary-db', tier: 'data', endpoint: 'postgres://database:5432/pulseops', status: 'healthy', latency_ms: 4, target_latency_ms: 50, uptime_pct: 100, last_checked_at: now(), created_at: now() },
    { id: 5, name: 'ci-artifact-cache', tier: 'edge', endpoint: 'https://registry.internal/v2/', status: 'degraded', latency_ms: 185, target_latency_ms: 150, uptime_pct: 98.4, last_checked_at: now(), created_at: now() },
  ];

  const incidents = [
    {
      id: 1,
      service_id: 5,
      service_name: 'ci-artifact-cache',
      title: 'Elevated latency on artifact cache mirror',
      severity: 'warning',
      status: 'open',
      summary: 'Response time crossed 150ms SLO threshold during scheduled sync.',
      created_at: now(),
      resolved_at: null,
    },
  ];

  return {
    engine: 'memory',

    async ping() {
      return { ok: true, latencyMs: 1, engine: 'memory' };
    },

    async listServices() {
      return services.map((s) => ({ ...s }));
    },

    async getServiceById(id) {
      const found = services.find((s) => s.id === id);
      return found ? { ...found } : null;
    },

    async createService(input) {
      if (services.some((s) => s.name.toLowerCase() === input.name.toLowerCase())) {
        return { conflict: true };
      }
      const created = {
        id: nextServiceId++,
        name: input.name,
        tier: input.tier,
        endpoint: input.endpoint,
        status: 'healthy',
        latency_ms: Math.max(6, Math.round(input.target_latency_ms * 0.2)),
        target_latency_ms: input.target_latency_ms,
        uptime_pct: 100,
        last_checked_at: now(),
        created_at: now(),
      };
      services.push(created);
      return { service: { ...created } };
    },

    async recordProbe(id, { forceStatus } = {}) {
      const target = services.find((s) => s.id === id);
      if (!target) return null;
      const probe = computeProbeResult(target, forceStatus);
      target.status = probe.status;
      target.latency_ms = probe.latencyMs;
      target.uptime_pct = probe.uptimePct;
      target.last_checked_at = now();
      return { ...target };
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
        return { updatedService: null, snapshot: await this.getSnapshot() };
      }
      const pick = services[Math.floor(Math.random() * services.length)];
      const updatedService = await this.recordProbe(pick.id);
      return { updatedService, snapshot: await this.getSnapshot() };
    },

    async close() {},
  };
}
