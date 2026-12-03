// ============================================
// Identity Verification Service
// Orchestrates isolated database persistence, encrypted PII storage, OCR adapters,
// face matching, retention cleanup, and admin audit logging.
// ============================================
const crypto = require('crypto');
const pool = require('../../../config/db');
const {
  isIdentityVerificationEnabled,
  VERIFICATION_STATUSES,
  SUPPORTED_IDS,
  DISCLAIMER_TEXT,
  PRIVACY_NOTICE,
  FACE_MAX_DISTANCE,
} = require('../config/identityConfig');
const {
  encryptText,
  decryptText,
  encryptBuffer,
  decryptBuffer,
  maskIdNumber,
  calculateAge,
} = require('../utils/cryptoVault');
const {
  assessImageReadability,
  runTesseractOcr,
  warmOcrWorker,
  detectUnsupportedDocument,
  compareAccountNames,
} = require('../adapters/sharedOcrParser');
const { getAdapter } = require('../adapters/idAdapterRegistry');
const {
  ensureInspectModelsLoaded,
  ensureModelsLoaded,
  extractIdFaceDescriptor,
  inspectLiveFrame,
  compareIdAndLiveFace,
} = require('./faceMatchingService');

let schemaReadyPromise = null;

// Transient in-memory ID face descriptor cache for active Step 1->4 sessions only (never persisted)
const ID_DESC_CACHE_TTL_MS = 15 * 60 * 1000;
const ID_DESC_CACHE_MAX = 40;
const idDescriptorCache = new Map();

function pruneIdDescriptorCache() {
  const now = Date.now();
  for (const [key, entry] of idDescriptorCache.entries()) {
    if (entry.expiresAt <= now) {
      if (entry.descriptor?.fill) entry.descriptor.fill(0);
      idDescriptorCache.delete(key);
    }
  }
  while (idDescriptorCache.size > ID_DESC_CACHE_MAX) {
    const oldestKey = idDescriptorCache.keys().next().value;
    const oldest = idDescriptorCache.get(oldestKey);
    if (oldest?.descriptor?.fill) oldest.descriptor.fill(0);
    idDescriptorCache.delete(oldestKey);
  }
}

function clearUserIdDescriptorCache(userId) {
  const prefix = `${userId}:`;
  for (const [key, entry] of idDescriptorCache.entries()) {
    if (key.startsWith(prefix)) {
      if (entry.descriptor?.fill) entry.descriptor.fill(0);
      idDescriptorCache.delete(key);
    }
  }
}

function storeIdDescriptorInCache(userId, sha256, descriptor) {
  if (!descriptor || descriptor.length !== 128) return;
  clearUserIdDescriptorCache(userId);
  pruneIdDescriptorCache();
  idDescriptorCache.set(`${userId}:${sha256}`, {
    descriptor: new Float32Array(descriptor),
    expiresAt: Date.now() + ID_DESC_CACHE_TTL_MS,
  });
}

function getCachedIdDescriptor(userId, sha256) {
  pruneIdDescriptorCache();
  const entry = idDescriptorCache.get(`${userId}:${sha256}`);
  if (!entry) return null;
  return entry.descriptor;
}

function warmVerificationEngines() {
  if (!isIdentityVerificationEnabled()) return;
  ensureModelsLoaded().catch(() => {});
  warmOcrWorker().catch(() => {});
}

if (typeof pool.on === 'function' && !pool.__ivErrBound) {
  pool.__ivErrBound = true;
  pool.on('error', (err) => {
    console.warn('[IdentityVerification] Idle DB connection recycled:', err.message);
  });
}

/**
 * Idempotently ensure optional identity verification tables exist when module is enabled.
 * Does NOT alter any existing PondoSync financial or users tables.
 */
