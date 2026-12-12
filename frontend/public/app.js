const SVG_NS = 'http://www.w3.org/2000/svg';

const state = {
  services: [],
  incidents: [],
  summary: null,
  engine: '--',
  activeTier: 'all',
  searchQuery: '',
  events: [],
};

const els = {
  sseDot: document.getElementById('sse-dot'),
  sseStatus: document.getElementById('sse-status'),
  engineBadge: document.getElementById('engine-badge'),
  lastSync: document.getElementById('last-sync'),
  tier2Status: document.getElementById('tier2-status'),
  tier3Status: document.getElementById('tier3-status'),
  kpiTotal: document.getElementById('kpi-total'),
  kpiHealth: document.getElementById('kpi-health'),
  kpiLatency: document.getElementById('kpi-latency'),
  kpiUptime: document.getElementById('kpi-uptime'),
  kpiIncidents: document.getElementById('kpi-incidents'),
  servicesBody: document.getElementById('services-body'),
  serviceSearch: document.getElementById('service-search'),
  incidentsList: document.getElementById('incidents-list'),
  incidentServiceSelect: document.getElementById('incident-service-select'),
  eventLog: document.getElementById('event-log'),
  serviceForm: document.getElementById('service-form'),
  serviceFeedback: document.getElementById('service-feedback'),
  incidentForm: document.getElementById('incident-form'),
  incidentFeedback: document.getElementById('incident-feedback'),
  themeToggle: document.getElementById('theme-toggle'),
  historyDialog: document.getElementById('history-dialog'),
  historyTitle: document.getElementById('history-title'),
  historySubtitle: document.getElementById('history-subtitle'),
  historyBody: document.getElementById('history-body'),
  historyClose: document.getElementById('history-close'),
};

function formatTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleTimeString([], { hour12: false });
}

function setFeedback(el, text, kind = '') {
  el.textContent = text;
  el.className = `form-feedback ${kind}`.trim();
}

function pushLog(type, message) {
  state.events.unshift({ type, message, time: formatTime() });
  if (state.events.length > 25) state.events.length = 25;
  renderEvents();
}

