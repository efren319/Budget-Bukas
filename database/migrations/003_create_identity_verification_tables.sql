-- ============================================
-- Migration 003: Optional Identity Verification Module (PostgreSQL / Neon)
-- Detachable tables — does NOT modify core financial or users tables.
-- Rollback: database/migrations/rollback_003_identity_verification_tables.sql
-- ============================================

BEGIN;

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
);

CREATE INDEX IF NOT EXISTS idx_iv_user_id ON identity_verifications (user_id);
CREATE INDEX IF NOT EXISTS idx_iv_status ON identity_verifications (verification_status);

CREATE TABLE IF NOT EXISTS identity_documents (
  id SERIAL PRIMARY KEY,
  verification_id INT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
  document_type VARCHAR(50) NOT NULL DEFAULT 'id_front',
  mime_type VARCHAR(80) NOT NULL,
  file_size_bytes INT NOT NULL,
  encrypted_blob TEXT NOT NULL,
  sha256_hash VARCHAR(64) NOT NULL,
  upload_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_iv_docs_verification_id ON identity_documents (verification_id);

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
);

CREATE INDEX IF NOT EXISTS idx_iv_face_verification_id ON face_verification_results (verification_id);

CREATE TABLE IF NOT EXISTS identity_verification_logs (
  id SERIAL PRIMARY KEY,
  verification_id INT REFERENCES identity_verifications(id) ON DELETE SET NULL,
  target_user_id INT,
  actor_user_id INT,
  actor_role VARCHAR(20),
  action VARCHAR(64) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_iv_logs_target_user ON identity_verification_logs (target_user_id);
CREATE INDEX IF NOT EXISTS idx_iv_logs_created_at ON identity_verification_logs (created_at DESC);

DROP TRIGGER IF EXISTS trg_identity_verifications_updated_at ON identity_verifications;
CREATE TRIGGER trg_identity_verifications_updated_at
BEFORE UPDATE ON identity_verifications
FOR EACH ROW
EXECUTE FUNCTION update_timestamp();

COMMIT;