async function ensureIdentityVerificationSchema() {
  if (!isIdentityVerificationEnabled()) return;
  if (schemaReadyPromise) return schemaReadyPromise;

  schemaReadyPromise = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS identity_verifications (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        verification_status VARCHAR(32) NOT NULL DEFAULT 'not_verified'
          CHECK (verification_status IN (
            'not_verified',
            'id_processing',
            'id_name_matched',
            'face_verification_pending',
            'verified',
            'rejected',
            'requires_retry',
            'revoked'
          )),
        id_type VARCHAR(50) DEFAULT NULL,
        extracted_name_enc TEXT DEFAULT NULL,
        date_of_birth_enc TEXT DEFAULT NULL,
        address_enc TEXT DEFAULT NULL,
        masked_id_number VARCHAR(64) DEFAULT NULL,
        protected_id_number_enc TEXT DEFAULT NULL,
        ocr_readability_status VARCHAR(32) DEFAULT NULL,
        ocr_diagnostics JSONB NOT NULL DEFAULT '{}'::jsonb,
        name_match_result VARCHAR(32) DEFAULT NULL,
        name_match_score NUMERIC(5,4) DEFAULT NULL,
        name_match_reason TEXT DEFAULT NULL,
        face_match_result VARCHAR(32) DEFAULT NULL,
        verification_date TIMESTAMP DEFAULT NULL,
        reviewed_by INT REFERENCES users(id) ON DELETE SET NULL,
        review_note TEXT DEFAULT NULL,
        revoked_by INT REFERENCES users(id) ON DELETE SET NULL,
        revoked_at TIMESTAMP DEFAULT NULL,
        consent_given_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_user_id ON identity_verifications (user_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_status ON identity_verifications (verification_status)');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS identity_documents (
        id SERIAL PRIMARY KEY,
        verification_id INT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        document_type VARCHAR(50) NOT NULL DEFAULT 'id_front',
        mime_type VARCHAR(80) NOT NULL,
        file_size_bytes INT NOT NULL,
        encrypted_blob TEXT NOT NULL,
        sha256_hash VARCHAR(64) NOT NULL,
        upload_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_docs_verification_id ON identity_documents (verification_id)');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS face_verification_results (
        id SERIAL PRIMARY KEY,
        verification_id INT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        comparison_result VARCHAR(32) NOT NULL CHECK (comparison_result IN ('passed', 'failed', 'rejected')),
        confidence_score NUMERIC(6,4) DEFAULT NULL,
        euclidean_distance NUMERIC(6,4) DEFAULT NULL,
        threshold_used NUMERIC(6,4) NOT NULL,
        pose_checks JSONB NOT NULL DEFAULT '{}'::jsonb,
        failure_reason TEXT DEFAULT NULL,
        verification_timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_face_verification_id ON face_verification_results (verification_id)');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS identity_verification_logs (
        id SERIAL PRIMARY KEY,
        verification_id INT REFERENCES identity_verifications(id) ON DELETE SET NULL,
        target_user_id INT,
        actor_user_id INT,
        actor_role VARCHAR(20),
        action VARCHAR(64) NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_logs_target_user ON identity_verification_logs (target_user_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_logs_created_at ON identity_verification_logs (created_at DESC)');
  })().catch((err) => {
    schemaReadyPromise = null;
    console.warn('[IdentityVerification] Schema check note:', err.message);
    throw err;
  });

  return schemaReadyPromise;
}

/**
 * Validate actual binary magic bytes for JPEG / PNG / WEBP to reject spoofed extensions.
 */
function hasValidImageMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return false;
}

async function logVerificationEvent({
  verificationId = null,
  targetUserId = null,
  actorUserId = null,
  actorRole = null,
  action,
  metadata = {},
}) {
  try {
    await pool.query(
      `INSERT INTO identity_verification_logs (verification_id, target_user_id, actor_user_id, actor_role, action, metadata)
       VALUES (?, ?, ?, ?, ?, ?::jsonb)`,
      [verificationId, targetUserId, actorUserId, actorRole, action, JSON.stringify(metadata || {})]
    );
  } catch (err) {
    console.warn('[IdentityVerification] Log write skipped:', err.message);
  }
}

function normalizeBinaryStatus(rawStatus) {
  return rawStatus === VERIFICATION_STATUSES.VERIFIED
    ? VERIFICATION_STATUSES.VERIFIED
    : VERIFICATION_STATUSES.NOT_VERIFIED;
}

function getIdTypeLabel(idType) {
  const found = SUPPORTED_IDS.find((s) => s.type === idType);
  return found ? found.label : idType || null;
}

