import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createVercelProxyHandler } from '../api/[...path].js';

function makeSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function createEnvSource(secret, overrides = {}) {
  return {
    NODE_ENV: 'production',
    VERCEL_ENV: 'production',
    RENDER_BACKEND_ORIGIN: 'https://smarttask-api.onrender.com',
    PROXY_TRUST_HMAC_KEYS: JSON.stringify({ 1: secret }),
    PROXY_TRUST_ACTIVE_KEY_VERSION: '1',
    ...overrides,
  };
}

test('Vercel proxy signs verified IPv4/IPv6 client IP, strips client proxy headers, forwards body/headers, and preserves multiple Set-Cookie headers', async () => {
  const secret = makeSecret();
  const fixedNowMs = 1_760_000_000_000;
  let capturedUrl = null;
  let capturedInit = null;

  const handler = createVercelProxyHandler({
    ipAddressFn: () => '2001:db8::42',
    envSource: createEnvSource(secret),
    nowFn: () => fixedNowMs,
    fetchFn: async (url, init) => {
      capturedUrl = url;
      capturedInit = init;

      const resHeaders = new Headers({
        'Content-Type': 'application/json',
        'X-Correlation-Id': 'corr-1234',
        Connection: 'keep-alive',
        'Transfer-Encoding': 'chunked',
      });
      resHeaders.append(
        'set-cookie',
        '__Host-st_session=abc; Path=/; HttpOnly; Secure; SameSite=Lax',
      );
      resHeaders.append(
        'set-cookie',
        '__Host-st_anon_csrf_id=def; Path=/; HttpOnly; Secure; SameSite=Lax',
      );

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: resHeaders,
      });
    },
  });

  const request = new Request(
    'https://smarttask.vercel.app/api/auth/login?next=%2Fdashboard',
    {
      method: 'POST',
      headers: {
        Origin: 'https://smarttask.vercel.app',
        Referer: 'https://smarttask.vercel.app/login',
        Cookie: '__Host-st_anon_csrf_id=def',
        'X-CSRF-Token': 'csrf-token-val',
        'Content-Type': 'application/json',
        'X-SmartTask-Proxy-Meta': 'v1.9999999999.forged',
        'X-SmartTask-Client-Ip': '9.9.9.9',
        'X-Forwarded-For': '8.8.8.8',
      },
      body: JSON.stringify({ identifier: 'alice', password: 'secret-value-not-logged' }),
    },
  );

  const response = await handler(request);

  assert.equal(response.status, 200);
  assert.equal(
    capturedUrl,
    'https://smarttask-api.onrender.com/api/auth/login?next=%2Fdashboard',
  );
  assert.equal(capturedInit.method, 'POST');
  assert.equal(capturedInit.redirect, 'manual');

  const sentBody = Buffer.from(capturedInit.body).toString('utf8');
  assert.deepEqual(JSON.parse(sentBody), {
    identifier: 'alice',
    password: 'secret-value-not-logged',
  });

  // Ensure client-supplied forwarding & forged proxy headers were dropped
  assert.equal(capturedInit.headers.get('x-forwarded-for'), null);
  assert.equal(capturedInit.headers.get('origin'), 'https://smarttask.vercel.app');
  assert.equal(capturedInit.headers.get('referer'), 'https://smarttask.vercel.app/login');
  assert.equal(capturedInit.headers.get('cookie'), '__Host-st_anon_csrf_id=def');
  assert.equal(capturedInit.headers.get('x-csrf-token'), 'csrf-token-val');

  // Ensure signed metadata matches backend signature contract
  const signedIp = capturedInit.headers.get('x-smarttask-client-ip');
  const signedMeta = capturedInit.headers.get('x-smarttask-proxy-meta');
  assert.equal(signedIp, '2001:db8::42');
  const nowSec = Math.floor(fixedNowMs / 1000);
  const expectedMac = crypto
    .createHmac('sha256', secret)
    .update(`st_proxy:v1:1:${nowSec}:2001:db8::42:POST:/api/auth/login`, 'utf8')
    .digest('base64url');
  assert.equal(signedMeta, `v1.${nowSec}.${expectedMac}`);

  // Hop-by-hop response headers stripped, multiple Set-Cookie headers preserved, no-cache enforced
  assert.equal(response.headers.get('connection'), null);
  assert.equal(response.headers.get('transfer-encoding'), null);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.match(cookies[0], /^__Host-st_session=/);
  assert.match(cookies[1], /^__Host-st_anon_csrf_id=/);
});

test('Vercel proxy preserves OAuth 302 responses and Location headers without following redirects', async () => {
  const secret = makeSecret();
  let capturedRedirectMode = null;

  const handler = createVercelProxyHandler({
    ipAddressFn: () => '203.0.113.55',
    envSource: createEnvSource(secret),
    fetchFn: async (_url, init) => {
      capturedRedirectMode = init.redirect;
      const headers = new Headers({
        Location: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
      });
      headers.append(
        'set-cookie',
        '__Host-st_oauth_tx_123=txval; Path=/; HttpOnly; Secure; SameSite=Lax',
      );
      return new Response(null, { status: 302, headers });
    },
  });

  const res = await handler(
    new Request('https://smarttask.vercel.app/api/auth/google?mode=login', {
      method: 'GET',
    }),
  );

  assert.equal(capturedRedirectMode, 'manual');
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get('location'),
    'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
  );
  assert.equal(res.headers.getSetCookie().length, 1);
});

test('Vercel proxy fails closed when ipAddress returns missing or invalid IP', async () => {
  const secret = makeSecret();
  let fetchCalled = false;

  for (const invalidIp of [undefined, '', 'not-an-ip', '1.2.3.4, 5.6.7.8']) {
    const handler = createVercelProxyHandler({
      ipAddressFn: () => invalidIp,
      envSource: createEnvSource(secret),
      fetchFn: async () => {
        fetchCalled = true;
        return new Response(null, { status: 200 });
      },
    });

    const res = await handler(
      new Request('https://smarttask.vercel.app/api/auth/csrf', {
        method: 'GET',
        headers: { 'X-Forwarded-For': '203.0.113.99' },
      }),
    );

    assert.equal(fetchCalled, false);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'PROXY_CLIENT_IP_UNAVAILABLE');
  }
});
