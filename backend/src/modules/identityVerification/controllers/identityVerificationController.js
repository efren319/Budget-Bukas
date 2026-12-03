// ============================================
// Identity Verification Controller
// Enforces RBAC, upload limits, and clean detachment via IDENTITY_VERIFICATION_ENABLED.
// ============================================
const multer = require('multer');
const pool = require('../../../config/db');
const {
  isIdentityVerificationEnabled,
  SUPPORTED_IDS,
  MAX_ID_FILE_BYTES,
  MAX_FACE_FRAME_BYTES,
  ALLOWED_IMAGE_MIMES,
  FACE_MAX_DISTANCE,
  NAME_MIN_SCORE,
  DISCLAIMER_TEXT,
  PRIVACY_NOTICE,
} = require('../config/identityConfig');
const service = require('../services/identityVerificationService');

function createUploadMiddleware(maxBytes) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter: (req, file, cb) => {
      if (ALLOWED_IMAGE_MIMES.includes(String(file.mimetype || '').toLowerCase())) {
        cb(null, true);
      } else {
        cb(new Error('Only JPG, PNG, and WebP images are allowed.'), false);
      }
    },
  });
}

const uploadIdMiddleware = createUploadMiddleware(MAX_ID_FILE_BYTES);
const uploadFaceMiddleware = createUploadMiddleware(MAX_FACE_FRAME_BYTES);

function handleMulterSingle(multerInstance, fieldName) {
  const middleware = multerInstance.single(fieldName);
  return (req, res, next) => {
    middleware(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'Uploaded image exceeds maximum allowed size limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Invalid image upload.',
      });
    });
  };
}

function handleMulterFields(multerInstance, fields) {
  const middleware = multerInstance.fields(fields);
  return (req, res, next) => {
    middleware(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'Uploaded image exceeds maximum allowed size limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Invalid image upload.',
      });
    });
  };
}

function requireModuleEnabled(req, res, next) {
  if (!isIdentityVerificationEnabled()) {
    return res.status(404).json({
      success: false,
      message: 'Identity verification module is currently disabled.',
    });
  }
  return next();
}

function requirePersistedUser(req, res, next) {
  const uid = Number(req.user?.id);
  if (!Number.isInteger(uid) || uid <= 0) {
    return res.status(400).json({
      success: false,
      message: 'Identity verification requires a database-backed user account.',
    });
  }
  return next();
}

// GET /api/identity-verification/config
function getConfig(req, res) {
  const enabled = isIdentityVerificationEnabled();
  if (!enabled) {
    return res.json({ success: true, enabled: false });
  }
  return res.json({
    success: true,
    enabled: true,
    supportedIds: SUPPORTED_IDS,
    maxIdFileBytes: MAX_ID_FILE_BYTES,
    faceThresholdDistance: FACE_MAX_DISTANCE,
    nameMatchMinScore: NAME_MIN_SCORE,
    disclaimer: DISCLAIMER_TEXT,
    privacyNotice: PRIVACY_NOTICE,
  });
}

// GET /api/identity-verification/badges
async function getBadges(req, res) {
  try {
    const badges = await service.getVerifiedBadgesMap();
    res.json({ success: true, enabled: true, badges });
  } catch (err) {
    console.error('[IdentityVerification] getBadges error:', err);
    res.status(500).json({ success: false, message: 'Failed to retrieve verified badges.' });
  }
}

// GET /api/identity-verification/status
async function getMyStatus(req, res) {
  try {
    const summary = await service.getVerificationDetailsForUser(req.user.id);
    if (summary && summary.status !== 'verified') {
      service.warmVerificationEngines();
    }
    res.json({ success: true, data: summary });
  } catch (err) {
    console.error('[IdentityVerification] getMyStatus error:', err);
    res.status(500).json({ success: false, message: 'Failed to load identity verification status.' });
  }
}

// POST /api/identity-verification/id/upload
async function uploadAndScanId(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'Please upload a clear front image of your ID.' });
    }

    const consent = req.body.consent === true || req.body.consent === 'true' || req.body.consent === '1';
    const idType = String(req.body.idType || '').trim();

    // Fetch authoritative account name from users table
    const [users] = await pool.query('SELECT name FROM users WHERE id = ? LIMIT 1', [req.user.id]);
    if (!users.length) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const result = await service.processIdUpload({
      userId: req.user.id,
      accountName: users[0].name,
      idType,
      fileBuffer: req.file.buffer,
      mimeType: req.file.mimetype,
      consent,
    });

    res.json({
      success: true,
      message: result.nameMatched
        ? 'ID scanned and account name matched. Proceed to face verification.'
        : 'ID scanned, but extracted name did not match your account name.',
      data: result,
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[IdentityVerification] uploadAndScanId error:', err);
    res.status(status).json({ success: false, message: err.message || 'Failed to process ID upload.' });
  } finally {
    if (req.file?.buffer) req.file.buffer.fill(0);
  }
}

