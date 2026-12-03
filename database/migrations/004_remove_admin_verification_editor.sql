-- ============================================
-- Migration 004: Remove Admin Verification Status Editor & Unused Audit Schema
-- Drops unused admin review/revocation columns, legacy intermediate states,
-- and the identity_verification_logs table (admins keep read-only summary inspection).
-- ============================================

BEGIN;

UPDATE identity_verifications
SET verification_status = 'not_verified'
WHERE verification_status <> 'verified';

ALTER TABLE identity_verifications
  DROP CONSTRAINT IF EXISTS identity_verifications_verification_status_check;

ALTER TABLE identity_verifications
  ADD CONSTRAINT identity_verifications_verification_status_check
  CHECK (verification_status IN ('not_verified', 'verified'));

ALTER TABLE identity_verifications
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS review_note,
  DROP COLUMN IF EXISTS revoked_by,
  DROP COLUMN IF EXISTS revoked_at;

DROP TABLE IF EXISTS identity_verification_logs CASCADE;

COMMIT;

