# PulseOps — Real-Time 3-Tier DevOps Health & Incident Monitor

**PulseOps** is a production-aligned, containerized **3-tier DevOps web application** designed for real-time service telemetry, health probing, and incident tracking using **Server-Sent Events (SSE)**—with strict tier isolation, security hardening, healthchecks, and automated CI/CD.

---

## Architecture Overview

```mermaid
flowchart LR
  User["Browser UI (Real-Time Dashboard)"] -->|"HTTP :8080 & SSE /api/stream"| T1["Tier 1: Nginx Unprivileged (frontend_net)"]
  T1 -->|"Reverse Proxy :3000 (buffering off)"| T2["Tier 2: Node.js API & SSE Broker (frontend_net + backend_net)"]
  T2 -->|"Parameterized SQL :5432"| T3["Tier 3: PostgreSQL 16 (backend_net internal: true)"]
```

### Tier Breakdown

| Tier | Component | Responsibility | Network & Security Controls |
| :--- | :--- | :--- | :--- |
| **Tier 1 (Presentation)** | `frontend/` (`nginxinc/nginx-unprivileged:1.27-alpine`) | Serves the real-time dashboard UI and proxies `/api/*`, `/healthz`, `/readyz` | `frontend_net` only, non-root user, CSP + security headers, `server_tokens off`, SSE `proxy_buffering off` |
| **Tier 2 (Application)** | `backend/` (`node:22-alpine`) | REST API, input validation, write rate limiting, structured JSON logs, SSE live stream | `frontend_net` + `backend_net`, non-root `node` user, 64KB body cap, graceful `SIGTERM` shutdown |
| **Tier 3 (Data)** | `database/` (`postgres:16-alpine`) | Relational persistence (`services`, `health_checks`, `incidents`) with seed data | `backend_net` (`internal: true` — unreachable from host & Tier 1), persistent volume, `pg_isready` healthcheck |

---

## Real-Time Interface Features

- **Live SSE Event Stream (`/api/stream`):** Pushes initial snapshots, periodic service heartbeats, manual probes, service registrations/removals, and incident alerts to all connected clients instantaneously.
- **3-Tier Health Strip:** Shows live status of Nginx Edge (Tier 1), Node.js API & SSE Broker (Tier 2), and PostgreSQL pool readiness latency via `/readyz` (Tier 3).
- **Interactive Service Matrix:** Filter by tier (`presentation`, `application`, `data`, `edge`), register new services, trigger live probes, or remove services.
- **Incident Response:** Trigger incidents (`critical`, `warning`, `info`) linked to a service or platform-wide and resolve them in one click.
- **Dark / Light Theme:** Toggle between dark operations mode and light mode.

---

## Quick Start (Docker Compose)

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
2. Start the full 3-tier stack:
   ```bash
   docker compose up --build
   ```
3. Open the real-time dashboard at **http://localhost:8080**.
4. Stop and remove containers (keeping DB volume) or reset completely:
   ```bash
   docker compose down        # keep volume
   docker compose down -v     # reset database volume
   ```

---

## Local Development & Verification (Without Docker)

You can run Tier 2 tests and a standalone real-time memory-backed preview directly with Node.js 22+:

```bash
cd backend
npm install
npm run lint
npm test
```

To run the API locally in memory mode for quick testing:

```bash
STORAGE_MODE=memory PORT=3000 node backend/src/server.js
```

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/healthz` | Tier 2 liveness probe & SSE client count |
| `GET` | `/readyz` | Tier 3 PostgreSQL readiness check & ping latency |
| `GET` | `/api/stream` | Real-time Server-Sent Events (`snapshot`, `heartbeat`, `service.*`, `incident.*`) |
| `GET` | `/api/overview` | Full snapshot with KPI summary |
| `GET` | `/api/services` | List all monitored services |
| `POST` | `/api/services` | Register a new service (`name`, `tier`, `endpoint`, `target_latency_ms`) |
| `POST` | `/api/services/:id/probe` | Trigger an immediate health probe |
| `DELETE` | `/api/services/:id` | Delete a monitored service |
| `GET` | `/api/incidents` | List open and resolved incidents |
| `POST` | `/api/incidents` | Create a new incident (`title`, `severity`, `service_id`, `summary`) |
| `PATCH` | `/api/incidents/:id/resolve` | Mark an incident resolved |

---

## Governance, Rules & CI/CD

- **CI Pipeline (`.github/workflows/ci.yml`):** Runs syntax checks, unit/SSE tests, `docker compose config --quiet`, full container builds, and a live 3-tier `/readyz` smoke test on every push/PR to `main`.
- **Security & Compliance:** Documented in [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
- **License:** [MIT](LICENSE)
