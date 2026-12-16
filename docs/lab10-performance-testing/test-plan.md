# Lab 10 Performance and Stress Testing Plan — SmartTask

> **Status:** Draft Preparation Document (No performance or stress tests have been executed yet.)
> **Scope Notice:** Task, Project, Workload, ML/Flask, Chat, Notification, and Google Calendar backend endpoints are not yet implemented in `backend/src/app.js`. This test plan targets only the currently implemented, verified, read-only authentication and health endpoints.

---

## 1. Testing Objectives

1. Measure baseline single-user latency and error rate of SmartTask's currently implemented Express + MySQL endpoints under local development conditions.
2. Evaluate response-time scaling, throughput, and stability under expected concurrent read-only load (up to **10 virtual users** maximum).
3. Observe middleware, HMAC-SHA256 CSRF signing, and MySQL connection pool (`pool.max = 10` in `backend/knexfile.js`) behavior during controlled local stress within the approved cap.
4. Confirm clean recovery and continued frontend/backend responsiveness after load generation stops.
5. Strictly avoid modifying database state, exhausting rate limiters, triggering email delivery, or calling external services (Google OAuth / Gmail).

---

## 2. Selected Workflow (Read-Only)

### Separation of Setup vs. Load Test Workflow
- **One-Time Setup (Executed ONCE outside load loops):** Obtain an active `st_session` cookie for a local development user account (either by signing in once via the browser UI or via the standalone `scripts/setup-auth-session.mjs` helper calling `GET /api/auth/csrf` followed by `POST /api/auth/login` with `Origin: http://localhost:5173`).
- **Load Test Loop (Executed repeatedly by Virtual Users):** Run strictly read-only `GET` requests that require **no** password hashing, **no** database writes, **no** rate-limited mutations, and **no** external API calls.

### Selected Scenarios
1. **Scenario 1 — Health Baseline (`GET /api/health`):** Exercises Express `^5.3.0`, `helmet`, `correlationIdMiddleware`, `cookiePreParserMiddleware`, and `cors` with zero database queries.
2. **Scenario 2 — Unauthenticated Security Bootstrap (`GET /api/auth/csrf`):** Exercises cookie parsing/setting (`smarttask_bqid`, `st_anon_csrf_id`) and HMAC-SHA256 `anon` CSRF token issuance without database I/O.
3. **Scenario 3 — Authenticated Session Verification (`GET /api/auth/me`):** Primary integrated workflow matching `AuthProvider` startup (`frontend/src/contexts/AuthContext.jsx`). Sends an existing valid `st_session` cookie (from one-time setup), exercises strict cookie validation (`cookiePreParserMiddleware`), SHA-256 session digest lookup (`sessions` INNER JOIN `users` in MySQL `smarttask_dev`), account/expiry checks, and HMAC-SHA256 `sess` CSRF token generation.

---

## 3. Relevant Application Components

- **Frontend (optional proxy path / recovery check):** React `^19.3.1` + Vite `^8.3.6` dev server (`http://localhost:5173`, proxying `/api` to `http://localhost:5000`).
- **Backend API:** Node.js + Express `^5.3.0` (`http://localhost:5000`, `backend/src/server.js`, `backend/src/app.js`).
- **Security & Session Middleware:**
  - `helmet` & `correlationIdMiddleware`
  - `cookiePreParserMiddleware` (`backend/src/middleware/cookiePreParserMiddleware.js`)
  - `cors` (`backend/src/app.js`)
  - `resolveActiveSession` (`backend/src/middleware/authMiddleware.js`)
  - `issueCsrfToken` (`backend/src/services/csrfService.js`)
- **Database:** MySQL 8 (`smarttask_dev`, Knex `^3.3.0` + `mysql2 ^3.24.6`, pool `min: 0, max: 10`).

---

## 4. Actual Endpoints Included & Excluded

### Included Endpoints
| Method & Path | Purpose | Rate Limiter | Auth / CSRF Needed in Loop | Expected Status & Business Behavior |
|---|---|---|---|---|
| `GET /api/health` | Express/middleware liveness check | None | None | `200 OK`, JSON `{ ok: true, status: "ok", service: "smarttask-backend", ... }` |
| `GET /api/auth/csrf` | Anonymous CSRF token & binding cookie issuance | None | None | `200 OK`, JSON `{ ok: true, context: "anon", csrfToken, issuedAtSec, expiresAtSec }` + `Set-Cookie` |
| `GET /api/auth/me` | Authenticated session verification & `sess` CSRF refresh | None | Valid `Cookie: st_session=<token>` (from one-time setup) | `200 OK`, JSON `{ ok: true, authenticated: true, user: { ... }, csrfToken, ... }` |

