import http from 'node:http';
import { createSseBroker } from './sse.js';
import { validateIncidentInput, validateProbeInput, validateServiceInput } from './validation.js';

const MAX_BODY_BYTES = 64 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'no-store',
};

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload exceeds 64KB limit.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(null);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createWriteLimiter({ windowMs = 60000, maxWrites = 60 } = {}) {
  const hits = new Map();
  return (clientKey) => {
    const now = Date.now();
    const record = hits.get(clientKey);
    if (!record || now - record.windowStart >= windowMs) {
      hits.set(clientKey, { windowStart: now, count: 1 });
      return true;
    }
    if (record.count >= maxWrites) return false;
    record.count += 1;
    return true;
  };
}

function parsePositiveId(segment) {
  const id = Number(segment);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function emitAutoIncidentEvents(sse, result, snapshot) {
  if (result.autoIncidentCreated) {
    sse.broadcast('incident.created', {
      incident: result.autoIncidentCreated,
      snapshot,
    });
  }
  for (const resolved of result.autoIncidentsResolved || []) {
    sse.broadcast('incident.resolved', {
      incident: resolved,
      snapshot,
    });
  }
}

/**
 * Create the Tier 2 HTTP server and SSE broker wired to a Tier 3 store.
 */
export function createApp({
  store,
  probeIntervalMs = 5000,
  rateLimitWindowMs = 60000,
  rateLimitMaxWrites = 60,
  logger = (entry) => console.log(JSON.stringify(entry)),
} = {}) {
  const sse = createSseBroker();
  const allowWrite = createWriteLimiter({
    windowMs: rateLimitWindowMs,
    maxWrites: rateLimitMaxWrites,
  });

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    res.on('finish', () => {
      if (pathname === '/api/stream') return;
      logger({
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : 'info',
        method,
        path: pathname,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });

    try {
      if (method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'pulseops-backend',
          sseClients: sse.clientCount(),
          uptimeSeconds: Math.round(process.uptime()),
        });
      }

      if (method === 'GET' && pathname === '/readyz') {
        const db = await store.ping();
        return sendJson(res, 200, { status: 'ready', database: db });
      }

      if (method === 'GET' && pathname === '/api/stream') {
        const snapshot = await store.getSnapshot();
        sse.addClient(req, res, snapshot);
        return;
      }

      if (method === 'GET' && pathname === '/api/overview') {
        const snapshot = await store.getSnapshot();
        return sendJson(res, 200, {
          ...snapshot,
          sseClients: sse.clientCount(),
        });
      }

      if (method === 'GET' && pathname === '/api/report') {
        const snapshot = await store.getSnapshot();
        return sendJson(
          res,
          200,
          {
            generatedAt: snapshot.timestamp,
            reportVersion: '1.1',
            ...snapshot,
          },
          {
            'Content-Disposition': 'attachment; filename="pulseops-sla-report.json"',
          }
        );
      }

      if (method === 'GET' && pathname === '/api/services') {
        const services = await store.listServices();
        return sendJson(res, 200, { services });
      }

      const historyMatch = pathname.match(/^\/api\/services\/([^/]+)\/history$/);
      if (method === 'GET' && historyMatch) {
        const id = parsePositiveId(historyMatch[1]);
        if (!id) return sendJson(res, 400, { error: 'Invalid service ID.' });
        const history = await store.getServiceHistory(id, 25);
        if (!history) return sendJson(res, 404, { error: 'Service not found.' });
        return sendJson(res, 200, history);
      }

      if (method === 'GET' && pathname === '/api/incidents') {
        const incidents = await store.listIncidents();
        return sendJson(res, 200, { incidents });
      }

      // Rate-limit state-changing endpoints
      if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
        const clientIp = req.headers['x-forwarded-for']?.toString().split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
        if (!allowWrite(clientIp)) {
          return sendJson(res, 429, { error: 'Rate limit exceeded. Please retry shortly.' });
        }
      }

      if (method === 'POST' && pathname === '/api/services') {
        const body = await readJsonBody(req);
        const parsed = validateServiceInput(body);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });

        const created = await store.createService(parsed.value);
        if (created.conflict) {
          return sendJson(res, 409, { error: `Service "${parsed.value.name}" already exists.` });
        }

        const snapshot = await store.getSnapshot();
        sse.broadcast('service.created', { service: created.service, snapshot });
        return sendJson(res, 201, { service: created.service });
      }

      const probeMatch = pathname.match(/^\/api\/services\/([^/]+)\/probe$/);
      if (method === 'POST' && probeMatch) {
        const id = parsePositiveId(probeMatch[1]);
        if (!id) return sendJson(res, 400, { error: 'Invalid service ID.' });

        const body = await readJsonBody(req);
        const parsed = validateProbeInput(body);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });

        const result = await store.recordProbe(id, parsed.value);
        if (!result) return sendJson(res, 404, { error: 'Service not found.' });

        const snapshot = await store.getSnapshot();
        sse.broadcast('service.probed', { service: result.service, snapshot });
        emitAutoIncidentEvents(sse, result, snapshot);
        return sendJson(res, 200, {
          service: result.service,
          autoIncidentCreated: result.autoIncidentCreated,
          autoIncidentsResolved: result.autoIncidentsResolved,
        });
      }

      const serviceMatch = pathname.match(/^\/api\/services\/([^/]+)$/);
      if (method === 'DELETE' && serviceMatch) {
        const id = parsePositiveId(serviceMatch[1]);
        if (!id) return sendJson(res, 400, { error: 'Invalid service ID.' });

        const deleted = await store.deleteService(id);
        if (!deleted) return sendJson(res, 404, { error: 'Service not found.' });

        const snapshot = await store.getSnapshot();
        sse.broadcast('service.deleted', { id, snapshot });
        return sendJson(res, 200, { deleted: true, id });
      }

      if (method === 'POST' && pathname === '/api/incidents') {
        const body = await readJsonBody(req);
        const parsed = validateIncidentInput(body);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });

        const created = await store.createIncident(parsed.value);
        if (created.invalidService) {
          return sendJson(res, 404, { error: 'Referenced service_id does not exist.' });
        }

        const snapshot = await store.getSnapshot();
        sse.broadcast('incident.created', { incident: created.incident, snapshot });
        return sendJson(res, 201, { incident: created.incident });
      }

      const resolveMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/resolve$/);
      if (method === 'PATCH' && resolveMatch) {
        const id = parsePositiveId(resolveMatch[1]);
        if (!id) return sendJson(res, 400, { error: 'Invalid incident ID.' });

        const updated = await store.resolveIncident(id);
        if (!updated) return sendJson(res, 404, { error: 'Incident not found.' });

        const snapshot = await store.getSnapshot();
        sse.broadcast('incident.resolved', { incident: updated, snapshot });
        return sendJson(res, 200, { incident: updated });
      }

      return sendJson(res, 404, { error: 'Route not found.' });
    } catch (err) {
      if (err.statusCode === 400 || err.statusCode === 413) {
        return sendJson(res, err.statusCode, { error: err.message });
      }
      logger({
        timestamp: new Date().toISOString(),
        level: 'error',
        msg: err.message,
        path: pathname,
      });
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  });

  let pulseTimer = null;
  if (probeIntervalMs > 0) {
    pulseTimer = setInterval(async () => {
      if (sse.clientCount() === 0) return;
      try {
        const tick = await store.pulseTick();
        sse.broadcast('heartbeat', {
          updatedService: tick.updatedService,
          snapshot: tick.snapshot,
          sseClients: sse.clientCount(),
        });
        emitAutoIncidentEvents(sse, tick, tick.snapshot);
      } catch (err) {
        logger({
          timestamp: new Date().toISOString(),
          level: 'error',
          msg: `Pulse tick failed: ${err.message}`,
        });
      }
    }, probeIntervalMs);
    pulseTimer.unref();
  }

  return {
    server,
    sse,
    async shutdown() {
      if (pulseTimer) clearInterval(pulseTimer);
      sse.closeAll();
      await new Promise((resolve) => server.close(resolve));
      await store.close();
    },
  };
}
