// ============================================
// Face Detection & Matching Service
// Uses YuNet and SFace from the ID Scanner reference through a small OpenCV worker.
// TensorFlow.js remains for lightweight live camera guidance only.
// Never compares against profile avatars and never persists raw face captures/embeddings.
// ============================================
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');
const { FACE_MATCH_THRESHOLD } = require('../config/identityConfig');

const BACKEND_ROOT = path.resolve(__dirname, '../../../../');
const MODEL_DIR = path.join(BACKEND_ROOT, 'node_modules/@vladmandic/face-api/model');
const WASM_DIR = path.join(BACKEND_ROOT, 'node_modules/@tensorflow/tfjs-backend-wasm/dist/') + path.sep;
const FACE_WORKER_PATH = path.join(__dirname, '../workers/sface_worker.py');
const YUNET_MODEL_PATH = path.join(BACKEND_ROOT, 'models/face_detection_yunet_2023mar.onnx');
const SFACE_MODEL_PATH = path.join(BACKEND_ROOT, 'models/face_recognition_sface_2021dec.onnx');
const PYTHON_PATH = process.env.IDENTITY_FACE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

let inspectInitPromise = null;
let recognitionInitPromise = null;
let faceapi = null;
let tf = null;
let sfaceWorkerAvailable = String(process.env.IDENTITY_FACE_ENGINE || '').trim().toLowerCase() === 'face-api' ? false : null;

async function ensureInspectModelsLoaded() {
  if (inspectInitPromise) return inspectInitPromise;
  inspectInitPromise = (async () => {
    tf = require(path.join(BACKEND_ROOT, 'node_modules/@tensorflow/tfjs'));
    const wasm = require(path.join(BACKEND_ROOT, 'node_modules/@tensorflow/tfjs-backend-wasm'));
    wasm.setWasmPaths(WASM_DIR);
    await tf.setBackend('wasm');
    await tf.ready();

    faceapi = require(path.join(BACKEND_ROOT, 'node_modules/@vladmandic/face-api/dist/face-api.node-wasm.js'));
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromDisk(MODEL_DIR),
      faceapi.nets.faceLandmark68TinyNet.loadFromDisk(MODEL_DIR),
    ]);
  })().catch((err) => {
    inspectInitPromise = null;
    throw err;
  });
  return inspectInitPromise;
}

async function ensureRecognitionModelsLoaded() {
  await ensureInspectModelsLoaded();
  if (recognitionInitPromise) return recognitionInitPromise;
  recognitionInitPromise = Promise.all([
    faceapi.nets.faceLandmark68Net.loadFromDisk(MODEL_DIR),
    faceapi.nets.faceRecognitionNet.loadFromDisk(MODEL_DIR),
  ]).catch((err) => {
    recognitionInitPromise = null;
    throw err;
  });
  return recognitionInitPromise;
}

function createFacePairInput(idImageBuffer, liveImageBuffer) {
  // Two 32-bit lengths let one Python process receive and compare both images.
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(idImageBuffer.length, 0);
  header.writeUInt32LE(liveImageBuffer.length, 4);
  return Buffer.concat([header, idImageBuffer, liveImageBuffer]);
}

function compareWithSFaceWorker(imagePairBuffer) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FACE_WORKER_PATH) || !fs.existsSync(YUNET_MODEL_PATH) || !fs.existsSync(SFACE_MODEL_PATH)) {
      const err = new Error('YuNet/SFace model files are missing from backend/models.');
      err.workerUnavailable = true;
      reject(err);
      return;
    }

    const worker = spawn(PYTHON_PATH, [FACE_WORKER_PATH, YUNET_MODEL_PATH, SFACE_MODEL_PATH], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let stderrOutput = '';
    const timeout = setTimeout(() => worker.kill(), 30_000);

    worker.stdout.setEncoding('utf8');
    worker.stderr.setEncoding('utf8');
    worker.stdout.on('data', (chunk) => { output += chunk; });
    worker.stderr.on('data', (chunk) => {
      if (stderrOutput.length < 600) stderrOutput += chunk;
    });
    worker.on('error', () => {
      clearTimeout(timeout);
      const err = new Error('SFace worker executable unavailable.');
      err.workerUnavailable = true;
      reject(err);
    });
    worker.on('close', (code) => {
      clearTimeout(timeout);
      const responseLine = output.trim().split(/\r?\n/).pop();
      let result;
      try {
        result = JSON.parse(responseLine || '');
      } catch {
        const err = new Error(`SFace could not process the image.${stderrOutput ? ` (${stderrOutput.trim().slice(0, 180)})` : ''}`);
        if (code !== 0) err.workerUnavailable = true;
        reject(err);
        return;
      }
      if (code !== 0 && result.ok) {
        const err = new Error('SFace could not process the image.');
        err.workerUnavailable = true;
        reject(err);
        return;
      }
      resolve(result);
    });
    worker.stdin.on('error', () => {});
    worker.stdin.end(imagePairBuffer);
  });
}

