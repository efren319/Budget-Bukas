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
  FACE_MATCH_THRESHOLD,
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
  normalizeClientOcrPayload,
} = require('../adapters/sharedOcrParser');
const {
  isGeminiVisionConfigured,
  extractIdWithGeminiVision,
} = require('../adapters/geminiVisionIdExtractor');
const { getAdapter } = require('../adapters/idAdapterRegistry');
const {
  inspectLiveFrame,
  compareIdAndLiveFace,
} = require('./faceMatchingService');

let schemaReadyPromise = null;

function warmOcrEngine() {
  if (!isIdentityVerificationEnabled()) return;
  warmOcrWorker().catch(() => {});
}

if (typeof pool.on === 'function' && !pool.__ivErrBound) {
  pool.__ivErrBound = true;
  pool.on('error', (err) => {
    console.warn('[IdentityVerification] Idle DB connection recycled:', err.message);
  });
}

/**
 * Idempotently ensure optional identity verification tables exist and strip legacy admin-editor schema.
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
          CHECK (verification_status IN ('not_verified', 'verified')),
        id_type VARCHAR(50) DEFAULT NULL,
        extracted_name_enc TEXT DEFAULT NULL,
        date_of_birth_enc TEXT DEFAULT NULL,
        expiration_date_enc TEXT DEFAULT NULL,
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
        consent_given_at TIMESTAMP DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_user_id ON identity_verifications (user_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_iv_status ON identity_verifications (verification_status)');
    await pool.query('ALTER TABLE identity_verifications ADD COLUMN IF NOT EXISTS expiration_date_enc TEXT DEFAULT NULL');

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

    // Upgrade existing installations cleanly: remove legacy admin-review/revocation columns and logs table
    const [legacyMeta] = await pool.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'identity_verifications'
            AND column_name IN ('reviewed_by', 'review_note', 'revoked_by', 'revoked_at')
        ) AS has_legacy_cols,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'identity_verification_logs'
        ) AS has_logs_table,
        EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'identity_verifications'::regclass
            AND conname = 'identity_verifications_verification_status_check'
            AND pg_get_constraintdef(oid) LIKE '%revoked%'
        ) AS has_legacy_status_check
    `);
    const meta = legacyMeta?.[0];
    if (meta?.has_legacy_status_check) {
      await pool.query("UPDATE identity_verifications SET verification_status = 'not_verified' WHERE verification_status <> 'verified'");
      await pool.query('ALTER TABLE identity_verifications DROP CONSTRAINT IF EXISTS identity_verifications_verification_status_check');
      await pool.query("ALTER TABLE identity_verifications ADD CONSTRAINT identity_verifications_verification_status_check CHECK (verification_status IN ('not_verified', 'verified'))");
    }
    if (meta?.has_legacy_cols) {
      await pool.query('ALTER TABLE identity_verifications DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS review_note, DROP COLUMN IF EXISTS revoked_by, DROP COLUMN IF EXISTS revoked_at');
    }
    if (meta?.has_logs_table) {
      await pool.query('DROP TABLE IF EXISTS identity_verification_logs CASCADE');
    }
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
      expirationDate: null,
      calculatedAge: null,
      address: null,
      maskedIdNumber: null,
      nameMatchResult: null,
      nameMatchScore: null,
      nameMatchReason: null,
      faceMatchResult: null,
      faceComparison: null,
      verificationDate: null,
      hasDocument: false,
      disclaimer: DISCLAIMER_TEXT,
      privacyNotice: PRIVACY_NOTICE,
    };
  }

  const dob = decryptText(row.date_of_birth_enc);
  const expirationDate = decryptText(row.expiration_date_enc);
  return {
    id: row.id,
    userId: row.user_id,
    status: normalizeBinaryStatus(row.verification_status),
    idType: row.id_type,
    idTypeLabel: getIdTypeLabel(row.id_type),
    extractedName: decryptText(row.extracted_name_enc),
    dateOfBirth: dob,
    expirationDate,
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
    verificationDate: row.verification_date_only || row.verification_date || null,
    hasDocument: Boolean(hasDocument),
    disclaimer: DISCLAIMER_TEXT,
    privacyNotice: PRIVACY_NOTICE,
  };
}

async function getVerificationDetailsForUser(userId) {
  await ensureIdentityVerificationSchema();
  const [rows] = await pool.query(
    'SELECT *, verification_date::date AS verification_date_only FROM identity_verifications WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!rows || rows.length === 0) {
    return formatVerificationSummary(null, null, false);
  }
  const verif = rows[0];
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
    SELECT user_id, verification_date::date AS verification_date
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
 * Step 1–2: Validate consent and image readability, extract ID fields, and match the account name.
 */
