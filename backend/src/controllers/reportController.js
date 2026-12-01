// ============================================
// Cash Flow Report Controller (Admin Only)
// Handles preview generation, draft/final CRUD persistence,
// and real DOCX / PDF document exports.
// ============================================
const { body, validationResult } = require('express-validator');
const pool = require('../config/db');
const {
  getReportMetadata,
  computeCashFlowSnapshot,
  buildCashFlowDocumentModel,
  renderDocumentJsonToHtml,
  sanitizeDocumentHtml,
} = require('../services/reportFinancialService');
const {
  exportReportToDocxBuffer,
  exportReportToPdfBuffer,
} = require('../services/reportExportService');

// Ensure cash_flow_reports schema exists automatically across all environments
async function ensureReportSchema() {
  try {
    await pool.query(`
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
      )
    `);
    await pool.query('ALTER TABLE cash_flow_reports ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(150) DEFAULT NULL');
    await pool.query("ALTER TABLE cash_flow_reports ADD COLUMN IF NOT EXISTS selected_transaction_ids JSONB NOT NULL DEFAULT '[]'::jsonb");
    await pool.query('ALTER TABLE cash_flow_reports ALTER COLUMN start_date DROP NOT NULL');
    await pool.query('ALTER TABLE cash_flow_reports ALTER COLUMN end_date DROP NOT NULL');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_cash_flow_reports_status ON cash_flow_reports (status)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_cash_flow_reports_updated_at ON cash_flow_reports (updated_at DESC)');
  } catch (err) {
    console.warn('Cash flow report schema check note:', err.message);
  }
}
const reportSchemaReady = ensureReportSchema();

async function resolveSafeUserId(rawUserId) {
  const numericId = parseInt(rawUserId, 10);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;
  try {
    const [rows] = await pool.query('SELECT id FROM users WHERE id = ? LIMIT 1', [numericId]);
    return rows.length > 0 ? numericId : null;
  } catch {
    return null;
  }
}

const previewValidation = [
  body('title').trim().notEmpty().withMessage('Report title is required').isLength({ max: 255 }),
  body('reportDate').isISO8601().withMessage('Valid report date required (YYYY-MM-DD)'),
  body('startDate').optional({ values: 'null' }).isISO8601().withMessage('Valid start date required (YYYY-MM-DD)'),
  body('endDate').optional({ values: 'null' }).isISO8601().withMessage('Valid end date required (YYYY-MM-DD)'),
];

const saveValidation = [
  body('title').trim().notEmpty().withMessage('Report title is required').isLength({ max: 255 }),
  body('reportDate').isISO8601().withMessage('Valid report date required (YYYY-MM-DD)'),
  body('startDate').optional({ values: 'null' }).isISO8601().withMessage('Valid start date required (YYYY-MM-DD)'),
  body('endDate').optional({ values: 'null' }).isISO8601().withMessage('Valid end date required (YYYY-MM-DD)'),
  body('status').optional().isIn(['draft', 'final']).withMessage('Status must be draft or final'),
  body('documentJson').custom((val) => {
    if (!val || typeof val !== 'object' || val.type !== 'doc' || !Array.isArray(val.content)) {
      throw new Error('Valid edited documentJson structure is required');
    }
    return true;
  }),
];

