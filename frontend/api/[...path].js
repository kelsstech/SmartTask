import crypto from 'node:crypto';
import net from 'node:net';
import { ipAddress } from '@vercel/functions';

const ALLOWED_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'user-agent',
  'x-correlation-id',
  'x-csrf-token',
  'x-pending-signup-id',
  'x-requested-with',
]);

const SKIPPED_RESPONSE_HEADERS = new Set([
  'cache-control',
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'pragma',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function jsonErrorResponse(status, code, message) {
  return new Response(
    JSON.stringify({ ok: false, code, message }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        Pragma: 'no-cache',
      },
    },
  );
}

function parseBackendOrigin(rawOrigin, isProductionRuntime) {
  const value = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  if (!value) {
    throw new Error('RENDER_BACKEND_ORIGIN is required.');
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('RENDER_BACKEND_ORIGIN must be a valid URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('RENDER_BACKEND_ORIGIN must use http or https.');
  }

  if (isProductionRuntime && parsed.protocol !== 'https:') {
    throw new Error('RENDER_BACKEND_ORIGIN must use https in production.');
  }

  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error('RENDER_BACKEND_ORIGIN must be a bare origin without path, query, or credentials.');
  }

  return parsed.origin;
}

function parseSigningKeyring(envSource) {
  const rawKeys = typeof envSource.PROXY_TRUST_HMAC_KEYS === 'string'
    ? envSource.PROXY_TRUST_HMAC_KEYS.trim()
    : '';
  const rawVersion = typeof envSource.PROXY_TRUST_ACTIVE_KEY_VERSION === 'string'
    ? envSource.PROXY_TRUST_ACTIVE_KEY_VERSION.trim()
    : '';

  if (!rawKeys || !rawVersion || !/^[1-9][0-9]{0,3}$/.test(rawVersion)) {
    throw new Error('Proxy signing keyring configuration is incomplete.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw new Error('PROXY_TRUST_HMAC_KEYS must be valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PROXY_TRUST_HMAC_KEYS must be a JSON object.');
  }

  const secret = parsed[rawVersion];
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('Active proxy signing key is invalid.');
  }

  return {
    keyVersion: rawVersion,
    secret,
  };
}

export function buildSignedProxyHeaders({
  keyVersion,
  secret,
  issuedAtSec,
  clientIp,
  method,
  pathname,
}) {
  const normalizedMethod = String(method || '').trim().toUpperCase();
  const normalizedPath = String(pathname || '').trim();
  const payload = `st_proxy:v1:${keyVersion}:${issuedAtSec}:${clientIp}:${normalizedMethod}:${normalizedPath}`;
  const mac = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');

  return {
    clientIpHeader: clientIp,
    proxyMetaHeader: `v${keyVersion}.${issuedAtSec}.${mac}`,
  };
}

function extractSetCookieValues(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

export function createVercelProxyHandler({
  ipAddressFn = ipAddress,
  envSource = process.env,
  fetchFn = fetch,
  nowFn = () => Date.now(),
} = {}) {
  return async function handleVercelApiProxy(request) {
    const isProductionRuntime =
      envSource.VERCEL_ENV === 'production' || envSource.NODE_ENV === 'production';

    let backendOrigin;
    let signingKey;
    try {
      backendOrigin = parseBackendOrigin(
        envSource.RENDER_BACKEND_ORIGIN,
        isProductionRuntime,
      );
      signingKey = parseSigningKeyring(envSource);
    } catch {
      return jsonErrorResponse(
        503,
        'PROXY_MISCONFIGURED',
        'API proxy configuration is unavailable.',
      );
    }

    const requestUrl = new URL(request.url);
    if (!requestUrl.pathname.startsWith('/api/')) {
      return jsonErrorResponse(404, 'NOT_FOUND', 'API route not found.');
    }

    const rawClientIp = ipAddressFn(request);
    const clientIp = typeof rawClientIp === 'string' ? rawClientIp.trim() : '';
    if (
      !clientIp ||
      clientIp.length > 45 ||
      clientIp.includes('%') ||
      net.isIP(clientIp) === 0
    ) {
      return jsonErrorResponse(
        403,
        'PROXY_CLIENT_IP_UNAVAILABLE',
        'Unable to verify client connection context.',
      );
    }

    const normalizedMethod = String(request.method || 'GET').trim().toUpperCase();
    const issuedAtSec = Math.floor(nowFn() / 1000);
    const { clientIpHeader, proxyMetaHeader } = buildSignedProxyHeaders({
      keyVersion: signingKey.keyVersion,
      secret: signingKey.secret,
      issuedAtSec,
      clientIp,
      method: normalizedMethod,
      pathname: requestUrl.pathname,
    });

    const upstreamHeaders = new Headers();
    for (const [headerName, headerValue] of request.headers.entries()) {
      const lower = headerName.toLowerCase();
      if (lower.startsWith('x-smarttask-proxy-') || lower === 'x-smarttask-client-ip') {
        continue;
      }
      if (ALLOWED_REQUEST_HEADERS.has(lower)) {
        upstreamHeaders.set(headerName, headerValue);
      }
    }

    upstreamHeaders.set('X-SmartTask-Client-Ip', clientIpHeader);
    upstreamHeaders.set('X-SmartTask-Proxy-Meta', proxyMetaHeader);

    let body;
    if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
      const buffer = await request.arrayBuffer();
      if (buffer.byteLength > 0) {
        body = buffer;
      }
    }

    const upstreamUrl = `${backendOrigin}${requestUrl.pathname}${requestUrl.search}`;

    let upstreamResponse;
    try {
      upstreamResponse = await fetchFn(upstreamUrl, {
        method: normalizedMethod,
        headers: upstreamHeaders,
        ...(body ? { body } : {}),
        redirect: 'manual',
      });
    } catch {
      return jsonErrorResponse(
        502,
        'UPSTREAM_UNAVAILABLE',
        'Authentication and task service is temporarily unavailable.',
      );
    }

    const responseHeaders = new Headers();
    for (const [headerName, headerValue] of upstreamResponse.headers.entries()) {
      const lower = headerName.toLowerCase();
      if (SKIPPED_RESPONSE_HEADERS.has(lower)) {
        continue;
      }
      responseHeaders.set(headerName, headerValue);
    }

    responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    responseHeaders.set('Pragma', 'no-cache');

    for (const setCookieHeader of extractSetCookieValues(upstreamResponse.headers)) {
      responseHeaders.append('set-cookie', setCookieHeader);
    }

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  };
}

const defaultProxyHandler = createVercelProxyHandler();

export default {
  async fetch(request) {
    return defaultProxyHandler(request);
  },
};