function formatVerificationSummary(row, latestFace = null, hasDocument = false) {
  if (!row) {
    return {
      status: VERIFICATION_STATUSES.NOT_VERIFIED,
      idType: null,
      idTypeLabel: null,
      extractedName: null,
      dateOfBirth: null,
      calculatedAge: null,
      address: null,
      maskedIdNumber: null,
      nameMatchResult: null,
      nameMatchScore: null,
      nameMatchReason: null,
      faceMatchResult: null,
      faceComparison: null,
      verificationDate: null,
      revokedAt: null,
      reviewNote: null,
      hasDocument: false,
      disclaimer: DISCLAIMER_TEXT,
      privacyNotice: PRIVACY_NOTICE,
    };
  }

  const dob = decryptText(row.date_of_birth_enc);
  return {
    id: row.id,
    userId: row.user_id,
    status: normalizeBinaryStatus(row.verification_status),
    idType: row.id_type,
    idTypeLabel: getIdTypeLabel(row.id_type),
    extractedName: decryptText(row.extracted_name_enc),
    dateOfBirth: dob,
    calculatedAge: calculateAge(dob),
    address: decryptText(row.address_enc),
    maskedIdNumber: row.masked_id_number || null,
    ocrReadabilityStatus: row.ocr_readability_status || null,
    nameMatchResult: row.name_match_result || null,
    nameMatchScore: row.name_match_score !== null && row.name_match_score !== undefined ? Number(row.name_match_score) : null,
    nameMatchReason: row.name_match_reason || null,
    faceMatchResult: row.face_match_result || null,
    faceComparison: latestFace
      ? {
          result: latestFace.comparison_result,
          similarityScore: latestFace.confidence_score !== null ? Number(latestFace.confidence_score) : null,
          distance: latestFace.euclidean_distance !== null ? Number(latestFace.euclidean_distance) : null,
          thresholdUsed: Number(latestFace.threshold_used),
          failureReason: latestFace.failure_reason || null,
          timestamp: latestFace.verification_timestamp,
        }
      : null,
    verificationDate: row.verification_date || null,
    revokedAt: row.revoked_at || null,
    reviewNote: row.review_note || null,
    hasDocument: Boolean(hasDocument),
    disclaimer: DISCLAIMER_TEXT,
    privacyNotice: PRIVACY_NOTICE,
  };
}

async function getVerificationDetailsForUser(userId) {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(
    'SELECT * FROM identity_verifications WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!rows || rows.length === 0) {
    return formatVerificationSummary(null, null, false);
  }
  const verif = rows[0];
  if (verif.verification_status !== VERIFICATION_STATUSES.VERIFIED && verif.name_match_result === 'matched') {
    ensureInspectModelsLoaded().catch(() => {});
  }
  const [[faceRows], [docRows]] = await Promise.all([
    pool.query(
      'SELECT * FROM face_verification_results WHERE verification_id = ? ORDER BY verification_timestamp DESC, id DESC LIMIT 1',
      [verif.id]
    ),
    pool.query(
      'SELECT id FROM identity_documents WHERE verification_id = ? LIMIT 1',
      [verif.id]
    ),
  ]);
  return formatVerificationSummary(verif, faceRows[0] || null, docRows.length > 0);
}

/**
 * Return non-sensitive verified badges map ONLY (userId -> { verified, verificationDate }).
 * Never returns private ID details, DOB, address, or documents.
 */
async function getVerifiedBadgesMap() {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(`
    SELECT user_id, verification_date
    FROM identity_verifications
    WHERE verification_status = 'verified'
  `);
  const map = {};
  for (const r of rows) {
    map[String(r.user_id)] = {
      verified: true,
      verificationDate: r.verification_date,
    };
  }
  return map;
}

/**
 * Step 1–2: Validate consent, ID type, image readability, ID portrait face presence,
 * OCR field extraction, and account name matching.
 */
