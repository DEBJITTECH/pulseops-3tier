const state = {
  services: [],
  incidents: [],
  summary: null,
  engine: '--',
  activeTier: 'all',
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
  incidentsList: document.getElementById('incidents-list'),
  incidentServiceSelect: document.getElementById('incident-service-select'),
  eventLog: document.getElementById('event-log'),
  serviceForm: document.getElementById('service-form'),
  serviceFeedback: document.getElementById('service-feedback'),
  incidentForm: document.getElementById('incident-form'),
  incidentFeedback: document.getElementById('incident-feedback'),
  themeToggle: document.getElementById('theme-toggle'),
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
  const rows = state.activeTier === 'all'
    ? state.services
    : state.services.filter((s) => s.tier === state.activeTier);

  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.textContent = 'No services match this tier filter.';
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
    epSpan.textContent = svc.endpoint;
    nameTd.append(nameStrong, epSpan);

    const tierTd = document.createElement('td');
    tierTd.textContent = svc.tier;

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `status-badge status-${svc.status}`;
    badge.textContent = svc.status;
    statusTd.appendChild(badge);

    const latTd = document.createElement('td');
    latTd.textContent = `${svc.latency_ms}ms / ${svc.target_latency_ms}ms`;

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

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => deleteService(svc.id, svc.name));

    actions.append(probeBtn, delBtn);
    actTd.appendChild(actions);

    tr.append(nameTd, tierTd, statusTd, latTd, upTd, actTd);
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

    const title = document.createElement('strong');
    title.textContent = inc.title;

    const badge = document.createElement('span');
    badge.className = `status-badge status-${inc.status === 'resolved' ? 'resolved' : inc.severity}`;
    badge.textContent = inc.status === 'resolved' ? 'resolved' : inc.severity;

    top.append(title, badge);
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

async function triggerProbe(id) {
  try {
    const { service } = await apiJson(`/api/services/${id}/probe`, { method: 'POST', body: '{}' });
    setFeedback(els.serviceFeedback, `Probed ${service.name}: ${service.status} (${service.latency_ms}ms)`, 'ok');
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
    pushLog('service+', `${data.service.name} (${data.service.tier})`);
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
    pushLog('incident+', `[${data.incident.severity}] ${data.incident.title}`);
  });

  stream.addEventListener('incident.resolved', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.snapshot);
    pushLog('incident✓', `Resolved #${data.incident.id}: ${data.incident.title}`);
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

els.serviceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(els.serviceForm);
  try {
    const payload = {
      name: fd.get('name'),
      tier: fd.get('tier'),
      endpoint: fd.get('endpoint'),
      target_latency_ms: Number(fd.get('target_latency_ms')),
    };
    const { service } = await apiJson('/api/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.serviceForm.reset();
    els.serviceForm.elements.target_latency_ms.value = '120';
    setFeedback(els.serviceFeedback, `Registered "${service.name}".`, 'ok');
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
