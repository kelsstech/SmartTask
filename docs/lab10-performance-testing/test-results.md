# Lab 10 Performance & Stress Test Results

> **Status:** Draft Results Template (`PENDING EXECUTION`).
> **Rule:** Do **not** populate any metric with estimates. Populate strictly from raw test output files saved under `docs/lab10-performance-testing/raw-output/` after manual execution. Mark any unavailable metric as `Not measured` with an explanation.

---

## 1. Test Execution Summary

| Stage | Endpoint Target | Status | Raw Output File |
|---|---|---|---|
| A. Smoke Test | `/api/health`, `/api/auth/csrf`, `/api/auth/me` | `Pending Execution` | `raw-output/stage-a-smoke.json` |
| B1. Baseline Test (Health) | `GET /api/health` | `Pending Execution` | `raw-output/stage-b-baseline-health.json` |
| B2. Baseline Test (CSRF) | `GET /api/auth/csrf` | `Pending Execution` | `raw-output/stage-b-baseline-csrf.json` |
| B3. Baseline Test (Auth Me) | `GET /api/auth/me` | `Pending Execution` | `raw-output/stage-b-baseline-me.json` |
| C. Expected Load Test | `GET /api/auth/me` (`2 -> 5 -> 8 VUs`) | `Pending Execution` | `raw-output/stage-c-load-me.json` |
| D. Controlled Stress Test | `GET /api/auth/me` (`5 -> 10 VUs`) | `Pending Execution` | `raw-output/stage-d-stress-me.json` |
| E. Recovery Test | `GET /api/auth/me` + `/api/health` + Vite UI | `Pending Execution` | `raw-output/stage-e-recovery-me.json` |

---

## 2. Recorded Metrics by Stage

| Metric | Stage A (Smoke) | Stage B1 (Health) | Stage B2 (CSRF) | Stage B3 (Me 1 VU) | Stage C (Load 2–8 VUs) | Stage D (Stress 10 VUs) | Stage E (Recovery) |
|---|---|---|---|---|---|---|---|
| Virtual Users (VUs) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Test Duration (s) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Total Requests | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Successful Requests | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Failed Requests | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Avg Response Time (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Min Response Time (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Max Response Time (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| p50 Latency (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| p95 Latency (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| p99 Latency (ms) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Throughput (req/s) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Error Rate (%) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Business Correctness (%) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| CPU Usage | `[PENDING / Not measured if unsupported]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Memory Usage (Host Free RAM) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| MySQL Observations | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |
| Acceptance Target Status (`Avg<1000ms`, `p95<2000ms`, `Err<1%`) | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` | `[PENDING]` |

---

## 3. Performance Graphs (Generated Only After Real Measurements)

*(Once Stages A–E complete, generate actual SVG/Chart deliverables from measured JSON data only.)*

1. **Response Time Graph (`response-time-graph.svg`):** `[PENDING ACTUAL DATA]` — Average, p50, p95, and p99 response times (ms) across Stages B–D.
2. **Throughput Graph (`throughput-graph.svg`):** `[PENDING ACTUAL DATA]` — Requests per second (`req/s`) across VU levels (`1`, `2–8`, `10` VUs).
3. **Error Rate Graph (`error-rate-graph.svg`):** `[PENDING ACTUAL DATA]` — Percentage of failed requests (`%`) across Stages A–E.
