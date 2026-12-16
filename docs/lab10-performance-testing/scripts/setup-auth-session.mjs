/**
 * One-time interactive login helper (Handoff Disabled for Security).
 *
 * Security & Limitation Notice:
 *   - A child Node.js process cannot inject a secret into a parent PowerShell
 *     session's environment variables without using stdout, stderr, disk files,
 *     the clipboard, or a cross-process IPC server.
 *   - Because emitting a raw `st_session` cookie via stdout/stderr can expose it
 *     through shell redirection (`>`), pipelines (`| Out-Host`), or terminal output,
 *     raw cookie emission has been completely removed and this script stops safely
 *     without executing a login or creating an unreachable session.
 *   - Also implements full response-body timeouts (`10_000 ms`) and ANSI/bracketed-paste/
 *     CRLF-safe masked prompt handling with zero unmasked fallback.
 */

const REQUEST_TIMEOUT_MS = 10_000;
const SESSION_COOKIE_VALUE_REGEX = /^[A-Za-z0-9_-]{43,64}$/;
const CRLF_CARRYOVER_WINDOW_MS = 100;

function validateAndNormalizeLocalUrl(rawUrl, label) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}" in ${label}. Expected http: or https:.`);
  }
  if (parsed.username !== '' || parsed.password !== '' || rawUrl.includes('@')) {
    throw new Error(`${label} must not contain URL credentials or userinfo.`);
  }
  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error(`${label} must point to localhost or 127.0.0.1 only.`);
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`${label} must be a bare origin (no path, query string, or fragment).`);
  }

  return parsed.origin;
}

function assertSafeInteractiveStdin() {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error(
      'Secure masked password entry requires an interactive TTY stdin. Unmasked password fallback is disabled.',
    );
  }
}

function assertSafeCookieHandoffSupported() {
  throw new Error(
    'Safe PowerShell handoff is unavailable without stdout/stderr/file exposure: a child Node.js process cannot set $env:SMARTTASK_SESSION_COOKIE in the parent PowerShell session directly. Stopping safely without logging in or emitting any cookie. Use PowerShell in-process login (WebRequestSession) or capture an existing session token via Read-Host -MaskInput.',
  );
}

function promptInteractiveLine(question, { mask = false, inputState = { lastBareCrTimestamp: 0 } } = {}) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
      reject(
        new Error('Secure interactive TTY raw mode is unavailable. Unmasked password input is disabled.'),
      );
      return;
    }

    process.stderr.write(question);

    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const chars = [];
    let escapeState = 'normal'; // 'normal' | 'esc' | 'csi' | 'ss3'
    let sawAnyInput = false;

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
    };

    const onData = (chunk) => {
      const codePoints = Array.from(chunk);

      for (let i = 0; i < codePoints.length; i += 1) {
        const ch = codePoints[i];
        const cp = ch.codePointAt(0);

        if (escapeState === 'esc') {
          if (ch === '[') {
            escapeState = 'csi';
          } else if (ch === 'O') {
            escapeState = 'ss3';
          } else {
            escapeState = 'normal';
          }
          continue;
        }

        if (escapeState === 'csi') {
          // CSI sequences end on a final byte in 0x40..0x7E (@ through ~, including bracketed paste ~ and arrows).
          if (cp >= 0x40 && cp <= 0x7e) {
            escapeState = 'normal';
          }
          continue;
        }

        if (escapeState === 'ss3') {
          escapeState = 'normal';
          continue;
        }

        if (ch === '\x1b') {
          escapeState = 'esc';
          continue;
        }

        if (ch === '\u0003') {
          cleanup();
          process.stderr.write('\n');
          process.exit(130);
          return;
        }

        // Ignore a single split '\n' arriving immediately after a bare '\r' from the previous prompt.
        if (
          ch === '\n' &&
          !sawAnyInput &&
          inputState.lastBareCrTimestamp > 0 &&
          Date.now() - inputState.lastBareCrTimestamp <= CRLF_CARRYOVER_WINDOW_MS
        ) {
          inputState.lastBareCrTimestamp = 0;
          continue;
        }

        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          if (ch === '\r') {
            const nextIsLf = i + 1 < codePoints.length && codePoints[i + 1] === '\n';
            inputState.lastBareCrTimestamp = nextIsLf ? 0 : Date.now();
          } else {
            inputState.lastBareCrTimestamp = 0;
          }
          cleanup();
          process.stderr.write('\n');
          resolve(chars.join(''));
          return;
        }

        if (ch === '\u007f' || ch === '\b') {
          sawAnyInput = true;
          if (chars.length > 0) {
            chars.pop();
            process.stderr.write('\b \b');
          }
          continue;
        }

        // Reject all remaining ASCII/C1 control characters.
        if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
          continue;
        }

        sawAnyInput = true;
        inputState.lastBareCrTimestamp = 0;
        chars.push(ch);
        process.stderr.write(mask ? '*' : ch);
      }

      // A bare Escape key chunk leaves escapeState === 'esc' with no trailing sequence; reset cleanly.
      if (escapeState === 'esc') {
        escapeState = 'normal';
      }
    };

    stdin.on('data', onData);
  });
}

