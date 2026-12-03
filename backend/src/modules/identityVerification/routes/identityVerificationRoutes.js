// ============================================
// Identity Verification Routes (Detachable Optional Module)
// Mounted cleanly at /api/identity-verification inside app.js.
// ============================================
const express = require('express');
const path = require('path');
const auth = require('../../../middleware/auth');
const adminOnly = require('../../../middleware/adminOnly');
const controller = require('../controllers/identityVerificationController');

const router = express.Router();

const FACE_API_DIST = path.resolve(__dirname, '../../../../node_modules/@vladmandic/face-api/dist');
const FACE_API_MODELS = path.resolve(__dirname, '../../../../node_modules/@vladmandic/face-api/model');
const TFJS_WASM_DIST = path.resolve(__dirname, '../../../../node_modules/@tensorflow/tfjs-backend-wasm/dist');

const ALLOWED_BROWSER_MODELS = new Set([
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_tiny_model-weights_manifest.json',
  'face_landmark_68_tiny_model.bin',
]);

const ALLOWED_WASM_FILES = new Set([
  'tfjs-backend-wasm.wasm',
  'tfjs-backend-wasm-simd.wasm',
  'tfjs-backend-wasm-threaded-simd.wasm',
]);

// Config endpoint stays accessible to check whether module is enabled
router.get('/config', controller.getConfig);

// Enforce feature flag for all operational & vendor endpoints
router.use(controller.requireModuleEnabled);

// Self-hosted browser face-api script, local WASM backends, & lightweight detection weights (no external CDN)
router.get('/vendor/face-api.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(FACE_API_DIST, 'face-api.js'));
});

router.get('/vendor/:wasmFile', (req, res, next) => {
  const file = String(req.params.wasmFile || '');
  if (!ALLOWED_WASM_FILES.has(file)) return next();
  res.setHeader('Content-Type', 'application/wasm');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(path.join(TFJS_WASM_DIST, file));
});

router.get('/vendor/models/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!ALLOWED_BROWSER_MODELS.has(file)) {
    return res.status(404).json({ success: false, message: 'Model asset not found.' });
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(path.join(FACE_API_MODELS, file));
});

// Authenticated member endpoints (badge status only — zero private PII)
router.get('/badges', auth, controller.getBadges);

// Account owner endpoints
router.get('/status', auth, controller.requirePersistedUser, controller.getMyStatus);
router.post(
  '/id/upload',
  auth,
  controller.requirePersistedUser,
  controller.handleMulterSingle(controller.uploadIdMiddleware, 'idImage'),
  controller.uploadAndScanId
);
router.post('/id/request-review', auth, controller.requirePersistedUser, controller.requestNameReview);
router.post(
  '/face/inspect',
  auth,
  controller.requirePersistedUser,
  controller.handleMulterSingle(controller.uploadFaceMiddleware, 'faceImage'),
  controller.inspectFaceFrame
);
router.post(
  '/face/verify',
  auth,
  controller.requirePersistedUser,
  controller.handleMulterFields(controller.uploadFaceMiddleware, [
    { name: 'faceImage', maxCount: 1 },
    { name: 'faceImages', maxCount: 6 },
  ]),
  controller.verifyFace
);
router.delete('/me', auth, controller.requirePersistedUser, controller.removeMyVerification);

// Authorized administrator inspection, name-review, and revocation endpoints
router.get('/admin/list', auth, adminOnly, controller.adminListVerifications);
router.get('/admin/users/:userId', auth, adminOnly, controller.adminGetUserDetails);
router.get('/admin/users/:userId/document', auth, adminOnly, controller.adminGetUserDocument);
router.post('/admin/users/:userId/review-name', auth, adminOnly, controller.adminReviewName);
router.post('/admin/users/:userId/revoke', auth, adminOnly, controller.adminRevoke);

module.exports = router;
