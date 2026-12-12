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
const TESSERACT_DIST = path.resolve(__dirname, '../../../../node_modules/tesseract.js/dist');
const TESSERACT_CORE_DIST = path.resolve(__dirname, '../../../../node_modules/tesseract.js-core');
const BACKEND_ROOT = path.resolve(__dirname, '../../../../');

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

const ALLOWED_TESSERACT_CORE_FILES = new Set([
  'tesseract-core-lstm.js',
  'tesseract-core-lstm.wasm',
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.js',
  'tesseract-core-relaxedsimd-lstm.wasm',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
  'tesseract-core-simd-lstm.js',
  'tesseract-core-simd-lstm.wasm',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd.js',
  'tesseract-core-relaxedsimd.wasm',
  'tesseract-core-relaxedsimd.wasm.js',
  'tesseract-core-simd.js',
  'tesseract-core-simd.wasm',
  'tesseract-core-simd.wasm.js',
  'tesseract-core.js',
  'tesseract-core.wasm',
  'tesseract-core.wasm.js',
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

// Self-hosted browser Tesseract OCR assets so ID scanning runs in the browser instead of server CPU
router.get('/vendor/tesseract/tesseract.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(TESSERACT_DIST, 'tesseract.min.js'));
});

router.get('/vendor/tesseract/worker.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(TESSERACT_DIST, 'worker.min.js'));
});

router.get('/vendor/tesseract/eng.traineddata', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(BACKEND_ROOT, 'eng.traineddata'));
});

router.get('/vendor/tesseract/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!ALLOWED_TESSERACT_CORE_FILES.has(file)) {
    return res.status(404).json({ success: false, message: 'OCR asset not found.' });
  }
  if (file.endsWith('.wasm')) {
    res.setHeader('Content-Type', 'application/wasm');
  } else {
    res.setHeader('Content-Type', 'application/javascript');
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(path.join(TESSERACT_CORE_DIST, file));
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
    { name: 'faceImages', maxCount: 5 },
  ]),
  controller.verifyFace
);
router.post('/finalize', auth, controller.requirePersistedUser, controller.finalizeVerification);
router.delete('/me', auth, controller.requirePersistedUser, controller.removeMyVerification);

// Authorized administrator read-only verification inspection endpoint
router.get('/admin/users/:userId', auth, adminOnly, controller.adminGetUserDetails);

module.exports = router;