async function fetchJsonWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms.`));
  }, REQUEST_TIMEOUT_MS);
  timer.unref?.();

  try {
    const res = await fetch(url, {
      ...options,
      redirect: 'manual',
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      return { res, isRedirect: true, json: null };
    }

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }

    return { res, isRedirect: false, json };
  } finally {
    clearTimeout(timer);
  }
}

function parseSetCookiePairs(setCookieHeaders) {
  const cookies = new Map();
  for (const header of setCookieHeaders) {
    const firstPart = String(header).split(';')[0] || '';
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex > 0) {
      const name = firstPart.slice(0, eqIndex).trim();
      const val = firstPart.slice(eqIndex + 1).trim();
      if (val) {
        cookies.set(name, val);
      }
    }
  }
  return cookies;
}

async function main() {
  assertSafeCookieHandoffSupported();
  assertSafeInteractiveStdin();

  const baseUrl = validateAndNormalizeLocalUrl(
    (process.env.BASE_URL || 'http://127.0.0.1:5000').trim(),
    'BASE_URL',
  );
  const origin = validateAndNormalizeLocalUrl(
    (process.env.FRONTEND_ORIGIN || 'http://localhost:5173').trim(),
    'FRONTEND_ORIGIN',
  );

  const inputState = { lastBareCrTimestamp: 0 };
  const identifier = (
    await promptInteractiveLine('SmartTask test username or email: ', { mask: false, inputState })
  ).trim();
  let password = await promptInteractiveLine('SmartTask test password (hidden): ', {
    mask: true,
    inputState,
  });

  if (!identifier || !password) {
    password = '';
    throw new Error('Username/email and password are required.');
  }

  let loginBody;
  try {
    loginBody = JSON.stringify({ identifier, password });
  } finally {
    password = '';
  }

  // Step 1: One-time anonymous CSRF bootstrap (10s timeout covers full response body)
  const { res: csrfRes, isRedirect: csrfRedirect, json: csrfJson } = await fetchJsonWithTimeout(
    `${baseUrl}/api/auth/csrf`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
  );
  if (csrfRedirect) {
    throw new Error(`Rejected unexpected redirect (${csrfRes.status}) from /api/auth/csrf.`);
  }
  if (!csrfRes.ok || !csrfJson?.csrfToken) {
    throw new Error(`CSRF bootstrap failed with HTTP ${csrfRes.status}.`);
  }

  const csrfCookies = parseSetCookiePairs(csrfRes.headers.getSetCookie?.() || []);
  const cookieHeader = Array.from(csrfCookies.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  // Step 2: One-time password login (10s timeout covers full response body)
  let loginResult;
  try {
    loginResult = await fetchJsonWithTimeout(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: origin,
        'X-CSRF-Token': csrfJson.csrfToken,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: loginBody,
    });
  } finally {
    loginBody = '';
  }

  const { res: loginRes, isRedirect: loginRedirect, json: loginJson } = loginResult;
  if (loginRedirect) {
    throw new Error(`Rejected unexpected redirect (${loginRes.status}) from /api/auth/login.`);
  }
  if (!loginRes.ok || !loginJson?.ok) {
    throw new Error(
      `Login failed (HTTP ${loginRes.status}, code: ${loginJson?.code || 'UNKNOWN'}): ${loginJson?.message || 'Check credentials.'}`,
    );
  }

  const loginCookies = parseSetCookiePairs(loginRes.headers.getSetCookie?.() || []);
  const sessionCookie = loginCookies.get('st_session') || loginCookies.get('__Host-st_session');

  if (!sessionCookie || !SESSION_COOKIE_VALUE_REGEX.test(sessionCookie)) {
    throw new Error('Login succeeded but no valid st_session cookie was returned.');
  }

  // Never print raw sessionCookie to stdout/stderr or write it to any file.
  throw new Error('Session verified, but raw cookie output is disabled by security policy.');
}

main().catch((err) => {
  process.stderr.write(`[setup-auth-session] ${err.message}\n`);
  process.exit(1);
});
