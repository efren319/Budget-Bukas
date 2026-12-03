// ============================================
// Face Detection & Matching Service
// Uses TensorFlow.js WASM + @vladmandic/face-api locally in Node.js (zero external API).
// Strictly compares live camera capture against the face on the uploaded government ID.
// Never compares against profile avatars and never persists raw face captures/embeddings.
// ============================================
const path = require('path');
const sharp = require('sharp');
const { FACE_MAX_DISTANCE } = require('../config/identityConfig');

const BACKEND_ROOT = path.resolve(__dirname, '../../../../');
const MODEL_DIR = path.join(BACKEND_ROOT, 'node_modules/@vladmandic/face-api/model');
const WASM_DIR = path.join(BACKEND_ROOT, 'node_modules/@tensorflow/tfjs-backend-wasm/dist/') + path.sep;

let inspectInitPromise = null;
let fullInitPromise = null;
let faceapi = null;
let tf = null;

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

async function ensureModelsLoaded() {
  if (fullInitPromise) return fullInitPromise;
  fullInitPromise = (async () => {
    await ensureInspectModelsLoaded();
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromDisk(MODEL_DIR),
      faceapi.nets.faceRecognitionNet.loadFromDisk(MODEL_DIR),
    ]);
  })().catch((err) => {
    fullInitPromise = null;
    throw err;
  });
  return fullInitPromise;
}

async function bufferToRgbTensor(imageBuffer, { maxWidth = 900, minWidth = null, normalizeContrast = false } = {}) {
  let img = sharp(imageBuffer).rotate();
  const meta = await img.metadata();
  const w = meta.width || 0;
  const h = meta.height || 0;
  if (w < 60 || h < 60) {
    throw new Error('Image dimensions are too small for face detection.');
  }

  if (minWidth && w < minWidth) {
    img = img.resize({ width: minWidth, fit: 'inside', withoutEnlargement: false });
  } else if (w > maxWidth) {
    img = img.resize({ width: maxWidth, fit: 'inside', withoutEnlargement: true });
  }

  if (normalizeContrast) {
    img = img.normalize();
  }

  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const tensor = tf.tensor3d(new Int32Array(data), [info.height, info.width, 3], 'int32');
  return { tensor, width: info.width, height: info.height };
}

/**
 * Extract 128-d face descriptor from the photograph on the uploaded government ID.
 * Uses multiple detection sensitivity passes to handle small or card-cropped ID portraits.
 */
