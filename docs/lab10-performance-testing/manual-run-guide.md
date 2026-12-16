# Lab 10 Manual PowerShell Execution Guide

> **Why this guide exists:** Antigravity's terminal tool (`run_command`) returned `Access is denied.` in this environment, so live test execution must be run manually in your local VS Code PowerShell terminal. Follow these commands **one step at a time** against `localhost` / `127.0.0.1` only.

---

## Current Status Summary

| Category | Item | Current Status |
|---|---|---|
| **Completed Checks** | Static security review and `node --check` on `node-load-runner.mjs` and `setup-auth-session.mjs`; Step 1 local environment & service verification | **Completed** |
| **Pending Tests** | Stage A (`smoke`), Stage B (`baseline`), Stage C (`load`), Stage D (`stress`), and Stage E (`recovery`) targeting `GET /api/health` via `node-load-runner.mjs` | **Pending Execution** |
| **Blocked / Deferred Tests** | Authenticated `GET /api/auth/me` load and stress tests | **Blocked** until a safe, approved session setup and handoff method is established |

> **Authenticated Workflow Block Notice:** `setup-auth-session.mjs` intentionally disables raw cookie handoff and stops before login so session cookies are never printed to `stdout`/`stderr`, piped, redirected, or written to disk. **Do not** print, log, save to a file, or pipe raw session cookies as a workaround. Until a safe session setup and handoff mechanism is approved, execute Lab 10 Stages A–E strictly against the unauthenticated read-only `GET /api/health` endpoint using the zero-dependency Node.js runner (`k6` is unavailable on this host).

---

## Prerequisites

1. Keep **MySQL80** (`MySQL 8.0.46`) running locally with `smarttask_dev` untouched.
2. Keep **SmartTask Backend** (`http://localhost:5000`) and **Frontend** (`http://localhost:5173`) running locally (`npm run dev` in `backend/` and `frontend/`).
3. Keep all load tests strictly local (`http://127.0.0.1:5000` or `http://localhost:5000`) with concurrency capped at **10 Virtual Users (VUs)** maximum and bounded durations.
4. **Never** print, log, save to disk, or pipe passwords, tokens, or session cookies, and **never** test external services or endpoints that mutate data or trigger emails/OAuth.

---

## Step 1 — Environment & Service Verification (COMPLETED)

Verified local system, runtime, service, and tool availability:

| Component | Verified Value / Status |
|---|---|
| Operating System | Windows 11 Home Single Language, version `10.0.26200`, 64-bit |
| CPU | AMD Ryzen 7 5700U (8 cores / 16 logical processors) |
| Total RAM | `15.34 GB` |
| Node.js Version | `v24.19.0` |
| npm Version | `11.17.0` |
| MySQL Service & Version | `MySQL80` running — MySQL `8.0.46` |
| Load Testing Tool (`k6`) | Unavailable (`k6` not installed — using zero-dependency Node.js runner `node-load-runner.mjs`) |
| Backend Health (`http://localhost:5000/api/health`) | HTTP `200` / `ok` |
| Frontend Dev Server (`http://localhost:5173`) | HTTP `200` |

### Optional Read-Only Database Table Metadata Check (`smarttask_app`)

If you still need table row counts and sizes for `docs/lab10-performance-testing/environment-details.md`, run this read-only query using the restricted `smarttask_app` account (prompts interactively for password without storing or printing credentials):

```powershell
mysql -h 127.0.0.1 -P 3306 -u smarttask_app -p -D smarttask_dev -e "SELECT table_name, table_rows, ROUND((data_length + index_length) / 1024 / 1024, 3) AS size_mb FROM information_schema.tables WHERE table_schema = 'smarttask_dev' ORDER BY table_name;"
```

---

## Step 2 — Authenticated Session Setup Status (BLOCKED)

- **Status:** **Blocked / Deferred** (`GET /api/auth/me` load tests remain paused).
- **Reason:** `setup-auth-session.mjs` enforces a zero-cookie-output policy (refusing `stdout`/`stderr`/file handoff) to prevent accidental cookie disclosure through shell redirection, pipelines, or terminal output.
- **Scope Rule:** Do not run authenticated `/api/auth/me` tests until a safe session setup and handoff method is established. Proceed with `GET /api/health` in Steps 3–8.

---

## Step 3 — Prepare Raw Output Directory (Pending)

```powershell
New-Item -ItemType Directory -Force -Path "docs/lab10-performance-testing/raw-output" | Out-Null
```

---

## Step 4 — Stage A: Smoke Test (`1 VU`, 5 iterations — Pending)

`GET /api/health` is the safe initial smoke-test endpoint (zero DB writes, zero rate limits, zero external calls):

```powershell
node docs/lab10-performance-testing/scripts/node-load-runner.mjs --stage=smoke --target=health --out=docs/lab10-performance-testing/raw-output/stage-a-smoke-health.json
```

Confirm HTTP `200 OK` and `0` failed requests before continuing to Step 5.

---

## Step 5 — Stage B: Baseline Test (`1 VU`, `30s` — Pending)

Measure single-user baseline latency and throughput for `GET /api/health`:

```powershell
node docs/lab10-performance-testing/scripts/node-load-runner.mjs --stage=baseline --target=health --out=docs/lab10-performance-testing/raw-output/stage-b-baseline-health.json
```

---

## Step 6 — Stage C: Expected Load Test (`2 -> 5 -> 8 VUs`, `60s` — Pending)

Only proceed if Stage B completed cleanly (`error rate < 1%` and server remained stable):

```powershell
node docs/lab10-performance-testing/scripts/node-load-runner.mjs --stage=load --target=health --out=docs/lab10-performance-testing/raw-output/stage-c-load-health.json
```

---

## Step 7 — Stage D: Controlled Stress Test (`5 -> 10 VUs` hard cap, `45s` — Pending)

Only proceed if Stage C remained stable. The runner enforces a hard ceiling of **10 VUs** and automatically aborts if per-phase errors exceed **5%** (`>= 20` requests). Press `Ctrl+C` immediately if host CPU/memory behavior becomes concerning:

```powershell
node docs/lab10-performance-testing/scripts/node-load-runner.mjs --stage=stress --target=health --out=docs/lab10-performance-testing/raw-output/stage-d-stress-health.json
```

---

## Step 8 — Stage E: Recovery Test (`1 VU`, 5 iterations after cooldown — Pending)

Wait 5 seconds after Stage D stops, then verify both backend and frontend recovery:

```powershell
Start-Sleep -Seconds 5
node docs/lab10-performance-testing/scripts/node-load-runner.mjs --stage=recovery --target=health --out=docs/lab10-performance-testing/raw-output/stage-e-recovery-health.json
Invoke-RestMethod -Uri "http://localhost:5000/api/health"
Invoke-WebRequest -Uri "http://localhost:5173" -UseBasicParsing | Select-Object StatusCode
```

---

After completing Steps 3–8, share the generated JSON files (which contain timing, throughput, and HTTP status statistics only—no secrets) or terminal summaries so `test-results.md`, graphs, `bottleneck-analysis.md`, and `technical-conclusion.md` can be populated strictly from measured results.
