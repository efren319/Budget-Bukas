-- ============================================
-- Migration 001: Separate Income Category & Description
-- Idempotent PostgreSQL migration (safe to run multiple times)
-- Only splits unmigrated records (description IS NULL) that contain ' — '
-- ============================================

BEGIN;

ALTER TABLE income ADD COLUMN IF NOT EXISTS description TEXT;
CREATE INDEX IF NOT EXISTS idx_income_source ON income(source);

UPDATE income
SET
  source = BTRIM(SPLIT_PART(source, ' — ', 1)),
  description = BTRIM(SUBSTRING(source FROM POSITION(' — ' IN source) + 3))
WHERE description IS NULL
  AND POSITION(' — ' IN source) > 0
  AND LENGTH(BTRIM(SPLIT_PART(source, ' — ', 1))) > 0
  AND LENGTH(BTRIM(SUBSTRING(source FROM POSITION(' — ' IN source) + 3))) > 0;

COMMIT;