function safeFilename(title, ext) {
  const base = String(title || 'Cash_Flow_Statement')
    .replace(/[^a-zA-Z0-9\s\-_]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'Cash_Flow_Statement';
  return `${base}.${ext}`;
}

// GET /api/reports/metadata
async function getMetadata(req, res) {
  try {
    await reportSchemaReady;
    const data = await getReportMetadata();
    res.json({ success: true, data });
  } catch (error) {
    console.error('Report metadata error:', error);
    res.status(500).json({ success: false, message: 'Failed to load report configuration metadata.' });
  }
}

async function fetchSavedReportById(reportId) {
  const [rows] = await pool.query(`
    SELECT
      r.id,
      r.title,
      TO_CHAR(r.report_date, 'YYYY-MM-DD') AS report_date,
      TO_CHAR(r.start_date, 'YYYY-MM-DD') AS start_date,
      TO_CHAR(r.end_date, 'YYYY-MM-DD') AS end_date,
      r.event_filter,
      r.selected_transaction_ids,
      r.selected_sections,
      r.signatories,
      r.financial_snapshot,
      r.document_json,
      r.document_html,
      r.status,
      COALESCE(u.name, r.created_by_name, 'Administrator') AS created_by_name,
      r.created_at,
      r.updated_at
    FROM cash_flow_reports r
    LEFT JOIN users u ON u.id = r.created_by
    WHERE r.id = ?
    LIMIT 1
  `, [reportId]);
  return rows[0] || null;
}

// POST /api/reports/preview
async function generatePreview(req, res) {
  try {
    await reportSchemaReady;
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      title,
      reportDate,
      selectedTransactionIds = [],
      startDate = null,
      endDate = null,
      eventFilter = '',
      customGroupHeading = '',
      sections = {},
      signatories = {},
      cashReconciliation = {},
    } = req.body;

    if (startDate && endDate && startDate > endDate) {
      return res.status(400).json({ success: false, message: 'Start date cannot be after end date.' });
    }

    const hasIds = Array.isArray(selectedTransactionIds) && selectedTransactionIds.length > 0;
    if (!hasIds && (!startDate || !endDate)) {
      return res.status(400).json({ success: false, message: 'Please select at least one transaction from the database.' });
    }

    const financialSnapshot = await computeCashFlowSnapshot({
      selectedTransactionIds,
      startDate,
      endDate,
      eventFilter,
      customGroupHeading,
      cashReconciliation,
    });

    if (financialSnapshot.transactionCount === 0) {
      return res.status(400).json({ success: false, message: 'No matching database transactions were selected.' });
    }

    const documentJson = buildCashFlowDocumentModel({
      title,
      reportDate,
      customGroupHeading,
      sections,
      signatories,
      financial: financialSnapshot,
    });

    const documentHtml = renderDocumentJsonToHtml(documentJson);

    res.json({
      success: true,
      data: {
        title: title.trim(),
        reportDate,
        selectedTransactionIds: financialSnapshot.selectedTransactionIds,
        customGroupHeading: customGroupHeading || null,
        sections,
        signatories,
        financialSnapshot,
        documentJson,
        documentHtml,
      },
    });
  } catch (error) {
    console.error('Generate preview error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate cash flow report preview.' });
  }
}

// GET /api/reports
async function listReports(req, res) {
  try {
    await reportSchemaReady;
    const [rows] = await pool.query(`
      SELECT
        r.id,
        r.title,
        TO_CHAR(r.report_date, 'YYYY-MM-DD') AS report_date,
        TO_CHAR(r.start_date, 'YYYY-MM-DD') AS start_date,
        TO_CHAR(r.end_date, 'YYYY-MM-DD') AS end_date,
        r.event_filter,
        r.selected_transaction_ids,
        JSONB_ARRAY_LENGTH(COALESCE(r.selected_transaction_ids, '[]'::jsonb)) AS selected_count,
        r.status,
        COALESCE(u.name, r.created_by_name, 'Administrator') AS created_by_name,
        r.created_at,
        r.updated_at
      FROM cash_flow_reports r
      LEFT JOIN users u ON u.id = r.created_by
      ORDER BY r.updated_at DESC, r.id DESC
    `);

    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('List reports error:', error);
    res.status(500).json({ success: false, message: 'Failed to load saved reports.' });
  }
}

// GET /api/reports/:id
async function getReportById(req, res) {
  try {
    await reportSchemaReady;
    const reportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid report ID.' });
    }

    const row = await fetchSavedReportById(reportId);
    if (!row) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    res.json({ success: true, data: row });
  } catch (error) {
    console.error('Get report error:', error);
    res.status(500).json({ success: false, message: 'Failed to load report.' });
  }
}