// POST /api/identity-verification/id/request-review
async function requestNameReview(req, res) {
  try {
    const data = await service.requestNameMismatchReview({
      userId: req.user.id,
      note: req.body?.note,
    });
    res.json({
      success: true,
      message: 'Your verification has been flagged for administrator review.',
      data,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to request review.' });
  }
}

// POST /api/identity-verification/face/inspect
async function inspectFaceFrame(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'Camera frame image is required.' });
    }
    const phase = String(req.body?.phase || '');
    const skipLandmarks = phase === 'closer' || phase === 'farther';
    const data = await service.inspectLiveCameraFrame(req.file.buffer, { skipLandmarks });
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message || 'Frame inspection failed.' });
  } finally {
    if (req.file?.buffer) req.file.buffer.fill(0);
  }
}

// POST /api/identity-verification/face/verify
async function verifyFace(req, res) {
  const uploadedFiles = [
    ...(Array.isArray(req.files?.faceImages) ? req.files.faceImages : []),
    ...(Array.isArray(req.files?.faceImage) ? req.files.faceImage : []),
    ...(req.file ? [req.file] : []),
  ].filter((f) => f && f.buffer);

  try {
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ success: false, message: 'Live face capture image is required.' });
    }

    let poseChecks = {};
    if (req.body?.poseChecks) {
      try {
        poseChecks = typeof req.body.poseChecks === 'string'
          ? JSON.parse(req.body.poseChecks)
          : req.body.poseChecks;
      } catch {
        poseChecks = {};
      }
    }

    const data = await service.verifyLiveFace({
      userId: req.user.id,
      liveImageBuffers: uploadedFiles.map((f) => f.buffer),
      poseChecks,
    });

    res.json({
      success: true,
      message: data.faceMatched
        ? 'Identity verification completed successfully.'
        : (data.comparison?.failureReason || 'Face comparison did not meet the verification threshold.'),
      data,
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[IdentityVerification] verifyFace error:', err);
    res.status(status).json({ success: false, message: err.message || 'Face verification failed.' });
  } finally {
    for (const file of uploadedFiles) {
      if (file?.buffer) file.buffer.fill(0);
    }
  }
}

// DELETE /api/identity-verification/me
async function removeMyVerification(req, res) {
  try {
    const abandonOnly =
      req.query.abandon === '1' ||
      req.query.abandon === 'true' ||
      req.body?.abandon === true;
    const resData = await service.revokeAndPurgeVerification({
      targetUserId: req.user.id,
      actorUserId: req.user.id,
      actorRole: 'owner',
      note: abandonOnly ? 'Incomplete verification abandoned' : 'Removed by account owner',
      abandonOnly,
    });
    res.json({
      success: true,
      message: abandonOnly
        ? 'Incomplete verification draft cleared.'
        : 'Your identity verification has been removed and uploaded ID documents have been deleted.',
      data: resData.summary,
    });
  } catch (err) {
    console.error('[IdentityVerification] removeMyVerification error:', err);
    res.status(500).json({ success: false, message: 'Failed to remove verification.' });
  }
}

// GET /api/identity-verification/admin/list
async function adminListVerifications(req, res) {
  try {
    const rows = await service.listVerificationsForAdmin();
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('[IdentityVerification] adminList error:', err);
    res.status(500).json({ success: false, message: 'Failed to load verification records.' });
  }
}

// GET /api/identity-verification/admin/users/:userId
async function adminGetUserDetails(req, res) {
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    const data = await service.getAdminVerificationDetails({
      targetUserId,
      adminUserId: req.user.id,
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to inspect verification.' });
  }
}

// GET /api/identity-verification/admin/users/:userId/document
async function adminGetUserDocument(req, res) {
  let doc = null;
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    doc = await service.getAdminVerificationDocument({
      targetUserId,
      adminUserId: req.user.id,
    });
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(doc.buffer);
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to retrieve ID document.' });
  } finally {
    if (doc?.buffer) doc.buffer.fill(0);
  }
}

// POST /api/identity-verification/admin/users/:userId/review-name
async function adminReviewName(req, res) {
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    if (!['approve', 'reject'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Decision must be approve or reject.' });
    }
    const data = await service.adminReviewNameMismatch({
      targetUserId,
      adminUserId: req.user.id,
      decision,
      note: req.body?.note,
    });
    res.json({
      success: true,
      message: decision === 'approve'
        ? 'Name match approved. User may now proceed to face verification.'
        : 'Verification request rejected.',
      data,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message || 'Review update failed.' });
  }
}

// POST /api/identity-verification/admin/users/:userId/revoke
async function adminRevoke(req, res) {
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    const resData = await service.revokeAndPurgeVerification({
      targetUserId,
      actorUserId: req.user.id,
      actorRole: 'admin',
      note: req.body?.note || 'Revoked by administrator',
    });
    res.json({
      success: true,
      message: resData.existed
        ? 'User identity verification revoked and documents deleted.'
        : 'No active verification found for this user.',
      data: resData.summary,
    });
  } catch (err) {
    console.error('[IdentityVerification] adminRevoke error:', err);
    res.status(500).json({ success: false, message: 'Failed to revoke verification.' });
  }
}

module.exports = {
  uploadIdMiddleware,
  uploadFaceMiddleware,
  handleMulterSingle,
  handleMulterFields,
  requireModuleEnabled,
  requirePersistedUser,
  getConfig,
  getBadges,
  getMyStatus,
  uploadAndScanId,
  requestNameReview,
  inspectFaceFrame,
  verifyFace,
  removeMyVerification,
  adminListVerifications,
  adminGetUserDetails,
  adminGetUserDocument,
  adminReviewName,
  adminRevoke,
};
