// ============================================
// Express App Configuration (v2.1)
// ============================================
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');

const app = express();

// Security middleware
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS — allow env-based frontend origin in production
const corsOptions = {
  origin: '*',
  credentials: true
};
app.use(cors(corsOptions));

// Body parsing
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Serve static frontend files (public/ for HTML + assets, src/ for CSS + JS)
app.use(express.static(path.join(__dirname, '../../frontend/public')));

// Health & pre-warm endpoint (wakes API process + PostgreSQL pool together)
app.get('/api/health', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const pool = require('./config/db');
    await pool.query('SELECT 1');
    res.json({ success: true, status: 'ok' });
  } catch (error) {
    res.status(503).json({ success: false, status: 'degraded' });
  }
});

const ensureTransactionCreatorSnapshot = require('./migrations/transactionCreatorSnapshot');
app.use('/api', async (req, res, next) => {
  try {
    await ensureTransactionCreatorSnapshot();
    next();
  } catch (error) {
    next(error);
  }
});

// API Routes
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/transactions', require('./routes/transactionRoutes'));
app.use('/api/receipts', require('./routes/receiptRoutes'));
app.use('/api/chatbot', require('./routes/chatbotRoutes'));
app.use('/api/reports', require('./routes/reportRoutes'));

// [OPTIONAL MODULE: Identity Verification — remove this block to detach backend routes]
if (String(process.env.IDENTITY_VERIFICATION_ENABLED ?? 'true').trim().toLowerCase() !== 'false') {
  app.use('/api/identity-verification', require('./modules/identityVerification/routes/identityVerificationRoutes'));
} else {
  app.get('/api/identity-verification/config', (req, res) => {
    res.json({ success: true, enabled: false });
  });
}

// Serve dashboard for SPA routes
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '../../frontend/public/dashboard.html'));
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Server Error:', err);

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'Invalid JSON.' });
  }

  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, message: 'File too large. Max 5MB.' });
  }

  res.status(500).json({ success: false, message: 'Internal server error.' });
});

module.exports = app;