function buildSparkline(values, status) {
  const pts = Array.isArray(values) && values.length ? values : [0];
  const width = 92;
  const height = 24;
  const pad = 2;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'sparkline');
  svg.setAttribute('aria-label', `Latency trend: ${pts.join(', ')} ms`);

  const max = Math.max(...pts, 10);
  const min = Math.min(...pts, 0);
  const span = Math.max(max - min, 1);

  const coords = pts.map((v, idx) => {
    const x = pts.length === 1 ? width / 2 : pad + (idx / (pts.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const strokeColor = status === 'down' ? '#ef4444' : status === 'degraded' ? '#f59e0b' : '#22c55e';

  if (coords.length === 1) {
    const circle = document.createElementNS(SVG_NS, 'circle');
    const [cx, cy] = coords[0].split(',');
    circle.setAttribute('cx', cx);
    circle.setAttribute('cy', cy);
    circle.setAttribute('r', '3');
    circle.setAttribute('fill', strokeColor);
    svg.appendChild(circle);
    return svg;
  }

  const polyline = document.createElementNS(SVG_NS, 'polyline');
  polyline.setAttribute('fill', 'none');
  polyline.setAttribute('stroke', strokeColor);
  polyline.setAttribute('stroke-width', '2');
  polyline.setAttribute('stroke-linecap', 'round');
  polyline.setAttribute('stroke-linejoin', 'round');
  polyline.setAttribute('points', coords.join(' '));
  svg.appendChild(polyline);

  return svg;
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  state.services = snapshot.services || [];
  state.incidents = snapshot.incidents || [];
  state.summary = snapshot.summary || null;
  state.engine = snapshot.engine || state.engine;

  els.engineBadge.textContent = `ENGINE: ${String(state.engine).toUpperCase()}`;
  els.lastSync.textContent = `SYNC: ${formatTime(snapshot.timestamp)}`;
  renderKpis();
  renderServiceOptions();
  renderServices();
  renderIncidents();
}

function renderKpis() {
  const s = state.summary;
  if (!s) return;
  els.kpiTotal.textContent = String(s.totalServices);
  els.kpiHealth.textContent = `${s.healthyCount} / ${s.degradedCount} / ${s.downCount}`;
  els.kpiLatency.textContent = `${s.avgLatencyMs} ms`;
  els.kpiUptime.textContent = `${s.overallUptimePct}%`;
  els.kpiIncidents.textContent = String(s.openIncidents);
}

function renderServiceOptions() {
  const current = els.incidentServiceSelect.value;
  els.incidentServiceSelect.textContent = '';
  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = 'All / Platform-wide';
  els.incidentServiceSelect.appendChild(defaultOpt);

  for (const svc of state.services) {
    const opt = document.createElement('option');
    opt.value = String(svc.id);
    opt.textContent = svc.name;
    els.incidentServiceSelect.appendChild(opt);
  }
  els.incidentServiceSelect.value = current;
}

function renderServices() {
  els.servicesBody.textContent = '';
  const q = state.searchQuery.trim().toLowerCase();
  const rows = state.services.filter((s) => {
    const tierOk = state.activeTier === 'all' || s.tier === state.activeTier;
    const queryOk = !q || s.name.toLowerCase().includes(q) || s.endpoint.toLowerCase().includes(q);
    return tierOk && queryOk;
  });

  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.textContent = 'No services match this filter.';
    tr.appendChild(td);
    els.servicesBody.appendChild(tr);
    return;
  }

  for (const svc of rows) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameStrong = document.createElement('strong');
    nameStrong.textContent = svc.name;
    const epSpan = document.createElement('span');
    epSpan.className = 'endpoint-sub';
    epSpan.textContent = svc.last_error ? `${svc.endpoint} · ${svc.last_error}` : svc.endpoint;
    nameTd.append(nameStrong, epSpan);

    const tierTd = document.createElement('td');
    tierTd.textContent = svc.tier;
    const modeTag = document.createElement('span');
    modeTag.className = `mode-tag ${svc.probe_mode === 'simulated' ? 'sim' : ''}`.trim();
    modeTag.textContent = svc.probe_mode === 'simulated' ? 'SIM' : 'REAL';
    tierTd.appendChild(modeTag);

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `status-badge status-${svc.status}`;
    badge.textContent = svc.last_http_status ? `${svc.status} (${svc.last_http_status})` : svc.status;
    statusTd.appendChild(badge);

    const latTd = document.createElement('td');
    latTd.textContent = `${svc.latency_ms}ms / ${svc.target_latency_ms}ms`;

    const trendTd = document.createElement('td');
    trendTd.appendChild(buildSparkline(svc.recent_latencies, svc.status));

    const upTd = document.createElement('td');
    upTd.textContent = `${Number(svc.uptime_pct).toFixed(2)}%`;

    const actTd = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'action-group';

    const probeBtn = document.createElement('button');
    probeBtn.type = 'button';
    probeBtn.className = 'btn btn-sm';
    probeBtn.textContent = 'Probe';
    probeBtn.addEventListener('click', () => triggerProbe(svc.id));

    const histBtn = document.createElement('button');
    histBtn.type = 'button';
    histBtn.className = 'btn btn-sm';
    histBtn.textContent = 'History';
    histBtn.addEventListener('click', () => openHistory(svc.id));

    const simDownBtn = document.createElement('button');
    simDownBtn.type = 'button';
    simDownBtn.className = 'btn btn-sm btn-warn-outline';
    simDownBtn.textContent = svc.status === 'down' ? 'Recover' : 'Fail Test';
    simDownBtn.addEventListener('click', () =>
      triggerProbe(svc.id, svc.status === 'down' ? 'healthy' : 'down')
    );

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => deleteService(svc.id, svc.name));

    actions.append(probeBtn, histBtn, simDownBtn, delBtn);
    actTd.appendChild(actions);

    tr.append(nameTd, tierTd, statusTd, latTd, trendTd, upTd, actTd);
    els.servicesBody.appendChild(tr);
  }
}