async function extractIdFaceDescriptor(idImageBuffer) {
  await ensureModelsLoaded();

  const passes = [
    { maxWidth: 880, minWidth: 540, normalizeContrast: false, detector: 'ssd', minConfidence: 0.36 },
    { maxWidth: 1120, minWidth: 820, normalizeContrast: true, detector: 'ssd', minConfidence: 0.25 },
    { maxWidth: 960, minWidth: 680, normalizeContrast: true, detector: 'tiny', scoreThreshold: 0.30 },
  ];

  for (const pass of passes) {
    const { tensor } = await bufferToRgbTensor(idImageBuffer, pass);
    try {
      const options = pass.detector === 'ssd'
        ? new faceapi.SsdMobilenetv1Options({ minConfidence: pass.minConfidence })
        : new faceapi.TinyFaceDetectorOptions({ inputSize: 384, scoreThreshold: pass.scoreThreshold });

      const detections = await faceapi
        .detectAllFaces(tensor, options)
        .withFaceLandmarks(true)
        .withFaceDescriptors();

      if (detections && detections.length > 0) {
        // Pick the largest prominent portrait face on the ID card
        const primary = [...detections].sort(
          (a, b) => (b.detection.box.width * b.detection.box.height) - (a.detection.box.width * a.detection.box.height)
        )[0];
        return {
          ok: true,
          descriptor: primary.descriptor,
          confidence: Math.round(primary.detection.score * 1000) / 1000,
          box: {
            width: Math.round(primary.detection.box.width),
            height: Math.round(primary.detection.box.height),
          },
        };
      }
    } finally {
      tensor.dispose();
    }
  }

  return {
    ok: false,
    reason: 'No usable face photograph was detected on the uploaded ID. Please upload a clear, well-lit image of the front of your ID.',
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
 * Extract 128-d face descriptor from a live webcam capture and validate usability.
 * Uses SSD MobileNet first (~420px) for accurate multi-face detection and descriptor quality,
 * with TinyFaceDetector fallback if no face is returned at default threshold.
 */
async function extractLiveFaceDescriptor(liveBuffer) {
  await ensureModelsLoaded();

  const img = sharp(liveBuffer).rotate();
  const meta = await img.metadata();
  const rawW = meta.width || 0;
  const rawH = meta.height || 0;
  if (rawW < 60 || rawH < 60) {
    throw new Error('Image dimensions are too small for face detection.');
  }
  const resized = rawW > 420 ? img.resize({ width: 420, fit: 'inside', withoutEnlargement: true }) : img;
  const { data, info } = await resized.removeAlpha().raw().toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const { meanLum, stdevLum } = inspectRgbBufferLighting(data, width * height);
  if (meanLum < 30 || stdevLum < 10) {
    return {
      ok: false,
      reason: 'Camera capture is too dark or unclear. Please ensure sufficient lighting and keep your face visible.',
    };
  }

  const tensor = tf.tensor3d(new Int32Array(data), [height, width, 3], 'int32');
  try {
    let detections = await faceapi
      .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.36 }))
      .withFaceLandmarks(true)
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      detections = await faceapi
        .detectAllFaces(tensor, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 }))
        .withFaceLandmarks(true)
        .withFaceDescriptors();
    }

    if (!detections || detections.length === 0) {
      return {
        ok: false,
        reason: 'No face detected in the camera capture. Please keep your entire face centered and clearly visible.',
      };
    }

    if (detections.length > 1) {
      return {
        ok: false,
        multiFace: true,
        reason: 'Multiple faces detected in the camera frame. Please ensure only your face is visible before capturing.',
      };
    }

    const det = detections[0];
    const box = det.detection.box;
    const faceRatio = box.height / height;

    if (box.width < 32 || faceRatio < 0.14) {
      return {
        ok: false,
        reason: 'Your face is too far from the camera. Please move closer and try again.',
      };
    }
    if (faceRatio > 0.90) {
      return {
        ok: false,
        reason: 'Your face is too close or partially cropped. Please move slightly farther away and keep your entire face visible.',
      };
    }

    // Margin check to ensure face is not cut off at frame edges
    if (box.x < 2 || box.y < 2 || box.x + box.width > width - 2 || box.y + box.height > height - 2) {
      return {
        ok: false,
        reason: 'Part of your face is cut off at the frame edge. Please center your entire face inside the guide.',
      };
    }

    return {
      ok: true,
      descriptor: det.descriptor,
      confidence: Math.round(det.detection.score * 1000) / 1000,
    };
  } finally {
    tensor.dispose();
  }
}

function buildNormalizedCentroidDescriptor(descriptors) {
  if (!descriptors.length) return null;
  if (descriptors.length === 1) return descriptors[0];
  const dim = descriptors[0].length;
  const mean = new Float32Array(dim);
  for (const d of descriptors) {
    for (let i = 0; i < dim; i += 1) mean[i] += d[i];
  }
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    mean[i] /= descriptors.length;
    normSq += mean[i] * mean[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < dim; i += 1) mean[i] /= norm;
  return mean;
}

/**
 * Compare live webcam capture(s) across captured angles strictly against uploaded ID photograph.
 * Reuses transient in-memory ID descriptor when provided and zeroes descriptors immediately after evaluation.
 */