async function extractFaceApiDescriptor(imageBuffer, { isLive = false } = {}) {
  await ensureRecognitionModelsLoaded();
  const maxDim = isLive ? 640 : 1200;
  const { data, info } = await sharp(imageBuffer)
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const tensor = tf.tensor3d(new Int32Array(data), [height, width, 3], 'int32');
  try {
    const detectorAttempts = isLive
      ? [new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.30 })]
      : [
          new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.25 }),
          new faceapi.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: 0.18 }),
        ];

    let dets = [];
    for (const opts of detectorAttempts) {
      dets = await faceapi.detectAllFaces(tensor, opts).withFaceLandmarks(false).withFaceDescriptors();
      if (dets && dets.length > 0) break;
    }

    if (!dets || dets.length === 0) {
      return { ok: false, reason: 'No clear face was detected. Use a brighter, closer photo and retry.' };
    }
    if (isLive && dets.length !== 1) {
      return { ok: false, reason: 'Make sure only one face is visible in the camera frame.' };
    }

    const best = dets
      .slice()
      .sort((a, b) => (b.detection.box.width * b.detection.box.height) - (a.detection.box.width * a.detection.box.height))[0];

    if (isLive) {
      const box = best.detection.box;
      if ((best.detection.score || 0) < 0.35) {
        return { ok: false, reason: 'Move slightly closer so your face is clear.' };
      }
      const faceRatio = box.width / Math.max(1, width);
      if (faceRatio < 0.15) {
        return { ok: false, reason: 'Move closer so your face is clear.' };
      }
      if (faceRatio > 0.78) {
        return { ok: false, reason: 'Move slightly farther away and keep your whole face visible.' };
      }
      const centerX = (box.x + box.width / 2) / Math.max(1, width);
      const centerY = (box.y + box.height / 2) / Math.max(1, height);
      if (centerX < 0.22 || centerX > 0.78 || centerY < 0.15 || centerY > 0.85) {
        return { ok: false, reason: 'Center your whole face inside the guide.' };
      }
    }

    return { ok: true, descriptor: best.descriptor };
  } finally {
    tensor.dispose();
  }
}

async function compareWithFaceApiNode(idImageBuffer, liveImageBuffer, threshold = FACE_MATCH_THRESHOLD) {
  const idRes = await extractFaceApiDescriptor(idImageBuffer, { isLive: false });
  if (!idRes.ok) {
    return { ok: false, reason: `The ID photo: ${idRes.reason}` };
  }

  const liveRes = await extractFaceApiDescriptor(liveImageBuffer, { isLive: true });
  if (!liveRes.ok) {
    return { ok: false, reason: `The camera capture: ${liveRes.reason}` };
  }

  let distSq = 0;
  for (let i = 0; i < idRes.descriptor.length; i += 1) {
    const diff = idRes.descriptor[i] - liveRes.descriptor[i];
    distSq += diff * diff;
  }
  const distance = Math.sqrt(distSq);
  // Standard ResNet-34 face-api threshold is distance <= 0.60 -> mapped similarity >= 0.40
  const similarity = Math.max(0, Math.min(1, 1 - distance));
  return {
    ok: true,
    similarity,
    engineThreshold: Math.max(0.40, threshold),
  };
}

function inspectRgbBufferLighting(data, pixelCount) {
  let lumSum = 0;
  let lumSqSum = 0;
  for (let i = 0; i < data.length; i += 3) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    lumSum += lum;
    lumSqSum += lum * lum;
  }
  const meanLum = lumSum / pixelCount;
  const variance = Math.max(0, lumSqSum / pixelCount - meanLum * meanLum);
  const stdevLum = Math.sqrt(variance);
  return {
    meanLum: Math.round(meanLum * 10) / 10,
    stdevLum: Math.round(stdevLum * 10) / 10,
  };
}

/**
 * Compare the straight-ahead live capture against the uploaded ID portrait.
 * Uses Python SFace when OpenCV is installed, and falls back to bundled Node TFJS WASM when unavailable (e.g. Render).
 */
