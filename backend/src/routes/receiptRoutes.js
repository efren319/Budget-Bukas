// ============================================
// Receipt Routes
// ============================================
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const requireRole = require('../middleware/roleCheck');
const {
  upload, uploadReceipt, getAll, getThumbnail, getOne
} = require('../controllers/receiptController');

// Upload receipt and link to transaction (admins only)
router.post('/upload', auth, requireRole('admin'), upload.single('receipt'), uploadReceipt);

// View receipts (any authenticated user)
router.get('/', auth, getAll);
router.get('/:id/thumbnail', auth, getThumbnail);
router.get('/:id', auth, getOne);

module.exports = router;