function renderIncidents() {
  els.incidentsList.textContent = '';
  if (!state.incidents.length) {
    const li = document.createElement('li');
    li.className = 'incident-item';
    li.textContent = 'No incidents recorded.';
    els.incidentsList.appendChild(li);
    return;
  }

  for (const inc of state.incidents) {
    const li = document.createElement('li');
    li.className = 'incident-item';

    const top = document.createElement('div');
    top.className = 'incident-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = inc.title;
    titleWrap.appendChild(title);

    if (inc.auto_created) {
      const autoPill = document.createElement('span');
      autoPill.className = 'auto-pill';
      autoPill.textContent = 'AUTO';
      titleWrap.appendChild(autoPill);
    }

    const badge = document.createElement('span');
    badge.className = `status-badge status-${inc.status === 'resolved' ? 'resolved' : inc.severity}`;
    badge.textContent = inc.status === 'resolved' ? 'resolved' : inc.severity;

    top.append(titleWrap, badge);
    li.appendChild(top);

    const meta = document.createElement('div');
    meta.className = 'incident-meta';
    const svcLabel = inc.service_name ? `Service: ${inc.service_name} · ` : '';
    meta.textContent = `${svcLabel}${formatTime(inc.created_at)}${inc.summary ? ` — ${inc.summary}` : ''}`;
    li.appendChild(meta);

    if (inc.status === 'open') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm';
      btn.style.marginTop = '0.45rem';
      btn.textContent = 'Resolve Incident';
      btn.addEventListener('click', () => resolveIncident(inc.id));
      li.appendChild(btn);
    }

    els.incidentsList.appendChild(li);
  }
}

function renderEvents() {
  els.eventLog.textContent = '';
  for (const ev of state.events) {
    const li = document.createElement('li');
    li.className = 'event-item';
    const msg = document.createElement('span');
    msg.textContent = `[${ev.type}] ${ev.message}`;
    const time = document.createElement('span');
    time.className = 'event-time';
    time.textContent = ev.time;
    li.append(msg, time);
    els.eventLog.appendChild(li);
  }
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function triggerProbe(id, forceStatus) {
  try {
    const body = forceStatus ? JSON.stringify({ forceStatus }) : '{}';
    const { service } = await apiJson(`/api/services/${id}/probe`, { method: 'POST', body });
    setFeedback(els.serviceFeedback, `Probed ${service.name}: ${service.status} (${service.latency_ms}ms)`, 'ok');
  } catch (err) {
    setFeedback(els.serviceFeedback, err.message, 'error');
  }
}

async function openHistory(id) {
  try {
    const data = await apiJson(`/api/services/${id}/history`);
    els.historyTitle.textContent = `Probe History · ${data.service.name}`;
    els.historySubtitle.textContent = `${data.service.endpoint} (${data.service.probe_mode.toUpperCase()} mode)`;
    els.historyBody.textContent = '';

    if (!data.checks.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = 'No health checks recorded yet.';
      tr.appendChild(td);
      els.historyBody.appendChild(tr);
    } else {
      for (const chk of data.checks) {
        const tr = document.createElement('tr');

        const timeTd = document.createElement('td');
        timeTd.textContent = formatTime(chk.checked_at);

        const stTd = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = `status-badge status-${chk.status}`;
        badge.textContent = chk.status;
        stTd.appendChild(badge);

        const latTd = document.createElement('td');
        latTd.textContent = `${chk.latency_ms} ms`;

        const noteTd = document.createElement('td');
        noteTd.textContent = [chk.http_status ? `HTTP ${chk.http_status}` : '', chk.error_message]
          .filter(Boolean)
          .join(' · ') || 'OK';

        tr.append(timeTd, stTd, latTd, noteTd);
        els.historyBody.appendChild(tr);
      }
    }

    els.historyDialog.showModal();
  } catch (err) {
    setFeedback(els.serviceFeedback, err.message, 'error');
  }
}

async function deleteService(id, name) {
  try {
    await apiJson(`/api/services/${id}`, { method: 'DELETE' });
    setFeedback(els.serviceFeedback, `Removed service "${name}".`, 'ok');
  } catch (err) {
    setFeedback(els.serviceFeedback, err.message, 'error');
  }
}

async function resolveIncident(id) {
  try {
    await apiJson(`/api/incidents/${id}/resolve`, { method: 'PATCH' });
    setFeedback(els.incidentFeedback, `Incident #${id} resolved.`, 'ok');
  } catch (err) {
    setFeedback(els.incidentFeedback, err.message, 'error');
  }
}

async function refreshReadiness() {
  try {
    const data = await apiJson('/readyz');
    els.tier3Status.textContent = `Ready (${data.database.engine}) · Ping ${data.database.latencyMs}ms`;
  } catch {
    els.tier3Status.textContent = 'Database unreachable';
  }
}

function connectSse() {
  const stream = new EventSource('/api/stream');

  stream.onopen = () => {
    els.sseDot.className = 'pulse-dot live';
    els.sseStatus.textContent = 'LIVE · SSE';
    els.sseStatus.className = 'pill pill-live';
    els.tier2Status.textContent = 'Connected · Streaming real-time events';
  };

  stream.onerror = () => {
    els.sseDot.className = 'pulse-dot down';
    els.sseStatus.textContent = 'RECONNECTING';
    els.sseStatus.className = 'pill pill-down';
    els.tier2Status.textContent = 'Stream interrupted · Retrying...';
  };

  stream.addEventListener('snapshot', (ev) => {
    const snapshot = JSON.parse(ev.data);
    applySnapshot(snapshot);
    pushLog('snapshot', `Loaded ${snapshot.services.length} services`);
  });

  stream.addEventListener('heartbeat', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    if (data.updatedService) {
      const s = data.updatedService;
      pushLog('pulse', `${s.name} → ${s.status} (${s.latency_ms}ms)`);
    }
  });

  stream.addEventListener('service.created', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    pushLog('service+', `${data.service.name} (${data.service.tier}, ${data.service.probe_mode})`);
  });

  stream.addEventListener('service.probed', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    pushLog('probe', `${data.service.name} → ${data.service.status} (${data.service.latency_ms}ms)`);
  });

  stream.addEventListener('service.deleted', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    pushLog('service-', `Removed service #${data.id}`);
  });

  stream.addEventListener('incident.created', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    const prefix = data.incident.auto_created ? 'auto-alert' : 'incident+';
    pushLog(prefix, `[${data.incident.severity}] ${data.incident.title}`);
  });

  stream.addEventListener('incident.resolved', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    const prefix = data.incident.auto_created ? 'auto-heal' : 'incident✓';
    pushLog(prefix, `Resolved #${data.incident.id}: ${data.incident.title}`);
  });
}

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.activeTier = btn.dataset.tier;
    renderServices();
  });
});

