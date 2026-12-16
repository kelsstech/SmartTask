/*
 * Client-side validation helpers for SmartTask Authentication v1.0.
 *
 * NOTE: Client-side validation improves usability and accessibility only.
 * Express backend validators remain authoritative for all security checks,
 * including compromised-password rejection and token verification.
 */

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 30;
export const USERNAME_PATTERN = /^[a-z][a-z0-9_]{2,29}$/;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function validateUsername(value) {
  const normalized = normalizeUsername(value);
  if (!normalized) {
    return 'Username is required.';
  }
  if (normalized.length < USERNAME_MIN_LENGTH || normalized.length > USERNAME_MAX_LENGTH) {
    return `Username must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters.`;
  }
  if (!USERNAME_PATTERN.test(normalized)) {
    return 'Username must start with a lowercase letter and use only letters, numbers, or underscores.';
  }
  return '';
}

export function validateLoginIdentifier(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return 'Email address or username is required.';
  }
  if (trimmed.includes('@')) {
    if (!EMAIL_PATTERN.test(trimmed)) {
      return 'Enter a valid email address or username.';
    }
    return '';
  }
  const normalized = trimmed.toLowerCase();
  if (!USERNAME_PATTERN.test(normalized)) {
    return 'Enter a valid email address or username.';
  }
  return '';
}

export function validateEmail(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    return 'Email address is required.';
  }
  if (!EMAIL_PATTERN.test(trimmed)) {
    return 'Enter a valid email address (e.g., name@example.com).';
  }
  return '';
}

export function validateFullName(value, fieldLabel = 'Full name') {
  const trimmed = value.trim();
  if (!trimmed) {
    return `${fieldLabel} is required.`;
  }
  if (trimmed.length < 2) {
    return `${fieldLabel} must be at least 2 characters.`;
  }
  if (trimmed.length > 80) {
    return `${fieldLabel} must be 80 characters or fewer.`;
  }
  return '';
}

export function validateLoginPassword(value) {
  if (!value) {
    return 'Password is required.';
  }
  return '';
}

export function validateNewPassword(value) {
  if (!value) {
    return 'Password is required.';
  }
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`;
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`;
  }
  return '';
}

export function validatePasswordConfirmation(password, confirmPassword) {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return '';
}

export function getPasswordGuidance(password) {
  const length = password ? password.length : 0;
  const meetsMinLength = length >= PASSWORD_MIN_LENGTH;
  const withinMaxLength = length <= PASSWORD_MAX_LENGTH;

  let strengthLabel;
  let strengthVariant;

  if (length === 0) {
    strengthLabel = 'Enter 15+ characters';
    strengthVariant = 'neutral';
  } else if (!withinMaxLength) {
    strengthLabel = `Exceeds ${PASSWORD_MAX_LENGTH} characters`;
    strengthVariant = 'red';
  } else if (!meetsMinLength) {
    strengthLabel = `${PASSWORD_MIN_LENGTH - length} more character${
      PASSWORD_MIN_LENGTH - length === 1 ? '' : 's'
    } needed`;
    strengthVariant = 'amber';
  } else if (length >= 24) {
    strengthLabel = 'Strong passphrase length';
    strengthVariant = 'green';
  } else {
    strengthLabel = 'Meets 15-character minimum';
    strengthVariant = 'green';
  }

  return {
    length,
    meetsMinLength,
    withinMaxLength,
    strengthLabel,
    strengthVariant,
  };
}
