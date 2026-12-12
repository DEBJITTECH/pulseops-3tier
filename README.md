<p align="center">
  <img src="./docs/images/pulseops-banner.svg" alt="PulseOps — Real-Time 3-Tier Service Health and Incident Monitor" width="100%">
</p>

# PulseOps — Real-Time 3-Tier Service Health & Incident Monitor

> **See whether your apps, APIs, and databases are healthy — the instant anything changes, with zero page refreshes.**

---

## 1. What Is PulseOps? *(In Plain English)*

Imagine you run an online business with several moving parts: a website, a login service, a background worker, and a database. Normally, you only find out something slowed down or broke when a customer complains.

**PulseOps** is a **live health control room** for your system:
- It watches every service and displays whether each one is **Healthy** (green), **Degraded / Slow** (amber), or **Down** (red).
- It checks response speed (latency in milliseconds) against a target goal you set.
- It lets anyone on your team **test ("Probe") a service**, **register a new service**, or **report & resolve an incident** — and **every open browser screen updates automatically in real time**.

---

## 2. Live Interface Preview

Here is the real PulseOps dashboard running live across all three tiers:

<p align="center">
  <img src="./docs/images/live-dashboard.png" alt="Live PulseOps Dashboard showing LIVE SSE status, 3-Tier health strip, KPI cards, Live Service Matrix, Incident Response, and Real-Time SSE Stream" width="100%">
</p>

### What You See on Screen

| Area on Screen | What It Means for Any Viewer |
| :--- | :--- |
| **Top Bar (`LIVE · SSE`, `ENGINE: POSTGRES`)** | Confirms your browser has an active live feed (`LIVE · SSE`) and is backed by the real PostgreSQL database. Includes **Export Report** (downloads a JSON SLA snapshot) and a **Light / Dark Mode** toggle. |
| **3-Tier Health Strip** | Shows live status of all three layers working together: **Tier 1 (Nginx)** → **Tier 2 (Node.js)** → **Tier 3 (PostgreSQL ping time)**. |
| **Top Summary Cards (KPIs)** | Instant snapshot: total services watched, Healthy / Degraded / Down counts, average response speed, overall uptime %, and open incidents. |
| **Live Service Matrix** | Search and filter services by layer, register **Real HTTP/TCP** or **Simulated** targets, view **inline latency trend sparklines**, click **Probe**, inspect **History** (last 25 checks), run **Fail Test / Recover**, or **Remove** services. |
| **Incident Response** | Automatically opens a critical `AUTO` incident when a service goes down and auto-resolves it on recovery—plus manual incident logging and one-click resolution. |
| **Real-Time SSE Stream** | A live ticker on the bottom right showing every automatic 5-second heartbeat, probe, and auto-alert the moment it happens. |

---

## 3. How the 3-Tier Architecture Works *(The Restaurant Analogy)*

Software is organized into **3 separate tiers (layers)** for the same reason a restaurant separates the **Dining Room**, the **Kitchen**, and the **Locked Pantry**: so visitors never walk directly into the pantry.

<p align="center">
  <img src="./docs/images/three-tier-explained.svg" alt="3-Tier Architecture Explained Like a Restaurant: Tier 1 Presentation, Tier 2 Application, Tier 3 Data" width="100%">
</p>

| Tier | Component | Everyday Role | Built-In Safety Rule |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Presentation** | **Nginx** (`frontend/`) | **The Front Desk:** Displays the dashboard at `http://localhost:8080` and forwards API requests. | Cannot access the database directly; runs unprivileged with strict browser security headers. |
| **Tier 2 — Application** | **Node.js** (`backend/`) | **The Kitchen:** Checks every input, runs health probes, and streams live updates to browsers. | Enforces payload size limits (64 KB), write rate limits, and safe database queries. |
| **Tier 3 — Data** | **PostgreSQL** (`database/`) | **The Locked Vault:** Permanently stores all services, health checks, and incident history. | Placed on an `internal: true` private network (`backend_net`) with **zero public ports**. |

---

## 4. What Happens in Real Time *(Step-by-Step)*

Instead of making you click "Refresh" repeatedly, PulseOps uses **Server-Sent Events (SSE)** — an open one-way live channel from the server to every connected browser.

<p align="center">
  <img src="./docs/images/realtime-pulse-flow.svg" alt="Step-by-step real-time event flow from user action to database persistence and live browser sync" width="100%">
</p>

