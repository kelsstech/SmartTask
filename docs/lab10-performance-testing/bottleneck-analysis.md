# Lab 10 Bottleneck Analysis

> **Status:** Draft Template (`PENDING EXECUTION`).
> **Rule:** Never claim a bottleneck exists without supporting evidence from measured latency, throughput, error counts, or resource logs.

---

## Analysis Framework by System Layer

### 1. Frontend (`React + Vite`)
- **Evidence:** `[PENDING — record recovery check / Vite proxy comparison if measured]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 2. Backend (`Node.js + Express`)
- **Evidence:** `[PENDING — compare /api/health vs /api/auth/csrf vs /api/auth/me]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 3. API Processing & Cryptography (`csrfService.js`, `authController.js`)
- **Evidence:** `[PENDING — delta between /api/health and /api/auth/csrf]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 4. Middleware (`helmet`, `cookiePreParserMiddleware`, `cors`)
- **Evidence:** `[PENDING]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 5. Database (`MySQL 8 / smarttask_dev / Knex pool max: 10`)
- **Evidence:** `[PENDING — delta between /api/auth/csrf (no DB) and /api/auth/me (sessions INNER JOIN users)]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 6. Network (`localhost` loopback / Vite proxy)
- **Evidence:** `[PENDING]`
- **Possible Cause:** `[PENDING]`
- **Impact:** `[PENDING]`
- **Recommended Improvement:** `[PENDING]`

### 7. External Dependencies (Google OAuth / Gmail API)
- **Evidence:** Excluded intentionally from load loop per test safety plan (`0` external requests sent).
- **Notes:** Prevents external rate-limiting, quota consumption, and spam risk during performance tests.
