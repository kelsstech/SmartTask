/**
 * Bounded Read-Only Load & Controlled Stress Test Script for k6
 *
 * Strictly read-only targets:
 *   - health: GET /api/health
 *   - csrf:   GET /api/auth/csrf
 *   - me:     GET /api/auth/me (requires pre-acquired SESSION_COOKIE env var)
 *
 * Hard safety cap: maximum 10 VUs, localhost targets only.
 * One-time CSRF/login setup is kept completely separate from this script.
 */

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');
const STAGE = (__ENV.STAGE || 'smoke').toLowerCase();
const TARGET_MODE = (__ENV.TARGET_MODE || 'health').toLowerCase();
const SESSION_COOKIE = __ENV.SESSION_COOKIE || '';
const COOKIE_NAME = __ENV.SESSION_COOKIE_NAME || 'st_session';

if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(BASE_URL)) {
  throw new Error(`Refusing non-local BASE_URL: ${BASE_URL}`);
}

if (TARGET_MODE === 'me' && !SESSION_COOKIE) {
  throw new Error('SESSION_COOKIE env var is required when TARGET_MODE=me.');
}

function buildOptions(stage) {
  switch (stage) {
    case 'smoke':
      return {
        vus: 1,
        iterations: 5,
        thresholds: {
          http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
        },
      };
    case 'baseline':
      return {
        vus: 1,
        duration: '30s',
        thresholds: {
          http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
        },
      };
    case 'load':
      return {
        stages: [
          { duration: '20s', target: 2 },
          { duration: '20s', target: 5 },
          { duration: '20s', target: 8 },
        ],
        thresholds: {
          http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
        },
      };
    case 'stress':
      return {
        stages: [
          { duration: '15s', target: 5 },
          { duration: '30s', target: 10 },
        ],
        thresholds: {
          http_req_failed: [{ threshold: 'rate<0.05', abortOnFail: true }],
        },
      };
    case 'recovery':
      return {
        vus: 1,
        iterations: 5,
      };
    default:
      throw new Error(`Unsupported STAGE "${stage}". Use smoke|baseline|load|stress|recovery.`);
  }
}

export const options = buildOptions(STAGE);

export default function () {
  const params = {
    headers: {
      Accept: 'application/json',
    },
    jar: null,
  };

  if (TARGET_MODE === 'health') {
    const res = http.get(`${BASE_URL}/api/health`, params);
    check(res, {
      'health status is 200': (r) => r.status === 200,
      'health body ok === true': (r) => {
        try {
          const body = r.json();
          return body && body.ok === true && body.status === 'ok';
        } catch {
          return false;
        }
      },
    });
  } else if (TARGET_MODE === 'csrf') {
    const res = http.get(`${BASE_URL}/api/auth/csrf`, params);
    check(res, {
      'csrf status is 200': (r) => r.status === 200,
      'csrf token issued': (r) => {
        try {
          const body = r.json();
          return body && body.ok === true && body.context === 'anon' && typeof body.csrfToken === 'string';
        } catch {
          return false;
        }
      },
    });
  } else if (TARGET_MODE === 'me') {
    const res = http.get(`${BASE_URL}/api/auth/me`, {
      ...params,
      headers: {
        ...params.headers,
        Cookie: `${COOKIE_NAME}=${SESSION_COOKIE}`,
      },
    });
    check(res, {
      'me status is 200': (r) => r.status === 200,
      'me authenticated === true': (r) => {
        try {
          const body = r.json();
          return body && body.ok === true && body.authenticated === true && Boolean(body.user?.id);
        } catch {
          return false;
        }
      },
    });
  } else {
    throw new Error(`Unsupported TARGET_MODE "${TARGET_MODE}". Use health|csrf|me.`);
  }

  if (STAGE === 'smoke' || STAGE === 'recovery') {
    sleep(0.5);
  } else if (STAGE === 'baseline' || STAGE === 'load') {
    sleep(0.2);
  } else if (STAGE === 'stress') {
    sleep(0.02);
  }
}
