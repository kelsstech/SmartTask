const PASSWORD_MIN_LENGTH = 15;
const PASSWORD_MAX_LENGTH = 128;
const USERNAME_REGEX = /^[a-z][a-z0-9_]{2,29}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'system',
  'root',
  'support',
  'help',
  'smarttask',
  'api',
  'auth',
  'login',
  'register',
  'onboarding',
  'dashboard',
  'tasks',
  'projects',
  'settings',
  'team',
  'teams',
  'null',
  'undefined',
  'security',
]);

function normalizeUsername(rawUsername) {
  if (typeof rawUsername !== 'string') {
    return '';
  }
  return rawUsername.trim().toLowerCase();
}

function validateUsername(rawUsername) {
  const normalized = normalizeUsername(rawUsername);
  if (!normalized || normalized.length < 3 || normalized.length > 30) {
    return {
      ok: false,
      value: normalized,
      message: 'Username must be 3 to 30 characters and match ^[a-z][a-z0-9_]{2,29}$.',
    };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      ok: false,
      value: normalized,
      message: 'Username must start with a letter and use only lowercase letters, numbers, or underscores.',
    };
  }
  return { ok: true, value: normalized };
}

function isReservedUsername(normalizedUsername) {
  return RESERVED_USERNAMES.has(normalizedUsername);
}

function normalizeEmail(rawEmail) {
  if (typeof rawEmail !== 'string') {
    return '';
  }
  return rawEmail.trim().toLowerCase();
}

function validateEmail(rawEmail) {
  const normalized = normalizeEmail(rawEmail);
  if (!normalized || normalized.length > 255 || !EMAIL_REGEX.test(normalized)) {
    return {
      ok: false,
      value: normalized,
      message: 'Enter a valid email address.',
    };
  }
  return { ok: true, value: normalized };
}

function validateDisplayName(rawName) {
  if (typeof rawName !== 'string') {
    return { ok: false, value: '', message: 'Full name is required.' };
  }
  const trimmed = rawName.trim();
  if (trimmed.length < 2 || trimmed.length > 120) {
    return {
      ok: false,
      value: trimmed,
      message: 'Full name must be between 2 and 120 characters.',
    };
  }
  return { ok: true, value: trimmed };
}

function validateLoginIdentifier(rawIdentifier) {
  if (typeof rawIdentifier !== 'string') {
    return { ok: false, message: 'Email address or username is required.' };
  }
  const trimmed = rawIdentifier.trim();
  if (!trimmed) {
    return { ok: false, message: 'Email address or username is required.' };
  }

  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    if (email.length > 255 || !EMAIL_REGEX.test(email)) {
      return { ok: false, message: 'Enter a valid email address or username.' };
    }
    return { ok: true, type: 'email', value: email };
  }

  const usernameResult = validateUsername(trimmed);
  if (!usernameResult.ok) {
    return { ok: false, message: 'Enter a valid email address or username.' };
  }
  return { ok: true, type: 'username', value: usernameResult.value };
}

function validatePasswordLength(rawPassword) {
  if (typeof rawPassword !== 'string' || rawPassword.length === 0) {
    return { ok: false, message: 'Password is required.' };
  }
  if (rawPassword.length < PASSWORD_MIN_LENGTH || rawPassword.length > PASSWORD_MAX_LENGTH) {
    return {
      ok: false,
      message: `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
    };
  }
  return { ok: true, value: rawPassword };
}

module.exports = {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  USERNAME_REGEX,
  RESERVED_USERNAMES,
  normalizeUsername,
  validateUsername,
  isReservedUsername,
  normalizeEmail,
  validateEmail,
  validateDisplayName,
  validateLoginIdentifier,
  validatePasswordLength,
};
