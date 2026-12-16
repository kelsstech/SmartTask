# Lab 10 Application Workflow & Component Map

> **Inspection Basis:** Direct read-only review of `frontend/` and `backend/` source code (`app.js`, `authRoutes.js`, `authController.js`, `authMiddleware.js`, `cookiePreParserMiddleware.js`, `csrfService.js`, `knexfile.js`, `AuthContext.jsx`, `authService.js`, `vite.config.js`).

---

## 1. Current Integration Boundary in SmartTask

| Application Area | Backend DB Integration Status | Frontend Implementation | Included in Lab 10 Load Scope? |
|---|---|---|---|
| **Health & Runtime Liveness** | Express endpoint (`GET /api/health`) | Proxy checkable via Vite `:5173/api/health` | **Yes** (Scenario 1 baseline) |
| **Authentication & Session Management** | **Fully Integrated** (`MySQL smarttask_dev`: `users`, `sessions`, `auth_tokens`, `solo_workspaces`, `email_outbox`; Redis for OAuth/pending caps) | Live (`AuthContext.jsx`, `LoginPage.jsx`, `RegisterPage.jsx`, `VerifyEmailPage.jsx`, `Topbar.jsx`) | **Yes — Read-Only Endpoints Only** (`GET /api/auth/csrf`, authenticated `GET /api/auth/me`) |
| **Dashboard (`Workspace Overview`)** | Not connected (`backend/src/app.js` has no dashboard route) | Static sample data (`illustrativeDashboardData.js`) | No (frontend placeholder) |
| **My Tasks & Projects** | Migration `004_create_solo_tasks.js` exists unapplied; no API routes mounted yet | Local in-memory state (`PreviewWorkspaceContext.jsx`) | No (no backend endpoints exist) |
| **Workload, Deadline Risks (ML), Analytics, Chat, Calendar, Settings** | Not implemented in Express yet | `ModulePlaceholderPage.jsx` (`navigationConfig.js`) | No |

---

## 2. End-to-End Component Map (Selected Read-Only Workflow)

```text
+-------------------------------------------------------------------------+
| Local Machine (localhost)                                               |
|                                                                         |
|  [Load Generator: k6 OR node-load-runner.mjs (1..10 VUs)]               |
|         |                                                               |
|         | (Direct http://localhost:5000/api/* for isolated backend      |
|         |  measurement, or http://localhost:5173/api/* via Vite proxy)  |
|         v                                                               |
|  [Express App :5000]  (backend/src/app.js)                              |
|    1. helmet()                 -- Security HTTP response headers        |
|    2. correlationIdMiddleware  -- Request correlation ID                |
|    3. cookiePreParserMiddleware-- Validates cookie syntax, size <=4096B,|
|                                   count <=30, no duplicate SmartTask    |
|                                   cookie names                          |
|    4. cors()                   -- Allows configured frontend origins or |
|                                   non-browser requests (GET safe)       |
|    5. express.json / urlencoded                                         |
|         |                                                               |
|         +---> GET /api/health                                           |
|         |       `--> Returns 200 JSON (No DB / No Crypto)               |
|         |                                                               |
|         +---> GET /api/auth/csrf   (unauthenticated bootstrap)          |
|         |       `--> authController.getCsrfToken()                      |
|         |             - Issues smarttask_bqid + st_anon_csrf_id cookies |
|         |             - HMAC-SHA256 'anon' CSRF token (No DB I/O)       |
|         |                                                               |
|         +---> GET /api/auth/me     (authenticated read-only workflow)   |
|                 `--> authController.getCurrentSession()                 |
|                       - authMiddleware.resolveActiveSession()           |
|                           * SHA-256 hash of st_session cookie           |
|                           * Knex pool (min 0, max 10) -> mysql2         |
|                           * SELECT ... FROM sessions s                  |
|                             INNER JOIN users u ON u.id = s.user_id      |
|                             WHERE s.token_hash = ?                      |
|                           * Verifies revoked_at IS NULL, expires_at,    |
|                             account_status = 'active', email_verified   |
|                       - csrfService.issueCsrfToken('sess')              |
|                       - Returns 200 JSON (user profile + fresh CSRF)    |
|                                                                         |
|  [MySQL 8: smarttask_dev]                                               |
|    - sessions (indexed by uq_sessions_token_hash)                       |
|    - users    (PK id)                                                   |
+-------------------------------------------------------------------------+
```

---

## 3. Separation Between One-Time Setup and Load Loop

To satisfy security controls and avoid corrupting performance measurements with one-time Argon2 password hashing (`POST /api/auth/login`) or hitting `express-rate-limit` (`20 / 15 min` on `/login`):

1. **One-Time Setup Phase (Outside Load Test):**
   - Step 1a: `GET /api/auth/csrf` -> obtains `st_anon_csrf_id`, `smarttask_bqid`, and `anon` `csrfToken`.
   - Step 1b: `POST /api/auth/login` (with `Origin: http://localhost:5173` and `X-CSRF-Token`) -> verifies Argon2 password once, inserts 1 `sessions` row in `smarttask_dev`, returns `st_session` cookie.
   - *(Alternatively, copy the active `st_session` cookie directly from an already logged-in browser session into the temporary terminal environment variable `$env:SMARTTASK_SESSION_COOKIE` without running `/login` in any script.)*
2. **Repeated Read-Only Load Phase (`GET /api/auth/me`):**
   - Sends only `Cookie: st_session=<in-memory-cookie>` per request.
   - Completely decoupled from `GET /api/auth/csrf` and `POST /api/auth/login`.
   - Measures pure session verification throughput, MySQL `sessions` JOIN `users` query performance, connection pool contention (`max: 10`), and HMAC-SHA256 CSRF signing overhead.