els.serviceSearch.addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderServices();
});

els.historyClose.addEventListener('click', () => els.historyDialog.close());

els.serviceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(els.serviceForm);
  try {
    const payload = {
      name: fd.get('name'),
      tier: fd.get('tier'),
      endpoint: fd.get('endpoint'),
      probe_mode: fd.get('probe_mode'),
      target_latency_ms: Number(fd.get('target_latency_ms')),
    };
    const { service } = await apiJson('/api/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.serviceForm.reset();
    els.serviceForm.elements.target_latency_ms.value = '150';
    setFeedback(els.serviceFeedback, `Registered "${service.name}" (${service.probe_mode} mode).`, 'ok');
  } catch (err) {
    setFeedback(els.serviceFeedback, err.message, 'error');
  }
});

els.incidentForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(els.incidentForm);
  try {
    const serviceVal = fd.get('service_id');
    const payload = {
      title: fd.get('title'),
      severity: fd.get('severity'),
      service_id: serviceVal ? Number(serviceVal) : null,
      summary: fd.get('summary'),
    };
    const { incident } = await apiJson('/api/incidents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.incidentForm.reset();
    setFeedback(els.incidentFeedback, `Triggered incident #${incident.id}.`, 'ok');
  } catch (err) {
    setFeedback(els.incidentFeedback, err.message, 'error');
  }
});

els.themeToggle.addEventListener('click', () => {
  const root = document.documentElement;
  const isLight = root.getAttribute('data-theme') === 'light';
  root.setAttribute('data-theme', isLight ? 'dark' : 'light');
  els.themeToggle.textContent = isLight ? 'Light Mode' : 'Dark Mode';
});

connectSse();
refreshReadiness();
setInterval(refreshReadiness, 15000);