async function processIdUpload({ userId, accountName, idType, fileBuffer, mimeType, consent }) {
  await ensureIdentityVerificationSchema();

  if (!consent) {
    const err = new Error('Explicit user consent is required before processing your ID.');
    err.status = 400;
    throw err;
  }

  const adapter = getAdapter(idType);
  if (!adapter) {
    const err = new Error(
      'Unsupported ID type. Only Philippine National ID (PhilSys ID) and Philippine Driver\'s License are currently supported.'
    );
    err.status = 400;
    throw err;
  }

  const detectedMime = hasValidImageMagicBytes(fileBuffer);
  if (!detectedMime) {
    const err = new Error('Invalid image format. Only valid JPG, PNG, or WebP files are accepted.');
    err.status = 400;
    throw err;
  }

  const readability = await assessImageReadability(fileBuffer);
  if (!readability.readable) {
    const err = new Error(readability.reason);
    err.status = 422;
    throw err;
  }

  // Run OCR (worker thread) and ID portrait face extraction (main WASM thread) concurrently cleanly
  const [ocrOutcome, faceOutcome] = await Promise.allSettled([
    runTesseractOcr(fileBuffer, { adapter, accountName }),
    extractIdFaceDescriptor(fileBuffer),
  ]);

  let idFaceCheck = faceOutcome.status === 'fulfilled' ? faceOutcome.value : null;
  let idFaceCopy = null;
  try {
    if (ocrOutcome.status === 'rejected') {
      throw ocrOutcome.reason;
    }
    const ocr = ocrOutcome.value;
    if (ocr.charCount < 12) {
      const err = new Error(
        'Could not read sufficient text from the uploaded ID image. Please ensure the front of the ID is clear, flat, and well-lit.'
      );
      err.status = 422;
      throw err;
    }

    const unsupportedDoc = detectUnsupportedDocument(ocr.text);
    if (unsupportedDoc) {
      const err = new Error(
        `Unsupported ID detected (${unsupportedDoc}). Currently, only Philippine National ID (PhilSys ID) and Philippine Driver's License are supported.`
      );
      err.status = 422;
      throw err;
    }

    const parsed = adapter.parse(ocr);
    if (!parsed.ok) {
      const err = new Error(parsed.message);
      err.status = 422;
      throw err;
    }

    if (faceOutcome.status === 'rejected') {
      throw faceOutcome.reason;
    }
    if (!idFaceCheck || !idFaceCheck.ok) {
      const err = new Error(idFaceCheck?.reason || 'No usable face photograph was detected on the uploaded ID.');
      err.status = 422;
      throw err;
    }

    if (idFaceCheck.descriptor) {
      idFaceCopy = new Float32Array(idFaceCheck.descriptor);
    }

    var extracted = parsed.extracted || {};
    var ocrResultData = ocr;
  } finally {
    if (idFaceCheck?.descriptor?.fill) idFaceCheck.descriptor.fill(0);
  }

  const nameMatch = compareAccountNames(accountName, extracted.fullName);

  const nextStatus = VERIFICATION_STATUSES.NOT_VERIFIED;
  const nameMatchStatus = nameMatch.matched ? 'matched' : 'mismatch';

  const maskedId = maskIdNumber(extracted.rawIdNumber);
  const encName = encryptText(extracted.fullName);
  const encDob = encryptText(extracted.dateOfBirth);
  const encAddress = encryptText(extracted.address);
  const encIdNum = encryptText(extracted.rawIdNumber);
  const encDocBlob = encryptBuffer(fileBuffer);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  const diagnostics = {
    ocrConfidence: ocrResultData.confidence,
    charCount: ocrResultData.charCount,
    detectedFields: {
      fullName: Boolean(extracted.fullName),
      dateOfBirth: Boolean(extracted.dateOfBirth),
      address: Boolean(extracted.address),
      idNumber: Boolean(maskedId),
    },
    idFaceDetected: true,
    idFaceConfidence: idFaceCheck.confidence,
  };

  if (nameMatch.matched && idFaceCopy) {
    storeIdDescriptorInCache(userId, sha256, idFaceCopy);
  } else {
    clearUserIdDescriptorCache(userId);
  }
  if (idFaceCopy?.fill) idFaceCopy.fill(0);

  const conn = await pool.getConnection();
  let verificationId;
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query('SELECT id FROM identity_verifications WHERE user_id = ? LIMIT 1', [userId]);
    if (existing.length > 0) {
      verificationId = existing[0].id;
      await conn.query(
        `UPDATE identity_verifications
         SET verification_status = ?,
             id_type = ?,
             extracted_name_enc = ?,
             date_of_birth_enc = ?,
             address_enc = ?,
             masked_id_number = ?,
             protected_id_number_enc = ?,
             ocr_readability_status = 'readable',
             ocr_diagnostics = ?::jsonb,
             name_match_result = ?,
             name_match_score = ?,
             name_match_reason = ?,
             face_match_result = NULL,
             verification_date = NULL,
             reviewed_by = NULL,
             review_note = NULL,
             revoked_by = NULL,
             revoked_at = NULL,
             consent_given_at = NOW()
         WHERE id = ?`,
        [
          nextStatus,
          adapter.idType,
          encName,
          encDob,
          encAddress,
          maskedId,
          encIdNum,
          JSON.stringify(diagnostics),
          nameMatchStatus,
          nameMatch.score,
          nameMatch.reason,
          verificationId,
        ]
      );
      await conn.query('DELETE FROM identity_documents WHERE verification_id = ?', [verificationId]);
      await conn.query('DELETE FROM face_verification_results WHERE verification_id = ?', [verificationId]);
    } else {
      const [ins] = await conn.query(
        `INSERT INTO identity_verifications (
           user_id, verification_status, id_type,
           extracted_name_enc, date_of_birth_enc, address_enc,
           masked_id_number, protected_id_number_enc,
           ocr_readability_status, ocr_diagnostics,
           name_match_result, name_match_score, name_match_reason,
           consent_given_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'readable', ?::jsonb, ?, ?, ?, NOW())`,
        [
          userId,
          nextStatus,
          adapter.idType,
          encName,
          encDob,
          encAddress,
          maskedId,
          encIdNum,
          JSON.stringify(diagnostics),
          nameMatchStatus,
          nameMatch.score,
          nameMatch.reason,
        ]
      );
      verificationId = ins.insertId;
    }

    if (nameMatch.matched) {
      await conn.query(
        `INSERT INTO identity_documents (verification_id, document_type, mime_type, file_size_bytes, encrypted_blob, sha256_hash)
         VALUES (?, 'id_front', ?, ?, ?, ?)`,
        [verificationId, detectedMime || mimeType || 'image/jpeg', fileBuffer.length, encDocBlob, sha256]
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  if (nameMatch.matched) {
    ensureModelsLoaded().catch(() => {});
  }

  await logVerificationEvent({
    verificationId,
    targetUserId: userId,
    actorUserId: userId,
    actorRole: 'owner',
    action: 'OCR_PROCESSED',
    metadata: {
      idType: adapter.idType,
      nameMatchStatus,
      nameMatchScore: nameMatch.score,
      detectedFields: diagnostics.detectedFields,
    },
  });

  const summary = await getVerificationDetailsForUser(userId);
  return {
    ...summary,
    nameMatched: nameMatch.matched,
    canProceedToFace: nameMatch.matched,
  };
}

/**
 * Optional fallback when extracted OCR name differs slightly from account name:
 * allows owner to submit for admin review instead of automatic acceptance.
 */
async function requestNameMismatchReview({ userId, note = '' }) {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(
    'SELECT id, name_match_result FROM identity_verifications WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!rows.length || rows[0].name_match_result !== 'mismatch') {
    const err = new Error('No name mismatch record is available for review.');
    err.status = 400;
    throw err;
  }
  const cleanNote = String(note || '').trim().slice(0, 300) || null;
  await pool.query(
    `UPDATE identity_verifications
     SET name_match_result = 'pending_review',
         verification_status = 'not_verified',
         review_note = ?
     WHERE id = ?`,
    [cleanNote, rows[0].id]
  );
  await logVerificationEvent({
    verificationId: rows[0].id,
    targetUserId: userId,
    actorUserId: userId,
    actorRole: 'owner',
    action: 'USER_REQUESTED_NAME_REVIEW',
  });
  return getVerificationDetailsForUser(userId);
}

/**
 * Step 3–4: Compare live camera face capture strictly against uploaded ID photograph.
 * Discards raw captures and biometric descriptors immediately in memory.
 */
async function verifyLiveFace({ userId, liveImageBuffer = null, liveImageBuffers = null, poseChecks = {} }) {
  await ensureIdentityVerificationSchema();

  const candidateBuffers = (
    Array.isArray(liveImageBuffers) && liveImageBuffers.length
      ? liveImageBuffers
      : [liveImageBuffer]
  ).filter(Boolean);

  if (!candidateBuffers.length || candidateBuffers.some((b) => !hasValidImageMagicBytes(b))) {
    const err = new Error('Invalid camera capture format.');
    err.status = 400;
    throw err;
  }

  const [verifRows] = await pool.query(
    'SELECT * FROM identity_verifications WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!verifRows.length) {
    const err = new Error('Please upload and scan a supported government ID first.');
    err.status = 400;
    throw err;
  }

  const verif = verifRows[0];
  const allowedNameStates = new Set(['matched', 'admin_approved']);
  if (!allowedNameStates.has(verif.name_match_result)) {
    const err = new Error('ID name matching must pass (or be approved by an admin) before face verification.');
    err.status = 400;
    throw err;
  }

  const [docRows] = await pool.query(
    "SELECT encrypted_blob, sha256_hash FROM identity_documents WHERE verification_id = ? AND document_type = 'id_front' ORDER BY upload_date DESC, id DESC LIMIT 1",
    [verif.id]
  );
  if (!docRows.length) {
    const err = new Error('Uploaded ID photograph was not found. Please upload your ID again.');
    err.status = 400;
    throw err;
  }

  let idBuffer = null;
  let comparison = null;
  try {
    const cachedIdDescriptor = getCachedIdDescriptor(userId, docRows[0].sha256_hash);
    if (!cachedIdDescriptor) {
      idBuffer = decryptBuffer(docRows[0].encrypted_blob);
      if (!idBuffer) {
        const err = new Error('Stored ID image could not be decrypted. Please re-upload your ID.');
        err.status = 500;
        throw err;
      }
    }

    comparison = await compareIdAndLiveFace(idBuffer, candidateBuffers, FACE_MAX_DISTANCE, { cachedIdDescriptor });
  } finally {
    if (Buffer.isBuffer(idBuffer)) idBuffer.fill(0);
    for (const buf of candidateBuffers) {
      if (Buffer.isBuffer(buf)) buf.fill(0);
    }
  }

  const sanitizedPose = {
    center: Boolean(poseChecks.center),
    closer: Boolean(poseChecks.closer),
    farther: Boolean(poseChecks.farther),
    left: Boolean(poseChecks.left),
    right: Boolean(poseChecks.right),
    lightingOk: poseChecks.lightingOk !== false,
  };

  await pool.query(
    `INSERT INTO face_verification_results
       (verification_id, comparison_result, confidence_score, euclidean_distance, threshold_used, pose_checks, failure_reason)
     VALUES (?, ?, ?, ?, ?, ?::jsonb, ?)`,
    [
      verif.id,
      comparison.comparisonResult,
      comparison.similarityScore,
      comparison.distance,
      comparison.thresholdUsed,
      JSON.stringify(sanitizedPose),
      comparison.failureReason || null,
    ]
  );

  if (comparison.ok && comparison.matched) {
    clearUserIdDescriptorCache(userId);
    await pool.query(
      `UPDATE identity_verifications
       SET verification_status = 'verified',
           face_match_result = 'matched',
           verification_date = NOW(),
           revoked_by = NULL,
           revoked_at = NULL
       WHERE id = ?`,
      [verif.id]
    );
    await logVerificationEvent({
      verificationId: verif.id,
      targetUserId: userId,
      actorUserId: userId,
      actorRole: 'owner',
      action: 'VERIFIED',
      metadata: {
        distance: comparison.distance,
        similarityScore: comparison.similarityScore,
        thresholdUsed: comparison.thresholdUsed,
      },
    });
  } else {
    const faceStatus = comparison.comparisonResult === 'rejected' ? 'rejected_capture' : 'failed';
    await pool.query(
      `UPDATE identity_verifications
       SET verification_status = 'not_verified',
           face_match_result = ?
       WHERE id = ?`,
      [faceStatus, verif.id]
    );
    await logVerificationEvent({
      verificationId: verif.id,
      targetUserId: userId,
      actorUserId: userId,
      actorRole: 'owner',
      action: 'FACE_MATCH_ATTEMPT',
      metadata: {
        result: comparison.comparisonResult,
        distance: comparison.distance,
        thresholdUsed: comparison.thresholdUsed,
      },
    });
  }

  const summary = await getVerificationDetailsForUser(userId);
  return {
    ...summary,
    faceMatched: Boolean(comparison.ok && comparison.matched),
    comparison,
  };
}

/**
 * Remove / revoke verification and scrub sensitive documents & extracted PII.
 * When abandonOnly is true (e.g. closing an unfinished wizard), verified records are never touched.
 */
async function revokeAndPurgeVerification({ targetUserId, actorUserId, actorRole, note = null, abandonOnly = false }) {
  await ensureIdentityVerificationSchema();
  if (!abandonOnly) clearUserIdDescriptorCache(targetUserId);

  const conn = await pool.getConnection();
  let verificationId = null;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT id, verification_status FROM identity_verifications WHERE user_id = ? LIMIT 1',
      [targetUserId]
    );
    if (!rows.length) {
      await conn.rollback();
      return { existed: false, summary: await getVerificationDetailsForUser(targetUserId) };
    }
    if (abandonOnly && rows[0].verification_status === VERIFICATION_STATUSES.VERIFIED) {
      await conn.rollback();
      return { existed: false, summary: await getVerificationDetailsForUser(targetUserId) };
    }
    verificationId = rows[0].id;
    clearUserIdDescriptorCache(targetUserId);

    // Delete stored ID document images and face comparison results per retention policy
    await conn.query('DELETE FROM identity_documents WHERE verification_id = ?', [verificationId]);
    await conn.query('DELETE FROM face_verification_results WHERE verification_id = ?', [verificationId]);

    // Scrub encrypted PII fields and return status strictly to not_verified
    await conn.query(
      `UPDATE identity_verifications
       SET verification_status = 'not_verified',
           id_type = NULL,
           extracted_name_enc = NULL,
           date_of_birth_enc = NULL,
           address_enc = NULL,
           masked_id_number = NULL,
           protected_id_number_enc = NULL,
           ocr_readability_status = NULL,
           ocr_diagnostics = '{}'::jsonb,
           name_match_result = NULL,
           name_match_score = NULL,
           name_match_reason = NULL,
           face_match_result = NULL,
           verification_date = NULL,
           reviewed_by = NULL,
           review_note = ?,
           revoked_by = ?,
           revoked_at = ${abandonOnly ? 'NULL' : 'NOW()'}
       WHERE id = ?`,
      [
        abandonOnly ? null : (note ? String(note).trim().slice(0, 300) : null),
        abandonOnly ? null : actorUserId,
        verificationId,
      ]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  await logVerificationEvent({
    verificationId,
    targetUserId,
    actorUserId,
    actorRole,
    action: abandonOnly
      ? 'VERIFICATION_ABANDONED'
      : (actorRole === 'admin' ? 'ADMIN_REVOKED_VERIFICATION' : 'USER_REMOVED_VERIFICATION'),
  });

  return {
    existed: true,
    summary: await getVerificationDetailsForUser(targetUserId),
  };
}

/**
 * Admin: List verification statuses (non-PII summary list).
 */
async function listVerificationsForAdmin() {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(`
    SELECT
      iv.id,
      iv.user_id,
      u.name AS user_name,
      u.email AS user_email,
      u.role AS user_role,
      u.position AS user_position,
      iv.verification_status,
      iv.id_type,
      iv.name_match_result,
      iv.name_match_score,
      iv.face_match_result,
      iv.verification_date,
      iv.revoked_at,
      iv.updated_at
    FROM identity_verifications iv
    JOIN users u ON u.id = iv.user_id
    ORDER BY
      CASE WHEN iv.name_match_result = 'pending_review' THEN 0 ELSE 1 END,
      iv.updated_at DESC
  `);
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userName: r.user_name,
    userEmail: r.user_email,
    userRole: r.user_role,
    userPosition: r.user_position,
    status: normalizeBinaryStatus(r.verification_status),
    idType: r.id_type,
    idTypeLabel: getIdTypeLabel(r.id_type),
    nameMatchResult: r.name_match_result,
    nameMatchScore: r.name_match_score !== null ? Number(r.name_match_score) : null,
    faceMatchResult: r.face_match_result,
    verificationDate: r.verification_date,
    revokedAt: r.revoked_at,
    updatedAt: r.updated_at,
  }));
}

