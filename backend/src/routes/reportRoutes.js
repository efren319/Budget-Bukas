// ============================================
// Cash Flow Report Routes (Admin Only)
// All routes require valid JWT + admin role.
// ============================================
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const adminOnly = require('../middleware/adminOnly');
const {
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
} = require('../controllers/reportController');

// Enforce admin-only access on every report endpoint
router.use(auth);
router.use(adminOnly);

router.get('/metadata', getMetadata);
router.post('/preview', previewValidation, generatePreview);
router.post('/export/docx', exportLiveDocx);
router.post('/export/pdf', exportLivePdf);

router.get('/', listReports);
router.get('/:id', getReportById);
router.get('/:id/export/docx', exportSavedDocx);
router.get('/:id/export/pdf', exportSavedPdf);
router.post('/', saveValidation, createReport);
router.put('/:id', saveValidation, updateReport);
router.delete('/:id', deleteReport);

module.exports = router;

