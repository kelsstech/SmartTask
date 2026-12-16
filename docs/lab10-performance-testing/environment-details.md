# Lab 10 Testing Environment Details

> **Status:** Draft Preparation Template. Fields marked `[PENDING VERIFICATION]` must be filled using actual outputs collected from local PowerShell commands before submitting the final Lab 10 report. **Never record passwords, session cookies, tokens, or `.env` secrets in this file.**

---

## 1. Hardware & Operating System Environment

| Attribute | Value | Verification Source |
|---|---|---|
| Operating System & Version | `[PENDING VERIFICATION — run Get-CimInstance Win32_OperatingSystem]` | Local PowerShell |
| CPU | `[PENDING VERIFICATION — run Get-CimInstance Win32_Processor]` | Local PowerShell |
| Total RAM | `[PENDING VERIFICATION — run Get-CimInstance Win32_ComputerSystem]` | Local PowerShell |
| Load Generator Location | Localhost (`127.0.0.1` on the same machine as SUT) | Local run |
| Test Date and Time | `[PENDING VERIFICATION — record timestamp when tests execute]` | Local run |

---

## 2. Software Stack & Configuration (Verified from Codebase vs. Runtime Pending)

| Component | Configured / Declared in Repo | Runtime Verification |
|---|---|---|
| Node.js Version | Expected `v24.19.0` *(not yet re-verified via shell)* | `[PENDING VERIFICATION — run node --version]` |
| Frontend Framework & Version | React `^19.3.1`, React Router `^8.5.3`, Vite `^8.3.6` (`frontend/package.json`) | `[PENDING VERIFICATION — check lockfile / npm list]` |
| Backend Framework & Version | Express `^5.3.0`, Knex `^3.3.0`, `mysql2 ^3.24.6`, `helmet ^8.3.0`, `cors ^2.8.6` (`backend/package.json`) | `[PENDING VERIFICATION — check lockfile / npm list]` |
| Frontend Dev URL | `http://localhost:5173` (`frontend/vite.config.js`, proxies `/api` -> `:5000`) | `[PENDING VERIFICATION — confirm dev server active]` |
| Backend API URL | `http://localhost:5000` (`backend/src/config/env.js` default `PORT=5000`) | `[PENDING VERIFICATION — probe /api/health]` |
| MySQL Service & Version | Target `MySQL80` / MySQL `8.0.46` (`docs/architecture/database-architecture-v1.0.md`) | `[PENDING VERIFICATION — SELECT VERSION()]` |
| Database Name | `smarttask_dev` (enforced in `development` by `backend/src/config/env.js` & `knexfile.js`) | `[PENDING VERIFICATION — SELECT DATABASE()]` |
| Knex Connection Pool | `min: 0`, `max: 10`, `charset: utf8mb4`, `timezone: 'Z'` (`backend/knexfile.js`) | Verified in code |
| Performance Testing Tool | `[PENDING VERIFICATION — check k6 version; fallback: scripts/node-load-runner.mjs on Node.js]` | Local PowerShell |
| External Dependencies During Test | None invoked (Gmail API & Google OAuth strictly excluded from load scope) | Verified in route design |

---

## 3. Existing Database Dataset Snapshot (Read-Only Observations)

> **Rule:** Inspect only safe metadata/counts without modifying any records or exposing PII/credentials. Mark as `Not measured` if inaccessible.

| Table (`smarttask_dev`) | Approximate / Exact Row Count (`SELECT COUNT(*)`) | Data Size (MB) | Notes |
|---|---|---|---|
| `users` | `[PENDING VERIFICATION]` | `[PENDING VERIFICATION]` | Only count; do not log emails/hashes |
| `sessions` | `[PENDING VERIFICATION]` | `[PENDING VERIFICATION]` | Target table for `GET /api/auth/me` lookup |
| `solo_workspaces` | `[PENDING VERIFICATION]` | `[PENDING VERIFICATION]` | Created at user registration/activation |
| `user_auth_identities` | `[PENDING VERIFICATION]` | `[PENDING VERIFICATION]` | Federated Google links (unused in test loop) |
| `email_outbox` | `[PENDING VERIFICATION]` | `[PENDING VERIFICATION]` | Not triggered during load tests |

---

## 4. Tool Selection & Justification Draft

### Preferred Tool: `k6` (if installed on host) vs. Built-in Node.js Load Runner Fallback
*(Finalize this subsection after running `k6 version` in PowerShell.)*

- **If `k6` is available:**
  - **Compatibility:** Native HTTP/1.1 & HTTP/2 client compatible with Express REST endpoints and custom `Cookie` / `Accept` headers.
  - **Capabilities & Metrics:** Supports ramped VU stages (`ramping-vus` / `constant-vus`), HTTP status/body threshold assertions (`checks`), and built-in percentiles (`avg`, `min`, `max`, `med`, `p(90)`, `p(95)`), request rate (`http_reqs`), and raw JSON summary export.
  - **Advantages:** Low overhead compiled Go engine; industry-standard threshold and stage DSL (`scripts/k6-smarttask-readonly.js`).
  - **Limitations:** Same-host load generation shares CPU/memory with Node.js and MySQL80; `p99` may require `--summary-trend-stats` flag explicitly.
- **If `k6` is NOT installed (Zero-Dependency Node.js Fallback `scripts/node-load-runner.mjs`):**
  - **Compatibility:** Runs natively on the host's existing Node.js runtime using built-in `fetch` / `node:perf_hooks` with **zero** new npm dependencies or `package.json` changes.
  - **Capabilities & Metrics:** Bounded `1..10` virtual-user async workers, exact elapsed timing (`performance.now()`), total/success/failed counts, `avg`, `min`, `max`, `p50`, `p95`, `p99`, throughput (req/s), error rate, business correctness validation, plus local process/host sampling (`os.freemem()`, `os.cpus()`), and raw JSON output export.
  - **Limitations:** Runs on the Node.js event loop on the same machine as the SUT; suitable for controlled lab scale (`<= 10` VUs), not large distributed load.