/**
 * Admin: Inspect user's verification details (logs access to identity_verification_logs).
 */
async function getAdminVerificationDetails({ targetUserId, adminUserId }) {
  await ensureIdentityVerificationSchema();
  const [userRows] = await pool.query(
    'SELECT id, name, email, role, position FROM users WHERE id = ? LIMIT 1',
    [targetUserId]
  );
  if (!userRows.length) {
    const err = new Error('User not found.');
    err.status = 404;
    throw err;
  }

  const summary = await getVerificationDetailsForUser(targetUserId);

  await logVerificationEvent({
    verificationId: summary.id || null,
    targetUserId,
    actorUserId: adminUserId,
    actorRole: 'admin',
    action: 'ADMIN_VIEWED_DETAILS',
    metadata: { status: summary.status },
  });

  const [logs] = await pool.query(
    `SELECT id, actor_user_id, actor_role, action, metadata, created_at
     FROM identity_verification_logs
     WHERE target_user_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 12`,
    [targetUserId]
  );

  return {
    user: userRows[0],
    verification: summary,
    accessLogs: logs,
  };
}

/**
 * Admin: Retrieve decrypted uploaded ID front image (logs document access).
 */
async function getAdminVerificationDocument({ targetUserId, adminUserId }) {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(
    `SELECT iv.id AS verification_id, d.mime_type, d.encrypted_blob
     FROM identity_verifications iv
     JOIN identity_documents d ON d.verification_id = iv.id
     WHERE iv.user_id = ? AND d.document_type = 'id_front'
     ORDER BY d.upload_date DESC, d.id DESC
     LIMIT 1`,
    [targetUserId]
  );
  if (!rows.length) {
    const err = new Error('No stored ID document found for this user.');
    err.status = 404;
    throw err;
  }

  const buffer = decryptBuffer(rows[0].encrypted_blob);
  if (!buffer) {
    const err = new Error('Unable to decrypt stored ID document.');
    err.status = 500;
    throw err;
  }

  await logVerificationEvent({
    verificationId: rows[0].verification_id,
    targetUserId,
    actorUserId: adminUserId,
    actorRole: 'admin',
    action: 'ADMIN_VIEWED_DOCUMENT',
  });

  return {
    mimeType: rows[0].mime_type || 'image/jpeg',
    buffer,
  };
}