async function compareIdAndLiveFace(idImageBuffer, liveImageInput, threshold = FACE_MATCH_THRESHOLD) {
  const frontalCapture = (Array.isArray(liveImageInput) ? liveImageInput : [liveImageInput]).find(Boolean);
  if (!frontalCapture) {
    return {
      ok: false,
      comparisonResult: 'rejected',
      distance: null,
      similarityScore: null,
      thresholdUsed: threshold,
      failureReason: 'No straight-ahead face capture was provided. Please repeat face capture.',
    };
  }

  let result;
  if (sfaceWorkerAvailable !== false) {
    const imagePair = createFacePairInput(idImageBuffer, frontalCapture);
    try {
      result = await compareWithSFaceWorker(imagePair);
      sfaceWorkerAvailable = true;
    } catch (err) {
      if (err && err.workerUnavailable) {
        sfaceWorkerAvailable = false;
        console.warn('[IdentityVerification] Python SFace unavailable, falling back to Node WASM face matcher:', err.message);
      } else {
        throw err;
      }
    } finally {
      imagePair.fill(0);
    }
  }

  if (!result) {
    result = await compareWithFaceApiNode(idImageBuffer, frontalCapture, threshold);
  }

  if (!result.ok || !Number.isFinite(Number(result.similarity))) {
    return {
      ok: false,
      comparisonResult: 'rejected',
      distance: null,
      similarityScore: null,
      thresholdUsed: result.engineThreshold || threshold,
      failureReason: result.reason || 'Face comparison could not be completed. Please try again.',
    };
  }

  const effectiveThreshold = result.engineThreshold || threshold;
  const rawSimilarity = Math.max(-1, Math.min(1, Number(result.similarity)));
  const similarityScore = Math.round(Math.max(0, rawSimilarity) * 10000) / 10000;
  const matched = rawSimilarity >= effectiveThreshold;
  return {
    ok: true,
    matched,
    anglesEvaluated: 1,
    comparisonResult: matched ? 'passed' : 'failed',
    distance: null,
    similarityScore,
    thresholdUsed: effectiveThreshold,
    failureReason: matched
      ? null
      : `Face similarity ${(similarityScore * 100).toFixed(1)}% is below the ${(effectiveThreshold * 100).toFixed(1)}% match level.`,
  };
}

/**
 * Lightweight (~6-12ms WASM) live webcam frame inspection for real-time Step 3 pose & distance guidance.
 * Uses only the small TinyFaceDetector and TinyLandmark models for live guidance.
 */
async function inspectLiveFrame(frameBuffer, { skipLandmarks = false, resizeWidth = 320 } = {}) {
  await ensureInspectModelsLoaded();

  const { data, info } = await sharp(frameBuffer)
    .rotate()
    .resize({ width: resizeWidth, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  if (width < 60 || height < 60) {
    return { ok: true, valid: false, blackFeed: true, lightingOk: false, faceCount: 0, meanLum: 0, reason: 'Waiting for webcam frame.' };
  }

  const { meanLum, stdevLum } = inspectRgbBufferLighting(data, width * height);

  if (meanLum < 3) {
    return {
      ok: true,
      valid: false,
      blackFeed: true,
      lightingOk: false,
      faceCount: 0,
      meanLum,
      reason: 'Camera is returning a black feed.',
    };
  }

  if (meanLum < 30 || stdevLum < 9) {
    return {
      ok: true,
      valid: false,
      blackFeed: false,
      lightingOk: false,
      faceCount: 0,
      meanLum,
      reason: 'Ensure sufficient lighting.',
    };
  }

  const tensor = tf.tensor3d(new Int32Array(data), [height, width, 3], 'int32');
  try {
    // Match the live guide's detector settings to avoid rejecting its accepted snapshots.
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 192, scoreThreshold: 0.28 });
    const dets = skipLandmarks
      ? await faceapi.detectAllFaces(tensor, opts)
      : await faceapi.detectAllFaces(tensor, opts).withFaceLandmarks(true);

    if (!dets || dets.length === 0) {
      return { ok: true, valid: false, blackFeed: false, lightingOk: true, faceCount: 0, meanLum: Math.round(meanLum), reason: 'No face was detected.' };
    }
    if (dets.length > 1) {
      return { ok: true, valid: false, blackFeed: false, lightingOk: true, faceCount: dets.length, meanLum: Math.round(meanLum), reason: 'More than one face was detected.' };
    }

    const det = dets[0];
    const box = det.detection ? det.detection.box : det.box;
    const faceRatio = box.height / height;
    let yawRatio = 0.5;
    if (!skipLandmarks && det.landmarks) {
      const lm = det.landmarks;
      const leftEye = lm.getLeftEye();
      const rightEye = lm.getRightEye();
      const nose = lm.getNose();
      const leftEyeX = leftEye.reduce((s, p) => s + p.x, 0) / leftEye.length;
      const rightEyeX = rightEye.reduce((s, p) => s + p.x, 0) / rightEye.length;
      const noseX = nose[3]?.x ?? nose[0]?.x ?? (box.x + box.width / 2);
      const eyeMin = Math.min(leftEyeX, rightEyeX);
      const eyeMax = Math.max(leftEyeX, rightEyeX);
      yawRatio = (noseX - eyeMin) / Math.max(1, eyeMax - eyeMin);
    }

    return {
      ok: true,
      valid: true,
      blackFeed: false,
      lightingOk: true,
      faceCount: 1,
      meanLum: Math.round(meanLum),
      faceRatio: Math.round(faceRatio * 10000) / 10000,
      yawRatio: Math.round(yawRatio * 10000) / 10000,
      faceBox: {
        left: Math.round((box.x / width) * 10000) / 10000,
        top: Math.round((box.y / height) * 10000) / 10000,
        width: Math.round((box.width / width) * 10000) / 10000,
        height: Math.round((box.height / height) * 10000) / 10000,
      },
    };
  } finally {
    tensor.dispose();
  }
}

module.exports = {
  ensureInspectModelsLoaded,
  inspectLiveFrame,
  compareIdAndLiveFace,
};

