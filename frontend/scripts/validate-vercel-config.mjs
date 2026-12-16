import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const VERCEL_CONFIG_PATH = path.join(FRONTEND_DIR, 'vercel.json');
const PROXY_FUNCTION_PATH = path.join(FRONTEND_DIR, 'api/[...path].js');
const AUTH_SERVICE_PATH = path.join(FRONTEND_DIR, 'src/services/authService.js');
const SOLO_TASK_SERVICE_PATH = path.join(FRONTEND_DIR, 'src/services/soloTaskService.js');

function readVercelConfig() {
  const raw = fs.readFileSync(VERCEL_CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function matchesSpaFallback(sourcePattern, requestPath) {
  if (sourcePattern === '/((?!api/).*)') {
    return /^\/((?!api\/).*)$/.test(requestPath);
  }
  return false;
}

test('frontend/vercel.json routes SPA deep links to /index.html without swallowing /api/*', () => {
  const config = readVercelConfig();

  assert.equal(Array.isArray(config.rewrites), true);
  assert.equal(config.rewrites.length, 1);

  const [spaRule] = config.rewrites;
  assert.equal(spaRule.source, '/((?!api/).*)');
  assert.equal(spaRule.destination, '/index.html');
  assert.equal(fs.existsSync(PROXY_FUNCTION_PATH), true);

  for (const apiPath of [
    '/api/health',
    '/api/auth/csrf',
    '/api/auth/me',
    '/api/auth/login',
    '/api/solo-tasks',
  ]) {
    assert.equal(
      matchesSpaFallback(spaRule.source, apiPath),
      false,
      `Expected SPA fallback not to match ${apiPath}`,
    );
  }

  for (const spaPath of [
    '/',
    '/verify-email',
    '/login',
    '/register',
    '/tasks',
    '/dashboard',
  ]) {
    assert.equal(
      matchesSpaFallback(spaRule.source, spaPath),
      true,
      `Expected SPA fallback to match ${spaPath}`,
    );
  }
});

test('frontend API clients default VITE_API_BASE_URL to empty same-origin relative paths', () => {
  for (const servicePath of [AUTH_SERVICE_PATH, SOLO_TASK_SERVICE_PATH]) {
    const source = fs.readFileSync(servicePath, 'utf8');
    assert.match(
      source,
      /import\.meta\.env\.VITE_API_BASE_URL\s*\|\|\s*''/,
    );
    assert.match(source, /credentials:\s*'include'/);
    assert.equal(source.includes('localhost:5000'), false);
  }
});