async function processIdUpload({ userId, accountName, idType, fileBuffer, mimeType, consent, clientOcr = null }) {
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

  const hasClientOcr = Boolean(
    clientOcr &&
    (typeof clientOcr === 'object' || (typeof clientOcr === 'string' && clientOcr.trim().length > 0))
  );
  let ocrResultData = hasClientOcr ? normalizeClientOcrPayload(clientOcr) : null;
  if (hasClientOcr && !ocrResultData) {
    const err = new Error('Invalid browser OCR payload. Please try scanning the ID again.');
    err.status = 400;
    throw err;
  }

  let parsed = null;
  if (!ocrResultData && isGeminiVisionConfigured()) {
    const visionResult = await extractIdWithGeminiVision(fileBuffer, adapter.idType);
    if (visionResult && visionResult.parsed) {
      if (visionResult.parsed.unsupportedLabel) {
        const err = new Error(
          `Unsupported ID detected (${visionResult.parsed.unsupportedLabel}). Currently, only Philippine National ID (PhilSys ID) and Philippine Driver's License are supported.`
        );
        err.status = 422;
        throw err;
      }
      if (visionResult.parsed.unreadable) {
        const err = new Error(
          'Could not read sufficient text from the uploaded ID image. Please ensure the front of the ID is clear, flat, and well-lit.'
        );
        err.status = 422;
        throw err;
      }
      if (!visionResult.parsed.ok) {
        const err = new Error(visionResult.parsed.message);
        err.status = 422;
        throw err;
      }
      parsed = visionResult.parsed;
      ocrResultData = {
        confidence: visionResult.confidence,
        charCount: visionResult.charCount,
        ocrSource: 'gemini-vision',
      };
    } else if (process.env.NODE_ENV === 'production' || process.env.RENDER) {
      const err = new Error('ID scanner service is temporarily busy. Switching to backup scanner...');
      err.status = 503;
      throw err;
    }
  }

  if (!parsed) {
    if (!ocrResultData) {
      ocrResultData = await runTesseractOcr(fileBuffer, { adapter, accountName });
    }
    if (ocrResultData.charCount < 12) {
      const err = new Error(
        'Could not read sufficient text from the uploaded ID image. Please ensure the front of the ID is clear, flat, and well-lit.'
      );
      err.status = 422;
      throw err;
    }

    const unsupportedDoc = detectUnsupportedDocument(ocrResultData.text);
    if (unsupportedDoc) {
      const err = new Error(
        `Unsupported ID detected (${unsupportedDoc}). Currently, only Philippine National ID (PhilSys ID) and Philippine Driver's License are supported.`
      );
      err.status = 422;
      throw err;
    }

    parsed = adapter.parse(ocrResultData);
    if (!parsed.ok) {
      const err = new Error(parsed.message);
      err.status = 422;
      throw err;
    }
  }
  const extracted = parsed.extracted || {};

  const requiredFields = [
    ['fullName', 'full name'],
    ['dateOfBirth', 'date of birth'],
    ['address', 'address'],
    ['rawIdNumber', 'ID number'],
  ];
  if (idType === 'drivers_license') requiredFields.push(['expirationDate', 'expiration date']);

  const missingFields = requiredFields
    .filter(([field]) => !extracted[field])
    .map(([, label]) => label);
  if (extracted.rawIdNumber && !maskIdNumber(extracted.rawIdNumber)) {
    missingFields.push('complete ID number');
  }
  if (missingFields.length) {
    if (missingFields.length === 1 && missingFields[0] === 'ID number') {
      const err = new Error(
        'Could not recognize the ID number. Make sure the complete number is inside the crop and the correct ID type is selected, then scan again.'
      );
      err.status = 422;
      throw err;
    }
    const err = new Error(
      `Could not read the ${missingFields.join(', ')} from this ID. Check the crop, lighting, and focus, then scan again.`
    );
    err.status = 422;
    throw err;
  }

  const nameMatch = compareAccountNames(accountName, extracted.fullName);

  const nextStatus = VERIFICATION_STATUSES.NOT_VERIFIED;
  const nameMatchStatus = nameMatch.matched ? 'matched' : 'mismatch';

  const maskedId = maskIdNumber(extracted.rawIdNumber);
  const encName = encryptText(extracted.fullName);
  const encDob = encryptText(extracted.dateOfBirth);
  const encExpirationDate = encryptText(extracted.expirationDate);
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
      expirationDate: Boolean(extracted.expirationDate),
      address: Boolean(extracted.address),
      idNumber: Boolean(maskedId),
    },
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const conn = await pool.getConnection();
    let releaseErr;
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
               expiration_date_enc = ?,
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
               consent_given_at = NOW()
           WHERE id = ?`,
          [
            nextStatus,
            adapter.idType,
            encName,
            encDob,
            encExpirationDate,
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
             extracted_name_enc, date_of_birth_enc, expiration_date_enc, address_enc,
             masked_id_number, protected_id_number_enc,
             ocr_readability_status, ocr_diagnostics,
             name_match_result, name_match_score, name_match_reason,
             consent_given_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'readable', ?::jsonb, ?, ?, ?, NOW())`,
          [
            userId,
            nextStatus,
            adapter.idType,
            encName,
            encDob,
            encExpirationDate,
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
      break;
    } catch (err) {
      const transient = typeof pool.isTransientConnectionError === 'function' && pool.isTransientConnectionError(err);
      if (transient) releaseErr = err;
      await conn.rollback();
      if (transient && attempt === 0) continue;
      throw err;
    } finally {
      conn.release(releaseErr);
    }
  }

  const summary = await getVerificationDetailsForUser(userId);
  return {
    ...summary,
    nameMatched: nameMatch.matched,
    canProceedToFace: nameMatch.matched,
  };
}

