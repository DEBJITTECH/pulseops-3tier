# Security Policy & Architecture Controls

## Implemented Security Controls

1. **Strict 3-Tier Network Segmentation (`compose.yaml`):**
   - `frontend_net` connects only Tier 1 (`frontend`) and Tier 2 (`backend`).
   - `backend_net` is marked `internal: true`, isolating Tier 3 (`database`) from both the host network and Tier 1.
   - PostgreSQL port `5432` is never published to the host.
2. **Non-Root Container Execution:**
   - Tier 1 uses `nginxinc/nginx-unprivileged:1.27-alpine` on port `8080`.
   - Tier 2 runs under the unprivileged `node` user.
   - All services apply `no-new-privileges:true` and explicit CPU/memory resource limits.
3. **Web & API Hardening:**
   - Nginx enforces `Content-Security-Policy` (`script-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `server_tokens off`.
   - Backend enforces strict JSON input validation (`src/validation.js`), a `64 KB` request payload cap, parameterized SQL queries (`$1, $2, ...`), and sliding-window rate limiting on write operations.
   - Frontend renders all dynamic text via DOM `textContent` (no unsafe `innerHTML` interpolation).
4. **Secret Hygiene:**
   - Only `.env.example` is tracked in Git; `.env` and `.env.*` are excluded via `.gitignore`.

## Reporting a Vulnerability

Please report security issues privately by emailing **debjitdhal98@gmail.com** with reproduction details. Do not open public issues for active vulnerabilities.