### Explicitly Excluded Endpoints (Do Not Load Test)
- `POST /api/auth/register`, `POST /api/auth/resend-verification`, `POST /api/auth/verify-email` — Write to `users`/`email_outbox`, trigger Gmail delivery, and enforce `10–30` req/15 min limits.
- `POST /api/auth/login` — Rate limited (`20 / 15 min`), executes CPU-heavy `argon2`, inserts rows into `sessions`, and returns `409 ALREADY_AUTHENTICATED` if an active cookie is sent.
- `GET /api/auth/google*`, `POST /api/auth/google/*` — Write Redis quota keys and redirect externally to Google OAuth (`30 / 10 min` limit).
- `POST /api/auth/logout` — Revokes the active session row in MySQL (`revoked_at`), invalidating subsequent requests.
- Task / Project / Dashboard / ML / Chat APIs — Not yet implemented on the backend.

---

## 5. Workload Profile & Execution Stages

**Maximum Approved Workload:** **10 Virtual Users (VUs)** locally on `localhost` (`http://127.0.0.1:5000` / `http://localhost:5000`).

| Stage | Target | Virtual Users (VUs) | Duration | Pacing / Think Time | Purpose |
|---|---|---|---|---|---|
| **A. Smoke Test** | `GET /api/health`, `GET /api/auth/csrf`, `GET /api/auth/me` | 1 VU | 5–10 iterations (~10s) | 500 ms | Confirm endpoints respond `200 OK` with expected JSON shape |
| **B. Baseline Test** | `GET /api/health` and `GET /api/auth/me` (separate runs) | 1 VU | 30s each | 200 ms | Establish single-user baseline latency & zero-error check |
| **C. Expected Load Test** | `GET /api/auth/me` (and optionally `GET /api/health`) | Ramp 2 -> 5 -> 8 VUs | 60s total (20s per step) | 200 ms | Measure scaling under normal expected local concurrency |
| **D. Controlled Stress Test** | `GET /api/auth/me` | 10 VUs (hard cap) | 45s | 0–50 ms (minimal pacing) | Test max allowed VU ceiling against MySQL pool `max: 10` |
| **E. Recovery Test** | Stop load generator -> verify `GET /api/health`, `GET /api/auth/me`, and Vite UI (`http://localhost:5173`) | 1 VU | 5 iterations | 1,000 ms | Verify zero stuck connections, memory errors, or residual degradation |

---

## 6. Test Data & External Dependency Handling

- **Test Data Requirements:** Uses **1 existing verified active user** in `smarttask_dev` with **1 active session cookie** generated once before tests begin. No bulk synthetic users or task records are created.
- **Cookie Handling:** Load test requests for `GET /api/auth/me` send only a clean `Cookie: st_session=<redacted>` header so `cookiePreParserMiddleware` never rejects duplicate cookies or exceeds `MAX_COOKIE_HEADER_BYTES` (`4096`). For `GET /api/auth/csrf`, requests omit cookies or overwrite cleanly to avoid header growth.
- **External Dependencies:** Gmail API, Google OAuth, and external websites are completely **isolated/untriggered** by all selected read-only endpoints.

---

## 7. Performance Acceptance Criteria (Evaluation Targets Only)

> **Important:** The values below are **proposed evaluation targets** used to interpret results—not measured outcomes or guarantees.

| Metric | Target Threshold | Scope |
|---|---|---|
| Average Response Time | `< 1,000 ms` | All Stages (A–E) |
| 95th Percentile (`p95`) Response Time | `< 2,000 ms` | All Stages (A–E) |
| HTTP / Request Error Rate | `< 1.0%` | Stages A–C (monitored closely in Stage D) |
| Business Correctness | `100%` (`ok === true`, expected JSON fields present, HTTP `200`) | All validated read-only responses |

---

## 8. Stopping Conditions & Recovery Procedure

### Immediate Stop Conditions
Stop the load test immediately (`Ctrl+C` or automated script abort) if any of the following occur:
1. Error rate exceeds **5%** over a test window or sustained `5xx` / `ECONNREFUSED` / `ETIMEDOUT` responses appear.
2. Backend process (`node src/server.js`) or `MySQL80` crashes or becomes unresponsive.
3. Local host CPU remains pinned near 100% or available memory drops critically, risking OS instability.
4. Latency spikes unexpectedly above **5,000 ms** on consecutive requests.

### Recovery Procedure
1. Terminate the load generator and wait 5–10 seconds for TCP sockets and MySQL pool connections to return to idle.
2. Confirm `http://localhost:5000/api/health` returns HTTP `200 OK`.
3. Confirm `GET /api/auth/me` with the valid session returns HTTP `200 OK` with `{ authenticated: true }`.
4. Confirm `http://localhost:5173` loads normally in a browser/check without errors.
5. Optionally revoke the temporary test session in-app via normal **Logout** after all Lab 10 runs complete (avoiding raw DB modifications).
