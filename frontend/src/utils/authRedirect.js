export const DEFAULT_AUTHENTICATED_ROUTE = '/tasks';

const AUTH_LOOP_PREFIXES = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/onboarding',
  '/google-pending-signup',
];

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a safe in-app post-authentication route from router state,
 * blocking external URLs, protocol-relative targets, and auth-loop routes.
 */
export function resolveSafePostAuthPath(
  fromLocation,
  fallback = DEFAULT_AUTHENTICATED_ROUTE,
) {
  const rawPath =
    typeof fromLocation === 'string'
      ? fromLocation
      : fromLocation && typeof fromLocation.pathname === 'string'
        ? fromLocation.pathname
        : '';

  const trimmed = rawPath.trim();
  if (!trimmed || hasControlCharacters(trimmed)) {
    return fallback;
  }

  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return fallback;
  }

  const pathname = trimmed.split(/[?#]/)[0];
  if (!pathname || pathname === '/') {
    return fallback;
  }

  const lowered = pathname.toLowerCase();
  const isAuthLoop = AUTH_LOOP_PREFIXES.some(
    (prefix) => lowered === prefix || lowered.startsWith(`${prefix}/`),
  );
  if (isAuthLoop) {
    return fallback;
  }

  const search =
    fromLocation &&
    typeof fromLocation === 'object' &&
    typeof fromLocation.search === 'string' &&
    fromLocation.search.startsWith('?')
      ? fromLocation.search
      : '';
  const hash =
    fromLocation &&
    typeof fromLocation === 'object' &&
    typeof fromLocation.hash === 'string' &&
    fromLocation.hash.startsWith('#')
      ? fromLocation.hash
      : '';

  return `${pathname}${search}${hash}`;
}
