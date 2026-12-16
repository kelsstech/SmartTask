'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');

const {
  MAX_CLOCK_SKEW_SECONDS,
  buildProxySignatureInput,
  createProxyTrustMiddleware,
} = require('../src/middleware/proxyTrustMiddleware');
const { createAuthRateLimiter } = require('../src/middleware/rateLimitMiddleware');

function makeEphemeralSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function signTestProxyRequest({
  keyVersion = '1',
  secret,
  issuedAtSec,
  clientIp,
  method = 'GET',
  pathname = '/api/auth/me',
}) {
  const payload = buildProxySignatureInput({
    keyVersion,
    issuedAtSec,
    clientIp,
    method: method.toUpperCase(),
    pathname,
  });
  const mac = crypto
    .createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('base64url');

  return {
    'X-SmartTask-Client-Ip': clientIp,
    'X-SmartTask-Proxy-Meta': `v${keyVersion}.${issuedAtSec}.${mac}`,
  };
}

function createTestServer({
  isProduction = true,
  securityConfig,
  nowFn = () => Date.now(),
  withRateLimit = false,
} = {}) {
  const app = express();
  app.set('trust proxy', false);
  app.use(
    createProxyTrustMiddleware({
      isProduction,
      securityConfig,
      nowFn,
    }),
  );

  app.get('/api/health', (req, res) => {
    res.status(200).json({ ok: true, status: 'ok', clientIp: req.clientIp });
  });

  app.post('/api/health', (req, res) => {
    res.status(200).json({ ok: true, clientIp: req.clientIp });
  });

  app.get('/api/health/extra', (req, res) => {
    res.status(200).json({ ok: true, clientIp: req.clientIp });
  });

  const limiter = withRateLimit
    ? createAuthRateLimiter({
        windowMs: 60_000,
        max: 2,
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many attempts.',
        isProduction,
      })
    : (req, res, next) => next();

  app.post('/api/auth/login', limiter, (req, res) => {
    const desc = Object.getOwnPropertyDescriptor(req, 'clientIp');
    const originalIp = req.clientIp;
    let mutationBlocked = false;
    let mutationErrorName = null;
    try {
      req.clientIp = '1.1.1.1';
    } catch (err) {
      mutationBlocked = true;
      mutationErrorName = err?.name || null;
    }

    res.status(200).json({
      ok: true,
      clientIp: originalIp,
      clientIpAfterMutation: req.clientIp,
      writable: desc?.writable,
      mutationBlocked,
      mutationErrorName,
    });
  });

  app.get('/api/auth/me', (req, res) => {
    res.status(200).json({ ok: true, clientIp: req.clientIp });
  });

  return app;
}

async function sendRequest(server, { method = 'GET', path = '/', headers = {} } = {}) {
  const address = server.address();
  const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
    method,
    headers,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('accepts valid IPv4 and IPv6 signed metadata, keeps trust proxy false, and ignores forged X-Forwarded-For', async (t) => {
  const secret = makeEphemeralSecret();
  const fixedNowMs = 1_760_000_000_000;
  const nowSec = Math.floor(fixedNowMs / 1000);
  const app = createTestServer({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: secret },
      proxyTrustActiveKeyVersion: '1',
    },
    nowFn: () => fixedNowMs,
  });

  assert.equal(app.get('trust proxy'), false);

  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const ipv4Headers = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/login',
  });
  const ipv4Res = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login?from=test',
    headers: {
      ...ipv4Headers,
      'X-Forwarded-For': '9.9.9.9, 8.8.8.8',
      'X-Real-IP': '7.7.7.7',
    },
  });
  assert.equal(ipv4Res.status, 200);
  assert.equal(ipv4Res.data.clientIp, '203.0.113.10');
  assert.equal(ipv4Res.data.writable, false);
  assert.equal(ipv4Res.data.mutationBlocked, true);
  assert.equal(ipv4Res.data.mutationErrorName, 'TypeError');
  assert.equal(ipv4Res.data.clientIpAfterMutation, '203.0.113.10');

  const ipv6Headers = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '2001:db8::42',
    method: 'GET',
    pathname: '/api/auth/me',
  });
  const ipv6Res = await sendRequest(server, {
    method: 'GET',
    path: '/api/auth/me',
    headers: {
      ...ipv6Headers,
      'X-Forwarded-For': '1.1.1.1',
    },
  });
  assert.equal(ipv6Res.status, 200);
  assert.equal(ipv6Res.data.clientIp, '2001:db8::42');
});

