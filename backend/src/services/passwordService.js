let argon2Module = null;
let dummyHashPromise = null;

function loadArgon2() {
  if (argon2Module) {
    return argon2Module;
  }
  try {
    argon2Module = require('argon2');
    return argon2Module;
  } catch {
    const error = new Error(
      'Argon2 password hashing dependency ("argon2") is not installed.',
    );
    error.statusCode = 503;
    error.code = 'AUTH_DEPENDENCY_MISSING';
    throw error;
  }
}

async function getDummyArgon2Hash() {
  const argon2 = loadArgon2();
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash('smarttask-constant-time-dummy-passphrase-15', {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }
  return dummyHashPromise;
}

async function hashPassword(password) {
  const argon2 = loadArgon2();
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

async function verifyPassword(storedHash, candidatePassword) {
  const argon2 = loadArgon2();
  if (!storedHash || typeof storedHash !== 'string') {
    const dummy = await getDummyArgon2Hash();
    try {
      await argon2.verify(dummy, candidatePassword || '');
    } catch {
      // Constant-time timing equalization only.
    }
    return false;
  }

  try {
    return await argon2.verify(storedHash, candidatePassword);
  } catch {
    return false;
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  loadArgon2,
};