async function validateFacePoseCaptures(candidateBuffers) {
  const expectedCaptureCount = 5;
  if (candidateBuffers.length !== expectedCaptureCount) {
    const err = new Error('Please repeat face capture so all five guided camera views can be checked.');
    err.status = 422;
    throw err;
  }

  const captureNames = ['straight-ahead', 'closer', 'farther', 'first turn', 'second turn'];
  const observations = [];
  for (let index = 0; index < candidateBuffers.length; index += 1) {
    // Distance views only check face size & lighting, so skip 68-landmark detection on closer/farther
    const skipLandmarks = index === 1 || index === 2;
    const observation = await inspectLiveFrame(candidateBuffers[index], { resizeWidth: 224, skipLandmarks });
    const captureName = captureNames[index];
    let message = '';

    if (!observation.lightingOk) {
      message = `The ${captureName} camera view is too dark. Move to brighter lighting and repeat face capture.`;
    } else if (observation.faceCount > 1) {
      message = `More than one face was visible in the ${captureName} camera view. Make sure only you are in frame and try again.`;
    } else if (!observation.valid || observation.faceCount !== 1) {
      message = `A clear face was not detected in the ${captureName} camera view. Keep your full face in frame and try again.`;
    }

    if (message) {
      const err = new Error(message);
      err.status = 422;
      throw err;
    }
    observations.push(observation);
  }

  const [center, closer, farther, firstTurn, secondTurn] = observations;
  if (center.yawRatio < 0.42 || center.yawRatio > 0.58) {
    const err = new Error('The straight-ahead camera view was not clear. Please repeat face capture.');
    err.status = 422;
    throw err;
  }
  if (closer.faceRatio < center.faceRatio + 0.04) {
    const err = new Error('The closer view did not show enough movement. Move toward the camera and hold your position.');
    err.status = 422;
    throw err;
  }
  if (farther.faceRatio > closer.faceRatio - 0.05) {
    const err = new Error('The farther view did not show enough movement. Move away from the camera and hold your position.');
    err.status = 422;
    throw err;
  }
  if (farther.faceRatio > center.faceRatio + 0.12) {
    const err = new Error('Move back closer to your starting distance for the farther view, then hold still.');
    err.status = 422;
    throw err;
  }

  const turnOffsets = [firstTurn.yawRatio - center.yawRatio, secondTurn.yawRatio - center.yawRatio];
  if (Math.max(...turnOffsets) < 0.07 || Math.min(...turnOffsets) > -0.07) {
    const err = new Error('Both side views were not detected. Turn your face in each direction and try again.');
    err.status = 422;
    throw err;
  }

  return {
    serverValidated: true,
    center: true,
    closer: true,
    farther: true,
    left: true,
    right: true,
    lightingOk: true,
  };
}