/**
 * Admin: Approve or reject a name-mismatch review (approval advances to face verification, never skips face check).
 */
async function adminReviewNameMismatch({ targetUserId, adminUserId, decision, note = null }) {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(
    'SELECT id, name_match_result FROM identity_verifications WHERE user_id = ? LIMIT 1',
    [targetUserId]
  );
  if (!rows.length) {
    const err = new Error('No verification record found for this user.');
    err.status = 404;
    throw err;
  }

  const verif = rows[0];
  if (!['mismatch', 'pending_review'].includes(verif.name_match_result)) {
    const err = new Error('This verification record is not awaiting name mismatch review.');
    err.status = 400;
    throw err;
  }

  const approve = decision === 'approve';
  const nextStatus = VERIFICATION_STATUSES.NOT_VERIFIED;
  const nextNameResult = approve ? 'admin_approved' : 'rejected';
  const cleanNote = note ? String(note).trim().slice(0, 300) : null;

  await pool.query(
    `UPDATE identity_verifications
     SET verification_status = ?,
         name_match_result = ?,
         reviewed_by = ?,
         review_note = ?
     WHERE id = ?`,
    [nextStatus, nextNameResult, adminUserId, cleanNote, verif.id]
  );

  await logVerificationEvent({
    verificationId: verif.id,
    targetUserId,
    actorUserId: adminUserId,
    actorRole: 'admin',
    action: approve ? 'ADMIN_APPROVED_NAME_REVIEW' : 'ADMIN_REJECTED_REVIEW',
  });

  return getVerificationDetailsForUser(targetUserId);
}

/**
 * Step 3 helper: inspect a lightweight webcam frame in Node WASM without running neural nets in the browser.
 */
async function inspectLiveCameraFrame(frameBuffer, { skipLandmarks = false } = {}) {
  await ensureIdentityVerificationSchema();
  if (!hasValidImageMagicBytes(frameBuffer)) {
    const err = new Error('Invalid camera frame format.');
    err.status = 400;
    throw err;
  }
  try {
    return await inspectLiveFrame(frameBuffer, { skipLandmarks });
  } finally {
    if (Buffer.isBuffer(frameBuffer)) frameBuffer.fill(0);
  }
}

module.exports = {
  ensureIdentityVerificationSchema,
  warmVerificationEngines,
  getVerificationDetailsForUser,
  getVerifiedBadgesMap,
  processIdUpload,
  requestNameMismatchReview,
  inspectLiveCameraFrame,
  verifyLiveFace,
  revokeAndPurgeVerification,
  listVerificationsForAdmin,
  getAdminVerificationDetails,
  getAdminVerificationDocument,
  adminReviewNameMismatch,
};
