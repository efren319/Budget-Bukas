-- Migration: Create cash_flow_reports table for PondoSync Cash Flow Report Generator

CREATE TABLE IF NOT EXISTS cash_flow_reports (
  id SERIAL PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  report_date DATE NOT NULL,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL,
  event_filter VARCHAR(255) DEFAULT NULL,
  selected_transaction_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  selected_sections JSONB NOT NULL DEFAULT '{}'::jsonb,
  signatories JSONB NOT NULL DEFAULT '{}'::jsonb,
  financial_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  document_json JSONB NOT NULL,
  document_html TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_by_name VARCHAR(150) DEFAULT NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE cash_flow_reports ALTER COLUMN start_date DROP NOT NULL;
ALTER TABLE cash_flow_reports ALTER COLUMN end_date DROP NOT NULL;
ALTER TABLE cash_flow_reports ADD COLUMN IF NOT EXISTS selected_transaction_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_cash_flow_reports_status ON cash_flow_reports (status);
CREATE INDEX IF NOT EXISTS idx_cash_flow_reports_updated_at ON cash_flow_reports (updated_at DESC);

DROP TRIGGER IF EXISTS trg_cash_flow_reports_updated_at ON cash_flow_reports;
CREATE TRIGGER trg_cash_flow_reports_updated_at
BEFORE UPDATE ON cash_flow_reports
FOR EACH ROW
EXECUTE FUNCTION update_timestamp();