/**
 * Check all five guided camera views on the server, then compare the center view with the ID photo.
 * Raw camera captures are cleared from memory when the request finishes.
 */
async function verifyLiveFace({ userId, liveImageBuffer = null, liveImageBuffers = null }) {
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
  if (verif.verification_status === VERIFICATION_STATUSES.VERIFIED) {
    const err = new Error('This account is already verified. Remove the current verification before starting again.');
    err.status = 409;
    throw err;
  }
  if (verif.name_match_result !== 'matched') {
    const err = new Error('ID name matching must pass before face verification.');
    err.status = 400;
    throw err;
  }

  const [docRows] = await pool.query(
    "SELECT encrypted_blob FROM identity_documents WHERE verification_id = ? AND document_type = 'id_front' ORDER BY upload_date DESC, id DESC LIMIT 1",
    [verif.id]
  );
  if (!docRows.length) {
    const err = new Error('Uploaded ID photograph was not found. Please upload your ID again.');
    err.status = 400;
    throw err;
  }

  let idBuffer = null;
  let comparison = null;
  let verifiedPoseChecks = null;
  try {
    idBuffer = decryptBuffer(docRows[0].encrypted_blob);
    if (!idBuffer) {
      const err = new Error('Stored ID image could not be decrypted. Please re-upload your ID.');
      err.status = 500;
      throw err;
    }

    verifiedPoseChecks = await validateFacePoseCaptures(candidateBuffers);
    comparison = await compareIdAndLiveFace(idBuffer, candidateBuffers, FACE_MATCH_THRESHOLD);
  } finally {
    if (Buffer.isBuffer(idBuffer)) idBuffer.fill(0);
    for (const buf of candidateBuffers) {
      if (Buffer.isBuffer(buf)) buf.fill(0);
    }
  }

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
      JSON.stringify(verifiedPoseChecks),
      comparison.failureReason || null,
    ]
  );

  if (comparison.ok && comparison.matched) {
    await pool.query(
      `UPDATE identity_verifications
       SET verification_status = 'not_verified',
           face_match_result = 'matched',
           verification_date = NULL
       WHERE id = ?`,
      [verif.id]
    );
  } else {
    const faceStatus = comparison.comparisonResult === 'rejected' ? 'rejected_capture' : 'failed';
    await pool.query(
      `UPDATE identity_verifications
       SET verification_status = 'not_verified',
           face_match_result = ?
       WHERE id = ?`,
      [faceStatus, verif.id]
    );
  }

  const summary = await getVerificationDetailsForUser(userId);
  return {
    ...summary,
    faceMatched: Boolean(comparison.ok && comparison.matched),
    comparison,
  };
}

