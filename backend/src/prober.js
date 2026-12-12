import net from 'node:net';

function simulatedProbe(service, forceStatus) {
  let status = forceStatus;
  let latencyMs;
  let httpStatus = 200;
  let errorMessage = '';

  if (!status) {
    const roll = Math.random();
    if (roll < 0.84) {
      status = 'healthy';
      latencyMs = Math.max(4, Math.round(service.target_latency_ms * (0.18 + Math.random() * 0.45)));
    } else if (roll < 0.96) {
      status = 'degraded';
      latencyMs = Math.round(service.target_latency_ms * (1.1 + Math.random() * 0.7));
      errorMessage = 'Simulated latency above SLO threshold';
    } else {
      status = 'down';
      latencyMs = Math.round(service.target_latency_ms * (2.5 + Math.random() * 1.5));
      httpStatus = 503;
      errorMessage = 'Simulated 503 Service Unavailable';
    }
  } else if (status === 'healthy') {
    latencyMs = Math.max(4, Math.round(service.target_latency_ms * (0.2 + Math.random() * 0.35)));
  } else if (status === 'degraded') {
    latencyMs = Math.round(service.target_latency_ms * (1.15 + Math.random() * 0.55));
    errorMessage = 'Forced degraded state';
  } else {
    latencyMs = Math.round(service.target_latency_ms * 3);
    httpStatus = 503;
    errorMessage = 'Forced outage state';
  }

  return { status, latencyMs, httpStatus, errorMessage };
}

function tcpProbe(hostname, port, timeoutMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.createConnection({ host: hostname, port, timeout: timeoutMs });

    const finish = (ok, errMsg = '') => {
      socket.destroy();
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      resolve({ ok, latencyMs, errorMessage: errMsg });
    };

    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `TCP timeout after ${timeoutMs}ms`));
    socket.once('error', (err) => finish(false, err.code || err.message));
  });
}

async function realProbe(service, timeoutMs) {
  let parsed;
  try {
    parsed = new URL(service.endpoint);
  } catch {
    return { status: 'down', latencyMs: 0, httpStatus: null, errorMessage: 'Invalid endpoint URI' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'postgres:' || protocol === 'redis:') {
    const port = Number(parsed.port || (protocol === 'postgres:' ? 5432 : 6379));
    const tcp = await tcpProbe(parsed.hostname, port, timeoutMs);
    if (!tcp.ok) {
      return { status: 'down', latencyMs: tcp.latencyMs, httpStatus: null, errorMessage: tcp.errorMessage };
    }
    const degraded = tcp.latencyMs > service.target_latency_ms;
    return {
      status: degraded ? 'degraded' : 'healthy',
      latencyMs: tcp.latencyMs,
      httpStatus: null,
      errorMessage: degraded ? `TCP connect ${tcp.latencyMs}ms exceeded ${service.target_latency_ms}ms SLO` : '',
    };
  }

  const started = performance.now();
  try {
    const res = await fetch(service.endpoint, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'PulseOps-Monitor/1.0' },
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - started));

    if (res.status >= 400) {
      return {
        status: 'down',
        latencyMs,
        httpStatus: res.status,
        errorMessage: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
      };
    }

    const degraded = latencyMs > service.target_latency_ms;
    return {
      status: degraded ? 'degraded' : 'healthy',
      latencyMs,
      httpStatus: res.status,
      errorMessage: degraded ? `Latency ${latencyMs}ms exceeded ${service.target_latency_ms}ms SLO` : '',
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    const reason = err?.cause?.code || err?.name || err?.message || 'Connection failed';
    return {
      status: 'down',
      latencyMs,
      httpStatus: null,
      errorMessage: String(reason).slice(0, 200),
    };
  }
}

/**
 * Execute either a real HTTP/TCP probe or a simulated probe, returning status, latency, and diagnostics.
 */
export async function probeServiceEndpoint(service, { forceStatus, timeoutMs = 4000 } = {}) {
  if (forceStatus || service.probe_mode === 'simulated') {
    return simulatedProbe(service, forceStatus);
  }
  return realProbe(service, timeoutMs);
}