// POST /api/reports
async function createReport(req, res) {
  try {
    await reportSchemaReady;
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      title,
      reportDate,
      selectedTransactionIds = [],
      startDate = null,
      endDate = null,
      eventFilter = null,
      sections = {},
      signatories = {},
      financialSnapshot = {},
      documentJson,
      documentHtml,
      status = 'draft',
    } = req.body;

    if (startDate && endDate && startDate > endDate) {
      return res.status(400).json({ success: false, message: 'Start date cannot be after end date.' });
    }

    const cleanIds = Array.isArray(selectedTransactionIds)
      ? selectedTransactionIds.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0)
      : (Array.isArray(financialSnapshot?.selectedTransactionIds) ? financialSnapshot.selectedTransactionIds : []);

    const safeHtml = sanitizeDocumentHtml(documentHtml || renderDocumentJsonToHtml(documentJson));
    const userId = await resolveSafeUserId(req.user.id);
    const actorName = req.user?.name || 'Administrator';

    const [insertRes] = await pool.query(`
      INSERT INTO cash_flow_reports (
        title, report_date, start_date, end_date, event_filter,
        selected_transaction_ids, selected_sections, signatories, financial_snapshot,
        document_json, document_html, status, created_by, created_by_name, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?, ?, ?, ?)
    `, [
      title.trim(),
      reportDate,
      startDate || financialSnapshot?.minSelectedDate || null,
      endDate || financialSnapshot?.maxSelectedDate || null,
      eventFilter || financialSnapshot?.customGroupHeading || null,
      JSON.stringify(cleanIds),
      JSON.stringify(sections || {}),
      JSON.stringify(signatories || {}),
      JSON.stringify(financialSnapshot || {}),
      JSON.stringify(documentJson),
      safeHtml,
      status,
      userId,
      actorName,
      userId,
    ]);

    const savedRow = await fetchSavedReportById(insertRes.insertId);
    res.status(201).json({
      success: true,
      message: status === 'final' ? 'Final report saved.' : 'Draft report saved.',
      data: savedRow,
    });
  } catch (error) {
    console.error('Create report error:', error);
    res.status(500).json({ success: false, message: 'Failed to save report.' });
  }
}

// PUT /api/reports/:id
async function updateReport(req, res) {
  try {
    await reportSchemaReady;
    const reportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid report ID.' });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const {
      title,
      reportDate,
      selectedTransactionIds = [],
      startDate = null,
      endDate = null,
      eventFilter = null,
      sections = {},
      signatories = {},
      financialSnapshot = {},
      documentJson,
      documentHtml,
      status = 'draft',
    } = req.body;

    if (startDate && endDate && startDate > endDate) {
      return res.status(400).json({ success: false, message: 'Start date cannot be after end date.' });
    }

    const cleanIds = Array.isArray(selectedTransactionIds)
      ? selectedTransactionIds.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0)
      : (Array.isArray(financialSnapshot?.selectedTransactionIds) ? financialSnapshot.selectedTransactionIds : []);

    const safeHtml = sanitizeDocumentHtml(documentHtml || renderDocumentJsonToHtml(documentJson));
    const userId = await resolveSafeUserId(req.user.id);

    const [result] = await pool.query(`
      UPDATE cash_flow_reports
      SET
        title = ?,
        report_date = ?,
        start_date = ?,
        end_date = ?,
        event_filter = ?,
        selected_transaction_ids = ?::jsonb,
        selected_sections = ?::jsonb,
        signatories = ?::jsonb,
        financial_snapshot = ?::jsonb,
        document_json = ?::jsonb,
        document_html = ?,
        status = ?,
        updated_by = ?,
        updated_at = NOW()
      WHERE id = ?
    `, [
      title.trim(),
      reportDate,
      startDate || financialSnapshot?.minSelectedDate || null,
      endDate || financialSnapshot?.maxSelectedDate || null,
      eventFilter || financialSnapshot?.customGroupHeading || null,
      JSON.stringify(cleanIds),
      JSON.stringify(sections || {}),
      JSON.stringify(signatories || {}),
      JSON.stringify(financialSnapshot || {}),
      JSON.stringify(documentJson),
      safeHtml,
      status,
      userId,
      reportId,
    ]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    const updatedRow = await fetchSavedReportById(reportId);
    res.json({
      success: true,
      message: status === 'final' ? 'Final report updated.' : 'Draft saved.',
      data: updatedRow,
    });
  } catch (error) {
    console.error('Update report error:', error);
    res.status(500).json({ success: false, message: 'Failed to update report.' });
  }
}

