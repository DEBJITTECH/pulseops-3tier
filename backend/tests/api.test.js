import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';

describe('PulseOps Tier 2 API & Real-Time SSE', () => {
  let app;
  let baseUrl;

  before(async () => {
    const store = createMemoryStore();
    app = createApp({
      store,
      probeIntervalMs: 0,
      logger: () => {},
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const addr = app.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await app.shutdown();
  });

  it('serves /healthz and /readyz with strict security headers', async () => {
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');

    const readyRes = await fetch(`${baseUrl}/readyz`);
    assert.equal(readyRes.status, 200);
    const ready = await readyRes.json();
    assert.equal(ready.status, 'ready');
    assert.equal(ready.database.ok, true);
  });

  it('rejects invalid service payloads', async () => {
    const res = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', tier: 'invalid-tier', endpoint: 'ftp://bad' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(body.error);
  });

  it('creates, probes, and deletes a monitored service', async () => {
    const createRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'billing-worker',
        tier: 'application',
        endpoint: 'http://billing-worker:4000/healthz',
        target_latency_ms: 90,
      }),
    });
    assert.equal(createRes.status, 201);
    const { service } = await createRes.json();
    assert.equal(service.name, 'billing-worker');

    const probeRes = await fetch(`${baseUrl}/api/services/${service.id}/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceStatus: 'degraded' }),
    });
    assert.equal(probeRes.status, 200);
    const probed = await probeRes.json();
    assert.equal(probed.service.status, 'degraded');

    const delRes = await fetch(`${baseUrl}/api/services/${service.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('creates and resolves an incident', async () => {
    const createRes = await fetch(`${baseUrl}/api/incidents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API latency spike on canary',
        severity: 'critical',
        summary: 'P95 exceeded 300ms for 2 minutes.',
      }),
    });
    assert.equal(createRes.status, 201);
    const { incident } = await createRes.json();
    assert.equal(incident.status, 'open');

    const resolveRes = await fetch(`${baseUrl}/api/incidents/${incident.id}/resolve`, {
      method: 'PATCH',
    });
    assert.equal(resolveRes.status, 200);
    const resolved = await resolveRes.json();
    assert.equal(resolved.incident.status, 'resolved');
    assert.ok(resolved.incident.resolved_at);
  });

  it('streams initial snapshot and real-time events over SSE', async () => {
    const events = [];
    await new Promise((resolve, reject) => {
      const req = http.get(`${baseUrl}/api/stream`, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'], /text\/event-stream/);
        let buffer = '';
        let triggered = false;

        res.on('data', async (chunk) => {
          buffer += chunk.toString('utf8');
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const eventLine = frame.split('\n').find((l) => l.startsWith('event: '));
            if (eventLine) events.push(eventLine.slice(7));
          }

          if (events.includes('snapshot') && !triggered) {
            triggered = true;
            await fetch(`${baseUrl}/api/services`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'realtime-probe-test',
                tier: 'edge',
                endpoint: 'https://edge.internal/health',
                target_latency_ms: 50,
              }),
            });
          }

          if (events.includes('service.created')) {
            req.destroy();
            resolve();
          }
        });
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error(`Timed out waiting for SSE events. Received: ${events.join(', ')}`));
      }, 4000);
    });

    assert.ok(events.includes('snapshot'));
    assert.ok(events.includes('service.created'));
  });
});
