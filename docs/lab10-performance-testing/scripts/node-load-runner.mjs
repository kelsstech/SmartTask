/**
 * Zero-Dependency Bounded Read-Only Load Runner for SmartTask (Node.js built-ins only)
 *
 * Safety guardrails:
 *   - Accepts only localhost:5000 or 127.0.0.1:5000 over HTTP (fails closed on anything else).
 *   - Strict CLI argument validation: rejects positional args, unknown flags, empty values, and duplicates.
 *   - Health-only target: permits only `--target=health` (`/api/health`); no auth/CSRF endpoints.
 *   - Enforces hard concurrency cap of HARD_MAX_VUS = 10 and bounded stage schedules.
 *   - 5-second per-request timeout covering full HTTP headers + body read, with timer/listener cleanup.
 *   - Per-phase 5% error threshold auto-abort cancelling all in-flight requests immediately.
 *   - Graceful SIGINT/SIGTERM cancellation with listener cleanup and non-zero exit code on abort/cancel.
 *   - Never prints or logs secrets or HTTP response bodies.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const HARD_MAX_VUS = 10;
const REQUEST_TIMEOUT_MS = 5_000;
const ERROR_ABORT_THRESHOLD = 0.05;
const ERROR_ABORT_MIN_SAMPLES = 20;

const ALLOWED_CLI_FLAGS = new Set(['stage', 'target', 'url', 'out']);
const HTTP_SCHEME_PREFIX = 'http:' + '//';
const LOCALHOST_BASE_URL = `${HTTP_SCHEME_PREFIX}localhost:5000`;
const LOOPBACK_BASE_URL = `${HTTP_SCHEME_PREFIX}127.0.0.1:5000`;
const ALLOWED_BASE_URLS = new Set([LOCALHOST_BASE_URL, LOOPBACK_BASE_URL]);
const HEALTH_ENDPOINT = '/api/health';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPROVED_RAW_OUTPUT_DIR = path.resolve(SCRIPT_DIR, '..', 'raw-output');
const APPROVED_OUT_PREFIX_SEGMENTS = ['docs', 'lab10-performance-testing', 'raw-output'];
const SAFE_OUTPUT_FILENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}\.json$/;

function parseArgsStrict(argv) {
  const args = Object.create(null);

  for (const item of argv) {
    if (typeof item !== 'string' || !item.startsWith('--')) {
      throw new Error(`Unexpected positional argument "${item}". Use only --name=value flags.`);
    }

    const eq = item.indexOf('=');
    if (eq === -1) {
      throw new Error(`CLI flag "${item}" must use --name=value syntax with a non-empty value.`);
    }

    const key = item.slice(2, eq);
    const rawValue = item.slice(eq + 1);

    if (!key || !ALLOWED_CLI_FLAGS.has(key)) {
      throw new Error(
        `Unknown CLI flag "--${key}". Allowed flags: --stage, --target, --url, --out.`,
      );
    }

    if (Object.prototype.hasOwnProperty.call(args, key)) {
      throw new Error(`Duplicate CLI flag "--${key}".`);
    }

    const trimmedValue = rawValue.trim();
    if (trimmedValue === '') {
      throw new Error(`CLI flag "--${key}" must not have an empty value.`);
    }

    args[key] = trimmedValue;
  }

  return args;
}

function assertStrictHealthBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error('Base URL must not be empty.');
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid base URL format.');
  }

  if (parsed.protocol !== 'http:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http: is allowed.`);
  }
  if (parsed.username !== '' || parsed.password !== '' || trimmed.includes('@')) {
    throw new Error('Base URL must not contain credentials.');
  }
  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error(
      `Refusing host "${parsed.hostname}". Only localhost or 127.0.0.1 is allowed.`,
    );
  }
  if (parsed.port !== '5000') {
    throw new Error(`Refusing port "${parsed.port || '(default)'}". Only port 5000 is allowed.`);
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Base URL must not contain a path, query string, or fragment.');
  }
  if (!ALLOWED_BASE_URLS.has(parsed.origin)) {
    throw new Error(
      `Only ${LOCALHOST_BASE_URL} and ${LOOPBACK_BASE_URL} are allowed.`,
    );
  }

  return parsed.origin;
}

function assertNotSymlinkIfExists(targetPath, expectedType) {
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return;
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing symbolic link path: ${targetPath}`);
  }
  if (expectedType === 'dir' && !stat.isDirectory()) {
    throw new Error(`Expected directory at approved output path: ${targetPath}`);
  }
  if (expectedType === 'file' && !stat.isFile()) {
    throw new Error(`Expected regular file at output destination: ${targetPath}`);
  }
}

function resolveSafeOutputPath(rawOut) {
  if (typeof rawOut !== 'string' || rawOut.trim() === '') {
    throw new Error('Output path (--out) must be a non-empty relative .json path.');
  }
  if (rawOut.includes('\0')) {
    throw new Error('Output path (--out) contains invalid null bytes.');
  }

  const trimmed = rawOut.trim();
  if (
    path.isAbsolute(trimmed) ||
    /^[A-Za-z]:/.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\')
  ) {
    throw new Error(
      'Output path (--out) must be relative inside docs/lab10-performance-testing/raw-output/.',
    );
  }

  const segments = trimmed.replace(/\\/g, '/').split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(
      'Output path (--out) must not contain empty, ".", or ".." traversal segments.',
    );
  }

  if (
    segments.length !== 4 ||
    segments[0] !== APPROVED_OUT_PREFIX_SEGMENTS[0] ||
    segments[1] !== APPROVED_OUT_PREFIX_SEGMENTS[1] ||
    segments[2] !== APPROVED_OUT_PREFIX_SEGMENTS[2]
  ) {
    throw new Error(
      'Output path (--out) must reside directly inside docs/lab10-performance-testing/raw-output/.',
    );
  }

  const filename = segments[3];
  if (!SAFE_OUTPUT_FILENAME_REGEX.test(filename)) {
    throw new Error(
      'Output filename must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,119}\\.json$ inside raw-output/.',
    );
  }

  const resolvedPath = path.resolve(APPROVED_RAW_OUTPUT_DIR, filename);
  const rel = path.relative(APPROVED_RAW_OUTPUT_DIR, resolvedPath);
  if (
    rel !== filename ||
    path.isAbsolute(rel) ||
    path.dirname(resolvedPath) !== APPROVED_RAW_OUTPUT_DIR
  ) {
    throw new Error('Resolved output path escaped approved raw-output directory.');
  }

  assertNotSymlinkIfExists(APPROVED_RAW_OUTPUT_DIR, 'dir');
  assertNotSymlinkIfExists(resolvedPath, 'file');

  return resolvedPath;
}

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return null;
  const idx = Math.ceil((p / 100) * sortedValues.length) - 1;
  return Number(sortedValues[Math.max(0, Math.min(idx, sortedValues.length - 1))].toFixed(2));
}

function buildStagePlan(stage) {
  switch (stage) {
    case 'smoke':
      return {
        name: 'A. Smoke Test',
        mode: 'iterations',
        phases: [{ vus: 1, iterations: 5, pauseMs: 400 }],
      };
    case 'baseline':
      return {
        name: 'B. Baseline Test',
        mode: 'duration',
        phases: [{ vus: 1, durationMs: 30_000, pauseMs: 200 }],
      };
    case 'load':
      return {
        name: 'C. Expected Load Test',
        mode: 'duration',
        phases: [
          { vus: 2, durationMs: 20_000, pauseMs: 200 },
          { vus: 5, durationMs: 20_000, pauseMs: 200 },
          { vus: 8, durationMs: 20_000, pauseMs: 200 },
        ],
      };
    case 'stress':
      return {
        name: 'D. Controlled Stress Test',
        mode: 'duration',
        phases: [
          { vus: 5, durationMs: 15_000, pauseMs: 50 },
          { vus: 10, durationMs: 30_000, pauseMs: 20 },
        ],
      };
    case 'recovery':
      return {
        name: 'E. Recovery Test',
        mode: 'iterations',
        phases: [{ vus: 1, iterations: 5, pauseMs: 1000 }],
      };
    default:
      throw new Error(
        `Unknown --stage="${stage}". Expected smoke|baseline|load|stress|recovery.`,
      );
  }
}

function sleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createLinkedTimeoutSignal(parentSignal, timeoutMs) {
  const reqController = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    reqController.abort(parentSignal.reason || new Error('PHASE_ABORTED'));
  };

  if (parentSignal.aborted) {
    onParentAbort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    reqController.abort(new Error(`REQUEST_TIMEOUT_${timeoutMs}MS`));
  }, timeoutMs);
  timer.unref?.();

  return {
    signal: reqController.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function validateHealthResponse(status, body) {
  return (
    status === 200 &&
    Boolean(body) &&
    typeof body === 'object' &&
    body.ok === true &&
    body.status === 'ok'
  );
}

async function runSingleHealthRequest(baseUrl, phaseSignal) {
  const linked = createLinkedTimeoutSignal(phaseSignal, REQUEST_TIMEOUT_MS);
  const start = performance.now();

  try {
    const res = await fetch(`${baseUrl}${HEALTH_ENDPOINT}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: linked.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      return {
        ok: false,
        businessOk: false,
        status: res.status,
        durationMs: performance.now() - start,
        abortedByPhase: false,
        error: `UNEXPECTED_REDIRECT_${res.status}`,
      };
    }

    const text = await res.text();
    const durationMs = performance.now() - start;

    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    const businessOk = validateHealthResponse(res.status, parsed);
    return {
      ok: res.status === 200 && businessOk,
      businessOk,
      status: res.status,
      durationMs,
      abortedByPhase: false,
      error: res.status === 200 && !businessOk ? 'INVALID_HEALTH_PAYLOAD' : null,
    };
  } catch (err) {
    const durationMs = performance.now() - start;
    const abortedByPhase = phaseSignal.aborted && !linked.isTimedOut();
    return {
      ok: false,
      businessOk: false,
      status: 0,
      durationMs,
      abortedByPhase,
      error: linked.isTimedOut()
        ? 'REQUEST_TIMEOUT'
        : abortedByPhase
          ? 'PHASE_ABORTED'
          : err?.code || 'NETWORK_ERROR',
    };
  } finally {
    linked.cleanup();
  }
}

async function executePhase({
  baseUrl,
  mode,
  phase,
  phaseIndex,
  sharedState,
  runSignal,
  runCancelState,
}) {
  const vus = Math.min(phase.vus, HARD_MAX_VUS);
  if (vus !== phase.vus || vus < 1) {
    throw new Error(`Invalid phase VUs (${phase.vus}); allowed range is 1..${HARD_MAX_VUS}.`);
  }

  const phaseController = new AbortController();
  const phaseState = {
    successCount: 0,
    failCount: 0,
    aborted: false,
  };

  const onRunAbort = () => {
    const reason = runCancelState.signal
      ? `Cancelled by ${runCancelState.signal} during Phase ${phaseIndex + 1} (${vus} VUs).`
      : 'Execution cancelled.';
    phaseState.aborted = true;
    sharedState.aborted = true;
    if (!sharedState.abortReason) {
      sharedState.abortReason = reason;
    }
    phaseController.abort(new Error(reason));
  };

  if (runSignal.aborted) {
    onRunAbort();
    return;
  }
  runSignal.addEventListener('abort', onRunAbort, { once: true });

  const endTime = mode === 'duration' ? Date.now() + phase.durationMs : Infinity;

  try {
    const workers = Array.from({ length: vus }, async () => {
      let count = 0;
      while (!phaseState.aborted && !sharedState.aborted && !runSignal.aborted) {
        if (mode === 'iterations' && count >= phase.iterations) break;
        if (mode === 'duration' && Date.now() >= endTime) break;

        const sample = await runSingleHealthRequest(baseUrl, phaseController.signal);
        count += 1;

        if (sample.abortedByPhase) {
          sharedState.cancelledInFlightCount += 1;
          break;
        }

        sharedState.latencies.push(sample.durationMs);
        sharedState.statusCounts[sample.status] = (sharedState.statusCounts[sample.status] || 0) + 1;

        if (sample.ok) {
          phaseState.successCount += 1;
          sharedState.successCount += 1;
        } else {
          phaseState.failCount += 1;
          sharedState.failCount += 1;
          if (sample.error) {
            sharedState.errors[sample.error] = (sharedState.errors[sample.error] || 0) + 1;
          }
        }

        if (sample.businessOk) {
          sharedState.businessValidCount += 1;
        }

        const phaseTotal = phaseState.successCount + phaseState.failCount;
        if (
          !phaseState.aborted &&
          phaseTotal >= ERROR_ABORT_MIN_SAMPLES &&
          phaseState.failCount / phaseTotal > ERROR_ABORT_THRESHOLD
        ) {
          const reason = `Phase ${phaseIndex + 1} (${vus} VUs) error rate exceeded ${(ERROR_ABORT_THRESHOLD * 100).toFixed(1)}% (${phaseState.failCount}/${phaseTotal}).`;
          phaseState.aborted = true;
          sharedState.aborted = true;
          sharedState.abortReason = reason;
          phaseController.abort(new Error(reason));
          break;
        }

        if (phase.pauseMs > 0) {
          await sleep(phase.pauseMs, phaseController.signal);
        }
      }
    });

    await Promise.all(workers);
  } finally {
    runSignal.removeEventListener('abort', onRunAbort);
  }
}

async function runHealthStage({ baseUrl, stagePlan, runSignal, runCancelState }) {
  const memStart = {
    totalRamGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    freeRamMbStart: Number((os.freemem() / 1024 ** 2).toFixed(2)),
  };

  const sharedState = {
    latencies: [],
    successCount: 0,
    failCount: 0,
    cancelledInFlightCount: 0,
    businessValidCount: 0,
    statusCounts: {},
    errors: {},
    aborted: false,
    abortReason: null,
  };

  const startedAtIso = new Date().toISOString();
  const testStartMs = performance.now();

  for (let i = 0; i < stagePlan.phases.length; i += 1) {
    if (sharedState.aborted || runSignal.aborted) {
      if (runSignal.aborted && !sharedState.aborted) {
        sharedState.aborted = true;
        sharedState.abortReason = runCancelState.signal
          ? `Cancelled by ${runCancelState.signal}.`
          : 'Execution cancelled.';
      }
      break;
    }

    await executePhase({
      baseUrl,
      mode: stagePlan.mode,
      phase: stagePlan.phases[i],
      phaseIndex: i,
      sharedState,
      runSignal,
      runCancelState,
    });
  }

  const totalElapsedMs = performance.now() - testStartMs;
  const endedAtIso = new Date().toISOString();
  const freeRamMbEnd = Number((os.freemem() / 1024 ** 2).toFixed(2));

  const sorted = [...sharedState.latencies].sort((a, b) => a - b);
  const totalRequests = sharedState.successCount + sharedState.failCount;
  const sumMs = sorted.reduce((acc, v) => acc + v, 0);
  const durationSec = Number((totalElapsedMs / 1000).toFixed(3));

  return {
    stage: stagePlan.name,
    target: 'health',
    endpoint: HEALTH_ENDPOINT,
    baseUrl,
    startedAtIso,
    endedAtIso,
    maxConfiguredVUs: Math.max(...stagePlan.phases.map((p) => p.vus)),
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    durationSeconds: durationSec,
    aborted: sharedState.aborted,
    cancelledBySignal: runCancelState.signal,
    abortReason: sharedState.abortReason,
    cancelledInFlightOnAbort: sharedState.cancelledInFlightCount,
    metrics: {
      totalRequests,
      successfulRequests: sharedState.successCount,
      failedRequests: sharedState.failCount,
      avgResponseTimeMs: totalRequests > 0 ? Number((sumMs / totalRequests).toFixed(2)) : null,
      minResponseTimeMs: sorted.length > 0 ? Number(sorted[0].toFixed(2)) : null,
      maxResponseTimeMs: sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : null,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      p99Ms: percentile(sorted, 99),
      throughputRps: durationSec > 0 ? Number((totalRequests / durationSec).toFixed(2)) : 0,
      errorRatePercent:
        totalRequests > 0 ? Number(((sharedState.failCount / totalRequests) * 100).toFixed(2)) : 0,
      businessCorrectnessPercent:
        totalRequests > 0
          ? Number(((sharedState.businessValidCount / totalRequests) * 100).toFixed(2))
          : 0,
    },
    httpStatusDistribution: sharedState.statusCounts,
    networkErrorCounts: sharedState.errors,
    hostSnapshot: {
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.release()}`,
      cpuCount: os.cpus().length,
      ...memStart,
      freeRamMbEnd,
    },
  };
}

async function main() {
  const args = parseArgsStrict(process.argv.slice(2));
  const stage = (args.stage ?? 'smoke').toLowerCase();
  const target = (args.target ?? 'health').toLowerCase();

  if (target !== 'health') {
    throw new Error(`Invalid --target="${target}". Only --target=health is permitted.`);
  }

  const rawBaseUrl =
    args.url !== undefined
      ? args.url
      : Object.prototype.hasOwnProperty.call(process.env, 'BASE_URL')
        ? process.env.BASE_URL
        : LOOPBACK_BASE_URL;

  const baseUrl = assertStrictHealthBaseUrl(rawBaseUrl);
  const stagePlan = buildStagePlan(stage);
  const safeOutPath = args.out !== undefined ? resolveSafeOutputPath(args.out) : null;

  const runController = new AbortController();
  const runCancelState = { cancelled: false, signal: null };

  const handleCancellationSignal = (signalName) => {
    if (runCancelState.cancelled) return;
    runCancelState.cancelled = true;
    runCancelState.signal = signalName;
    process.stderr.write(`[node-load-runner] Received ${signalName}; stopping active requests...\n`);
    runController.abort(new Error(`CANCELLED_BY_${signalName}`));
  };

  const onSigInt = () => handleCancellationSignal('SIGINT');
  const onSigTerm = () => handleCancellationSignal('SIGTERM');
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  let payload;
  try {
    payload = await runHealthStage({
      baseUrl,
      stagePlan,
      runSignal: runController.signal,
      runCancelState,
    });
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
  }

  console.log(JSON.stringify(payload, null, 2));

  if (safeOutPath) {
    assertNotSymlinkIfExists(APPROVED_RAW_OUTPUT_DIR, 'dir');
    assertNotSymlinkIfExists(safeOutPath, 'file');
    fs.mkdirSync(APPROVED_RAW_OUTPUT_DIR, { recursive: true });
    fs.writeFileSync(safeOutPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.error(`Saved sanitized raw test output to ${safeOutPath}`);
  }

  if (payload.aborted || runCancelState.cancelled) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[node-load-runner] Error: ${err.message}`);
  process.exitCode = 1;
});