// DELETE /api/reports/:id
async function deleteReport(req, res) {
  try {
    await reportSchemaReady;
    const reportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid report ID.' });
    }

    const [result] = await pool.query('DELETE FROM cash_flow_reports WHERE id = ?', [reportId]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    res.json({ success: true, message: 'Report deleted.' });
  } catch (error) {
    console.error('Delete report error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete report.' });
  }
}

// POST /api/reports/export/docx
async function exportLiveDocx(req, res) {
  try {
    const { title, documentJson } = req.body || {};
    if (!documentJson || documentJson.type !== 'doc' || !Array.isArray(documentJson.content)) {
      return res.status(400).json({ success: false, message: 'Valid documentJson is required for DOCX export.' });
    }

    const buffer = await exportReportToDocxBuffer({ title, docJson: documentJson });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(title, 'docx')}"`);
    res.send(buffer);
  } catch (error) {
    console.error('DOCX export error:', error);
    res.status(500).json({ success: false, message: 'Failed to export DOCX file.' });
  }
}

// GET /api/reports/:id/export/docx
async function exportSavedDocx(req, res) {
  try {
    await reportSchemaReady;
    const reportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid report ID.' });
    }
    const [rows] = await pool.query('SELECT title, document_json FROM cash_flow_reports WHERE id = ? LIMIT 1', [reportId]);
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }
    const buffer = await exportReportToDocxBuffer({ title: rows[0].title, docJson: rows[0].document_json });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(rows[0].title, 'docx')}"`);
    res.send(buffer);
  } catch (error) {
    console.error('Saved DOCX export error:', error);
    res.status(500).json({ success: false, message: 'Failed to export DOCX file.' });
  }
}

// POST /api/reports/export/pdf
async function exportLivePdf(req, res) {
  try {
    const { title, documentJson } = req.body || {};
    if (!documentJson || documentJson.type !== 'doc' || !Array.isArray(documentJson.content)) {
      return res.status(400).json({ success: false, message: 'Valid documentJson is required for PDF export.' });
    }

    const buffer = await exportReportToPdfBuffer({ title, docJson: documentJson });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(title, 'pdf')}"`);
    res.send(buffer);
  } catch (error) {
    console.error('PDF export error:', error);
    res.status(500).json({ success: false, message: 'Failed to export PDF file.' });
  }
}

// GET /api/reports/:id/export/pdf
async function exportSavedPdf(req, res) {
  try {
    await reportSchemaReady;
    const reportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid report ID.' });
    }
    const [rows] = await pool.query('SELECT title, document_json FROM cash_flow_reports WHERE id = ? LIMIT 1', [reportId]);
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }
    const buffer = await exportReportToPdfBuffer({ title: rows[0].title, docJson: rows[0].document_json });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(rows[0].title, 'pdf')}"`);
    res.send(buffer);
  } catch (error) {
    console.error('Saved PDF export error:', error);
    res.status(500).json({ success: false, message: 'Failed to export PDF file.' });
  }
}

module.exports = {
  previewValidation,
  saveValidation,
  getMetadata,
  generatePreview,
  listReports,
  getReportById,
  createReport,
  updateReport,
  deleteReport,
  exportLiveDocx,
  exportSavedDocx,
  exportLivePdf,
  exportSavedPdf,
};