test('rejects missing, invalid MAC, expired, unknown key version, invalid IP, and method/path mismatch in production', async (t) => {
  const secret = makeEphemeralSecret();
  const fixedNowMs = 1_760_000_000_000;
  const nowSec = Math.floor(fixedNowMs / 1000);
  const app = createTestServer({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: secret },
      proxyTrustActiveKeyVersion: '1',
    },
    nowFn: () => fixedNowMs,
  });

  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  // 1. Direct Render request without signature
  const directRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { 'X-Forwarded-For': '203.0.113.5' },
  });
  assert.equal(directRes.status, 403);
  assert.equal(directRes.data.code, 'PROXY_VERIFICATION_FAILED');

  // 2. Invalid MAC
  const validHeaders = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/login',
  });
  const badMacRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: {
      ...validHeaders,
      'X-SmartTask-Proxy-Meta': validHeaders['X-SmartTask-Proxy-Meta'].slice(0, -1) +
        (validHeaders['X-SmartTask-Proxy-Meta'].endsWith('A') ? 'B' : 'A'),
    },
  });
  assert.equal(badMacRes.status, 403);
  assert.equal(badMacRes.data.code, 'PROXY_VERIFICATION_FAILED');

  // 3. Expired timestamp
  const expiredHeaders = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec - MAX_CLOCK_SKEW_SECONDS - 1,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/login',
  });
  const expiredRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: expiredHeaders,
  });
  assert.equal(expiredRes.status, 403);

  // 4. Unknown key version
  const unknownKeyHeaders = signTestProxyRequest({
    keyVersion: '2',
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/login',
  });
  const unknownKeyRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: unknownKeyHeaders,
  });
  assert.equal(unknownKeyRes.status, 403);

  // 5. Invalid IP (non-IP, comma list, zone ID)
  for (const invalidIp of ['not-an-ip', '203.0.113.1, 203.0.113.2', 'fe80::1%eth0']) {
    const badIpHeaders = signTestProxyRequest({
      secret,
      issuedAtSec: nowSec,
      clientIp: invalidIp,
      method: 'POST',
      pathname: '/api/auth/login',
    });
    const badIpRes = await sendRequest(server, {
      method: 'POST',
      path: '/api/auth/login',
      headers: badIpHeaders,
    });
    assert.equal(badIpRes.status, 403);
  }

  // 6. Method mismatch (signed for GET, sent as POST)
  const methodMismatch = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'GET',
    pathname: '/api/auth/login',
  });
  const methodRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: methodMismatch,
  });
  assert.equal(methodRes.status, 403);

  // 7. Path mismatch (signed for /api/auth/me, sent to /api/auth/login)
  const pathMismatch = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/me',
  });
  const pathRes = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: pathMismatch,
  });
  assert.equal(pathRes.status, 403);
});

test('exempts only exact GET /api/health in production and preserves non-production dev/test behavior', async (t) => {
  const secret = makeEphemeralSecret();
  const prodApp = createTestServer({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: secret },
      proxyTrustActiveKeyVersion: '1',
    },
  });

  const prodServer = await new Promise((resolve) => {
    const s = http.createServer(prodApp).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => prodServer.close());

  const healthGet = await sendRequest(prodServer, { method: 'GET', path: '/api/health' });
  assert.equal(healthGet.status, 200);
  assert.equal(healthGet.data.status, 'ok');

  const healthPost = await sendRequest(prodServer, { method: 'POST', path: '/api/health' });
  assert.equal(healthPost.status, 403);

  const healthExtra = await sendRequest(prodServer, { method: 'GET', path: '/api/health/extra' });
  assert.equal(healthExtra.status, 403);

  const devApp = createTestServer({
    isProduction: false,
    securityConfig: { proxyTrustHmacKeys: {} },
  });
  const devServer = await new Promise((resolve) => {
    const s = http.createServer(devApp).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => devServer.close());

  const devLogin = await sendRequest(devServer, { method: 'POST', path: '/api/auth/login' });
  assert.equal(devLogin.status, 200);
  assert.ok(devLogin.data.clientIp);
});

test('rate limiter maintains independent buckets per verified req.clientIp despite shared forged X-Forwarded-For', async (t) => {
  const secret = makeEphemeralSecret();
  const fixedNowMs = 1_760_000_000_000;
  const nowSec = Math.floor(fixedNowMs / 1000);

  const app = createTestServer({
    isProduction: true,
    securityConfig: {
      proxyTrustHmacKeys: { 1: secret },
      proxyTrustActiveKeyVersion: '1',
    },
    nowFn: () => fixedNowMs,
    withRateLimit: true,
  });

  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const sharedForgedForwarding = {
    'X-Forwarded-For': '198.51.100.1, 198.51.100.2',
  };

  const clientAHeaders = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.10',
    method: 'POST',
    pathname: '/api/auth/login',
  });
  const clientBHeaders = signTestProxyRequest({
    secret,
    issuedAtSec: nowSec,
    clientIp: '203.0.113.11',
    method: 'POST',
    pathname: '/api/auth/login',
  });

  const a1 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientAHeaders },
  });
  const a2 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientAHeaders },
  });
  const a3 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientAHeaders },
  });

  assert.equal(a1.status, 200);
  assert.equal(a2.status, 200);
  assert.equal(a3.status, 429);
  assert.equal(a3.data.code, 'RATE_LIMIT_EXCEEDED');

  // Client B has an independent bucket despite identical socket and X-Forwarded-For headers.
  const b1 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientBHeaders },
  });
  const b2 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientBHeaders },
  });
  const b3 = await sendRequest(server, {
    method: 'POST',
    path: '/api/auth/login',
    headers: { ...sharedForgedForwarding, ...clientBHeaders },
  });

  assert.equal(b1.status, 200);
  assert.equal(b2.status, 200);
  assert.equal(b3.status, 429);
});
