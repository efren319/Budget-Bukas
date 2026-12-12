// ============================================
// PondoSync — Cash Flow Report Generator & Live Preview Module (Admin Only)
// Guided 3-Step Workflow + Real-Time JPCS Folio Preview:
//   Step 1) Select Transactions
//   Step 2) Report Details & Signatories
//   Step 3) Edit & Export (Folio Tiptap Editor + Save / DOCX / PDF / Print)
// Plus dedicated Saved Reports section below.
// ============================================
(function () {
  'use strict';

  const DEFAULT_TITLE = 'JPCS Lipa Chapter Statement of Cash Flow';
  const PAPER_SPECS = {
    folio: {
      id: 'folio',
      label: 'Folio (8.5" × 13")',
      shortLabel: 'Folio',
      widthPx: 816,
      heightPx: 1248,
      headerPx: 226,
      footerPx: 96,
      budgetPx: 868,
      printCss: '@page { size: 8.5in 13in; margin: 0; } @media print { #cf-stage-edit .cf-doc-sheet-page { width: 100% !important; height: 12.95in !important; min-height: 12.95in !important; max-height: 12.95in !important; } }',
    },
    letter: {
      id: 'letter',
      label: 'Letter (8.5" × 11")',
      shortLabel: 'Letter',
      widthPx: 816,
      heightPx: 1056,
      headerPx: 204,
      footerPx: 84,
      budgetPx: 716,
      printCss: '@page { size: 8.5in 11in; margin: 0; } @media print { #cf-stage-edit .cf-doc-sheet-page { width: 100% !important; height: 10.95in !important; min-height: 10.95in !important; max-height: 10.95in !important; } }',
    },
    a4: {
      id: 'a4',
      label: 'A4 (8.27" × 11.69")',
      shortLabel: 'A4',
      widthPx: 794,
      heightPx: 1123,
      headerPx: 210,
      footerPx: 88,
      budgetPx: 770,
      printCss: '@page { size: 8.27in 11.69in; margin: 0; } @media print { #cf-stage-edit .cf-doc-sheet-page { width: 100% !important; height: 11.64in !important; min-height: 11.64in !important; max-height: 11.64in !important; } }',
    },
  };
  const FOLIO_PAGE_GAP_PX = 26;

  function normalizePaperSize(size) {
    const s = String(size || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(PAPER_SPECS, s) ? s : 'folio';
  }

  function getPaperSpec(size) {
    return PAPER_SPECS[normalizePaperSize(size || state?.pageSize)];
  }

  const state = {
    initialized: false,
    stage: 'step1', // 'step1' | 'step2' | 'edit'
    mobilePane: 'config', // 'config' | 'preview'
    metadata: null,
    allTransactions: [],
    selectedIds: new Set(),
    reportDateManuallyEdited: false,
    relatedToManuallyEdited: false,
    fileNameManuallyEdited: false,
    beginningBalanceAuto: false,
    beginningSplitAuto: false,
    pickerSelectionAnchorId: null,
    pickerFilter: {
      search: '',
      type: 'all', // 'all' | 'income' | 'expense'
      group: '',   // '' | 'source:<name>' | 'category:<name>'
    },
    pickerSort: { column: 'date', order: 'desc' },
    userTypeFilterLocked: false,
    begManual: { total: false, hand: false, bank: false },
    begAutoField: null,
    endingCashMode: 'auto', // 'auto' | 'manual-hand' | 'manual-bank'
    reportsList: [],
    currentReportId: null,
    status: 'draft',
    dirty: false,
    manualEditsMade: false,
    lastSavedAt: null,
    config: null,

    // Shared preview / generated statement state (single source of truth from /reports/preview)
    previewSnapshot: null,
    previewDocumentJson: null,
    previewDocumentHtml: '',
    previewPagesHtml: [],
    lastPreviewKey: null,
    lastGeneratedKey: null,
    previewSeq: 0,
    previewTimer: null,
    previewLoading: false,
    previewZoom: 'fit', // 'fit' | number (0.45..1.5)
    previewPageCount: 1,
    previewActivePage: 1,
    expandOpen: false,
    expandZoom: 'fit',

    // Step 3 active multi-page Tiptap editor state
    pageSize: 'folio',
    fileName: '',
    financialSnapshot: null,
    documentJson: null,
    documentHtml: '',
    editor: null,
    pageEditors: [],
    pageDocs: [],
    activePageEditorIdx: 0,
    pageCount: 1,
    activePage: 1,
    pageOffsets: [0],
    resizeObserver: null,
    reflowTimer: null,
    activeHistoryMenuReportId: null,
    lastExpandWheelAt: 0,
  };

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDisplayPeso(num) {
    return '₱' + parseFloat(num || 0).toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function formatDisplayDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-PH', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function parseOptionalNum(val) {
    if (val === '' || val === null || val === undefined) return null;
    const n = Number(val);
    return Number.isFinite(n) ? round2(n) : null;
  }

  function formatInputNum(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '';
    return round2(Number(n)).toFixed(2);
  }

  function getDefaultConfig() {
    return {
      title: DEFAULT_TITLE,
      reportDate: todayIso(),
      customGroupHeading: '',
      pageSize: 'folio',
      sections: {
        beginningBalance: true,
        groupTransactions: true,
        totalFund: true,
        endingCashSplit: true,
      },
      beginningReconciliation: {
        manualMode: false,
        beginningBalance: '',
        cashOnHand: '',
        cashOnBank: '',
      },
      cashReconciliation: {
        endingCashOnHand: '',
        endingCashOnBank: '',
      },
      signatories: {
        preparedBy: { name: '', position: '' },
        auditedBy: { name: '', position: '' },
        notedBy: { name: '', position: '' },
        adviser: { enabled: true, name: '', position: '' },
      },
    };
  }

  function buildShellMarkup() {
    const root = document.getElementById('page-cashflow-report');
    if (!root) return;

    root.innerHTML = `
      <div class="cf-page-top">
        <div class="page-header" style="margin-bottom: 0;">
          <h2>Cash Flow Report</h2>
        </div>

        <nav class="cf-stage-stepper" aria-label="Progress">
          <button type="button" class="cf-stage-tab active" data-stage="step1" id="cf-tab-step1">
            <i class="cf-stage-num" id="cf-num-step1">1</i><span>Transactions</span>
          </button>
          <hr class="cf-step-line" aria-hidden="true">
          <button type="button" class="cf-stage-tab" data-stage="step2" id="cf-tab-step2">
            <i class="cf-stage-num" id="cf-num-step2">2</i><span>Details</span>
          </button>
          <hr class="cf-step-line" aria-hidden="true">
          <button type="button" class="cf-stage-tab" data-stage="edit" id="cf-tab-edit" disabled>
            <i class="cf-stage-num" id="cf-num-edit">3</i><span>Export</span>
          </button>
        </nav>
      </div>

      <!-- Hidden offscreen exact-width measurer for multi-page Folio Word layout -->
      <div class="cf-doc-content cf-preview-measurer" id="cf-preview-measurer" aria-hidden="true"></div>

      <!-- STEPS 1 & 2 WORKSPACE (Configuration + Live Folio Preview) -->
      <div class="cf-workspace-wrap active" id="cf-workspace-wrap" data-mobile-pane="config">
        <div class="cf-mobile-pane-bar" role="tablist" aria-label="Configuration and live preview switcher">
          <button type="button" class="cf-mobile-pane-btn active" data-pane="config" id="cf-mobile-btn-config">
            <i data-lucide="sliders-horizontal"></i> Configuration
          </button>
          <button type="button" class="cf-mobile-pane-btn" data-pane="preview" id="cf-mobile-btn-preview">
            <i data-lucide="file-text"></i> Document Preview
          </button>
        </div>

        <div class="cf-workspace-grid">
          <!-- LEFT COLUMN: ACTIVE STEP FORM -->
          <div class="cf-config-pane">

            <!-- STEP 1: SELECT TRANSACTIONS -->
            <div class="cf-step-panel active" id="cf-step-step1">
              <div class="premium-table-container cf-step1-container">
                <div class="cf-card-heading">
                  <h3><i data-lucide="list-checks"></i> Select Transactions</h3>
                  <span style="font-size: 0.76rem; color: var(--text-muted);" id="cf-visible-count-label">0 visible</span>
                </div>

                <div class="cf-picker-toolbar">
                  <div class="cf-picker-search">
                    <i data-lucide="search"></i>
                    <input type="text" id="cf-tx-search" placeholder="Search description, category, source..." autocomplete="off">
                  </div>

                  <div class="cf-filter-popover-wrap cf-group-popover-wrap" id="cf-tx-group-popover-wrap">
                    <button type="button" class="cf-filter-trigger cf-group-trigger" id="cf-tx-group-trigger" aria-haspopup="menu" aria-expanded="false" title="Filter by category or source">
                      <span class="cf-filter-trigger-text" id="cf-tx-group-label">All Categories &amp; Sources</span>
                      <i data-lucide="chevron-down" class="cf-chevron-icon"></i>
                    </button>
                    <div class="cf-filter-popup cf-group-popup hidden" id="cf-tx-group-menu" role="menu" aria-label="Category and source filter"></div>
                  </div>

                  <div class="cf-filter-popover-wrap" id="cf-tx-type-popover-wrap">
                    <button type="button" class="cf-filter-trigger" id="cf-tx-type-trigger" aria-haspopup="menu" aria-expanded="false" title="Filter by transaction type">
                      <i data-lucide="filter"></i>
                      <span id="cf-tx-type-label">All</span>
                    </button>
                    <div class="cf-filter-popup hidden" id="cf-tx-type-menu" role="menu" aria-label="Transaction type filter">
                      <button type="button" class="cf-filter-option active" data-type="all" role="menuitemradio" aria-checked="true">
                        <span>All</span><i data-lucide="check"></i>
                      </button>
                      <button type="button" class="cf-filter-option" data-type="income" role="menuitemradio" aria-checked="false">
                        <span>Income</span><i data-lucide="check"></i>
                      </button>
                      <button type="button" class="cf-filter-option" data-type="expense" role="menuitemradio" aria-checked="false">
                        <span>Expense</span><i data-lucide="check"></i>
                      </button>
                    </div>
                  </div>
                </div>

                <div class="cf-picker-table-wrap">
                  <table class="data-table" id="cf-picker-table">
                    <colgroup>
                      <col style="width: 40px;">
                      <col style="width: 132px;">
                      <col style="width: 186px;">
                      <col>
                      <col style="width: 114px;">
                    </colgroup>
                    <thead>
                      <tr>
                        <th><input type="checkbox" class="bulk-select-check" id="cf-tx-check-all" title="Select or clear all visible rows" aria-label="Select or clear all visible rows"></th>
                        <th class="sortable active" data-sort="date" data-order="desc">Date <i data-lucide="arrow-up-down"></i></th>
                        <th>Category / Source</th>
                        <th>Description / Event</th>
                        <th class="sortable" data-sort="amount" data-order="desc">Amount <i data-lucide="arrow-up-down"></i></th>
                      </tr>
                    </thead>
                    <tbody id="cf-picker-tbody">
                      <tr><td colspan="5" style="text-align: center; color: var(--text-muted); padding: 26px;">Loading ledger transactions...</td></tr>
                    </tbody>
                  </table>
                </div>

                <div class="cf-selection-bar" id="cf-selection-summary">
                  <div class="cf-selection-metrics">
                    <span class="cf-sel-metric"><strong id="cf-sel-count">0</strong> records selected</span>
                    <span class="cf-sel-metric income">Income: <strong id="cf-sel-inflow">₱0.00</strong></span>
                    <span class="cf-sel-metric expense">Expenses: <strong id="cf-sel-outflow">₱0.00</strong></span>
                  </div>
                </div>
              </div>
            </div>

            <!-- STEP 2: REPORT DETAILS & SIGNATORIES -->
            <div class="cf-step-panel cf-details-form" id="cf-step-step2">
              <section class="cf-d2-section">
                <h2 class="cf-d2-heading">Details</h2>
                <div class="cf-d2-grid">
                  <label class="cf-d2-field cf-d2-full" for="cf-cfg-title">
                    <span>Report title</span>
                    <input type="text" id="cf-cfg-title" placeholder="${escHtml(DEFAULT_TITLE)}" required>
                  </label>
                  <label class="cf-d2-field" for="cf-cfg-report-date">
                    <span>Date</span>
                    <input type="date" id="cf-cfg-report-date" required>
                  </label>
                  <label class="cf-d2-field" for="cf-cfg-group-heading">
                    <span>Related to <em class="cf-d2-optional">(optional)</em></span>
                    <input type="text" id="cf-cfg-group-heading" placeholder="e.g., SIKLAB 2025 / Membership Fee">
                  </label>
                </div>
              </section>

              <section class="cf-d2-section">
                <h2 class="cf-d2-heading">Balances</h2>
                <div class="cf-d2-opt" id="cf-beg-reconciliation-box">
                  <label class="cf-d2-sw-row" for="cf-sec-beginning">
                    <span class="cf-d2-sw-text">
                      <strong>Beginning cash</strong>
                      <small>Start from a balance other than ₱0.00</small>
                    </span>
                    <input type="checkbox" class="cf-d2-switch" id="cf-sec-beginning" data-section="beginningBalance" checked aria-label="Beginning cash">
                  </label>
                  <div class="cf-d2-opt-body" id="cf-beg-fields">
                    <div class="cf-d2-grid3">
                      <label class="cf-d2-field" for="cf-cfg-beg-balance">
                        <span>Total</span>
                        <input type="number" step="0.01" id="cf-cfg-beg-balance" placeholder="0.00">
                      </label>
                      <label class="cf-d2-field" for="cf-cfg-beg-hand">
                        <span>On hand</span>
                        <input type="number" step="0.01" id="cf-cfg-beg-hand" placeholder="0.00">
                      </label>
                      <label class="cf-d2-field" for="cf-cfg-beg-bank">
                        <span>On bank</span>
                        <input type="number" step="0.01" id="cf-cfg-beg-bank" placeholder="0.00">
                      </label>
                    </div>
                  </div>
                </div>

                <div class="cf-d2-opt" id="cf-reconciliation-box">
                  <label class="cf-d2-sw-row" for="cf-sec-ending">
                    <span class="cf-d2-sw-text">
                      <strong>Split ending cash manually</strong>
                      <small>Off: cash on hand is filled first, the rest goes to bank &middot; Target Total Fund: <span id="cf-end-total-readout">₱0.00</span></small>
                    </span>
                    <input type="checkbox" class="cf-d2-switch" id="cf-sec-ending" data-section="endingCashSplit" checked aria-label="Split ending cash manually">
                  </label>
                  <div class="cf-d2-opt-body" id="cf-end-fields">
                    <div class="cf-d2-grid">
                      <label class="cf-d2-field" for="cf-cfg-end-hand">
                        <span>Ending cash on hand</span>
                        <input type="number" step="0.01" id="cf-cfg-end-hand" placeholder="0.00">
                      </label>
                      <label class="cf-d2-field" for="cf-cfg-end-bank">
                        <span>Ending cash on bank</span>
                        <input type="number" step="0.01" id="cf-cfg-end-bank" placeholder="0.00">
                      </label>
                    </div>
                  </div>
                </div>
              </section>

              <section class="cf-d2-section">
                <h2 class="cf-d2-heading">
                  <span>Signatories</span>
                  <button type="button" class="cf-d2-link" id="cf-btn-autofill-signatories">Load officers</button>
                </h2>
                <div class="cf-d2-sig-list">
                  <div class="cf-d2-sig-row">
                    <span class="cf-d2-sig-role">Prepared by</span>
                    <input type="text" id="cf-sig-prep-name" placeholder="Full name" aria-label="Prepared by full name">
                    <input type="text" id="cf-sig-prep-pos" placeholder="Position" aria-label="Prepared by position">
                  </div>
                  <div class="cf-d2-sig-row">
                    <span class="cf-d2-sig-role">Audited by</span>
                    <input type="text" id="cf-sig-aud-name" placeholder="Full name" aria-label="Audited by full name">
                    <input type="text" id="cf-sig-aud-pos" placeholder="Position" aria-label="Audited by position">
                  </div>
                  <div class="cf-d2-sig-subhead">
                    <span>Noted by</span>
                    <span class="cf-d2-sig-rule" aria-hidden="true"></span>
                  </div>
                  <div class="cf-d2-sig-row">
                    <span class="cf-d2-sig-role">President</span>
                    <input type="text" id="cf-sig-not-name" placeholder="Full name" aria-label="President full name">
                    <input type="text" id="cf-sig-not-pos" placeholder="Position" aria-label="President position">
                  </div>
                  <div class="cf-d2-sig-row" id="cf-sig-adv-row">
                    <label class="cf-d2-sig-adv-label" for="cf-sig-adv-enabled" title="Include Adviser (Optional)">
                      <span class="cf-d2-sig-role">Adviser</span>
                      <input type="checkbox" class="bulk-select-check cf-adv-inline-check" id="cf-sig-adv-enabled" checked aria-label="Include Adviser">
                    </label>
                    <input type="text" id="cf-sig-adv-name" placeholder="Full name" aria-label="Adviser full name">
                    <input type="text" id="cf-sig-adv-pos" placeholder="Position" aria-label="Adviser position">
                  </div>
                  <button type="button" class="cf-d2-link hidden" id="cf-btn-add-adviser">+ Add adviser</button>
                </div>
              </section>
            </div>
          </div>

          <!-- RIGHT COLUMN: LIVE JPCS FOLIO PREVIEW -->
          <div class="cf-preview-pane">
            <div class="cf-preview-shell">
              <div class="cf-preview-toolbar">
                <div class="cf-preview-head-row">
                  <span class="cf-preview-title">Preview</span>
                  <span class="cf-preview-sync-badge empty" id="cf-preview-sync-badge">No records yet</span>
                </div>

                <div class="cf-preview-controls">
                  <div class="cf-pv-btn-group">
                    <button type="button" class="cf-pv-btn" id="cf-pv-zoom-out" title="Zoom out" aria-label="Zoom out"><i data-lucide="zoom-out"></i></button>
                    <span class="cf-pv-readout" id="cf-pv-zoom-label">Fit</span>
                    <button type="button" class="cf-pv-btn" id="cf-pv-zoom-in" title="Zoom in" aria-label="Zoom in"><i data-lucide="zoom-in"></i></button>
                    <button type="button" class="cf-pv-btn" id="cf-pv-zoom-fit" title="Fit to width">Fit</button>
                  </div>

                  <div class="cf-pv-right-controls">
                    <div class="cf-pv-btn-group">
                      <button type="button" class="cf-pv-btn" id="cf-pv-prev-page" title="Previous page" aria-label="Previous page"><i data-lucide="chevron-left"></i></button>
                      <span class="cf-pv-readout" id="cf-pv-page-label">1 / 1</span>
                      <button type="button" class="cf-pv-btn" id="cf-pv-next-page" title="Next page" aria-label="Next page"><i data-lucide="chevron-right"></i></button>
                    </div>

                    <button type="button" class="cf-pv-btn" id="cf-pv-expand" title="Expand preview" aria-label="Expand preview">
                      <i data-lucide="maximize-2"></i>
                    </button>
                  </div>
                </div>
              </div>

              <div class="cf-preview-viewport" id="cf-preview-viewport">
                <div class="cf-preview-empty" id="cf-preview-empty">Loading preview...</div>

                <div class="cf-preview-scale-wrap hidden" id="cf-preview-scale-wrap">
                  <div class="cf-preview-pages-stack" id="cf-preview-pages-stack"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- STEP 3: EDIT & EXPORT DOCUMENT -->
      <div class="cf-stage-panel" id="cf-stage-edit">
        <div class="cf-editor-shell">
          <div class="cf-editor-topbar">
            <div class="cf-editor-topbar-left">
              <div class="cf-editor-field-group" style="max-width: 460px;">
                <label class="cf-editor-field-label" for="cf-editor-filename-input">
                  <span>Report File Name <span class="cf-editor-field-req">*</span></span>
                  <span class="cf-dirty-indicator" id="cf-dirty-indicator">Not yet saved</span>
                </label>
                <input type="text" class="cf-doc-title-input" id="cf-editor-filename-input" placeholder="Unique file name (e.g., SIKLAB 2025 Cash Flow)" autocomplete="off" aria-label="Report file name">
                <span class="cf-field-flag hidden" id="cf-filename-flag" role="alert"></span>
              </div>
            </div>

            <div class="cf-editor-topbar-actions">
              <button type="button" class="btn btn-primary btn-sm" id="cf-btn-save-final">
                <i data-lucide="save"></i> Save
              </button>

              <div class="cf-filter-popover-wrap" id="cf-export-popover-wrap">
                <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-export-trigger" aria-haspopup="menu" aria-expanded="false">
                  <i data-lucide="download"></i> Export <i data-lucide="chevron-down" class="cf-chevron-icon" style="width: 14px; height: 14px;"></i>
                </button>
                <div class="cf-filter-popup cf-export-menu hidden" id="cf-export-menu" role="menu" aria-label="Export options">
                  <button type="button" class="cf-filter-option" data-export-action="docx" role="menuitem">
                    <span>Word (.docx)</span><i data-lucide="file-text" class="visible-icon"></i>
                  </button>
                  <button type="button" class="cf-filter-option" data-export-action="pdf" role="menuitem">
                    <span>PDF</span><i data-lucide="file-down" class="visible-icon"></i>
                  </button>
                  <button type="button" class="cf-filter-option" data-export-action="print" role="menuitem">
                    <span>Print</span><i data-lucide="printer" class="visible-icon"></i>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Document Formatting Toolbar -->
          <div class="cf-format-bar" id="cf-format-bar" role="toolbar" aria-label="Document formatting toolbar">
            <div class="cf-tb-group">
              <button type="button" class="cf-tb-btn" data-cmd="undo" title="Undo"><i data-lucide="undo-2"></i></button>
              <button type="button" class="cf-tb-btn" data-cmd="redo" title="Redo"><i data-lucide="redo-2"></i></button>
            </div>

            <div class="cf-tb-group">
              <select class="cf-tb-select" id="cf-tb-block" title="Paragraph style" aria-label="Paragraph style">
                <option value="paragraph">Normal</option>
                <option value="h1">Heading 1</option>
                <option value="h2">Heading 2</option>
              </select>
              <select class="cf-tb-select" id="cf-tb-fontsize" title="Font size" aria-label="Font size">
                <option value="">Size</option>
                <option value="10pt">10 pt</option>
                <option value="11pt">11 pt</option>
                <option value="12pt">12 pt</option>
                <option value="14pt">14 pt</option>
                <option value="16pt">16 pt</option>
              </select>
            </div>

            <div class="cf-tb-group">
              <button type="button" class="cf-tb-btn" data-cmd="bold" title="Bold"><b>B</b></button>
              <button type="button" class="cf-tb-btn" data-cmd="italic" title="Italic"><i>I</i></button>
              <button type="button" class="cf-tb-btn" data-cmd="underline" title="Underline"><u>U</u></button>
            </div>

            <div class="cf-tb-group">
              <button type="button" class="cf-tb-btn" data-cmd="align-left" title="Align Left"><i data-lucide="align-left"></i></button>
              <button type="button" class="cf-tb-btn" data-cmd="align-center" title="Align Center"><i data-lucide="align-center"></i></button>
              <button type="button" class="cf-tb-btn" data-cmd="align-right" title="Align Right"><i data-lucide="align-right"></i></button>
            </div>

            <div class="cf-tb-group">
              <button type="button" class="cf-tb-btn" data-cmd="add-row-before" title="Insert Row Above">+Row ↑</button>
              <button type="button" class="cf-tb-btn" data-cmd="add-row-after" title="Insert Row Below">+Row ↓</button>
              <button type="button" class="cf-tb-btn" data-cmd="del-row" title="Remove Current Row">-Row</button>
              <button type="button" class="cf-tb-btn" data-cmd="toggle-borders" title="Toggle Table Borders">Borders</button>
              <button type="button" class="cf-tb-btn" data-cmd="del-table" title="Remove Table">-Table</button>
            </div>

            <div class="cf-tb-group">
              <button type="button" class="cf-tb-btn" data-cmd="insert-table" title="Insert 2-Column Table">+ Table</button>
              <select class="cf-tb-select" id="cf-ed-pagesize-select" title="Paper size" aria-label="Paper size">
                <option value="folio">Folio (8.5" × 13")</option>
                <option value="letter">Letter (8.5" × 11")</option>
                <option value="a4">A4 (8.27" × 11.69")</option>
              </select>
            </div>
          </div>

          <div class="cf-canvas-column">
            <div class="cf-page-nav-bar">
              <span id="cf-page-count-label">Page 1 of 1 (Folio 8.5&quot; &times; 13&quot;)</span>
              <div class="cf-page-pills" id="cf-page-pills"></div>
            </div>

            <div class="cf-doc-viewport" id="cf-doc-viewport">
              <div class="cf-editor-pages-stack" id="cf-editor-pages-stack"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- SAVED REPORTS SECTION -->
      <section class="cf-history-card" id="cf-history-section">
        <div class="cf-d2-heading-row">
          <h2 class="cf-d2-heading">Saved Reports</h2>
          <button type="button" class="cf-pv-btn cf-refresh-icon-btn" id="cf-btn-refresh-history" title="Refresh saved reports" aria-label="Refresh saved reports">
            <i data-lucide="refresh-cw"></i>
          </button>
        </div>
        <div class="cf-history-table-wrap">
          <table class="cf-history-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Date</th>
                <th>Records</th>
                <th>Saved</th>
                <th style="width: 44px;"></th>
              </tr>
            </thead>
            <tbody id="cf-history-tbody">
              <tr><td colspan="5" class="cf-history-empty">Loading saved reports...</td></tr>
            </tbody>
          </table>
        </div>
        <div class="cf-history-cards" id="cf-history-cards"></div>
      </section>

      <!-- FLOATING ROW ACTION MENU (SAVED REPORTS) -->
      <div class="cf-filter-popup cf-history-action-menu hidden" id="cf-history-action-menu" role="menu" aria-label="Saved report actions">
        <button type="button" class="cf-filter-option" data-history-action="open" role="menuitem">
          <span>Open</span><i data-lucide="external-link" class="visible-icon"></i>
        </button>
        <button type="button" class="cf-filter-option" data-history-action="docx" role="menuitem">
          <span>Word (.docx)</span><i data-lucide="file-text" class="visible-icon"></i>
        </button>
        <button type="button" class="cf-filter-option" data-history-action="pdf" role="menuitem">
          <span>PDF</span><i data-lucide="file-down" class="visible-icon"></i>
        </button>
        <button type="button" class="cf-filter-option danger-opt" data-history-action="delete" role="menuitem">
          <span>Delete</span><i data-lucide="trash-2" class="visible-icon"></i>
        </button>
      </div>

      <!-- EXPANDED PREVIEW MODAL (LEFT MINIATURE STRIP + FULL SINGLE PAGE + BOTTOM-RIGHT ZOOM) -->
      <div class="cf-preview-modal" id="cf-preview-expand-modal" aria-hidden="true" role="dialog" aria-modal="true" aria-label="Expanded Cash Flow Statement Preview">
        <div class="cf-preview-modal-backdrop" id="cf-expand-backdrop"></div>
        <div class="cf-preview-modal-dialog">
          <div class="cf-preview-toolbar cf-expand-header">
            <div class="cf-preview-title-wrap">
              <span class="cf-preview-title">Document Preview</span>
            </div>
            <div class="cf-expand-page-center">
              <div class="cf-pv-btn-group">
                <button type="button" class="cf-pv-btn" id="cf-exp-prev-page" title="Previous page"><i data-lucide="chevron-left"></i></button>
                <span class="cf-pv-readout" id="cf-exp-page-label">1 / 1</span>
                <button type="button" class="cf-pv-btn" id="cf-exp-next-page" title="Next page"><i data-lucide="chevron-right"></i></button>
              </div>
            </div>
            <div class="cf-expand-close-wrap">
              <button type="button" class="cf-pv-btn cf-exp-close-btn" id="cf-exp-close" aria-label="Close expanded preview" title="Close preview">
                <i data-lucide="x"></i>
              </button>
            </div>
          </div>
          <div class="cf-preview-modal-body">
            <aside class="cf-expand-thumbs-sidebar" id="cf-expand-thumbs-list" aria-label="Document pages"></aside>
            <div class="cf-expand-stage-wrap">
              <div class="cf-preview-viewport cf-preview-modal-viewport" id="cf-expand-viewport">
                <div class="cf-expand-single-slot" id="cf-expand-single-slot"></div>
              </div>
              <div class="cf-expand-zoom-float" aria-label="Document zoom controls">
                <div class="cf-pv-btn-group">
                  <button type="button" class="cf-pv-btn" id="cf-exp-zoom-out" title="Zoom out"><i data-lucide="zoom-out"></i></button>
                  <span class="cf-pv-readout" id="cf-exp-zoom-label">Fit</span>
                  <button type="button" class="cf-pv-btn" id="cf-exp-zoom-in" title="Zoom in"><i data-lucide="zoom-in"></i></button>
                  <button type="button" class="cf-pv-btn" id="cf-exp-zoom-fit" title="Fit entire page">Fit</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // ============================================
  // SHARED CONFIG & FILTERING
  // ============================================
  function getFilteredTransactions() {
    const q = (state.pickerFilter.search || '').trim().toLowerCase();
    const tType = state.pickerFilter.type || 'all';
    const grp = state.pickerFilter.group || '';
    const sortCol = state.pickerSort?.column === 'amount' ? 'amount' : 'date';
    const sortDir = state.pickerSort?.order === 'asc' ? 1 : -1;

    const filtered = (state.allTransactions || []).filter((tx) => {
      if (tType !== 'all' && tx.type !== tType) return false;
      if (grp) {
        if (grp.startsWith('source:') && tx.source !== grp.slice(7)) return false;
        if (grp.startsWith('category:') && tx.category !== grp.slice(9)) return false;
      }
      if (q) {
        const hay = `${tx.date} ${tx.type} ${tx.categoryOrSource} ${tx.description} ${tx.eventName}`.toLowerCase();
        const tokens = q.split(/\s+/).filter(Boolean);
        if (!tokens.every((tok) => hay.includes(tok))) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      let cmp = 0;
      if (sortCol === 'amount') {
        cmp = (Number(a.amount || 0) - Number(b.amount || 0)) * sortDir;
        if (cmp !== 0) return cmp;
        cmp = String(b.date || '').localeCompare(String(a.date || ''));
      } else {
        cmp = String(a.date || '').localeCompare(String(b.date || '')) * sortDir;
        if (cmp !== 0) return cmp;
        cmp = Number(b.amount || 0) - Number(a.amount || 0);
      }
      if (cmp !== 0) return cmp;
      return (Number(b.id) - Number(a.id)) * (sortDir > 0 ? -1 : 1);
    });

    return filtered;
  }

  function getSelectedFlowTotals() {
    let inflow = 0;
    let outflow = 0;
    for (const tx of state.allTransactions || []) {
      if (!state.selectedIds.has(tx.id)) continue;
      if (tx.isBeginningBalance) continue;
      if (tx.type === 'income') inflow += Number(tx.amount || 0);
      else if (tx.type === 'expense') outflow += Number(tx.amount || 0);
    }
    inflow = round2(inflow);
    outflow = round2(outflow);
    return { inflow, outflow, net: round2(inflow - outflow) };
  }

  function updateSelectionSummaryUI() {
    let cnt = 0;
    for (const tx of state.allTransactions || []) {
      if (state.selectedIds.has(tx.id)) cnt += 1;
    }
    const { inflow, outflow } = getSelectedFlowTotals();
    const cntEl = document.getElementById('cf-sel-count');
    const inEl = document.getElementById('cf-sel-inflow');
    const outEl = document.getElementById('cf-sel-outflow');
    if (cntEl) cntEl.textContent = String(cnt);
    if (inEl) inEl.textContent = formatDisplayPeso(inflow);
    if (outEl) outEl.textContent = formatDisplayPeso(outflow);
    syncDefaultReportDateFromSelection();
    syncDefaultBeginningBalanceFromSelection();
    syncDefaultGroupHeadingFromSelection();
    recalculateEndingCashSplit(null);
    syncStepperStates();
  }

  function syncDefaultReportDateFromSelection() {
    if (state.reportDateManuallyEdited) return;

    const dateInput = document.getElementById('cf-cfg-report-date');
    if (!dateInput) return;

    const selectedDates = (state.allTransactions || [])
      .filter((tx) => state.selectedIds.has(tx.id))
      .map((tx) => String(tx.date || '').slice(0, 10))
      .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
      .sort();
    const reportDate = selectedDates[0] || todayIso();

    dateInput.value = reportDate;
    if (state.config) state.config.reportDate = reportDate;
  }

  function compareTransactionsChronologically(a, b) {
    const dateOrder = String(a.date || '').localeCompare(String(b.date || ''));
    return dateOrder || (Number(a.id) - Number(b.id));
  }

  function getBeginningBalanceBeforeSelection() {
    const selectedIdSet = new Set(Array.from(state.selectedIds, Number));
    const selectedRows = (state.allTransactions || []).filter((tx) => selectedIdSet.has(Number(tx.id)));
    const beginningRows = selectedRows.filter((tx) => tx.isBeginningBalance);
    const activityRows = selectedRows
      .filter((tx) => !tx.isBeginningBalance)
      .sort(compareTransactionsChronologically);
    const firstActivity = activityRows[0];
    const firstSelectedRow = [...selectedRows].sort(compareTransactionsChronologically)[0];
    const priorRows = firstActivity
      ? (state.allTransactions || []).filter((tx) => compareTransactionsChronologically(tx, firstActivity) < 0)
      : [];
    const priorIds = new Set(priorRows.map((tx) => Number(tx.id)));
    const extraBeginningRows = beginningRows.filter((tx) => !priorIds.has(Number(tx.id)));
    const balance = round2([...priorRows, ...extraBeginningRows].reduce((currentBalance, tx) => {
      return currentBalance + (tx.type === 'income' ? Number(tx.amount || 0) : -Number(tx.amount || 0));
    }, 0));

    const dateBeforeSelection = firstActivity?.date || firstSelectedRow?.date || null;
    let split = getSavedReportSplitBefore(dateBeforeSelection, balance);

    if (!split) {
      const openingEntry = firstActivity
        ? (priorRows.length === 1 && priorRows[0].isBeginningBalance ? priorRows[0] : null)
        : (beginningRows.length === 1 ? beginningRows[0] : null);
      if (openingEntry?.openingSplitTracked) {
        split = {
          cashOnHand: Number(openingEntry.openingCashOnHand),
          cashOnBank: Number(openingEntry.openingCashOnBank),
        };
      }
    }

    return { balance, split };
  }

  function getSavedReportSplitBefore(date, expectedTotal) {
    if (!date) return null;

    const priorReports = (state.reportsList || [])
      .filter((report) => report.status === 'final' && report.end_date && report.end_date < date)
      .map((report) => ({
        endDate: report.end_date,
        cashOnHand: parseOptionalNum(report.ending_cash_on_hand),
        cashOnBank: parseOptionalNum(report.ending_cash_on_bank),
        savedTotal: parseOptionalNum(report.total_fund),
      }))
      .filter((report) => {
        if (report.cashOnHand === null || report.cashOnBank === null) return false;
        const splitTotal = round2(report.cashOnHand + report.cashOnBank);
        if (Math.abs(splitTotal - round2(expectedTotal)) > 0.05) return false;
        return report.savedTotal === null || Math.abs(splitTotal - report.savedTotal) <= 0.05;
      })
      .sort((a, b) => b.endDate.localeCompare(a.endDate));

    return priorReports[0]
      ? { cashOnHand: priorReports[0].cashOnHand, cashOnBank: priorReports[0].cashOnBank }
      : null;
  }

  function reconcileBeginningCashInputs() {
    const totalInput = document.getElementById('cf-cfg-beg-balance');
    const handInput = document.getElementById('cf-cfg-beg-hand');
    const bankInput = document.getElementById('cf-cfg-beg-bank');
    if (!totalInput || !handInput || !bankInput) return;

    const total = parseOptionalNum(totalInput.value);
    const hand = parseOptionalNum(handInput.value);
    const bank = parseOptionalNum(bankInput.value);
    let autoField = null;

    if (total !== null && hand !== null) {
      const expectedBank = round2(total - hand);
      if (bank !== expectedBank) {
        bankInput.value = formatInputNum(expectedBank);
        autoField = 'bank';
      }
    } else if (total !== null && bank !== null) {
      const expectedHand = round2(total - bank);
      if (hand !== expectedHand) {
        handInput.value = formatInputNum(expectedHand);
        autoField = 'hand';
      }
    } else if (hand !== null && bank !== null) {
      const expectedTotal = round2(hand + bank);
      if (total !== expectedTotal) {
        totalInput.value = formatInputNum(expectedTotal);
        autoField = 'total';
      }
    }

    if (autoField) {
      state.begAutoField = autoField;
      state.begManual[autoField] = false;
    }

    if (state.config?.beginningReconciliation) {
      state.config.beginningReconciliation.beginningBalance = totalInput.value;
      state.config.beginningReconciliation.cashOnHand = handInput.value;
      state.config.beginningReconciliation.cashOnBank = bankInput.value;
    }
  }

  function syncDefaultBeginningBalanceFromSelection() {
    if (!state.beginningBalanceAuto) return;

    const totalInput = document.getElementById('cf-cfg-beg-balance');
    const handInput = document.getElementById('cf-cfg-beg-hand');
    const bankInput = document.getElementById('cf-cfg-beg-bank');
    if (!totalInput || !handInput || !bankInput) return;

    if (state.selectedIds.size === 0) {
      totalInput.value = '';
      handInput.value = '';
      bankInput.value = '';
      state.beginningSplitAuto = false;
      state.begAutoField = null;
      state.begManual.total = false;
      state.begManual.hand = false;
      state.begManual.bank = false;
      if (state.config?.beginningReconciliation) {
        state.config.beginningReconciliation.beginningBalance = '';
        state.config.beginningReconciliation.cashOnHand = '';
        state.config.beginningReconciliation.cashOnBank = '';
      }
      return;
    }

    const { balance, split } = getBeginningBalanceBeforeSelection();
    totalInput.value = formatInputNum(balance);
    if (handInput) handInput.value = split ? formatInputNum(split.cashOnHand) : '';
    if (bankInput) bankInput.value = split ? formatInputNum(split.cashOnBank) : '';
    state.beginningSplitAuto = Boolean(split);
    state.begAutoField = null;
    state.begManual.total = false;
    state.begManual.hand = false;
    state.begManual.bank = false;
    if (state.config?.beginningReconciliation) {
      state.config.beginningReconciliation.beginningBalance = formatInputNum(balance);
      state.config.beginningReconciliation.cashOnHand = split ? formatInputNum(split.cashOnHand) : '';
      state.config.beginningReconciliation.cashOnBank = split ? formatInputNum(split.cashOnBank) : '';
    }
    reconcileBeginningCashInputs();
  }

  function syncDefaultGroupHeadingFromSelection() {
    const headingInput = document.getElementById('cf-cfg-group-heading');
    if (headingInput && !state.relatedToManuallyEdited) {
      const selectedIdSet = new Set(Array.from(state.selectedIds, Number));
      const eventNames = new Map();
      (state.allTransactions || []).forEach((tx) => {
        if (!selectedIdSet.has(Number(tx.id)) || tx.isBeginningBalance) return;
        const eventName = String(tx.eventName || '').trim();
        const categoryOrSource = String(tx.categoryOrSource || '').trim();
        if (!eventName || eventName.toLowerCase() === categoryOrSource.toLowerCase()) return;
        const key = eventName.toLowerCase();
        if (!eventNames.has(key)) eventNames.set(key, eventName);
      });

      const inferredEvent = eventNames.size === 1 ? Array.from(eventNames.values())[0] : '';
      const heading = inferredEvent
        ? inferredEvent.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
        : '';
      headingInput.value = heading;
      if (state.config) state.config.customGroupHeading = heading;
    }

    syncDefaultReportFileName();
  }

  function syncDefaultReportFileName() {
    if (state.fileNameManuallyEdited || state.currentReportId) return;

    const relatedTo = document.getElementById('cf-cfg-group-heading')?.value.trim() || '';
    const reportDate = document.getElementById('cf-cfg-report-date')?.value || todayIso();
    const fileName = relatedTo ? `${relatedTo} Cash Flow` : `Cash Flow Report ${reportDate}`;
    state.fileName = fileName;

    const fileNameInput = document.getElementById('cf-editor-filename-input');
    if (fileNameInput) fileNameInput.value = fileName;
  }

  function selectPickerTransactionRange(transactionId, checked) {
    const visible = getFilteredTransactions();
    const targetIndex = visible.findIndex((tx) => Number(tx.id) === Number(transactionId));
    let anchorIndex = visible.findIndex((tx) => Number(tx.id) === Number(state.pickerSelectionAnchorId));
    if (targetIndex === -1) return;
    if (anchorIndex === -1) {
      anchorIndex = targetIndex;
      state.pickerSelectionAnchorId = Number(transactionId);
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    for (let index = start; index <= end; index += 1) {
      const id = visible[index].id;
      if (checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
    }
  }

  function syncGroupFilterPopupUI(closePopup = false) {
    const grp = state.pickerFilter.group || '';
    const trigger = document.getElementById('cf-tx-group-trigger');
    const lbl = document.getElementById('cf-tx-group-label');
    const menu = document.getElementById('cf-tx-group-menu');

    let displayText = 'All Categories & Sources';
    if (grp.startsWith('source:')) displayText = grp.slice(7);
    else if (grp.startsWith('category:')) displayText = grp.slice(9);

    if (lbl) lbl.textContent = displayText;
    if (trigger) trigger.classList.toggle('filtered', Boolean(grp));
    document.querySelectorAll('#cf-tx-group-menu .cf-filter-option').forEach((opt) => {
      const isSel = (opt.dataset.group || '') === grp;
      opt.classList.toggle('active', isSel);
      opt.setAttribute('aria-checked', isSel ? 'true' : 'false');
    });
    if (closePopup && menu) {
      menu.classList.add('hidden');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
  }

  function populatePickerGroupFilter() {
    const menu = document.getElementById('cf-tx-group-menu');
    if (!menu) return;

    const sources = state.metadata?.sources || [];
    const categories = state.metadata?.categories || [];
    const cur = state.pickerFilter.group || '';

    const parts = [
      `<button type="button" class="cf-filter-option ${cur === '' ? 'active' : ''}" data-group="" role="menuitemradio" aria-checked="${cur === '' ? 'true' : 'false'}">
        <span>All Categories &amp; Sources</span><i data-lucide="check"></i>
      </button>`,
    ];

    if (sources.length > 0) {
      parts.push('<div class="cf-filter-group-heading">Income Sources</div>');
      sources.forEach((src) => {
        const val = `source:${src}`;
        const active = cur === val;
        parts.push(`<button type="button" class="cf-filter-option ${active ? 'active' : ''}" data-group="${escHtml(val)}" role="menuitemradio" aria-checked="${active ? 'true' : 'false'}">
          <span>${escHtml(src)}</span><i data-lucide="check"></i>
        </button>`);
      });
    }

    if (categories.length > 0) {
      parts.push('<div class="cf-filter-group-heading">Expense Categories</div>');
      categories.forEach((cat) => {
        const val = `category:${cat}`;
        const active = cur === val;
        parts.push(`<button type="button" class="cf-filter-option ${active ? 'active' : ''}" data-group="${escHtml(val)}" role="menuitemradio" aria-checked="${active ? 'true' : 'false'}">
          <span>${escHtml(cat)}</span><i data-lucide="check"></i>
        </button>`);
      });
    }

    menu.innerHTML = parts.join('');
    syncGroupFilterPopupUI(false);
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function renderTransactionPickerRows() {
    const tbody = document.getElementById('cf-picker-tbody');
    const masterCb = document.getElementById('cf-tx-check-all');
    const visLabel = document.getElementById('cf-visible-count-label');
    if (!tbody) return;

    const visible = getFilteredTransactions();
    const total = (state.allTransactions || []).length;
    if (visLabel) visLabel.textContent = `${visible.length} of ${total} shown`;

    if (visible.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted); padding: 26px;">No transactions match your search or filters.</td></tr>';
      if (masterCb) masterCb.checked = false;
      updateSelectionSummaryUI();
      return;
    }

    const allVisibleSelected = visible.every((tx) => state.selectedIds.has(tx.id));
    if (masterCb) masterCb.checked = allVisibleSelected;

    tbody.innerHTML = visible.map((tx) => {
      const checked = state.selectedIds.has(tx.id);
      const rawDesc = typeof tx.description === 'string' && tx.description.trim()
        ? tx.description.trim()
        : (tx.categoryOrSource || '').trim();
      const escDesc = escHtml(rawDesc);
      const descCellHtml = rawDesc
        ? `<td class="records-desc-cell"><span class="records-desc-wrap" data-raw-desc="${escDesc}"><span class="records-desc-text">${escDesc}</span></span></td>`
        : `<td class="records-desc-cell tx-desc-empty">No description</td>`;
      const typeCls = tx.type === 'income' ? 'income' : 'expense';
      const dateLabel = typeof formatDate === 'function' ? formatDate(tx.date) : escHtml(tx.date);
      return `
        <tr class="cf-tx-row ${checked ? 'selected row-selected' : ''}" data-tx-id="${tx.id}">
          <td>
            <input type="checkbox" class="bulk-select-check cf-row-cb" data-tx-id="${tx.id}" ${checked ? 'checked' : ''} aria-label="Select transaction ${tx.id}">
          </td>
          <td>${dateLabel}</td>
          <td title="${escHtml(tx.categoryOrSource)}">${escHtml(tx.categoryOrSource)}</td>
          ${descCellHtml}
          <td class="cf-amount ${typeCls}" style="font-weight: 600;">${formatDisplayPeso(tx.amount)}</td>
        </tr>
      `;
    }).join('');

    if (typeof window.syncTableDescTruncation === 'function') {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => window.syncTableDescTruncation('cf-picker-tbody'));
      } else {
        window.syncTableDescTruncation('cf-picker-tbody');
      }
    }

    updateSelectionSummaryUI();
  }

  function getSelectedSectionsFromUI() {
    const begCb = document.getElementById('cf-sec-beginning');
    const endCb = document.getElementById('cf-sec-ending');
    return {
      beginningBalance: begCb ? Boolean(begCb.checked) : true,
      groupTransactions: true,
      totalFund: true,
      endingCashSplit: endCb ? Boolean(endCb.checked) : true,
    };
  }

  function computeCurrentTargetTotalFund() {
    const begEnabled = Boolean(document.getElementById('cf-sec-beginning')?.checked ?? true);
    const begBal = begEnabled ? (parseOptionalNum(document.getElementById('cf-cfg-beg-balance')?.value) || 0) : 0;
    const { net } = getSelectedFlowTotals();
    return round2(begBal + net);
  }

  function handleBeginningFieldEdit(editedKey) {
    const totalEl = document.getElementById('cf-cfg-beg-balance');
    const handEl = document.getElementById('cf-cfg-beg-hand');
    const bankEl = document.getElementById('cf-cfg-beg-bank');
    if (!totalEl || !handEl || !bankEl) return;

    const total = parseOptionalNum(totalEl.value);
    const hand = parseOptionalNum(handEl.value);
    const bank = parseOptionalNum(bankEl.value);

    const editedVal = editedKey === 'total' ? total : (editedKey === 'hand' ? hand : bank);
    state.beginningBalanceAuto = false;
    state.beginningSplitAuto = false;
    state.begManual[editedKey] = editedVal !== null;

    if (editedKey === 'total') {
      if (total === null) {
        if (state.begAutoField === 'hand') { handEl.value = ''; state.begAutoField = null; }
        else if (state.begAutoField === 'bank') { bankEl.value = ''; state.begAutoField = null; }
      } else if (hand !== null && (!state.begManual.bank || state.begAutoField === 'bank')) {
        bankEl.value = formatInputNum(round2(total - hand));
        state.begAutoField = 'bank';
        state.begManual.bank = false;
      } else if (bank !== null && (!state.begManual.hand || state.begAutoField === 'hand')) {
        handEl.value = formatInputNum(round2(total - bank));
        state.begAutoField = 'hand';
        state.begManual.hand = false;
      }
    } else if (editedKey === 'hand') {
      if (hand === null) {
        if (state.begAutoField === 'bank') { bankEl.value = ''; state.begAutoField = null; }
        else if (state.begAutoField === 'total') {
          totalEl.value = bank !== null ? formatInputNum(bank) : '';
          if (bank === null) state.begAutoField = null;
        }
      } else if (total !== null && state.begAutoField !== 'total') {
        bankEl.value = formatInputNum(round2(total - hand));
        state.begAutoField = 'bank';
        state.begManual.bank = false;
      } else if (bank !== null) {
        totalEl.value = formatInputNum(round2(hand + bank));
        state.begAutoField = 'total';
        state.begManual.total = false;
      }
    } else if (editedKey === 'bank') {
      if (bank === null) {
        if (state.begAutoField === 'hand') { handEl.value = ''; state.begAutoField = null; }
        else if (state.begAutoField === 'total') {
          totalEl.value = hand !== null ? formatInputNum(hand) : '';
          if (hand === null) state.begAutoField = null;
        }
      } else if (total !== null && state.begAutoField !== 'total') {
        handEl.value = formatInputNum(round2(total - bank));
        state.begAutoField = 'hand';
        state.begManual.hand = false;
      } else if (hand !== null) {
        totalEl.value = formatInputNum(round2(hand + bank));
        state.begAutoField = 'total';
        state.begManual.total = false;
      }
    }

    recalculateEndingCashSplit(null);
  }

  function recalculateEndingCashSplit(editedEndSide = null) {
    const endHandEl = document.getElementById('cf-cfg-end-hand');
    const endBankEl = document.getElementById('cf-cfg-end-bank');
    const targetLbl = document.getElementById('cf-end-total-readout');
    const targetTotal = computeCurrentTargetTotalFund();

    if (targetLbl) targetLbl.textContent = formatDisplayPeso(targetTotal);
    if (!endHandEl || !endBankEl) return;

    if (editedEndSide === 'hand') {
      const val = parseOptionalNum(endHandEl.value);
      if (val === null) {
        state.endingCashMode = 'auto';
        endBankEl.value = '';
        recalculateEndingCashSplit(null);
        return;
      }
      state.endingCashMode = 'manual-hand';
      endBankEl.value = formatInputNum(round2(targetTotal - val));
      return;
    }

    if (editedEndSide === 'bank') {
      const val = parseOptionalNum(endBankEl.value);
      if (val === null) {
        state.endingCashMode = 'auto';
        endHandEl.value = '';
        recalculateEndingCashSplit(null);
        return;
      }
      state.endingCashMode = 'manual-bank';
      endHandEl.value = formatInputNum(round2(targetTotal - val));
      return;
    }

    // Automatic refresh when Beginning Balance or selected transactions change
    if (state.endingCashMode === 'manual-hand') {
      const curHand = parseOptionalNum(endHandEl.value);
      if (curHand !== null) {
        endBankEl.value = formatInputNum(round2(targetTotal - curHand));
        return;
      }
      state.endingCashMode = 'auto';
    } else if (state.endingCashMode === 'manual-bank') {
      const curBank = parseOptionalNum(endBankEl.value);
      if (curBank !== null) {
        endHandEl.value = formatInputNum(round2(targetTotal - curBank));
        return;
      }
      state.endingCashMode = 'auto';
    }

    const begEnabled = Boolean(document.getElementById('cf-sec-beginning')?.checked ?? true);
    const begBal = begEnabled ? parseOptionalNum(document.getElementById('cf-cfg-beg-balance')?.value) : null;
    const begHand = begEnabled ? parseOptionalNum(document.getElementById('cf-cfg-beg-hand')?.value) : null;
    const begBank = begEnabled ? parseOptionalNum(document.getElementById('cf-cfg-beg-bank')?.value) : null;

    if (begHand !== null || begBank !== null) {
      const { net } = getSelectedFlowTotals();
      const bHand = begHand !== null ? begHand : round2((begBal || 0) - (begBank || 0));
      const bBank = begBank !== null ? begBank : round2((begBal || 0) - bHand);
      let eHand = round2(bHand + net);
      if (eHand < 0 && bBank > 0) {
        eHand = 0; // Cash on Hand depleted first; remainder deducted from Cash on Bank
      }
      const eBank = round2(targetTotal - eHand);
      endHandEl.value = formatInputNum(eHand);
      endBankEl.value = formatInputNum(eBank);
    } else {
      endHandEl.value = '';
      endBankEl.value = '';
    }
  }

  function applyAutoTypeFilterOnSelection() {
    const selectedNonBeg = (state.allTransactions || []).filter(
      (tx) => state.selectedIds.has(tx.id) && !tx.isBeginningBalance
    );

    if (selectedNonBeg.length === 0) {
      state.userTypeFilterLocked = false;
      if (state.pickerFilter.type !== 'all') {
        state.pickerFilter.type = 'all';
        syncTypeFilterPopupUI(true);
        renderTransactionPickerRows();
      }
      return;
    }

    if (state.userTypeFilterLocked) return;

    const types = new Set(selectedNonBeg.map((t) => t.type));
    if (types.size === 1) {
      const onlyType = Array.from(types)[0];
      if (onlyType && state.pickerFilter.type !== onlyType) {
        state.pickerFilter.type = onlyType;
        syncTypeFilterPopupUI(true);
        renderTransactionPickerRows();
      }
    }
  }

  function syncPaperSizeUI(closePopup = false) {
    const spec = getPaperSpec();
    const root = document.getElementById('page-cashflow-report');
    const modal = document.getElementById('cf-preview-expand-modal');
    if (root) root.setAttribute('data-paper-size', spec.id);
    if (modal) modal.setAttribute('data-paper-size', spec.id);

    let printStyleEl = document.getElementById('cf-print-page-style');
    if (!printStyleEl && typeof document !== 'undefined' && document.head) {
      printStyleEl = document.createElement('style');
      printStyleEl.id = 'cf-print-page-style';
      document.head.appendChild(printStyleEl);
    }
    if (printStyleEl) {
      printStyleEl.textContent = spec.printCss;
    }

    const edSel = document.getElementById('cf-ed-pagesize-select');
    if (edSel && edSel.value !== spec.id) edSel.value = spec.id;
  }

  function setPaperSize(nextSize, { triggerPreview = true, reflowEditor = true, closePopup = true } = {}) {
    const normalized = normalizePaperSize(nextSize);
    const changed = state.pageSize !== normalized;
    state.pageSize = normalized;
    syncPaperSizeUI(closePopup);

    if (!changed) return;

    if (state.previewDocumentHtml) {
      renderPreviewDOM();
    }
    if (triggerPreview) {
      scheduleLivePreview(80);
    }
    if (reflowEditor && Array.isArray(state.pageEditors) && state.pageEditors.length > 0 && state.stage === 'edit') {
      reflowEditorPages();
    } else if (state.stage === 'edit') {
      updatePageMetrics();
    }
  }

  function readConfigFromUI() {
    return {
      title: document.getElementById('cf-cfg-title')?.value?.trim() || DEFAULT_TITLE,
      reportDate: document.getElementById('cf-cfg-report-date')?.value || todayIso(),
      customGroupHeading: document.getElementById('cf-cfg-group-heading')?.value?.trim() || '',
      pageSize: normalizePaperSize(state.pageSize),
      selectedTransactionIds: Array.from(state.selectedIds),
      sections: getSelectedSectionsFromUI(),
      beginningReconciliation: {
        manualMode: !state.beginningBalanceAuto || state.beginningSplitAuto,
        beginningBalance: document.getElementById('cf-cfg-beg-balance')?.value ?? '',
        cashOnHand: document.getElementById('cf-cfg-beg-hand')?.value ?? '',
        cashOnBank: document.getElementById('cf-cfg-beg-bank')?.value ?? '',
      },
      cashReconciliation: {
        endingCashOnHand: document.getElementById('cf-cfg-end-hand')?.value ?? '',
        endingCashOnBank: document.getElementById('cf-cfg-end-bank')?.value ?? '',
      },
      signatories: {
        preparedBy: {
          name: document.getElementById('cf-sig-prep-name')?.value?.trim() || '',
          position: document.getElementById('cf-sig-prep-pos')?.value?.trim() || '',
        },
        auditedBy: {
          name: document.getElementById('cf-sig-aud-name')?.value?.trim() || '',
          position: document.getElementById('cf-sig-aud-pos')?.value?.trim() || '',
        },
        notedBy: {
          name: document.getElementById('cf-sig-not-name')?.value?.trim() || '',
          position: document.getElementById('cf-sig-not-pos')?.value?.trim() || '',
        },
        adviser: {
          enabled: Boolean(document.getElementById('cf-sig-adv-enabled')?.checked),
          name: document.getElementById('cf-sig-adv-name')?.value?.trim() || '',
          position: document.getElementById('cf-sig-adv-pos')?.value?.trim() || '',
        },
      },
    };
  }

  function buildPayloadKey(cfg) {
    const sortedIds = [...(cfg.selectedTransactionIds || [])].map(Number).sort((a, b) => a - b);
    return JSON.stringify({
      title: cfg.title,
      reportDate: cfg.reportDate,
      customGroupHeading: cfg.customGroupHeading,
      pageSize: normalizePaperSize(cfg.pageSize),
      selectedTransactionIds: sortedIds,
      sections: cfg.sections,
      beginningReconciliation: cfg.beginningReconciliation,
      cashReconciliation: cfg.cashReconciliation,
      signatories: cfg.signatories,
    });
  }

  function applyConfigToUI(cfg) {
    if (!cfg) return;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
    setVal('cf-cfg-title', cfg.title || DEFAULT_TITLE);
    setVal('cf-cfg-report-date', cfg.reportDate || todayIso());
    setVal('cf-cfg-group-heading', cfg.customGroupHeading || '');
    setPaperSize(cfg.pageSize || 'folio', { triggerPreview: false, reflowEditor: false, closePopup: true });
    setVal('cf-cfg-beg-balance', cfg.beginningReconciliation?.beginningBalance ?? '');
    setVal('cf-cfg-beg-hand', cfg.beginningReconciliation?.cashOnHand ?? '');
    setVal('cf-cfg-beg-bank', cfg.beginningReconciliation?.cashOnBank ?? '');
    setVal('cf-cfg-end-hand', cfg.cashReconciliation?.endingCashOnHand ?? '');
    setVal('cf-cfg-end-bank', cfg.cashReconciliation?.endingCashOnBank ?? '');

    state.beginningBalanceAuto = cfg.beginningReconciliation?.manualMode === false;
    state.beginningSplitAuto = false;
    state.begManual = {
      total: !state.beginningBalanceAuto && parseOptionalNum(cfg.beginningReconciliation?.beginningBalance) !== null,
      hand: !state.beginningBalanceAuto && parseOptionalNum(cfg.beginningReconciliation?.cashOnHand) !== null,
      bank: !state.beginningBalanceAuto && parseOptionalNum(cfg.beginningReconciliation?.cashOnBank) !== null,
    };
    state.begAutoField = null;
    state.endingCashMode =
      parseOptionalNum(cfg.cashReconciliation?.endingCashOnHand) !== null ? 'manual-hand' : 'auto';

    const begCb = document.getElementById('cf-sec-beginning');
    const endCb = document.getElementById('cf-sec-ending');
    if (begCb && cfg.sections && Object.prototype.hasOwnProperty.call(cfg.sections, 'beginningBalance')) {
      begCb.checked = Boolean(cfg.sections.beginningBalance);
    }
    if (endCb && cfg.sections && Object.prototype.hasOwnProperty.call(cfg.sections, 'endingCashSplit')) {
      endCb.checked = Boolean(cfg.sections.endingCashSplit);
    }

    reconcileBeginningCashInputs();

    setVal('cf-sig-prep-name', cfg.signatories?.preparedBy?.name || '');
    setVal('cf-sig-prep-pos', cfg.signatories?.preparedBy?.position || '');
    setVal('cf-sig-aud-name', cfg.signatories?.auditedBy?.name || '');
    setVal('cf-sig-aud-pos', cfg.signatories?.auditedBy?.position || '');
    setVal('cf-sig-not-name', cfg.signatories?.notedBy?.name || '');
    setVal('cf-sig-not-pos', cfg.signatories?.notedBy?.position || '');
    const advCb = document.getElementById('cf-sig-adv-enabled');
    if (advCb) advCb.checked = cfg.signatories?.adviser?.enabled !== false;
    setVal('cf-sig-adv-name', cfg.signatories?.adviser?.name || '');
    setVal('cf-sig-adv-pos', cfg.signatories?.adviser?.position || '');

    syncAdviserInputState();
    syncReconciliationVisibility();
  }

  function syncAdviserInputState() {
    const enabled = Boolean(document.getElementById('cf-sig-adv-enabled')?.checked);
    const advName = document.getElementById('cf-sig-adv-name');
    const advPos = document.getElementById('cf-sig-adv-pos');
    const advRow = document.getElementById('cf-sig-adv-row');
    const addBtn = document.getElementById('cf-btn-add-adviser');
    if (advName) advName.disabled = !enabled;
    if (advPos) advPos.disabled = !enabled;
    if (advRow) advRow.classList.toggle('hidden', !enabled);
    if (addBtn) addBtn.classList.toggle('hidden', enabled);
  }

  function fillSignatoriesFromOfficers(onlyEmpty = false) {
    const officers = state.metadata?.officers || [];
    const findOfficer = (...roles) => {
      const normalizedRoles = roles.map((role) => role.toLowerCase());
      const positionOf = (officer) => String(officer.position || '').trim().toLowerCase();
      const exactMatch = officers.find((officer) => normalizedRoles.includes(positionOf(officer)));
      if (exactMatch) return exactMatch;

      return officers.find((officer) => {
        const position = positionOf(officer);
        if (normalizedRoles.includes('president') && position.includes('vice president')) return false;
        return normalizedRoles.some((role) => position.includes(role));
      });
    };

    const fillFields = (officer, nameId, positionId) => {
      if (!officer) return;
      const nameInput = document.getElementById(nameId);
      const positionInput = document.getElementById(positionId);
      if (nameInput && (!onlyEmpty || !nameInput.value.trim())) nameInput.value = officer.name || '';
      if (positionInput && (!onlyEmpty || !positionInput.value.trim())) {
        positionInput.value = officer.position ? `${officer.position}, JPCS` : '';
      }
    };

    fillFields(findOfficer('treasurer'), 'cf-sig-prep-name', 'cf-sig-prep-pos');
    fillFields(findOfficer('auditor'), 'cf-sig-aud-name', 'cf-sig-aud-pos');
    fillFields(findOfficer('president'), 'cf-sig-not-name', 'cf-sig-not-pos');

    const adviser = findOfficer('adviser', 'advisor');
    if (adviser) {
      const nameInput = document.getElementById('cf-sig-adv-name');
      const positionInput = document.getElementById('cf-sig-adv-pos');
      const hasExistingEntry = Boolean(nameInput?.value.trim() || positionInput?.value.trim());
      if (!onlyEmpty || !hasExistingEntry) {
        const adviserCheckbox = document.getElementById('cf-sig-adv-enabled');
        if (adviserCheckbox) adviserCheckbox.checked = true;
      }
      fillFields(adviser, 'cf-sig-adv-name', 'cf-sig-adv-pos');
      syncAdviserInputState();
    }
  }

  function syncReconciliationVisibility() {
    const sections = getSelectedSectionsFromUI();
    const begEnabled = sections.beginningBalance !== false;
    const endEnabled = Boolean(sections.endingCashSplit);

    const begBox = document.getElementById('cf-beg-reconciliation-box');
    const begFields = document.getElementById('cf-beg-fields');
    if (begBox) begBox.classList.toggle('is-disabled', !begEnabled);
    if (begFields) begFields.classList.toggle('hidden', !begEnabled);

    const endBox = document.getElementById('cf-reconciliation-box');
    const endFields = document.getElementById('cf-end-fields');
    if (endBox) endBox.classList.toggle('is-disabled', !endEnabled);
    if (endFields) endFields.classList.toggle('hidden', !endEnabled);

    recalculateEndingCashSplit(null);
  }

  // ============================================
  // 3-STEP NAVIGATION & MOBILE PANE SWITCHER
  // ============================================
  function syncStepperStates() {
    const t1 = document.getElementById('cf-tab-step1');
    const t2 = document.getElementById('cf-tab-step2');
    const t3 = document.getElementById('cf-tab-edit');
    const n1 = document.getElementById('cf-num-step1');
    const n2 = document.getElementById('cf-num-step2');
    const n3 = document.getElementById('cf-num-edit');
    const hasSelections = state.selectedIds.size > 0;
    const hasDoc = Boolean(state.documentJson);

    [t1, t2, t3].forEach((b) => b && b.classList.remove('active', 'completed'));
    if (t3) t3.disabled = !(hasSelections || hasDoc);

    if (state.stage === 'step1') {
      if (t1) t1.classList.add('active');
    } else if (state.stage === 'step2') {
      if (t2) t2.classList.add('active');
      if (t1 && hasSelections) t1.classList.add('completed');
    } else if (state.stage === 'edit') {
      if (t3) t3.classList.add('active');
      if (t1 && hasSelections) t1.classList.add('completed');
      if (t2 && (hasSelections || hasDoc)) t2.classList.add('completed');
    }

    if (n1) n1.textContent = t1?.classList.contains('completed') ? '✓' : '1';
    if (n2) n2.textContent = t2?.classList.contains('completed') ? '✓' : '2';
    if (n3) n3.textContent = '3';
  }

  function setMobilePane(pane) {
    state.mobilePane = pane === 'preview' ? 'preview' : 'config';
    const wrap = document.getElementById('cf-workspace-wrap');
    if (wrap) wrap.dataset.mobilePane = state.mobilePane;
    document.querySelectorAll('.cf-mobile-pane-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pane === state.mobilePane);
    });
    if (state.mobilePane === 'preview') {
      requestAnimationFrame(() => applyPreviewScaleAndPagination());
    }
  }

  function setStage(stage) {
    if (stage === 'edit' && !state.documentJson) {
      showToast('Select transactions in Step 1 before opening Edit & Export.', 'warning');
      stage = 'step1';
    }

    state.stage = stage;
    const workspace = document.getElementById('cf-workspace-wrap');
    const editPanel = document.getElementById('cf-stage-edit');
    const step1Panel = document.getElementById('cf-step-step1');
    const step2Panel = document.getElementById('cf-step-step2');

    if (stage === 'edit') {
      if (workspace) workspace.classList.remove('active');
      if (editPanel) editPanel.classList.add('active');
      syncEditorToolbarUI();
      updatePageMetrics();
    } else {
      if (editPanel) editPanel.classList.remove('active');
      if (workspace) workspace.classList.add('active');
      if (step1Panel) step1Panel.classList.toggle('active', stage === 'step1');
      if (step2Panel) step2Panel.classList.toggle('active', stage === 'step2');
      requestAnimationFrame(() => applyPreviewScaleAndPagination());
    }

    syncStepperStates();
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  // ============================================
  // LIVE JPCS FOLIO PREVIEW (WORD-STYLE PAGES WITH HEADER + FOOTER)
  // ============================================
  function updatePreviewBadge(mode, text) {
    const badge = document.getElementById('cf-preview-sync-badge');
    if (!badge) return;
    badge.className = `cf-preview-sync-badge ${mode}`;
    badge.textContent = text;
  }

  function computeScaleForViewport(viewportEl, zoomSetting) {
    if (!viewportEl) return 0.72;
    const spec = getPaperSpec();
    const availW = Math.max(220, (viewportEl.clientWidth || 640) - 28);
    const fitScale = Math.min(1.0, Math.max(0.32, availW / spec.widthPx));
    if (zoomSetting === 'fit') return fitScale;
    return Math.min(1.5, Math.max(0.4, Number(zoomSetting) || fitScale));
  }

  function measureBlockHeight(el) {
    if (!el) return 0;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    const rawH = (rect && rect.height) ? rect.height : (el.offsetHeight || 0);
    if (!rawH) return 0;
    let mb = 0;
    if (typeof window.getComputedStyle === 'function') {
      const cs = window.getComputedStyle(el);
      mb = parseFloat(cs?.marginBottom) || 0;
    }
    return rawH + mb;
  }

  function isSpacerBlock(el) {
    if (!el || el.tagName !== 'P') return false;
    return (el.textContent || '').trim() === '' && !el.querySelector('img, table, br');
  }

  function serializeTableShell(tableEl, colgroupHtml, theadHtml, rowHtmlList) {
    const attrs = [];
    if (tableEl.className) attrs.push(`class="${escHtml(tableEl.className)}"`);
    const variant = tableEl.getAttribute('data-table-variant');
    if (variant) attrs.push(`data-table-variant="${escHtml(variant)}"`);
    const widths = tableEl.getAttribute('data-col-widths');
    if (widths) attrs.push(`data-col-widths="${escHtml(widths)}"`);
    return `<table ${attrs.join(' ')}>${colgroupHtml}${theadHtml}<tbody>${rowHtmlList.join('')}</tbody></table>`;
  }

  function paginateDocumentHtml(htmlString) {
    const cleanHtml = String(htmlString || '').trim();
    if (!cleanHtml) return [];

    const measurer = document.getElementById('cf-preview-measurer');
    if (!measurer) return [cleanHtml];

    measurer.innerHTML = cleanHtml;
    const children = Array.from(measurer.children || []);
    if (children.length === 0) {
      measurer.innerHTML = '';
      return [cleanHtml];
    }

    const budgetPx = getPaperSpec().budgetPx;
    const pages = [];
    let curChunks = [];
    let curHeight = 0;

    const flushPage = () => {
      if (curChunks.length > 0) {
        pages.push(curChunks.join(''));
        curChunks = [];
        curHeight = 0;
      }
    };

    for (const el of children) {
      if (el.classList?.contains('cf-page-break') || el.getAttribute?.('data-page-break') === 'true') {
        flushPage();
        continue;
      }

      if (curChunks.length === 0 && isSpacerBlock(el)) {
        continue;
      }

      const elHeight = measureBlockHeight(el);
      if (elHeight <= 0) {
        curChunks.push(el.outerHTML);
        continue;
      }

      if (el.tagName === 'TABLE') {
        if (curHeight + elHeight <= budgetPx) {
          curChunks.push(el.outerHTML);
          curHeight += elHeight;
          continue;
        }

        const variant = el.getAttribute?.('data-table-variant') || '';
        const keepTogether = variant === 'borderless' || elHeight <= budgetPx * 0.42;
        if (keepTogether) {
          if (curChunks.length > 0) flushPage();
          curChunks.push(el.outerHTML);
          curHeight += elHeight;
          continue;
        }

        // Tall bordered ledger/breakdown table: split cleanly by row (never slice a <tr>)
        const colgroup = el.querySelector('colgroup')?.outerHTML || '';
        const theadEl = el.querySelector('thead');
        const theadHtml = theadEl ? theadEl.outerHTML : '';
        const theadH = theadEl ? measureBlockHeight(theadEl) : 0;
        const rows = Array.from(el.querySelectorAll('tbody > tr'));

        if (rows.length === 0) {
          if (curChunks.length > 0) flushPage();
          curChunks.push(el.outerHTML);
          curHeight += elHeight;
          continue;
        }

        let curRows = [];
        if (curHeight + theadH > budgetPx && curChunks.length > 0) {
          flushPage();
        }
        if (theadH > 0) curHeight += theadH;

        for (const tr of rows) {
          const rh = measureBlockHeight(tr) || 26;
          if (curHeight + rh > budgetPx) {
            if (curRows.length > 0) {
              curChunks.push(serializeTableShell(el, colgroup, theadHtml, curRows));
              curRows = [];
            }
            flushPage();
            curHeight = theadH;
          }
          curRows.push(tr.outerHTML);
          curHeight += rh;
        }
        if (curRows.length > 0) {
          curChunks.push(serializeTableShell(el, colgroup, theadHtml, curRows));
          curHeight += 8; // table bottom margin
        }
        continue;
      }

      if (curChunks.length > 0 && curHeight + elHeight > budgetPx) {
        flushPage();
        if (isSpacerBlock(el)) continue;
      }

      curChunks.push(el.outerHTML);
      curHeight += elHeight;
    }

    flushPage();
    measurer.innerHTML = '';
    return pages.length > 0 ? pages : [cleanHtml];
  }

  function buildTemplateHeaderChrome() {
    return '<div class="cf-template-header-chrome" title="Official BatStateU / JPCS Lipa Chapter Letterhead (Template)"><img src="assets/images/cashflow-template-bg.png" alt="" class="cf-template-chrome-img cf-template-chrome-img-top" draggable="false"></div>';
  }

  function buildTemplateFooterChrome() {
    return '<div class="cf-template-footer-chrome" title="Official JPCS Footer Artwork (Template)"><img src="assets/images/cashflow-template-bg.png" alt="" class="cf-template-chrome-img cf-template-chrome-img-bottom" draggable="false"></div>';
  }

  function buildSheetMarkup(pageHtml, pageIndex) {
    return `
      <div class="cf-doc-sheet cf-doc-sheet-page" data-page-index="${pageIndex}">
        ${buildTemplateHeaderChrome()}
        <div class="cf-preview-doc-mount">
          <div class="cf-doc-content">${pageHtml}</div>
        </div>
        ${buildTemplateFooterChrome()}
      </div>
    `;
  }

  function buildPagesStackHtml(pages) {
    return pages.map((pageHtml, idx) => `
      <div class="cf-word-page-frame" data-page-index="${idx + 1}">
        ${buildSheetMarkup(pageHtml, idx + 1)}
      </div>
    `).join('');
  }

  function syncTypeFilterPopupUI(closePopup = false) {
    const labelMap = { all: 'All', income: 'Income', expense: 'Expense' };
    const t = state.pickerFilter.type || 'all';
    const trigger = document.getElementById('cf-tx-type-trigger');
    const lbl = document.getElementById('cf-tx-type-label');
    const menu = document.getElementById('cf-tx-type-menu');
    if (lbl) lbl.textContent = labelMap[t] || 'All';
    if (trigger) trigger.classList.toggle('filtered', t !== 'all');
    document.querySelectorAll('#cf-tx-type-menu .cf-filter-option').forEach((opt) => {
      const isSel = opt.dataset.type === t;
      opt.classList.toggle('active', isSel);
      opt.setAttribute('aria-checked', isSel ? 'true' : 'false');
    });
    if (closePopup && menu) {
      menu.classList.add('hidden');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
  }

  function applyScaleToPagesStack({ viewportId, wrapId, stackId, zoomLabelId, pageLabelId, zoomSetting, activePage }) {
    const viewport = document.getElementById(viewportId);
    const wrap = document.getElementById(wrapId);
    const stack = document.getElementById(stackId);
    if (!viewport || !wrap || !stack) return { activePage: 1, scale: 0.72, total: 1 };

    const spec = getPaperSpec();
    const total = Math.max(1, state.previewPagesHtml.length || 1);
    const scale = computeScaleForViewport(viewport, zoomSetting);
    stack.dataset.currentScale = String(scale);
    stack.style.transform = `scale(${scale})`;

    const fallbackHeight = total * spec.heightPx + Math.max(0, total - 1) * FOLIO_PAGE_GAP_PX;
    const naturalHeight = Math.max(spec.heightPx, stack.scrollHeight || fallbackHeight);
    wrap.style.width = `${Math.round(spec.widthPx * scale)}px`;
    wrap.style.height = `${Math.round(naturalHeight * scale)}px`;

    const clampedPage = Math.min(Math.max(1, activePage), total);
    const zLbl = document.getElementById(zoomLabelId);
    if (zLbl) zLbl.textContent = zoomSetting === 'fit' ? `${Math.round(scale * 100)}% (Fit)` : `${Math.round(scale * 100)}%`;
    const pLbl = document.getElementById(pageLabelId);
    if (pLbl) pLbl.textContent = `${clampedPage} / ${total}`;

    return { activePage: clampedPage, scale, total };
  }

  function applyPreviewScaleAndPagination() {
    if (!state.previewDocumentHtml) return;

    const res = applyScaleToPagesStack({
      viewportId: 'cf-preview-viewport',
      wrapId: 'cf-preview-scale-wrap',
      stackId: 'cf-preview-pages-stack',
      zoomLabelId: 'cf-pv-zoom-label',
      pageLabelId: 'cf-pv-page-label',
      zoomSetting: state.previewZoom,
      activePage: state.previewActivePage,
    });
    state.previewPageCount = res.total;
    state.previewActivePage = res.activePage;

    const prevBtn = document.getElementById('cf-pv-prev-page');
    const nextBtn = document.getElementById('cf-pv-next-page');
    if (prevBtn) prevBtn.disabled = state.previewActivePage <= 1;
    if (nextBtn) nextBtn.disabled = state.previewActivePage >= state.previewPageCount;

    if (state.expandOpen) {
      applyExpandedPreviewScale();
    }
    syncViewportPanState(document.getElementById('cf-preview-viewport'));
  }

  function renderExpandedThumbnails() {
    const thumbsEl = document.getElementById('cf-expand-thumbs-list');
    if (!thumbsEl) return;
    const pages = state.previewPagesHtml || [];
    const active = Math.min(Math.max(1, state.previewActivePage), Math.max(1, pages.length));
    thumbsEl.innerHTML = pages.map((pageHtml, idx) => {
      const pNum = idx + 1;
      return `
        <button type="button" class="cf-expand-thumb-item ${pNum === active ? 'active' : ''}" data-thumb-page="${pNum}" title="Page ${pNum}">
          <div class="cf-expand-thumb-canvas">${buildSheetMarkup(pageHtml, pNum)}</div>
          <span class="cf-expand-thumb-num">${pNum}</span>
        </button>
      `;
    }).join('');
  }

  function renderExpandedSinglePage() {
    const slot = document.getElementById('cf-expand-single-slot');
    if (!slot) return;
    const pages = state.previewPagesHtml || [];
    if (pages.length === 0) {
      slot.innerHTML = '';
      return;
    }
    const total = pages.length;
    const active = Math.min(Math.max(1, state.previewActivePage), total);
    state.previewActivePage = active;
    slot.innerHTML = buildSheetMarkup(pages[active - 1] || '', active);

    document.querySelectorAll('#cf-expand-thumbs-list .cf-expand-thumb-item').forEach((btn) => {
      const isMatch = parseInt(btn.dataset.thumbPage, 10) === active;
      btn.classList.toggle('active', isMatch);
      if (isMatch && typeof btn.scrollIntoView === 'function') {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });

    applyExpandedPreviewScale();
  }

  function applyExpandedPreviewScale() {
    const viewport = document.getElementById('cf-expand-viewport');
    const slot = document.getElementById('cf-expand-single-slot');
    const sheet = slot?.querySelector('.cf-doc-sheet-page');
    if (!viewport || !slot) return;

    const spec = getPaperSpec();
    const total = Math.max(1, state.previewPagesHtml.length || 1);
    const active = Math.min(Math.max(1, state.previewActivePage), total);

    const availW = Math.max(240, (viewport.clientWidth || 960) - 36);
    const availH = Math.max(300, (viewport.clientHeight || 780) - 28);
    const fitScale = Math.min(1.0, Math.max(0.28, Math.min(availW / spec.widthPx, availH / spec.heightPx)));
    const scale = state.expandZoom === 'fit'
      ? fitScale
      : Math.min(1.5, Math.max(0.35, Number(state.expandZoom) || fitScale));

    viewport.classList.toggle('allow-scroll', state.expandZoom !== 'fit');
    slot.dataset.currentScale = String(scale);
    slot.style.width = `${Math.round(spec.widthPx * scale)}px`;
    slot.style.height = `${Math.round(spec.heightPx * scale)}px`;
    if (sheet) {
      sheet.style.transform = `scale(${scale})`;
    }

    const zLbl = document.getElementById('cf-exp-zoom-label');
    if (zLbl) zLbl.textContent = state.expandZoom === 'fit' ? `${Math.round(scale * 100)}% (Fit)` : `${Math.round(scale * 100)}%`;
    const pLbl = document.getElementById('cf-exp-page-label');
    if (pLbl) pLbl.textContent = `${active} / ${total}`;

    const prevBtn = document.getElementById('cf-exp-prev-page');
    const nextBtn = document.getElementById('cf-exp-next-page');
    if (prevBtn) prevBtn.disabled = active <= 1;
    if (nextBtn) nextBtn.disabled = active >= total;
    syncViewportPanState(viewport);
  }

  function syncViewportPanState(viewportEl) {
    if (!viewportEl) return;
    const canPanX = (viewportEl.scrollWidth || 0) > (viewportEl.clientWidth || 0) + 2;
    const canPanY = (viewportEl.scrollHeight || 0) > (viewportEl.clientHeight || 0) + 2;
    viewportEl.classList.toggle('is-pannable', canPanX || canPanY);
  }

  function bindDragPan(viewportId) {
    const vp = document.getElementById(viewportId);
    if (!vp) return;
    let activeDrag = null;

    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const canPanX = (vp.scrollWidth || 0) > (vp.clientWidth || 0) + 2;
      const canPanY = (vp.scrollHeight || 0) > (vp.clientHeight || 0) + 2;
      if (!canPanX && !canPanY) return;

      e.preventDefault();
      activeDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: vp.scrollLeft || 0,
        scrollTop: vp.scrollTop || 0,
      };
      vp.classList.add('is-panning');
      if (typeof vp.setPointerCapture === 'function') {
        try { vp.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      vp.scrollLeft = activeDrag.scrollLeft - (e.clientX - activeDrag.startX);
      vp.scrollTop = activeDrag.scrollTop - (e.clientY - activeDrag.startY);
    });

    const stopDrag = (e) => {
      if (!activeDrag || (e && e.pointerId !== undefined && e.pointerId !== activeDrag.pointerId)) return;
      if (typeof vp.releasePointerCapture === 'function' && activeDrag.pointerId !== undefined) {
        try { vp.releasePointerCapture(activeDrag.pointerId); } catch (_) {}
      }
      activeDrag = null;
      vp.classList.remove('is-panning');
    };

    vp.addEventListener('pointerup', stopDrag);
    vp.addEventListener('pointercancel', stopDrag);
    vp.addEventListener('lostpointercapture', stopDrag);
  }

  function syncActivePageFromViewportScroll(viewportEl, stackId, pageLabelId, prevBtnId, nextBtnId) {
    const stack = document.getElementById(stackId);
    if (!viewportEl || !stack) return;
    const spec = getPaperSpec();
    const scale = parseFloat(stack.dataset.currentScale || '0.72') || 0.72;
    const frames = Array.from(stack.querySelectorAll('.cf-word-page-frame'));
    const total = Math.max(1, frames.length || state.previewPageCount || 1);
    const scrollY = (viewportEl.scrollTop || 0) / scale;

    let current = 1;
    for (let i = 0; i < frames.length; i += 1) {
      const top = frames[i].offsetTop || (i * (spec.heightPx + FOLIO_PAGE_GAP_PX));
      if (scrollY + 140 >= top) current = i + 1;
    }
    state.previewActivePage = Math.min(Math.max(1, current), total);

    const pLbl = document.getElementById(pageLabelId);
    if (pLbl) pLbl.textContent = `${state.previewActivePage} / ${total}`;
    const prevBtn = document.getElementById(prevBtnId);
    const nextBtn = document.getElementById(nextBtnId);
    if (prevBtn) prevBtn.disabled = state.previewActivePage <= 1;
    if (nextBtn) nextBtn.disabled = state.previewActivePage >= total;
  }

  function renderPreviewDOM() {
    const emptyEl = document.getElementById('cf-preview-empty');
    const scaleWrap = document.getElementById('cf-preview-scale-wrap');
    const previewStack = document.getElementById('cf-preview-pages-stack');
    const thumbsEl = document.getElementById('cf-expand-thumbs-list');
    const singleSlot = document.getElementById('cf-expand-single-slot');

    if (!state.previewDocumentHtml) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (scaleWrap) scaleWrap.classList.add('hidden');
      if (previewStack) previewStack.innerHTML = '';
      if (thumbsEl) thumbsEl.innerHTML = '';
      if (singleSlot) singleSlot.innerHTML = '';
      state.previewPagesHtml = [];
      state.previewPageCount = 1;
      state.previewActivePage = 1;
      const pageLbl = document.getElementById('cf-pv-page-label');
      if (pageLbl) pageLbl.textContent = '1 / 1';
      updatePreviewBadge('empty', 'No records yet');
      return;
    }

    const pages = paginateDocumentHtml(state.previewDocumentHtml);
    state.previewPagesHtml = pages;
    state.previewPageCount = Math.max(1, pages.length);
    if (state.previewActivePage > state.previewPageCount) {
      state.previewActivePage = state.previewPageCount;
    }

    const stackMarkup = buildPagesStackHtml(pages);
    if (emptyEl) emptyEl.classList.add('hidden');
    if (scaleWrap) scaleWrap.classList.remove('hidden');
    if (previewStack) previewStack.innerHTML = stackMarkup;
    renderExpandedThumbnails();
    renderExpandedSinglePage();
    requestAnimationFrame(() => applyPreviewScaleAndPagination());
  }

  async function runLivePreviewFetch(force = false) {
    const cfg = readConfigFromUI();
    state.config = cfg;
    const key = buildPayloadKey(cfg);
    const hasSelections = state.selectedIds.size > 0;

    if (!force && key === state.lastPreviewKey && state.previewDocumentHtml) {
      updatePreviewBadge(hasSelections ? 'ready' : 'empty', hasSelections ? 'Synced' : 'No records yet');
      return {
        financialSnapshot: state.previewSnapshot,
        documentJson: state.previewDocumentJson,
        documentHtml: state.previewDocumentHtml,
      };
    }

    const seq = ++state.previewSeq;
    state.previewLoading = true;
    updatePreviewBadge('loading', 'Updating...');

    try {
      let res;
      try {
        res = await apiPost('/reports/preview', cfg);
      } catch (error) {
        // The preview request is read-only, so retry once after a brief API restart.
        if (!(error instanceof TypeError)) throw error;
        if (seq !== state.previewSeq) return null;

        updatePreviewBadge('loading', 'Reconnecting...');
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (seq !== state.previewSeq) return null;

        res = await apiPost('/reports/preview', cfg);
      }
      if (seq !== state.previewSeq) return null; // Discard stale response
      if (!res || !res.success || !res.data) {
        throw new Error(res?.message || 'Preview error');
      }
      state.previewSnapshot = res.data.financialSnapshot;
      state.previewDocumentJson = res.data.documentJson;
      state.previewDocumentHtml = res.data.documentHtml;
      state.lastPreviewKey = key;
      state.previewLoading = false;
      updatePreviewBadge(state.selectedIds.size > 0 ? 'ready' : 'empty', state.selectedIds.size > 0 ? 'Live' : 'No records yet');
      renderPreviewDOM();
      return res.data;
    } catch (err) {
      if (seq !== state.previewSeq) return null;
      state.previewLoading = false;
      updatePreviewBadge('empty', 'Error');
      return null;
    }
  }

  function scheduleLivePreview(delayMs = 180) {
    if (state.previewTimer) {
      clearTimeout(state.previewTimer);
      state.previewTimer = null;
    }
    updatePreviewBadge('loading', 'Updating...');
    state.previewTimer = setTimeout(() => {
      state.previewTimer = null;
      runLivePreviewFetch();
    }, delayMs);
  }

  function jumpPreviewToPage(targetPage, isExpanded = false) {
    const spec = getPaperSpec();
    const total = Math.max(1, state.previewPagesHtml.length || state.previewPageCount || 1);
    const next = Math.min(Math.max(1, targetPage), total);
    state.previewActivePage = next;

    if (isExpanded) {
      renderExpandedSinglePage();
      const pvViewport = document.getElementById('cf-preview-viewport');
      const pvStack = document.getElementById('cf-preview-pages-stack');
      if (pvViewport && pvStack) {
        const pvScale = parseFloat(pvStack.dataset.currentScale || '0.72') || 0.72;
        const frameEl = pvStack.querySelector(`.cf-word-page-frame[data-page-index="${next}"]`);
        const offset = frameEl && typeof frameEl.offsetTop === 'number' && frameEl.offsetTop > 0
          ? frameEl.offsetTop
          : (next - 1) * (spec.heightPx + FOLIO_PAGE_GAP_PX);
        pvViewport.scrollTo({ top: next === 1 ? 0 : Math.round(offset * pvScale), behavior: 'smooth' });
      }
      applyPreviewScaleAndPagination();
      return;
    }

    const viewport = document.getElementById('cf-preview-viewport');
    const stack = document.getElementById('cf-preview-pages-stack');
    if (!viewport || !stack) return;
    const scale = parseFloat(stack.dataset.currentScale || '0.72') || 0.72;
    const frameEl = stack.querySelector(`.cf-word-page-frame[data-page-index="${next}"]`);
    const offset = frameEl && typeof frameEl.offsetTop === 'number' && frameEl.offsetTop > 0
      ? frameEl.offsetTop
      : (next - 1) * (spec.heightPx + FOLIO_PAGE_GAP_PX);
    viewport.scrollTo({ top: next === 1 ? 0 : Math.round(offset * scale), behavior: 'smooth' });
    applyPreviewScaleAndPagination();
  }

  function adjustZoom(currentZoom, computedScale, delta) {
    const base = currentZoom === 'fit' ? computedScale : Number(currentZoom) || computedScale;
    const next = Math.min(1.5, Math.max(0.4, Math.round((base + delta) * 20) / 20));
    return next;
  }

  function openExpandedPreview() {
    if (!state.previewDocumentHtml) {
      showToast('Preview template is still loading.', 'warning');
      return;
    }
    const modal = document.getElementById('cf-preview-expand-modal');
    if (!modal) return;
    modal.setAttribute('data-paper-size', normalizePaperSize(state.pageSize));
    state.expandOpen = true;
    state.expandZoom = 'fit';
    document.body?.classList?.add('cf-modal-open');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    renderExpandedThumbnails();
    renderExpandedSinglePage();
    requestAnimationFrame(() => applyExpandedPreviewScale());
  }

  function closeExpandedPreview() {
    const modal = document.getElementById('cf-preview-expand-modal');
    if (!modal) return;
    state.expandOpen = false;
    document.body?.classList?.remove('cf-modal-open');
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
  }

  // ============================================
  // STEP 3: STATUS, MULTI-PAGE PAGINATION & TIPTAP EDITORS
  // ============================================
  function syncStatusAndDirtyUI() {
    const dirtyEl = document.getElementById('cf-dirty-indicator');
    if (dirtyEl) {
      dirtyEl.textContent = state.dirty ? 'Unsaved edits' : (state.currentReportId ? 'Saved to DB' : 'Not yet saved');
      dirtyEl.classList.toggle('unsaved', Boolean(state.dirty || !state.currentReportId));
    }
  }

  function extractNodePlainText(node) {
    if (!node) return '';
    if (node.type === 'text') return node.text || '';
    if (Array.isArray(node.content)) return node.content.map(extractNodePlainText).join('');
    return '';
  }

  function isEmptyParagraphNode(node) {
    return Boolean(node && node.type === 'paragraph' && extractNodePlainText(node).trim() === '');
  }

  function isSummaryOrTotalTableRow(rowNode) {
    if (!rowNode || !Array.isArray(rowNode.content)) return false;
    const text = rowNode.content
      .map((cell) => extractNodePlainText(cell))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    return /^(total|total fund|net selected cash flow|cash on bank|beginning balance|ending balance)\b/.test(text);
  }

  function renderTipTapInlineToHtml(content) {
    if (!Array.isArray(content) || content.length === 0) return '';
    return content.map((child) => {
      if (child.type === 'hardBreak') return '<br>';
      if (child.type !== 'text') return '';
      let out = escHtml(child.text || '');
      if (Array.isArray(child.marks)) {
        for (const mark of child.marks) {
          if (mark.type === 'bold') out = `<strong>${out}</strong>`;
          else if (mark.type === 'italic') out = `<em>${out}</em>`;
          else if (mark.type === 'underline') out = `<u>${out}</u>`;
          else if (mark.type === 'textStyle' && mark.attrs?.fontSize) {
            out = `<span style="font-size: ${escHtml(mark.attrs.fontSize)}">${out}</span>`;
          }
        }
      }
      return out;
    }).join('');
  }

  function renderTipTapNodeToHtml(node, forMeasure = false) {
    if (!node) return '';
    if (node.type === 'paragraph') {
      const align = node.attrs?.textAlign ? ` style="text-align: ${escHtml(node.attrs.textAlign)}"` : '';
      const inner = renderTipTapInlineToHtml(node.content);
      return `<p${align}>${inner || (forMeasure ? '&nbsp;' : '')}</p>`;
    }
    if (node.type === 'heading') {
      const lvl = Math.min(3, Math.max(1, Number(node.attrs?.level || 1)));
      const align = node.attrs?.textAlign ? ` style="text-align: ${escHtml(node.attrs.textAlign)}"` : '';
      const inner = renderTipTapInlineToHtml(node.content);
      return `<h${lvl}${align}>${inner || ''}</h${lvl}>`;
    }
    if (node.type === 'pageBreak') {
      return '<div data-page-break="true" class="cf-page-break"></div>';
    }
    if (node.type === 'table') {
      const variant = node.attrs?.tableVariant === 'borderless' ? 'borderless' : 'bordered';
      const cw = node.attrs?.colWidths ? String(node.attrs.colWidths) : '';
      const cwAttr = cw ? ` data-col-widths="${escHtml(cw)}"` : '';
      const colgroup = cw
        ? `<colgroup>${cw.split(',').map((w) => `<col style="width: ${parseFloat(w) || 50}%">`).join('')}</colgroup>`
        : '';
      const rowsHtml = (node.content || []).map((row) => {
        const cells = (row.content || []).map((cell) => {
          const tag = cell.type === 'tableHeader' ? 'th' : 'td';
          const attrs = [];
          if (cell.attrs?.colspan > 1) attrs.push(`colspan="${cell.attrs.colspan}"`);
          if (cell.attrs?.rowspan > 1) attrs.push(`rowspan="${cell.attrs.rowspan}"`);
          const inner = (cell.content || []).map((b) => renderTipTapNodeToHtml(b, forMeasure)).join('');
          return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${inner || '<p></p>'}</${tag}>`;
        }).join('');
        return `<tr>${cells}</tr>`;
      }).join('');
      return `<table data-table-variant="${variant}"${cwAttr} class="cf-report-table cf-table-${variant}">${colgroup}<tbody>${rowsHtml}</tbody></table>`;
    }
    return '';
  }

  function renderTipTapDocToHtml(docJson) {
    const content = Array.isArray(docJson?.content) ? docJson.content : [];
    return content.map((n) => renderTipTapNodeToHtml(n, false)).join('');
  }

  function splitDocJsonIntoPageDocs(docJson) {
    const rawContent = Array.isArray(docJson?.content) && docJson.content.length > 0
      ? JSON.parse(JSON.stringify(docJson.content))
      : [{ type: 'paragraph', content: [] }];

    const measurer = document.getElementById('cf-preview-measurer');
    if (!measurer) {
      return [{ type: 'doc', content: rawContent }];
    }

    const budgetPx = getPaperSpec().budgetPx;
    measurer.innerHTML = rawContent.map((n) => renderTipTapNodeToHtml(n, true)).join('');
    const children = Array.from(measurer.children || []);

    const pages = [];
    let curNodes = [];
    let curHeight = 0;

    const flushPage = () => {
      if (curNodes.length > 0) {
        pages.push({ type: 'doc', content: curNodes });
        curNodes = [];
        curHeight = 0;
      }
    };

    for (let i = 0; i < rawContent.length; i += 1) {
      const node = rawContent[i];
      const el = children[i];

      if (node.type === 'pageBreak') {
        flushPage();
        continue;
      }

      if (curNodes.length === 0 && isEmptyParagraphNode(node)) {
        continue;
      }

      const elHeight = el ? measureBlockHeight(el) : 0;
      if (elHeight <= 0) {
        curNodes.push(node);
        continue;
      }

      if (node.type === 'table') {
        if (curHeight + elHeight <= budgetPx) {
          curNodes.push(node);
          curHeight += elHeight;
          continue;
        }

        const variant = node.attrs?.tableVariant === 'borderless' ? 'borderless' : 'bordered';
        const keepTogether = variant === 'borderless' || elHeight <= budgetPx * 0.42;
        if (keepTogether) {
          if (curNodes.length > 0) flushPage();
          curNodes.push(node);
          curHeight += elHeight;
          continue;
        }

        const rowNodes = Array.isArray(node.content) ? node.content : [];
        const domRows = Array.from(el.querySelectorAll('tbody > tr'));
        if (rowNodes.length === 0 || domRows.length === 0) {
          if (curNodes.length > 0) flushPage();
          curNodes.push(node);
          curHeight += elHeight;
          continue;
        }

        let curRows = [];
        for (let rIdx = 0; rIdx < rowNodes.length; rIdx += 1) {
          const rh = domRows[rIdx] ? (measureBlockHeight(domRows[rIdx]) || 26) : 26;
          if (curHeight + rh > budgetPx && (curRows.length > 0 || curNodes.length > 0)) {
            if (curRows.length > 0) {
              curNodes.push({ type: 'table', attrs: { ...(node.attrs || {}) }, content: curRows });
              curRows = [];
            }
            flushPage();
          }
          curRows.push(rowNodes[rIdx]);
          curHeight += rh;
        }
        if (curRows.length > 0) {
          curNodes.push({ type: 'table', attrs: { ...(node.attrs || {}) }, content: curRows });
          curHeight += 8;
        }
        continue;
      }

      if (curNodes.length > 0 && curHeight + elHeight > budgetPx) {
        flushPage();
        if (isEmptyParagraphNode(node)) continue;
      }

      curNodes.push(node);
      curHeight += elHeight;
    }

    flushPage();
    measurer.innerHTML = '';

    if (pages.length === 0) {
      return [{ type: 'doc', content: [{ type: 'paragraph', content: [] }] }];
    }
    return pages;
  }

  function mergeEditorPageDocs() {
    if (!Array.isArray(state.pageEditors) || state.pageEditors.length === 0) {
      return state.documentJson || { type: 'doc', content: [{ type: 'paragraph', content: [] }] };
    }

    const mergedContent = [];
    for (let i = 0; i < state.pageEditors.length; i += 1) {
      const ed = state.pageEditors[i];
      if (!ed) continue;
      const pageJson = ed.getJSON();
      const nodes = Array.isArray(pageJson?.content) ? JSON.parse(JSON.stringify(pageJson.content)) : [];
      if (nodes.length === 0) continue;

      const prevLast = mergedContent[mergedContent.length - 1];
      const nextFirst = nodes[0];
      if (
        prevLast?.type === 'table' &&
        nextFirst?.type === 'table' &&
        prevLast.attrs?.tableVariant !== 'borderless' &&
        nextFirst.attrs?.tableVariant !== 'borderless' &&
        (prevLast.attrs?.colWidths || '') === (nextFirst.attrs?.colWidths || '') &&
        Array.isArray(prevLast.content) &&
        prevLast.content.length > 0 &&
        Array.isArray(nextFirst.content) &&
        nextFirst.content.length > 0 &&
        !isSummaryOrTotalTableRow(prevLast.content[prevLast.content.length - 1])
      ) {
        prevLast.content = prevLast.content.concat(nextFirst.content);
        nodes.shift();
      }

      for (const node of nodes) {
        mergedContent.push(node);
      }
    }

    return {
      type: 'doc',
      content: mergedContent.length > 0 ? mergedContent : [{ type: 'paragraph', content: [] }],
    };
  }

  function destroyPageEditors() {
    if (state.reflowTimer) {
      clearTimeout(state.reflowTimer);
      state.reflowTimer = null;
    }
    (state.pageEditors || []).forEach((ed) => {
      try { ed?.destroy?.(); } catch (_) {}
    });
    state.pageEditors = [];
    state.pageDocs = [];
    state.editor = null;
  }

  function setActivePageEditor(idx) {
    const total = Math.max(1, state.pageEditors.length || 1);
    const clamped = Math.min(Math.max(0, Number(idx) || 0), total - 1);
    state.activePageEditorIdx = clamped;
    state.editor = state.pageEditors[clamped] || null;
    state.activePage = clamped + 1;

    document.querySelectorAll('#cf-editor-pages-stack .cf-doc-sheet-page').forEach((sheet) => {
      sheet.classList.toggle('editor-focused', Number(sheet.dataset.pageIndex) === state.activePage);
    });

    syncEditorToolbarUI();
    updatePageMetrics();
  }

  function updatePageMetrics() {
    const labelEl = document.getElementById('cf-page-count-label');
    const pillsEl = document.getElementById('cf-page-pills');
    const stackEl = document.getElementById('cf-editor-pages-stack');
    if (!labelEl || !pillsEl) return;

    const total = Math.max(1, state.pageEditors.length || state.pageCount || 1);
    const spec = getPaperSpec();
    state.pageCount = total;
    if (state.activePage > total) state.activePage = total;

    const frames = stackEl ? Array.from(stackEl.querySelectorAll('.cf-word-page-frame')) : [];
    state.pageOffsets = frames.length > 0
      ? frames.map((f, idx) => f.offsetTop || idx * (spec.heightPx + FOLIO_PAGE_GAP_PX))
      : Array.from({ length: total }, (_, idx) => idx * (spec.heightPx + FOLIO_PAGE_GAP_PX));

    labelEl.textContent = `Page ${state.activePage} of ${total} (${spec.label})`;
    pillsEl.innerHTML = Array.from({ length: total }, (_, idx) => {
      const pNum = idx + 1;
      return `<button type="button" class="cf-page-pill ${pNum === state.activePage ? 'active' : ''}" data-jump-page="${pNum}">${pNum}</button>`;
    }).join('');
  }

  function anyEditorPageOverflows() {
    const spec = getPaperSpec();
    const maxMountH = spec.heightPx - spec.headerPx - spec.footerPx;
    const mounts = document.querySelectorAll('#cf-editor-pages-stack .cf-editor-mount');
    for (const m of mounts) {
      if ((m.scrollHeight || 0) > maxMountH + 14) return true;
    }
    return false;
  }

  function reflowEditorPages() {
    if (!Array.isArray(state.pageEditors) || state.pageEditors.length === 0) return;
    const prevIdx = state.activePageEditorIdx || 0;
    const merged = mergeEditorPageDocs();
    state.documentJson = merged;
    state.documentHtml = renderTipTapDocToHtml(merged);
    mountTiptapEditor(merged, { preservePageIdx: prevIdx });
  }

  function buildEditorPageFrameMarkup(pageIndex) {
    return `
      <div class="cf-word-page-frame" data-page-index="${pageIndex}">
        <div class="cf-doc-sheet cf-doc-sheet-page" data-page-index="${pageIndex}">
          ${buildTemplateHeaderChrome()}
          <div class="cf-editor-mount" data-editor-page="${pageIndex}"></div>
          ${buildTemplateFooterChrome()}
        </div>
      </div>
    `;
  }

  function mountTiptapEditor(docJson, { preservePageIdx = 0 } = {}) {
    const stack = document.getElementById('cf-editor-pages-stack');
    if (!stack) return;

    destroyPageEditors();
    stack.innerHTML = '';

    if (!window.PondoSyncTiptap || typeof window.PondoSyncTiptap.createReportEditor !== 'function') {
      showToast('Document editor bundle failed to load.', 'error');
      return;
    }

    syncPaperSizeUI(false);
    const pageDocs = splitDocJsonIntoPageDocs(docJson);
    state.pageDocs = pageDocs;
    stack.innerHTML = pageDocs.map((_, idx) => buildEditorPageFrameMarkup(idx + 1)).join('');

    pageDocs.forEach((pDoc, idx) => {
      const mountEl = stack.querySelector(`.cf-editor-mount[data-editor-page="${idx + 1}"]`);
      if (!mountEl) return;

      const ed = window.PondoSyncTiptap.createReportEditor({
        element: mountEl,
        content: pDoc,
        onUpdate: () => {
          state.dirty = true;
          state.manualEditsMade = true;
          syncStatusAndDirtyUI();
          if (state.activePageEditorIdx === idx) {
            syncEditorToolbarUI();
          }
        },
        onSelectionUpdate: () => {
          if (state.activePageEditorIdx !== idx) {
            setActivePageEditor(idx);
          } else {
            syncEditorToolbarUI();
          }
        },
      });

      mountEl.addEventListener('focusin', () => {
        if (state.reflowTimer) {
          clearTimeout(state.reflowTimer);
          state.reflowTimer = null;
        }
        if (state.activePageEditorIdx !== idx) {
          setActivePageEditor(idx);
        }
      });

      mountEl.addEventListener('focusout', () => {
        if (state.reflowTimer) clearTimeout(state.reflowTimer);
        state.reflowTimer = setTimeout(() => {
          state.reflowTimer = null;
          const curStack = document.getElementById('cf-editor-pages-stack');
          if (!curStack || state.stage !== 'edit') return;
          if (curStack.contains(document.activeElement)) return;
          if (anyEditorPageOverflows()) {
            reflowEditorPages();
          }
        }, 160);
      });

      state.pageEditors.push(ed);
    });

    const initialIdx = Math.min(Math.max(0, preservePageIdx), Math.max(0, state.pageEditors.length - 1));
    setActivePageEditor(initialIdx);
    state.documentJson = mergeEditorPageDocs();
    state.documentHtml = renderTipTapDocToHtml(state.documentJson);
    syncStatusAndDirtyUI();
    setTimeout(updatePageMetrics, 50);
  }

  function syncEditorToolbarUI() {
    const ed = state.editor;
    if (!ed) return;

    const setActive = (cmd, active) => {
      const btn = document.querySelector(`.cf-tb-btn[data-cmd="${cmd}"]`);
      if (btn) btn.classList.toggle('is-active', Boolean(active));
    };
    const setEnabled = (cmd, canRun) => {
      const btn = document.querySelector(`.cf-tb-btn[data-cmd="${cmd}"]`);
      if (btn) btn.disabled = !canRun;
    };

    setActive('bold', ed.isActive('bold'));
    setActive('italic', ed.isActive('italic'));
    setActive('underline', ed.isActive('underline'));
    setActive('align-left', ed.isActive({ textAlign: 'left' }));
    setActive('align-center', ed.isActive({ textAlign: 'center' }));
    setActive('align-right', ed.isActive({ textAlign: 'right' }));

    setEnabled('undo', ed.can().undo());
    setEnabled('redo', ed.can().redo());

    const inTable = ed.isActive('table');
    setEnabled('add-row-before', inTable && ed.can().addRowBefore());
    setEnabled('add-row-after', inTable && ed.can().addRowAfter());
    setEnabled('del-row', inTable && ed.can().deleteRow());
    setEnabled('toggle-borders', inTable);
    setEnabled('del-table', inTable && ed.can().deleteTable());
    setActive('toggle-borders', inTable && ed.getAttributes('table')?.tableVariant !== 'borderless');

    const blockSel = document.getElementById('cf-tb-block');
    if (blockSel) {
      if (ed.isActive('heading', { level: 1 })) blockSel.value = 'h1';
      else if (ed.isActive('heading', { level: 2 })) blockSel.value = 'h2';
      else blockSel.value = 'paragraph';
    }

    const fsSel = document.getElementById('cf-tb-fontsize');
    if (fsSel) {
      fsSel.value = ed.getAttributes('textStyle')?.fontSize || '';
    }
  }

  // ============================================
  // API LOADING, GENERATING, SAVING & EXPORT
  // ============================================
  async function loadMetadataAndHistory() {
    try {
      const [metaRes, listRes] = await Promise.all([
        apiGet('/reports/metadata'),
        apiGet('/reports'),
      ]);

      if (listRes && listRes.success) {
        state.reportsList = listRes.data || [];
        renderReportsHistory();
      }

      if (metaRes && metaRes.success) {
        state.metadata = metaRes.data;
        state.allTransactions = metaRes.data.transactions || [];
        const isNewReport = !state.config;
        if (!state.config) {
          state.config = getDefaultConfig();
          applyConfigToUI(state.config);
        }
        if (isNewReport) fillSignatoriesFromOfficers(true);
        populatePickerGroupFilter();
        renderTransactionPickerRows();
        if (!state.previewDocumentHtml) {
          runLivePreviewFetch(true);
        }
      }

    } catch (err) {
      showToast(err.message || 'Failed to load Cash Flow Report data', 'error');
    }
  }

  function renderReportsHistory() {
    const tbody = document.getElementById('cf-history-tbody');
    const cards = document.getElementById('cf-history-cards');
    if (!tbody) return;

    const list = state.reportsList || [];
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="cf-history-empty">No saved reports yet</td></tr>';
      if (cards) cards.innerHTML = '<div class="cf-history-empty">No saved reports yet</div>';
      return;
    }

    const recLabel = (r) => {
      const cnt = Number(r.selected_count || (Array.isArray(r.selected_transaction_ids) ? r.selected_transaction_ids.length : 0));
      if (cnt > 0) return `${cnt} ${cnt === 1 ? 'record' : 'records'}`;
      if (r.start_date && r.end_date) return `${r.start_date} → ${r.end_date}`;
      return '—';
    };

    tbody.innerHTML = list.map((r) => {
      const fileLabel = r.file_name || r.title;
      const showSubTitle = r.file_name && r.title && r.file_name !== r.title;
      const dateLabel = r.report_date && typeof formatDate === 'function'
        ? formatDate(r.report_date)
        : escHtml(r.report_date || '—');
      return `
        <tr>
          <td>
            <span class="cf-history-name">${escHtml(fileLabel)}</span>
            ${showSubTitle ? `<span class="cf-history-sub">${escHtml(r.title)}</span>` : ''}
          </td>
          <td class="cf-history-muted">${dateLabel}</td>
          <td class="cf-history-muted">${escHtml(recLabel(r))}</td>
          <td class="cf-history-muted">${formatDisplayDateTime(r.updated_at)}</td>
          <td style="text-align: right;">
            <button type="button" class="cf-pv-btn cf-row-actions-trigger" data-report-id="${r.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${escHtml(fileLabel)}" title="Actions">
              <i data-lucide="more-horizontal"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');

    if (cards) {
      cards.innerHTML = list.map((r) => {
        const fileLabel = r.file_name || r.title;
        const showSubTitle = r.file_name && r.title && r.file_name !== r.title;
        const dateLabel = r.report_date && typeof formatDate === 'function'
          ? formatDate(r.report_date)
          : escHtml(r.report_date || '—');
        return `
          <div class="cf-history-card-item">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
              <div>
                <span class="cf-history-name">${escHtml(fileLabel)}</span>
                ${showSubTitle ? `<span class="cf-history-sub">${escHtml(r.title)}</span>` : ''}
              </div>
              <button type="button" class="cf-pv-btn cf-row-actions-trigger" data-report-id="${r.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${escHtml(fileLabel)}" title="Actions">
                <i data-lucide="more-horizontal"></i>
              </button>
            </div>
            <div class="cf-history-meta">${dateLabel} · ${escHtml(recLabel(r))} · Saved ${formatDisplayDateTime(r.updated_at)}</div>
          </div>
        `;
      }).join('');
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function getActiveReportTitle() {
    return document.getElementById('cf-cfg-title')?.value?.trim() || state.config?.title || DEFAULT_TITLE;
  }

  function setFileNameFlag(message = '') {
    const inputEl = document.getElementById('cf-editor-filename-input');
    const flagEl = document.getElementById('cf-filename-flag');
    const msg = String(message || '').trim();
    if (inputEl) inputEl.classList.toggle('cf-input-error', Boolean(msg));
    if (flagEl) {
      flagEl.textContent = msg;
      flagEl.classList.toggle('hidden', !msg);
    }
  }

  function validateEditorFileName({ focusOnError = false, allowBlank = false } = {}) {
    const fileInput = document.getElementById('cf-editor-filename-input');
    const rawFile = (fileInput?.value || '').trim();
    const rawTitle = getActiveReportTitle();

    if (!rawFile) {
      if (allowBlank) {
        setFileNameFlag('');
        return { valid: true, fileName: '', title: rawTitle, message: '' };
      }
      const msg = 'Please enter a unique Report File Name before saving.';
      setFileNameFlag(msg);
      if (focusOnError) fileInput?.focus();
      return { valid: false, fileName: '', title: rawTitle, message: msg };
    }

    if (rawFile.toLowerCase() === rawTitle.toLowerCase()) {
      const msg = 'Report File Name cannot be the same as the Report Title.';
      setFileNameFlag(msg);
      if (focusOnError) fileInput?.focus();
      return { valid: false, fileName: rawFile, title: rawTitle, message: msg };
    }

    const dup = (state.reportsList || []).find((r) => {
      if (state.currentReportId && Number(r.id) === Number(state.currentReportId)) return false;
      const existing = String(r.file_name || r.title || '').trim().toLowerCase();
      return Boolean(existing) && existing === rawFile.toLowerCase();
    });
    if (dup) {
      const msg = `File name "${rawFile}" already exists. Choose a unique file name.`;
      setFileNameFlag(msg);
      if (focusOnError) fileInput?.focus();
      return { valid: false, fileName: rawFile, title: rawTitle, message: msg };
    }

    setFileNameFlag('');
    return { valid: true, fileName: rawFile, title: rawTitle, message: '' };
  }

  async function handleEnterEditStage() {
    if (state.selectedIds.size === 0 && !state.documentJson) {
      showToast('Please select at least one transaction in Step 1 first.', 'warning');
      setStage('step1');
      setMobilePane('config');
      return;
    }

    if (state.selectedIds.size === 0 && state.documentJson) {
      setStage('edit');
      return;
    }

    const cfg = readConfigFromUI();
    const key = buildPayloadKey(cfg);

    if (state.editor && state.documentJson && key === state.lastGeneratedKey) {
      setStage('edit');
      return;
    }

    if (state.manualEditsMade && state.dirty && state.documentJson && typeof showConfirm === 'function') {
      const ok = await showConfirm(
        'Update Statement Document?',
        'Your selections or report details changed. Replace your unsaved Step 3 edits with the updated statement?'
      );
      if (!ok) {
        setStage('edit');
        return;
      }
    }

    const tab3 = document.getElementById('cf-tab-edit');
    if (tab3) tab3.disabled = true;

    try {
      let data = null;
      if (key === state.lastPreviewKey && state.previewDocumentJson) {
        data = {
          financialSnapshot: state.previewSnapshot,
          documentJson: state.previewDocumentJson,
          documentHtml: state.previewDocumentHtml,
        };
      } else {
        const res = await apiPost('/reports/preview', cfg);
        if (!res || !res.success || !res.data) throw new Error(res?.message || 'Preview generation failed.');
        data = res.data;
        state.previewSnapshot = data.financialSnapshot;
        state.previewDocumentJson = data.documentJson;
        state.previewDocumentHtml = data.documentHtml;
        state.lastPreviewKey = key;
        renderPreviewDOM();
      }

      state.config = cfg;
      state.pageSize = normalizePaperSize(cfg.pageSize);
      state.status = 'final';
      state.dirty = true;
      state.manualEditsMade = false;
      state.lastSavedAt = null;
      state.lastGeneratedKey = key;
      state.financialSnapshot = data.financialSnapshot;
      state.documentJson = JSON.parse(JSON.stringify(data.documentJson));
      state.documentHtml = data.documentHtml;

      const fileInput = document.getElementById('cf-editor-filename-input');
      if (fileInput && !state.currentReportId) {
        fileInput.value = state.fileName || '';
      }
      setFileNameFlag('');

      setStage('edit');
      mountTiptapEditor(state.documentJson);
    } catch (err) {
      showToast(err.message || 'Failed to prepare editable statement', 'error');
    } finally {
      syncStepperStates();
    }
  }

  async function saveReport() {
    if (!state.editor || !state.documentJson) {
      showToast('No generated document to save.', 'warning');
      return null;
    }

    const check = validateEditorFileName({ focusOnError: true, allowBlank: false });
    if (!check.valid) {
      showToast(check.message, 'error');
      return null;
    }

    const mergedJson = mergeEditorPageDocs();
    const mergedHtml = renderTipTapDocToHtml(mergedJson);
    const cfg = {
      ...(state.config || readConfigFromUI()),
      title: check.title || DEFAULT_TITLE,
      pageSize: normalizePaperSize(state.pageSize),
    };
    state.config = cfg;
    state.fileName = check.fileName;
    state.documentJson = mergedJson;
    state.documentHtml = mergedHtml;

    const payload = {
      title: cfg.title,
      fileName: check.fileName,
      reportDate: cfg.reportDate || todayIso(),
      selectedTransactionIds: Array.from(state.selectedIds),
      eventFilter: cfg.customGroupHeading || null,
      pageSize: cfg.pageSize,
      sections: cfg.sections || {},
      signatories: cfg.signatories || {},
      financialSnapshot: { ...(state.financialSnapshot || {}), pageSize: cfg.pageSize },
      documentJson: state.documentJson,
      documentHtml: state.documentHtml,
      status: 'final',
    };

    try {
      const res = state.currentReportId
        ? await apiPut(`/reports/${state.currentReportId}`, payload)
        : await apiPost('/reports', payload);

      if (!res || !res.success || !res.data) throw new Error(res?.message || 'Save failed.');

      state.currentReportId = res.data.id;
      state.fileName = res.data.file_name || check.fileName;
      state.status = 'final';
      state.dirty = false;
      state.lastSavedAt = res.data.updated_at;
      setFileNameFlag('');
      syncStatusAndDirtyUI();
      showToast(`Saved "${state.fileName}".`);
      await loadMetadataAndHistory();
      return res.data;
    } catch (err) {
      const msg = err.message || 'Failed to save report';
      if (/file\s*name|already exists|same as|unique/i.test(msg)) {
        setFileNameFlag(msg);
        document.getElementById('cf-editor-filename-input')?.focus();
      }
      showToast(msg, 'error');
      return null;
    }
  }

  function triggerBrowserBlobDownload(blob, fallbackName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function exportCurrentDocument(format) {
    if (!state.editor) {
      showToast('Open or generate a report first.', 'warning');
      return;
    }
    const title = getActiveReportTitle();
    const fileName = document.getElementById('cf-editor-filename-input')?.value?.trim() || state.fileName || title;
    const pageSize = normalizePaperSize(state.pageSize);
    const documentJson = mergeEditorPageDocs();
    try {
      const result = await apiDownloadBlob(`/reports/export/${format}`, {
        method: 'POST',
        body: JSON.stringify({ title, fileName, pageSize, documentJson }),
      });
      if (!result) return;
      triggerBrowserBlobDownload(result.blob, result.filename || `Cash_Flow_Statement.${format}`);
      showToast(`${format.toUpperCase()} downloaded.`);
    } catch (err) {
      showToast(err.message || `Failed to export ${format.toUpperCase()}`, 'error');
    }
  }

  window.openSavedCashFlowReport = async function (id) {
    if (state.dirty && state.manualEditsMade && typeof showConfirm === 'function') {
      const ok = await showConfirm(
        'Open Saved Report?',
        'Opening this saved report will replace your current unsaved edits in the editor.'
      );
      if (!ok) return;
    }

    try {
      const res = await apiGet(`/reports/${id}`);
      if (!res || !res.success || !res.data) throw new Error('Report not found.');
      const r = res.data;

      state.currentReportId = r.id;
      state.reportDateManuallyEdited = true;
      state.relatedToManuallyEdited = true;
      state.fileNameManuallyEdited = true;
      state.fileName = r.file_name || '';
      state.status = 'final';
      state.dirty = false;
      state.manualEditsMade = false;
      state.lastSavedAt = r.updated_at;
      state.financialSnapshot = r.financial_snapshot || {};
      const loadedPageSize = normalizePaperSize(r.page_size || r.financial_snapshot?.pageSize || 'folio');

      const restoredIds = Array.isArray(r.selected_transaction_ids) && r.selected_transaction_ids.length > 0
        ? r.selected_transaction_ids
        : (r.financial_snapshot?.selectedTransactionIds || []);
      state.selectedIds = new Set(restoredIds.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0));

      state.config = {
        title: r.title,
        reportDate: r.report_date,
        customGroupHeading: r.event_filter || r.financial_snapshot?.customGroupHeading || '',
        pageSize: loadedPageSize,
        sections: r.selected_sections || {},
        signatories: r.signatories || {},
        beginningReconciliation: {
          manualMode: r.financial_snapshot?.isManualBeginning !== false,
          beginningBalance: r.financial_snapshot?.beginningBalance ?? '',
          cashOnHand: r.financial_snapshot?.openingCashOnHand ?? '',
          cashOnBank: r.financial_snapshot?.openingCashOnBank ?? '',
        },
        cashReconciliation: {
          endingCashOnHand: r.financial_snapshot?.endingCashOnHand ?? '',
          endingCashOnBank: r.financial_snapshot?.endingCashOnBank ?? '',
        },
      };

      applyConfigToUI(state.config);
      renderTransactionPickerRows();
      const fileInput = document.getElementById('cf-editor-filename-input');
      if (fileInput) fileInput.value = state.fileName;
      setFileNameFlag('');

      state.documentJson = r.document_json;
      state.documentHtml = r.document_html;
      state.previewDocumentJson = r.document_json;
      state.previewDocumentHtml = r.document_html;
      state.previewSnapshot = r.financial_snapshot || {};
      state.lastPreviewKey = buildPayloadKey({ ...state.config, selectedTransactionIds: Array.from(state.selectedIds) });
      state.lastGeneratedKey = state.lastPreviewKey;
      renderPreviewDOM();

      setStage('edit');
      mountTiptapEditor(state.documentJson);
      showToast(`Loaded "${state.fileName || r.title}".`);
    } catch (err) {
      showToast(err.message || 'Failed to open saved report', 'error');
    }
  };

  window.downloadSavedCashFlowReport = async function (id, format) {
    try {
      const result = await apiDownloadBlob(`/reports/${id}/export/${format}`, { method: 'GET' });
      if (!result) return;
      triggerBrowserBlobDownload(result.blob, result.filename || `Cash_Flow_Report_${id}.${format}`);
    } catch (err) {
      showToast(err.message || 'Export failed', 'error');
    }
  };

  window.deleteSavedCashFlowReport = async function (id) {
    if (typeof showConfirm === 'function') {
      const ok = await showConfirm(
        'Delete Report',
        'Permanently delete this saved Cash Flow Report? Ledger transactions will not be affected.'
      );
      if (!ok) return;
    }

    try {
      await apiDelete(`/reports/${id}`);
      if (state.currentReportId === id) {
        state.currentReportId = null;
        state.dirty = true;
        syncStatusAndDirtyUI();
      }
      showToast('Report deleted.');
      await loadMetadataAndHistory();
    } catch (err) {
      showToast(err.message || 'Failed to delete report', 'error');
    }
  };

  // ============================================
  // EVENT BINDINGS
  // ============================================
  function bindEvents() {
    // 3-step stepper tabs drive stage navigation directly
    document.querySelectorAll('.cf-stage-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const nextStage = tab.dataset.stage;
        if (nextStage === 'edit') {
          handleEnterEditStage();
        } else {
          setStage(nextStage);
        }
      });
    });

    // Mobile Configuration / Preview switcher
    document.querySelectorAll('.cf-mobile-pane-btn').forEach((btn) => {
      btn.addEventListener('click', () => setMobilePane(btn.dataset.pane));
    });

    // Step 1: Transaction search & filters
    document.getElementById('cf-tx-search')?.addEventListener('input', (e) => {
      state.pickerFilter.search = e.target.value || '';
      renderTransactionPickerRows();
    });

    const groupTrigger = document.getElementById('cf-tx-group-trigger');
    const groupMenu = document.getElementById('cf-tx-group-menu');
    const typeTrigger = document.getElementById('cf-tx-type-trigger');
    const typeMenu = document.getElementById('cf-tx-type-menu');

    const exportTrigger = document.getElementById('cf-btn-export-trigger');
    const exportMenu = document.getElementById('cf-export-menu');
    const historyMenu = document.getElementById('cf-history-action-menu');

    const closeHistoryMenu = () => {
      if (historyMenu) historyMenu.classList.add('hidden');
      document.querySelectorAll('.cf-row-actions-trigger[aria-expanded="true"]').forEach((b) => {
        b.setAttribute('aria-expanded', 'false');
      });
      state.activeHistoryMenuReportId = null;
    };

    const closeAllMenus = () => {
      syncGroupFilterPopupUI(true);
      syncTypeFilterPopupUI(true);
      syncPaperSizeUI(true);
      if (exportMenu) exportMenu.classList.add('hidden');
      if (exportTrigger) exportTrigger.setAttribute('aria-expanded', 'false');
      closeHistoryMenu();
    };

    groupTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasHidden = groupMenu ? groupMenu.classList.contains('hidden') : true;
      closeAllMenus();
      if (groupMenu && wasHidden) {
        groupMenu.classList.remove('hidden');
        groupTrigger.setAttribute('aria-expanded', 'true');
      }
    });

    groupMenu?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-filter-option[data-group]');
      if (!btn) return;
      state.pickerFilter.group = btn.dataset.group || '';
      syncGroupFilterPopupUI(true);
      renderTransactionPickerRows();
    });

    typeTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasHidden = typeMenu ? typeMenu.classList.contains('hidden') : true;
      closeAllMenus();
      if (typeMenu && wasHidden) {
        typeMenu.classList.remove('hidden');
        typeTrigger.setAttribute('aria-expanded', 'true');
      }
    });

    typeMenu?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-filter-option[data-type]');
      if (!btn) return;
      state.pickerFilter.type = btn.dataset.type || 'all';
      state.userTypeFilterLocked = true;
      syncTypeFilterPopupUI(true);
      renderTransactionPickerRows();
    });

    exportTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasHidden = exportMenu ? exportMenu.classList.contains('hidden') : true;
      closeAllMenus();
      if (exportMenu && wasHidden) {
        exportMenu.classList.remove('hidden');
        exportTrigger.setAttribute('aria-expanded', 'true');
      }
    });

    exportMenu?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-filter-option[data-export-action]');
      if (!btn) return;
      const action = btn.dataset.exportAction;
      closeAllMenus();
      if (action === 'docx') exportCurrentDocument('docx');
      else if (action === 'pdf') exportCurrentDocument('pdf');
      else if (action === 'print' && state.editor) {
        if (anyEditorPageOverflows()) reflowEditorPages();
        window.print();
      }
    });

    document.getElementById('cf-history-section')?.addEventListener('click', (e) => {
      const trigger = e.target.closest('.cf-row-actions-trigger[data-report-id]');
      if (!trigger || !historyMenu) return;
      e.stopPropagation();
      const reportId = parseInt(trigger.dataset.reportId, 10);
      const isSameOpen = !historyMenu.classList.contains('hidden') && state.activeHistoryMenuReportId === reportId;
      closeAllMenus();
      if (isSameOpen || !Number.isInteger(reportId)) return;

      state.activeHistoryMenuReportId = reportId;
      trigger.setAttribute('aria-expanded', 'true');
      historyMenu.classList.remove('hidden');

      const rect = typeof trigger.getBoundingClientRect === 'function'
        ? trigger.getBoundingClientRect()
        : { right: 260, bottom: 200, top: 168 };
      const menuW = 168;
      const menuH = 164;
      const vw = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280;
      const vh = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800;
      const left = Math.max(10, Math.min((rect.right || 260) - menuW, vw - menuW - 10));
      const openUp = (rect.bottom || 200) + menuH + 8 > vh && (rect.top || 168) > menuH;
      const top = openUp ? Math.max(10, (rect.top || 168) - menuH - 6) : Math.min(vh - menuH - 10, (rect.bottom || 200) + 6);
      historyMenu.style.left = `${Math.round(left)}px`;
      historyMenu.style.top = `${Math.round(top)}px`;
    });

    historyMenu?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-filter-option[data-history-action]');
      if (!btn) return;
      const action = btn.dataset.historyAction;
      const reportId = state.activeHistoryMenuReportId;
      closeHistoryMenu();
      if (!reportId) return;
      if (action === 'open') window.openSavedCashFlowReport(reportId);
      else if (action === 'docx') window.downloadSavedCashFlowReport(reportId, 'docx');
      else if (action === 'pdf') window.downloadSavedCashFlowReport(reportId, 'pdf');
      else if (action === 'delete') window.deleteSavedCashFlowReport(reportId);
    });

    document.addEventListener('click', (e) => {
      if (groupMenu && !groupMenu.classList.contains('hidden')) {
        const gWrap = document.getElementById('cf-tx-group-popover-wrap');
        if (gWrap && !gWrap.contains(e.target)) {
          groupMenu.classList.add('hidden');
          if (groupTrigger) groupTrigger.setAttribute('aria-expanded', 'false');
        }
      }
      if (typeMenu && !typeMenu.classList.contains('hidden')) {
        const wrap = document.getElementById('cf-tx-type-popover-wrap');
        if (wrap && !wrap.contains(e.target)) {
          typeMenu.classList.add('hidden');
          if (typeTrigger) typeTrigger.setAttribute('aria-expanded', 'false');
        }
      }
      if (exportMenu && !exportMenu.classList.contains('hidden')) {
        const eWrap = document.getElementById('cf-export-popover-wrap');
        if (eWrap && !eWrap.contains(e.target)) {
          exportMenu.classList.add('hidden');
          if (exportTrigger) exportTrigger.setAttribute('aria-expanded', 'false');
        }
      }
      if (historyMenu && !historyMenu.classList.contains('hidden')) {
        const insideTrigger = e.target.closest?.('.cf-row-actions-trigger');
        if (!insideTrigger && !historyMenu.contains(e.target)) {
          closeHistoryMenu();
        }
      }
    });

    // Step 1: Sortable Date & Amount headers (matching Transaction Records)
    document.querySelectorAll('#cf-picker-table th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const sort = th.dataset.sort;
        if (!sort) return;
        if (state.pickerSort.column === sort) {
          state.pickerSort.order = state.pickerSort.order === 'desc' ? 'asc' : 'desc';
        } else {
          state.pickerSort.column = sort;
          state.pickerSort.order = 'desc';
        }
        document.querySelectorAll('#cf-picker-table th.sortable').forEach((el) => {
          const active = el.dataset.sort === state.pickerSort.column;
          el.classList.toggle('active', active);
          el.dataset.order = active ? state.pickerSort.order : 'desc';
        });
        renderTransactionPickerRows();
      });
    });

    // Step 1: Table header master checkbox (select / clear all visible rows)
    document.getElementById('cf-tx-check-all')?.addEventListener('change', (e) => {
      const checkAll = e.target.checked;
      state.pickerSelectionAnchorId = null;
      getFilteredTransactions().forEach((tx) => {
        if (checkAll) state.selectedIds.add(tx.id);
        else state.selectedIds.delete(tx.id);
      });
      renderTransactionPickerRows();
      applyAutoTypeFilterOnSelection();
      scheduleLivePreview(120);
    });

    // Picker row click delegation -> immediate summary, auto-type filter & debounced live preview
    document.getElementById('cf-picker-tbody')?.addEventListener('click', (e) => {
      if (e.target.closest('.chat-desc-truncate')) return;
      const row = e.target.closest('tr.cf-tx-row[data-tx-id]');
      if (!row) return;
      const txId = parseInt(row.dataset.txId, 10);
      if (!Number.isInteger(txId)) return;

      const checkbox = e.target.closest('.cf-row-cb');
      const nextChecked = checkbox ? checkbox.checked : !state.selectedIds.has(txId);
      if (e.shiftKey) {
        e.preventDefault();
        selectPickerTransactionRange(txId, nextChecked);
        renderTransactionPickerRows();
        setTimeout(renderTransactionPickerRows, 0);
      } else {
        state.pickerSelectionAnchorId = txId;
        if (nextChecked) state.selectedIds.add(txId);
        else state.selectedIds.delete(txId);

        row.classList.toggle('selected', nextChecked);
        row.classList.toggle('row-selected', nextChecked);
        if (checkbox) checkbox.checked = nextChecked;
      }

      const visible = getFilteredTransactions();
      const masterCb = document.getElementById('cf-tx-check-all');
      if (masterCb) masterCb.checked = visible.length > 0 && visible.every((t) => state.selectedIds.has(t.id));

      updateSelectionSummaryUI();
      applyAutoTypeFilterOnSelection();
      scheduleLivePreview(140);
    });

    // Step 2: Live preview updates for Details, Beginning X=Y+Z, Adaptive Ending Split & Signatories
    document.getElementById('cf-cfg-beg-balance')?.addEventListener('input', () => {
      handleBeginningFieldEdit('total');
      scheduleLivePreview(240);
    });
    document.getElementById('cf-cfg-beg-hand')?.addEventListener('input', () => {
      handleBeginningFieldEdit('hand');
      scheduleLivePreview(240);
    });
    document.getElementById('cf-cfg-beg-bank')?.addEventListener('input', () => {
      handleBeginningFieldEdit('bank');
      scheduleLivePreview(240);
    });

    document.getElementById('cf-cfg-end-hand')?.addEventListener('input', () => {
      recalculateEndingCashSplit('hand');
      scheduleLivePreview(240);
    });
    document.getElementById('cf-cfg-end-bank')?.addEventListener('input', () => {
      recalculateEndingCashSplit('bank');
      scheduleLivePreview(240);
    });

    const liveInputIds = [
      'cf-cfg-title',
      'cf-cfg-group-heading',
      'cf-sig-prep-name',
      'cf-sig-prep-pos',
      'cf-sig-aud-name',
      'cf-sig-aud-pos',
      'cf-sig-not-name',
      'cf-sig-not-pos',
      'cf-sig-adv-name',
      'cf-sig-adv-pos',
    ];
    liveInputIds.forEach((id) => {
      document.getElementById(id)?.addEventListener('input', () => scheduleLivePreview(300));
    });

    const reportDateInput = document.getElementById('cf-cfg-report-date');
    reportDateInput?.addEventListener('input', () => {
      state.reportDateManuallyEdited = true;
      syncDefaultReportFileName();
    });
    reportDateInput?.addEventListener('change', () => {
      state.reportDateManuallyEdited = true;
      syncDefaultReportFileName();
      scheduleLivePreview(120);
    });

    document.getElementById('cf-cfg-group-heading')?.addEventListener('input', () => {
      state.relatedToManuallyEdited = true;
      syncDefaultReportFileName();
    });

    document.querySelectorAll('#cf-step-step2 input[type="checkbox"][data-section]').forEach((cb) => {
      cb.addEventListener('change', () => {
        syncReconciliationVisibility();
        scheduleLivePreview(100);
      });
    });

    document.getElementById('cf-sig-adv-enabled')?.addEventListener('change', () => {
      syncAdviserInputState();
      scheduleLivePreview(100);
    });

    document.getElementById('cf-btn-add-adviser')?.addEventListener('click', () => {
      const advCb = document.getElementById('cf-sig-adv-enabled');
      if (advCb) advCb.checked = true;
      syncAdviserInputState();
      document.getElementById('cf-sig-adv-name')?.focus();
      scheduleLivePreview(100);
    });

    // Load Officers helper
    document.getElementById('cf-btn-autofill-signatories')?.addEventListener('click', () => {
      fillSignatoriesFromOfficers();
      scheduleLivePreview(100);
      showToast('Loaded active officer names from PondoSync directory.');
    });

    // Live Preview Toolbar Controls
    document.getElementById('cf-pv-zoom-in')?.addEventListener('click', () => {
      const stack = document.getElementById('cf-preview-pages-stack');
      const curScale = parseFloat(stack?.dataset.currentScale || '0.72') || 0.72;
      state.previewZoom = adjustZoom(state.previewZoom, curScale, 0.1);
      applyPreviewScaleAndPagination();
    });
    document.getElementById('cf-pv-zoom-out')?.addEventListener('click', () => {
      const stack = document.getElementById('cf-preview-pages-stack');
      const curScale = parseFloat(stack?.dataset.currentScale || '0.72') || 0.72;
      state.previewZoom = adjustZoom(state.previewZoom, curScale, -0.1);
      applyPreviewScaleAndPagination();
    });
    document.getElementById('cf-pv-zoom-fit')?.addEventListener('click', () => {
      state.previewZoom = 'fit';
      applyPreviewScaleAndPagination();
    });
    document.getElementById('cf-pv-prev-page')?.addEventListener('click', () => jumpPreviewToPage(state.previewActivePage - 1, false));
    document.getElementById('cf-pv-next-page')?.addEventListener('click', () => jumpPreviewToPage(state.previewActivePage + 1, false));
    document.getElementById('cf-pv-expand')?.addEventListener('click', openExpandedPreview);

    document.getElementById('cf-preview-viewport')?.addEventListener('scroll', (e) => {
      syncActivePageFromViewportScroll(
        e.currentTarget,
        'cf-preview-pages-stack',
        'cf-pv-page-label',
        'cf-pv-prev-page',
        'cf-pv-next-page'
      );
    });
    bindDragPan('cf-preview-viewport');
    bindDragPan('cf-expand-viewport');

    // Expanded Preview Modal Controls (Single Page + Thumbnail Sidebar)
    document.getElementById('cf-exp-zoom-in')?.addEventListener('click', () => {
      const slot = document.getElementById('cf-expand-single-slot');
      const curScale = parseFloat(slot?.dataset.currentScale || '0.72') || 0.72;
      state.expandZoom = adjustZoom(state.expandZoom, curScale, 0.1);
      applyExpandedPreviewScale();
    });
    document.getElementById('cf-exp-zoom-out')?.addEventListener('click', () => {
      const slot = document.getElementById('cf-expand-single-slot');
      const curScale = parseFloat(slot?.dataset.currentScale || '0.72') || 0.72;
      state.expandZoom = adjustZoom(state.expandZoom, curScale, -0.1);
      applyExpandedPreviewScale();
    });
    document.getElementById('cf-exp-zoom-fit')?.addEventListener('click', () => {
      state.expandZoom = 'fit';
      applyExpandedPreviewScale();
    });
    document.getElementById('cf-exp-prev-page')?.addEventListener('click', () => jumpPreviewToPage(state.previewActivePage - 1, true));
    document.getElementById('cf-exp-next-page')?.addEventListener('click', () => jumpPreviewToPage(state.previewActivePage + 1, true));
    document.getElementById('cf-exp-close')?.addEventListener('click', closeExpandedPreview);
    document.getElementById('cf-expand-backdrop')?.addEventListener('click', closeExpandedPreview);

    document.getElementById('cf-expand-thumbs-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-expand-thumb-item[data-thumb-page]');
      if (!btn) return;
      const pageNum = parseInt(btn.dataset.thumbPage, 10) || 1;
      jumpPreviewToPage(pageNum, true);
    });

    // Lock background page scroll & move by page when scrolling inside Document Preview modal
    document.getElementById('cf-expand-backdrop')?.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });

    document.querySelector('#cf-preview-expand-modal .cf-expand-header')?.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });

    document.getElementById('cf-expand-viewport')?.addEventListener('wheel', (e) => {
      if (!state.expandOpen) return;
      const vp = e.currentTarget;
      const dy = e.deltaY || 0;
      if (Math.abs(dy) < 2) return;

      const scrollable = state.expandZoom !== 'fit' && ((vp.scrollHeight || 0) > (vp.clientHeight || 0) + 6);
      if (scrollable) {
        const atTop = (vp.scrollTop || 0) <= 1;
        const atBottom = (vp.scrollTop || 0) + (vp.clientHeight || 0) >= (vp.scrollHeight || 0) - 2;
        if ((dy < 0 && !atTop) || (dy > 0 && !atBottom)) {
          e.stopPropagation();
          return;
        }
      }

      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - (state.lastExpandWheelAt || 0) < 220) return;
      state.lastExpandWheelAt = now;
      if (dy > 0) jumpPreviewToPage(state.previewActivePage + 1, true);
      else jumpPreviewToPage(state.previewActivePage - 1, true);
    }, { passive: false });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (state.expandOpen) closeExpandedPreview();
        closeAllMenus();
      } else if (state.expandOpen && e.key === 'ArrowLeft') {
        e.preventDefault();
        jumpPreviewToPage(state.previewActivePage - 1, true);
      } else if (state.expandOpen && e.key === 'ArrowRight') {
        e.preventDefault();
        jumpPreviewToPage(state.previewActivePage + 1, true);
      }
    });

    // ResizeObserver keeps preview scaling snug & recalculates truncated descriptions on resize/tab switch
    if (typeof ResizeObserver !== 'undefined') {
      const pv = document.getElementById('cf-preview-viewport');
      const ev = document.getElementById('cf-expand-viewport');
      const pickerTbl = document.getElementById('cf-picker-table');
      let lastPickerWidth = 0;
      if (pv || ev || pickerTbl) {
        state.resizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target === pv && state.previewZoom === 'fit') {
              applyPreviewScaleAndPagination();
            } else if (entry.target === ev && state.expandOpen && state.expandZoom === 'fit') {
              applyExpandedPreviewScale();
            } else if (entry.target === pickerTbl) {
              const w = Math.round(entry.contentRect?.width || 0);
              if (w > 0 && w !== lastPickerWidth) {
                lastPickerWidth = w;
                window.syncTableDescTruncation?.('cf-picker-tbody');
              } else if (w === 0) {
                lastPickerWidth = 0;
              }
            }
          }
        });
        if (pv) state.resizeObserver.observe(pv);
        if (ev) state.resizeObserver.observe(ev);
        if (pickerTbl) state.resizeObserver.observe(pickerTbl);
      }
    }

    // History refresh & Step 3 editor actions
    document.getElementById('cf-btn-refresh-history')?.addEventListener('click', loadMetadataAndHistory);
    document.getElementById('cf-editor-filename-input')?.addEventListener('input', (e) => {
      state.fileName = e.target.value || '';
      state.fileNameManuallyEdited = true;
      state.dirty = true;
      state.manualEditsMade = true;
      validateEditorFileName({ focusOnError: false, allowBlank: true });
      syncStatusAndDirtyUI();
    });
    document.getElementById('cf-btn-save-final')?.addEventListener('click', () => saveReport());
    document.getElementById('cf-ed-pagesize-select')?.addEventListener('change', (e) => {
      setPaperSize(e.target.value || 'folio');
    });

    // Formatting ribbon actions
    document.getElementById('cf-format-bar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-tb-btn[data-cmd]');
      if (!btn || !state.editor) return;
      const cmd = btn.dataset.cmd;
      const chain = state.editor.chain().focus();

      switch (cmd) {
        case 'undo': chain.undo().run(); break;
        case 'redo': chain.redo().run(); break;
        case 'bold': chain.toggleBold().run(); break;
        case 'italic': chain.toggleItalic().run(); break;
        case 'underline': chain.toggleUnderline().run(); break;
        case 'align-left': chain.setTextAlign('left').run(); break;
        case 'align-center': chain.setTextAlign('center').run(); break;
        case 'align-right': chain.setTextAlign('right').run(); break;
        case 'add-row-before': chain.addRowBefore().run(); break;
        case 'add-row-after': chain.addRowAfter().run(); break;
        case 'del-row': chain.deleteRow().run(); break;
        case 'toggle-borders': chain.toggleTableBorders().run(); break;
        case 'del-table': chain.deleteTable().run(); break;
        case 'insert-table':
          chain.insertTable({ rows: 3, cols: 2, withHeaderRow: false })
            .updateAttributes('table', { tableVariant: 'bordered', colWidths: '72.65,27.35' })
            .run();
          break;
      }
      syncEditorToolbarUI();
    });

    document.getElementById('cf-tb-block')?.addEventListener('change', (e) => {
      if (!state.editor) return;
      const val = e.target.value;
      const ch = state.editor.chain().focus();
      if (val === 'paragraph') ch.setParagraph().run();
      else if (val === 'h1') ch.setHeading({ level: 1 }).run();
      else if (val === 'h2') ch.setHeading({ level: 2 }).run();
      syncEditorToolbarUI();
    });

    document.getElementById('cf-tb-fontsize')?.addEventListener('change', (e) => {
      if (!state.editor) return;
      const val = e.target.value;
      const ch = state.editor.chain().focus();
      if (val) ch.setFontSize(val).run();
      else ch.unsetFontSize().run();
      syncEditorToolbarUI();
    });

    document.getElementById('cf-page-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-page-pill[data-jump-page]');
      if (!btn) return;
      const pageNum = parseInt(btn.dataset.jumpPage, 10) || 1;
      const viewport = document.getElementById('cf-doc-viewport');
      const frameEl = document.querySelector(`#cf-editor-pages-stack .cf-word-page-frame[data-page-index="${pageNum}"]`);
      if (viewport && frameEl) {
        viewport.scrollTo({ top: Math.max(0, frameEl.offsetTop - 12), behavior: 'smooth' });
      }
      setActivePageEditor(pageNum - 1);
      state.pageEditors[pageNum - 1]?.commands?.focus?.();
    });
  }

  window.initCashFlowReport = function () {
    if (!isAdmin()) return;
    if (state.initialized) return;
    buildShellMarkup();
    syncPaperSizeUI(true);
    bindEvents();
    state.initialized = true;
    if (typeof lucide !== 'undefined') lucide.createIcons();
  };

  window.loadCashFlowReportPage = async function () {
    if (!isAdmin()) {
      navigateTo('access-denied');
      return;
    }
    window.initCashFlowReport();
    await loadMetadataAndHistory();
    if (typeof lucide !== 'undefined') lucide.createIcons();
  };
})();