/** Mark a verification complete only after the owner reviews the extracted details and submits. */
async function finalizeVerificationForUser({ userId }) {
  await ensureIdentityVerificationSchema();

  const conn = await pool.getConnection();
  let verificationId = null;
  try {
    await conn.beginTransaction();

    const [verificationRows] = await conn.query(
      'SELECT * FROM identity_verifications WHERE user_id = ? FOR UPDATE',
      [userId]
    );
    if (!verificationRows.length) {
      const err = new Error('Please upload and scan your ID first.');
      err.status = 400;
      throw err;
    }

    const verification = verificationRows[0];
    verificationId = verification.id;
    if (verification.verification_status === VERIFICATION_STATUSES.VERIFIED) {
      await conn.rollback();
      return getVerificationDetailsForUser(userId);
    }
    const [faceRows] = await conn.query(
      'SELECT comparison_result, pose_checks FROM face_verification_results WHERE verification_id = ? ORDER BY verification_timestamp DESC, id DESC LIMIT 1',
      [verificationId]
    );
    const [documentRows] = await conn.query(
      "SELECT id FROM identity_documents WHERE verification_id = ? AND document_type = 'id_front' LIMIT 1",
      [verificationId]
    );

    const poseChecks = faceRows[0]?.pose_checks || {};
    const recordedPoses = typeof poseChecks === 'string' ? JSON.parse(poseChecks) : poseChecks;
    const completeDetails = Boolean(
      verification.extracted_name_enc &&
      verification.date_of_birth_enc &&
      verification.address_enc &&
      verification.protected_id_number_enc &&
      verification.masked_id_number &&
      (verification.id_type !== 'drivers_license' || verification.expiration_date_enc)
    );
    const completeFaceCheck = Boolean(
      faceRows[0]?.comparison_result === 'passed' &&
      recordedPoses.serverValidated === true &&
      recordedPoses.center && recordedPoses.closer && recordedPoses.farther &&
      recordedPoses.left && recordedPoses.right && recordedPoses.lightingOk
    );

    if (
      verification.name_match_result !== 'matched' ||
      !verification.consent_given_at ||
      !completeDetails ||
      !documentRows.length ||
      verification.face_match_result !== 'matched' ||
      !completeFaceCheck
    ) {
      const err = new Error('The ID details or face check are incomplete. Please review the scan and repeat face capture if needed.');
      err.status = 400;
      throw err;
    }

    await conn.query(
      `UPDATE identity_verifications
       SET verification_status = 'verified', verification_date = NOW()
       WHERE id = ?`,
      [verificationId]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  return getVerificationDetailsForUser(userId);
}

/**
 * Remove owner's verification (or abandon an unfinished draft) and scrub sensitive documents & PII.
 * When abandonOnly is true, verified records are never modified.
 */
async function removeVerificationForUser({ userId, abandonOnly = false }) {
  await ensureIdentityVerificationSchema();

  const conn = await pool.getConnection();
  let verificationId = null;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT id, verification_status FROM identity_verifications WHERE user_id = ? LIMIT 1',
      [userId]
    );
    if (!rows.length) {
      await conn.rollback();
      return { existed: false, summary: await getVerificationDetailsForUser(userId) };
    }
    if (abandonOnly && rows[0].verification_status === VERIFICATION_STATUSES.VERIFIED) {
      await conn.rollback();
      return { existed: false, summary: await getVerificationDetailsForUser(userId) };
    }
    verificationId = rows[0].id;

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
           expiration_date_enc = NULL,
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
           consent_given_at = NULL
       WHERE id = ?`,
      [verificationId]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  return {
    existed: true,
    summary: await getVerificationDetailsForUser(userId),
  };
}

/**
 * Admin (read-only): View another user's verification details using the same summary fields as the owner.
 */
async function getAdminVerificationDetails({ targetUserId }) {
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
  return {
    user: userRows[0],
    verification: summary,
  };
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
  warmOcrEngine,
  getVerificationDetailsForUser,
  getVerifiedBadgesMap,
  processIdUpload,
  inspectLiveCameraFrame,
  verifyLiveFace,
  finalizeVerificationForUser,
  removeVerificationForUser,
  getAdminVerificationDetails,
};
