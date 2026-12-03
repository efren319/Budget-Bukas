// ============================================
// Identity Verification Module Configuration
// Isolated config so the optional defense feature can be disabled or detached cleanly.
// ============================================

function parsePositiveFloat(raw, fallback) {
  const n = Number.parseFloat(String(raw ?? ''));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isIdentityVerificationEnabled() {
  const flag = String(process.env.IDENTITY_VERIFICATION_ENABLED ?? 'true').trim().toLowerCase();
  return !['false', '0', 'no', 'off', 'disabled'].includes(flag);
}

const VERIFICATION_STATUSES = Object.freeze({
  NOT_VERIFIED: 'not_verified',
  ID_PROCESSING: 'id_processing',
  ID_NAME_MATCHED: 'id_name_matched',
  FACE_VERIFICATION_PENDING: 'face_verification_pending',
  VERIFIED: 'verified',
  REJECTED: 'rejected',
  REQUIRES_RETRY: 'requires_retry',
  REVOKED: 'revoked',
});

const SUPPORTED_IDS = Object.freeze([
  {
    type: 'philsys_id',
    label: 'Philippine National ID (PhilSys ID)',
    shortLabel: 'PhilSys National ID',
    description: 'Front image of your Philippine Identification (PhilID / ePhilID) card.',
  },
  {
    type: 'drivers_license',
    label: "Philippine Driver's License",
    shortLabel: "Driver's License (LTO)",
    description: "Front image of your Land Transportation Office (LTO) Driver's License card.",
  },
]);

const DISCLAIMER_TEXT =
  'Identity verification uses information extracted from the submitted ID and facial comparison. These checks do not independently establish the authenticity of a government-issued ID.';

const PRIVACY_NOTICE =
  'Your submitted ID image and extracted personal details are encrypted at rest, accessible only to you and authorized administrators (with access logged), and never shared with other members. Live camera captures are evaluated in memory and discarded immediately after matching. You can remove your verification and delete uploaded documents at any time.';

module.exports = {
  isIdentityVerificationEnabled,
  VERIFICATION_STATUSES,
  SUPPORTED_IDS,
  DISCLAIMER_TEXT,
  PRIVACY_NOTICE,
  MAX_ID_FILE_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_FACE_FRAME_BYTES: 2 * 1024 * 1024, // 2 MB
  ALLOWED_IMAGE_MIMES: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
  // Documented matching thresholds (configurable via env)
  FACE_MAX_DISTANCE: parsePositiveFloat(process.env.IDENTITY_FACE_MAX_DISTANCE, 0.60),
  NAME_MIN_SCORE: parsePositiveFloat(process.env.IDENTITY_NAME_MIN_SCORE, 0.75),
};