1. **Trigger:** You click **Probe**, add a service, or log an incident (or the automatic 5-second heartbeat runs).
2. **Validate:** Tier 1 (Nginx) passes the request to Tier 2 (Node.js), which checks formatting and rate limits.
3. **Save:** Tier 2 safely stores the update inside Tier 3 (PostgreSQL) on a persistent volume.
4. **Broadcast:** Tier 2 immediately pushes the update over `/api/stream` so **every viewer's screen updates at the exact same moment**.

---

## 5. Rules, Security & Standards Built In

PulseOps follows real-world DevOps alignment rules out of the box:

- **Network Isolation:** Tier 3 (PostgreSQL) lives on an `internal: true` Docker network (`backend_net`) — unreachable from the internet or even Tier 1 (Nginx).
- **Least-Privilege Containers:** Both Tier 1 (`nginx-unprivileged`) and Tier 2 (`node`) run as non-root users with `no-new-privileges:true` and CPU/memory caps.
- **Zero Hardcoded Secrets:** `.env` is ignored by Git; only `.env.example` is tracked.
- **Automated Healthchecks:** Every container reports its own health (`pg_isready`, `/readyz`, `/nginx-healthz`) and starts in dependency order (`database` → `backend` → `frontend`).
- **Automated CI/CD Pipeline:** Every push and pull request runs syntax checks, API/SSE tests, Compose validation, container builds, and a live 3-tier `/readyz` smoke test via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

---

## 6. Quick Start

### Option A — Full 3-Tier Stack with Docker Compose *(Recommended)*

1. Ensure **Docker Desktop** is running.
2. Clone the repository and prepare your local environment file:
   ```bash
   git clone https://github.com/DEBJITTECH/pulseops-3tier.git
   cd pulseops-3tier
   cp .env.example .env
   ```
   *(On Windows PowerShell: `copy .env.example .env`)*
3. Build and start all three tiers:
   ```bash
   docker compose up --build
   ```
4. Open **http://localhost:8080** in your browser.
5. To stop the stack:
   ```bash
   docker compose down        # keep saved database data
   docker compose down -v     # reset database to initial seed data
   ```

### Option B — Local Tests & Memory Mode *(Without Docker)*

Run syntax checks and the automated API + SSE test suite using Node.js 22+:

```bash
cd backend
npm install
npm run lint
npm test
```

---

## 7. Project Structure

```text
pulseops-3tier/
├── .github/workflows/ci.yml   # Automated CI: lint, tests, Compose validation, 3-tier smoke test
├── docs/images/               # Presentation diagrams & live dashboard screenshot
├── database/init.sql          # Tier 3 PostgreSQL schema, constraints, indexes, seed data
├── backend/                   # Tier 2 Node.js API, validation, SSE broker & automated tests
│   ├── Dockerfile
│   ├── src/
│   └── tests/api.test.js
├── frontend/                  # Tier 1 Unprivileged Nginx proxy + real-time dashboard UI
│   ├── Dockerfile
│   ├── nginx.conf
│   └── public/
├── compose.yaml               # 3-tier orchestration, isolated networks & healthchecks
├── .env.example               # Sample environment configuration (safe defaults for local dev)
├── SECURITY.md                # Security controls & vulnerability reporting policy
├── CONTRIBUTING.md            # Contribution rules & verification checklist
└── LICENSE                    # MIT License
```

---

## 8. API Reference *(For Developers)*

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/healthz` | Tier 2 liveness check & active SSE client count |
| `GET` | `/readyz` | Tier 3 PostgreSQL readiness check & ping latency |
| `GET` | `/api/stream` | Live Server-Sent Events stream (`snapshot`, `heartbeat`, `service.*`, `incident.*`) |
| `GET` | `/api/overview` | Full dashboard snapshot & KPI summary |
| `GET` | `/api/report` | Downloadable JSON SLA & incident audit report |
| `GET` | `/api/services` | List all monitored services with recent latency trends |
| `GET` | `/api/services/:id/history` | Last 25 recorded health checks for a service |
| `POST` | `/api/services` | Register a new service (`name`, `tier`, `endpoint`, `probe_mode`, `target_latency_ms`) |
| `POST` | `/api/services/:id/probe` | Trigger an immediate health probe |
| `DELETE` | `/api/services/:id` | Remove a monitored service |
| `GET` | `/api/incidents` | List open and resolved incidents |
| `POST` | `/api/incidents` | Trigger a new incident (`title`, `severity`, `service_id`, `summary`) |
| `PATCH` | `/api/incidents/:id/resolve` | Resolve an open incident |

---

## License & Governance

- **Security Controls:** [SECURITY.md](SECURITY.md)
- **Contributing Guidelines:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **License:** [MIT](LICENSE)
