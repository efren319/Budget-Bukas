// ============================================
// Cryptographic Vault for Identity Verification
// AES-256-GCM encryption at rest for sensitive extracted PII & uploaded ID documents.
// ============================================
const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const PREFIX = 'enc:v1:';
let warnedFallback = false;

/**
 * Derive a 32-byte AES-256 key from environment configuration.
 * Prefers dedicated IDENTITY_VERIFICATION_ENCRYPTION_KEY; falls back safely in dev.
 */
function getEncryptionKey() {
  const dedicated = String(process.env.IDENTITY_VERIFICATION_ENCRYPTION_KEY || '').trim();
  if (dedicated) {
    if (/^[0-9a-fA-F]{64}$/.test(dedicated)) {
      return Buffer.from(dedicated, 'hex');
    }
    return crypto.createHash('sha256').update(dedicated).digest();
  }

  if (!warnedFallback) {
    warnedFallback = true;
    console.warn(
      '[IdentityVerification] IDENTITY_VERIFICATION_ENCRYPTION_KEY not set; deriving key from JWT_SECRET fallback for local/demo use.'
    );
  }
  const baseSecret = process.env.JWT_SECRET || 'pondosync_identity_dev_key_fallback';
  return crypto.createHash('sha256').update(`iv-vault:${baseSecret}`).digest();
}

/**
 * Encrypt sensitive plaintext (UTF-8 string) with AES-256-GCM.
 */
function encryptText(plain) {
  if (plain === null || plain === undefined) return null;
  const text = String(plain);
  if (!text) return null;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt AES-256-GCM encrypted text; returns null on empty or invalid payload.
 */
function decryptText(payload) {
  if (!payload || typeof payload !== 'string') return null;
  if (!payload.startsWith(PREFIX)) return null;

  const rest = payload.slice(PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) return null;

  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[0], 'hex');
    const authTag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');

    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.error('[IdentityVerification] Decryption failed:', err.message);
    return null;
  }
}

/**
 * Encrypt raw binary buffer (e.g., uploaded ID document image).
 */
function encryptBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  return encryptText(buf.toString('base64'));
}

/**
 * Decrypt stored encrypted binary blob back to a Buffer.
 */
function decryptBuffer(encryptedPayload) {
  const b64 = decryptText(encryptedPayload);
  if (!b64) return null;
  return Buffer.from(b64, 'base64');
}

/**
 * Mask a government ID / license number so only the last 4 characters remain visible.
 */
function maskIdNumber(rawNumber) {
  if (!rawNumber || typeof rawNumber !== 'string') return null;
  const clean = rawNumber.trim().replace(/\s+/g, '');
  if (clean.length < 4) return null;
  const last4 = clean.slice(-4);
  const maskedPrefix = clean.slice(0, -4).replace(/[A-Za-z0-9]/g, '*');
  return `${maskedPrefix}${last4}`;
}

/**
 * Calculate integer age from ISO YYYY-MM-DD date of birth.
 */
function calculateAge(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dob = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dob.getTime()) || dob.getUTCFullYear() !== y || dob.getUTCMonth() !== m - 1 || dob.getUTCDate() !== d) {
    return null;
  }
  const now = new Date();
  let age = now.getUTCFullYear() - y;
  const curMonth = now.getUTCMonth() + 1;
  const curDay = now.getUTCDate();
  if (curMonth < m || (curMonth === m && curDay < d)) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

module.exports = {
  encryptText,
  decryptText,
  encryptBuffer,
  decryptBuffer,
  maskIdNumber,
  calculateAge,
};

