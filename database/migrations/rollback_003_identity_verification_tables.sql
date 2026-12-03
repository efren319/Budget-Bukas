-- ============================================
-- Rollback 003: Remove Optional Identity Verification Module Tables
-- Safe to run after academic defense; leaves all core PondoSync tables untouched.
-- ============================================

BEGIN;

DROP TRIGGER IF EXISTS trg_identity_verifications_updated_at ON identity_verifications;
DROP TABLE IF EXISTS identity_verification_logs CASCADE;
DROP TABLE IF EXISTS face_verification_results CASCADE;
DROP TABLE IF EXISTS identity_documents CASCADE;
DROP TABLE IF EXISTS identity_verifications CASCADE;

COMMIT;