async function compareIdAndLiveFace(idImageBuffer, liveImageInput, maxDistance = FACE_MAX_DISTANCE, { cachedIdDescriptor = null } = {}) {
  let idResult = null;
  const liveDescriptors = [];

  try {
    if (cachedIdDescriptor && cachedIdDescriptor.length === 128) {
      await ensureModelsLoaded();
      idResult = { ok: true, descriptor: new Float32Array(cachedIdDescriptor) };
    } else {
      idResult = await extractIdFaceDescriptor(idImageBuffer);
      if (!idResult.ok) {
        return {
          ok: false,
          comparisonResult: 'rejected',
          distance: null,
          similarityScore: null,
          thresholdUsed: maxDistance,
          failureReason: idResult.reason,
        };
      }
    }

    const buffers = (Array.isArray(liveImageInput) ? liveImageInput : [liveImageInput]).filter(Boolean).slice(0, 6);
    let firstFailureReason = null;
    const angleDistances = [];

    for (const buf of buffers) {
      const liveRes = await extractLiveFaceDescriptor(buf);
      if (liveRes.multiFace) {
        return {
          ok: false,
          comparisonResult: 'rejected',
          distance: null,
          similarityScore: null,
          thresholdUsed: maxDistance,
          failureReason: liveRes.reason,
        };
      }
      if (liveRes.ok && liveRes.descriptor) {
        liveDescriptors.push(liveRes.descriptor);
        angleDistances.push(faceapi.euclideanDistance(idResult.descriptor, liveRes.descriptor));

        // Fast-exit with high accuracy once >= 2 primary frontal captures match comfortably inside threshold
        if (liveDescriptors.length >= 2) {
          const centroid = buildNormalizedCentroidDescriptor(liveDescriptors);
          const centroidDist = faceapi.euclideanDistance(idResult.descriptor, centroid);
          const bestSoFar = Math.min(...angleDistances);
          if (Math.min(centroidDist, bestSoFar) <= maxDistance * 0.90) {
            break;
          }
        }
      } else if (!firstFailureReason) {
        firstFailureReason = liveRes.reason;
      }
    }

    if (liveDescriptors.length === 0) {
      return {
        ok: false,
        comparisonResult: 'rejected',
        distance: null,
        similarityScore: null,
        thresholdUsed: maxDistance,
        failureReason: firstFailureReason || 'No usable face captured. Please try again with good lighting.',
      };
    }

    const centroid = buildNormalizedCentroidDescriptor(liveDescriptors);
    const centroidDist = faceapi.euclideanDistance(idResult.descriptor, centroid);
    const bestAngleDist = Math.min(...angleDistances);
    const rawDistance = Math.min(centroidDist, bestAngleDist);
    const distance = Math.round(rawDistance * 10000) / 10000;
    const similarityScore = Math.round(Math.max(0, Math.min(1, 1 - rawDistance / 1.2)) * 10000) / 10000;
    const matched = distance <= maxDistance;

    return {
      ok: true,
      matched,
      anglesEvaluated: liveDescriptors.length,
      comparisonResult: matched ? 'passed' : 'failed',
      distance,
      similarityScore,
      thresholdUsed: maxDistance,
      failureReason: matched
        ? null
        : `Live captures did not sufficiently match the ID photograph (distance ${distance.toFixed(3)} exceeded threshold ${maxDistance.toFixed(2)}). Please try again with clearer lighting.`,
    };
  } finally {
    if (idResult?.descriptor?.fill) idResult.descriptor.fill(0);
    for (const d of liveDescriptors) {
      if (d?.fill) d.fill(0);
    }
  }
}

/**
 * Lightweight (~6-12ms WASM) live webcam frame inspection for real-time Step 3 pose & distance guidance.
 * Uses only TinyFaceDetector (+ TinyLandmark when pose needs yaw), never loading full 15MB matching models.
 */
async function inspectLiveFrame(frameBuffer, { skipLandmarks = false } = {}) {
  await ensureInspectModelsLoaded();

  const { data, info } = await sharp(frameBuffer)
    .rotate()
    .resize({ width: 320, fit: 'inside', withoutEnlargement: true })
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
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 128, scoreThreshold: 0.35 });
    const dets = skipLandmarks
      ? await faceapi.detectAllFaces(tensor, opts)
      : await faceapi.detectAllFaces(tensor, opts).withFaceLandmarks(true);

    if (!dets || dets.length === 0) {
      return { ok: true, valid: false, blackFeed: false, lightingOk: true, faceCount: 0, meanLum: Math.round(meanLum) };
    }
    if (dets.length > 1) {
      return { ok: true, valid: false, blackFeed: false, lightingOk: true, faceCount: dets.length, meanLum: Math.round(meanLum) };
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
  ensureModelsLoaded,
  extractIdFaceDescriptor,
  extractLiveFaceDescriptor,
  inspectLiveFrame,
  compareIdAndLiveFace,
};

