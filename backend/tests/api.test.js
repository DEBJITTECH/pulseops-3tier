import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';

describe('PulseOps Tier 2 API & Real-Time Features', () => {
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

  it('serves /healthz, /readyz, and /api/report with security headers', async () => {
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

    const reportRes = await fetch(`${baseUrl}/api/report`);
    assert.equal(reportRes.status, 200);
    assert.match(reportRes.headers.get('content-disposition'), /pulseops-sla-report\.json/);
    const report = await reportRes.json();
    assert.ok(Array.isArray(report.services));
  });

  it('rejects invalid service payloads and metadata SSRF hosts', async () => {
    const badRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', tier: 'invalid-tier', endpoint: 'ftp://bad' }),
    });
    assert.equal(badRes.status, 400);

    const ssrfRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'aws-metadata',
        tier: 'edge',
        endpoint: 'http://169.254.169.254/latest/meta-data/',
        target_latency_ms: 100,
      }),
    });
    assert.equal(ssrfRes.status, 400);
  });

  it('performs real HTTP probe and records latency history', async () => {
    const createRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'self-real-probe',
        tier: 'application',
        endpoint: `${baseUrl}/healthz`,
        probe_mode: 'real',
        target_latency_ms: 500,
      }),
    });
    assert.equal(createRes.status, 201);
    const { service } = await createRes.json();

    const probeRes = await fetch(`${baseUrl}/api/services/${service.id}/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(probeRes.status, 200);
    const probed = await probeRes.json();
    assert.equal(probed.service.status, 'healthy');
    assert.equal(probed.service.last_http_status, 200);
    assert.ok(probed.service.recent_latencies.length >= 2);

    const histRes = await fetch(`${baseUrl}/api/services/${service.id}/history`);
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.ok(hist.checks.length >= 2);
    assert.equal(hist.checks[0].http_status, 200);

    const delRes = await fetch(`${baseUrl}/api/services/${service.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('auto-creates incident on outage and auto-resolves on recovery', async () => {
    const createRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'auto-heal-svc',
        tier: 'application',
        endpoint: 'http://worker.internal/healthz',
        probe_mode: 'simulated',
        target_latency_ms: 100,
      }),
    });
    assert.equal(createRes.status, 201);
    const { service } = await createRes.json();

    const downRes = await fetch(`${baseUrl}/api/services/${service.id}/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceStatus: 'down' }),
    });
    assert.equal(downRes.status, 200);
    const downData = await downRes.json();
    assert.equal(downData.service.status, 'down');
    assert.ok(downData.autoIncidentCreated);
    assert.equal(downData.autoIncidentCreated.auto_created, true);
    assert.equal(downData.autoIncidentCreated.status, 'open');

    const healRes = await fetch(`${baseUrl}/api/services/${service.id}/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceStatus: 'healthy' }),
    });
    assert.equal(healRes.status, 200);
    const healData = await healRes.json();
    assert.equal(healData.service.status, 'healthy');
    assert.equal(healData.autoIncidentsResolved.length, 1);
    assert.equal(healData.autoIncidentsResolved[0].status, 'resolved');

    await fetch(`${baseUrl}/api/services/${service.id}`, { method: 'DELETE' });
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
                probe_mode: 'simulated',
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
