// ============================================
// PondoSync — Cash Flow Report Generator & Tiptap Editor Module (Admin Only)
// Streamlined 2-Stage Workflow:
//   1) Select Database Records & Setup (freely pick any ledger records, no forced dates)
//   2) Edit & Export Statement (full-width Folio Tiptap editor + Save/Word/PDF/Print)
// ============================================
(function () {
  'use strict';

  const DEFAULT_TITLE = 'JPCS Lipa Chapter Statement of Cash Flow';
  const PAGE_BODY_BUDGET_PX = 900;

  const state = {
    initialized: false,
    stage: 'configure', // 'configure' | 'edit'
    metadata: null,
    allTransactions: [],
    selectedIds: new Set(),
    pickerFilter: {
      search: '',
      type: 'all', // 'all' | 'income' | 'expense'
      group: '',   // '' | 'event:<name>' | 'source:<name>' | 'category:<name>'
    },
    reportsList: [],
    currentReportId: null,
    status: 'draft',
    dirty: false,
    config: null,
    financialSnapshot: null,
    documentJson: null,
    documentHtml: '',
    lastSavedAt: null,
    editor: null,
    pageCount: 1,
    activePage: 1,
    pageOffsets: [0],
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

  function getDefaultConfig() {
    return {
      title: DEFAULT_TITLE,
      reportDate: todayIso(),
      customGroupHeading: '',
      sections: {
        beginningBalance: true,
        groupTransactions: true,
        totalFund: true,
        endingCashSplit: false,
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
          <p>Choose the database transactions to include, review details, then edit or export your standalone statement.</p>
        </div>

        <div class="cf-stage-stepper" role="tablist" aria-label="Report workflow stages">
          <button type="button" class="cf-stage-tab active" data-stage="configure" id="cf-tab-configure">
            <span class="cf-stage-num">1</span> Select Records &amp; Setup
          </button>
          <button type="button" class="cf-stage-tab" data-stage="edit" id="cf-tab-edit" disabled>
            <span class="cf-stage-num">2</span> Edit &amp; Export
          </button>
        </div>
      </div>

      <!-- STAGE 1: TRANSACTION PICKER + SIMPLE SETUP + SAVED REPORTS -->
      <div class="cf-stage-panel active" id="cf-stage-configure">
        <div class="cf-stage1-stack">
          <!-- Card 1: Select Transactions from PostgreSQL -->
          <div class="cf-config-card">
            <div class="cf-card-heading">
              <h3><i data-lucide="list-checks"></i> Choose Transactions</h3>
              <div class="cf-selection-summary" id="cf-selection-summary">
                <span><strong id="cf-sel-count">0</strong> selected</span>
                <span>Inflow: <strong id="cf-sel-inflow">₱0.00</strong></span>
                <span>Outflow: <strong id="cf-sel-outflow">₱0.00</strong></span>
              </div>
            </div>

            <div class="cf-picker-toolbar">
              <div class="cf-picker-search">
                <i data-lucide="search"></i>
                <input type="text" id="cf-tx-search" placeholder="Search description, event, or category..." autocomplete="off">
              </div>

              <div class="cf-type-pills" id="cf-tx-type-filter">
                <button type="button" class="cf-type-pill active" data-type="all">All</button>
                <button type="button" class="cf-type-pill" data-type="income">Income</button>
                <button type="button" class="cf-type-pill" data-type="expense">Expense</button>
              </div>

              <select class="cf-picker-filter-select" id="cf-tx-group-filter" aria-label="Filter by event or category">
                <option value="">All Categories &amp; Events</option>
              </select>

              <div class="cf-picker-bulk-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-select-visible">Select Visible</button>
                <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-clear-selected">Clear</button>
              </div>
            </div>

            <div class="cf-picker-table-wrap">
              <table class="cf-picker-table">
                <thead>
                  <tr>
                    <th style="width: 38px;"><input type="checkbox" class="cf-tx-check" id="cf-tx-check-all" title="Toggle all visible rows"></th>
                    <th style="width: 108px;">Date</th>
                    <th style="width: 92px;">Type</th>
                    <th style="width: 155px;">Category / Source</th>
                    <th>Description / Event</th>
                    <th style="width: 120px; text-align: right;">Amount</th>
                  </tr>
                </thead>
                <tbody id="cf-picker-tbody">
                  <tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 26px;">Loading ledger transactions...</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- Card 2: Compact Details & Signatories -->
          <div class="cf-config-card">
            <div class="cf-card-heading">
              <h3><i data-lucide="sliders-horizontal"></i> Report Details &amp; Signatories</h3>
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-reset-config">New Report</button>
            </div>

            <div class="cf-setup-grid">
              <!-- Left: Essentials -->
              <div>
                <div class="cf-setup-col-title"><span>Statement Info</span></div>
                <div class="form-group">
                  <label for="cf-cfg-title">Report Title</label>
                  <input type="text" id="cf-cfg-title" placeholder="${escHtml(DEFAULT_TITLE)}" required>
                </div>

                <div class="cf-form-row">
                  <div class="form-group">
                    <label for="cf-cfg-report-date">Report Date</label>
                    <input type="date" id="cf-cfg-report-date" required>
                  </div>
                  <div class="form-group">
                    <label for="cf-cfg-group-heading">Section Heading (Optional)</label>
                    <input type="text" id="cf-cfg-group-heading" placeholder="Auto-detected from selection">
                  </div>
                </div>

                <div class="cf-setup-col-title" style="margin-top: 8px; margin-bottom: 8px;"><span>Include in Statement</span></div>
                <div class="cf-toggles-row" id="cf-sections-grid">
                  <label class="cf-toggle-pill">
                    <input type="checkbox" data-section="beginningBalance" checked>
                    <span>Beginning Balance</span>
                  </label>
                  <label class="cf-toggle-pill">
                    <input type="checkbox" data-section="groupTransactions" checked>
                    <span>Group by Event / Category</span>
                  </label>
                  <label class="cf-toggle-pill">
                    <input type="checkbox" data-section="totalFund" checked>
                    <span>Total Fund</span>
                  </label>
                  <label class="cf-toggle-pill">
                    <input type="checkbox" data-section="endingCashSplit">
                    <span>Ending Cash Split</span>
                  </label>
                </div>

                <div class="cf-reconciliation-box hidden" id="cf-reconciliation-box">
                  <p class="cf-reconciliation-note">
                    Optional verified ending cash counts (leave blank to show "Not separately tracked in ledger" — PondoSync never invents values):
                  </p>
                  <div class="cf-form-row">
                    <div class="form-group" style="margin-bottom: 0;">
                      <label for="cf-cfg-end-hand">Ending Cash on Hand</label>
                      <input type="number" step="0.01" id="cf-cfg-end-hand" placeholder="Leave blank if untracked">
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                      <label for="cf-cfg-end-bank">Ending Cash on Bank</label>
                      <input type="number" step="0.01" id="cf-cfg-end-bank" placeholder="Leave blank if untracked">
                    </div>
                  </div>
                </div>
              </div>

              <!-- Right: Signatories -->
              <div>
                <div class="cf-setup-col-title">
                  <span>Signatories</span>
                  <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-autofill-signatories">Load Officers</button>
                </div>

                <div class="cf-signatory-grid">
                  <div class="cf-signatory-group">
                    <span class="cf-signatory-label">Prepared by</span>
                    <input type="text" id="cf-sig-prep-name" placeholder="Full Name">
                    <input type="text" id="cf-sig-prep-pos" placeholder="e.g., Treasurer, JPCS">
                  </div>
                  <div class="cf-signatory-group">
                    <span class="cf-signatory-label">Audited by</span>
                    <input type="text" id="cf-sig-aud-name" placeholder="Full Name">
                    <input type="text" id="cf-sig-aud-pos" placeholder="e.g., Auditor, JPCS">
                  </div>
                  <div class="cf-signatory-group">
                    <span class="cf-signatory-label">Noted by</span>
                    <input type="text" id="cf-sig-not-name" placeholder="Full Name">
                    <input type="text" id="cf-sig-not-pos" placeholder="e.g., President, JPCS">
                  </div>
                  <div class="cf-signatory-group">
                    <label class="cf-signatory-label" style="cursor: pointer;">
                      <span>Adviser (Optional)</span>
                      <input type="checkbox" id="cf-sig-adv-enabled" checked style="width: 15px; height: 15px; accent-color: var(--gold);">
                    </label>
                    <input type="text" id="cf-sig-adv-name" placeholder="Full Name">
                    <input type="text" id="cf-sig-adv-pos" placeholder="e.g., Adviser, JPCS">
                  </div>
                </div>
              </div>
            </div>

            <div class="cf-config-footer">
              <span style="font-size: 0.78rem; color: var(--text-muted);">
                Only checked transactions appear in this statement. Original database records remain untouched.
              </span>
              <button type="button" class="btn btn-primary cf-generate-btn" id="cf-btn-generate">
                <i data-lucide="file-plus-2"></i> Generate Statement →
              </button>
            </div>
          </div>

          <!-- Card 3: Saved Reports -->
          <div class="cf-history-card">
            <div class="cf-card-heading">
              <h3><i data-lucide="history"></i> Saved Reports</h3>
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-refresh-history">
                <i data-lucide="refresh-cw"></i> Refresh
              </button>
            </div>
            <div class="cf-history-table-wrap">
              <table class="cf-history-table">
                <thead>
                  <tr>
                    <th>Report Title</th>
                    <th>Report Date</th>
                    <th>Records</th>
                    <th>Last Saved</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody id="cf-history-tbody">
                  <tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">Loading saved reports...</td></tr>
                </tbody>
              </table>
            </div>
            <div class="cf-history-cards" id="cf-history-cards"></div>
          </div>
        </div>
      </div>

      <!-- STAGE 2: CLEAN CENTERED DOCUMENT EDITOR & EXPORT -->
      <div class="cf-stage-panel" id="cf-stage-edit">
        <div class="cf-editor-shell">
          <div class="cf-editor-topbar">
            <div class="cf-editor-topbar-left">
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-back-config">
                <i data-lucide="arrow-left"></i> Back
              </button>
              <input type="text" class="cf-doc-title-input" id="cf-editor-title-input" aria-label="Report title">
              <span class="cf-status-badge draft" id="cf-editor-status-badge">Draft</span>
              <span class="cf-dirty-indicator" id="cf-dirty-indicator">Saved</span>
            </div>

            <div class="cf-editor-topbar-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-save-draft">
                <i data-lucide="save"></i> Save Draft
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="cf-btn-save-final">
                <i data-lucide="check-circle-2"></i> Save Final
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-download-docx">
                <i data-lucide="file-text"></i> Word (.docx)
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-download-pdf">
                <i data-lucide="file-down"></i> PDF
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="cf-btn-print-doc">
                <i data-lucide="printer"></i> Print
              </button>
            </div>
          </div>

          <!-- Clean Essential Formatting Bar -->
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
              <button type="button" class="cf-tb-btn" data-cmd="page-break" title="Insert Page Break">+ Page Break</button>
            </div>
          </div>

          <!-- Centered Folio Canvas -->
          <div class="cf-canvas-column">
            <div class="cf-page-nav-bar">
              <span id="cf-page-count-label">Page 1 of 1 (8.5&quot; &times; 13&quot; Folio Template)</span>
              <div class="cf-page-pills" id="cf-page-pills"></div>
            </div>

            <img src="assets/images/cashflow-template-bg.png" alt="" class="cf-print-fixed-bg">

            <div class="cf-doc-viewport" id="cf-doc-viewport">
              <div class="cf-doc-sheet" id="cf-doc-sheet">
                <div class="cf-template-header-chrome" title="Official BatStateU / JPCS Lipa Chapter Letterhead (Template)"></div>
                <div class="cf-editor-mount" id="cf-tiptap-mount"></div>
                <div class="cf-template-footer-chrome" title="Official JPCS Footer Artwork (Template)"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function getFilteredTransactions() {
    const q = (state.pickerFilter.search || '').trim().toLowerCase();
    const tType = state.pickerFilter.type || 'all';
    const grp = state.pickerFilter.group || '';

    return (state.allTransactions || []).filter((tx) => {
      if (tType !== 'all' && tx.type !== tType) return false;
      if (grp) {
        if (grp.startsWith('source:') && tx.source !== grp.slice(7)) return false;
        if (grp.startsWith('category:') && tx.category !== grp.slice(9)) return false;
        if (grp.startsWith('event:') && tx.eventName !== grp.slice(6)) return false;
      }
      if (q) {
        const hay = `${tx.date} ${tx.type} ${tx.categoryOrSource} ${tx.description} ${tx.eventName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function updateSelectionSummaryUI() {
    let cnt = 0;
    let inflow = 0;
    let outflow = 0;
    for (const tx of state.allTransactions || []) {
      if (!state.selectedIds.has(tx.id)) continue;
      cnt += 1;
      if (!tx.isBeginningBalance) {
        if (tx.type === 'income') inflow += Number(tx.amount || 0);
        else if (tx.type === 'expense') outflow += Number(tx.amount || 0);
      }
    }
    const cntEl = document.getElementById('cf-sel-count');
    const inEl = document.getElementById('cf-sel-inflow');
    const outEl = document.getElementById('cf-sel-outflow');
    if (cntEl) cntEl.textContent = String(cnt);
    if (inEl) inEl.textContent = formatDisplayPeso(inflow);
    if (outEl) outEl.textContent = formatDisplayPeso(outflow);
  }

  function populatePickerGroupFilter() {
    const sel = document.getElementById('cf-tx-group-filter');
    if (!sel) return;
    const prev = sel.value;

    const events = state.metadata?.events || [];
    const sources = state.metadata?.sources || [];
    const categories = state.metadata?.categories || [];

    const opts = ['<option value="">All Categories &amp; Events</option>'];
    if (events.length > 0) {
      opts.push('<optgroup label="Events / Activities">');
      events.forEach((ev) => {
        opts.push(`<option value="event:${escHtml(ev)}">${escHtml(ev)}</option>`);
      });
      opts.push('</optgroup>');
    }
    if (sources.length > 0) {
      opts.push('<optgroup label="Income Sources">');
      sources.forEach((src) => {
        opts.push(`<option value="source:${escHtml(src)}">${escHtml(src)}</option>`);
      });
      opts.push('</optgroup>');
    }
    if (categories.length > 0) {
      opts.push('<optgroup label="Expense Categories">');
      categories.forEach((cat) => {
        opts.push(`<option value="category:${escHtml(cat)}">${escHtml(cat)}</option>`);
      });
      opts.push('</optgroup>');
    }

    sel.innerHTML = opts.join('');
    if (prev) sel.value = prev;
  }

  function renderTransactionPickerRows() {
    const tbody = document.getElementById('cf-picker-tbody');
    const masterCb = document.getElementById('cf-tx-check-all');
    if (!tbody) return;

    const visible = getFilteredTransactions();
    if (visible.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">No transactions match your search/filter.</td></tr>';
      if (masterCb) masterCb.checked = false;
      updateSelectionSummaryUI();
      return;
    }

    const allVisibleSelected = visible.every((tx) => state.selectedIds.has(tx.id));
    if (masterCb) masterCb.checked = allVisibleSelected;

    tbody.innerHTML = visible.map((tx) => {
      const checked = state.selectedIds.has(tx.id);
      const descText = tx.description || tx.categoryOrSource || '—';
      return `
        <tr class="cf-tx-row ${checked ? 'selected' : ''}" data-tx-id="${tx.id}">
          <td>
            <input type="checkbox" class="cf-tx-check cf-row-cb" data-tx-id="${tx.id}" ${checked ? 'checked' : ''} aria-label="Select transaction ${tx.id}">
          </td>
          <td>${escHtml(tx.date)}</td>
          <td><span class="cf-tx-type-pill ${tx.type === 'income' ? 'income' : 'expense'}">${escHtml(tx.type)}</span></td>
          <td>${escHtml(tx.categoryOrSource)}</td>
          <td>${escHtml(descText)}</td>
          <td style="text-align: right; font-weight: 600;">${formatDisplayPeso(tx.amount)}</td>
        </tr>
      `;
    }).join('');

    updateSelectionSummaryUI();
  }

  function getSelectedSectionsFromUI() {
    const out = {};
    document.querySelectorAll('#cf-sections-grid input[type="checkbox"][data-section]').forEach((cb) => {
      out[cb.dataset.section] = cb.checked;
    });
    return out;
  }

  function readConfigFromUI() {
    return {
      title: document.getElementById('cf-cfg-title')?.value?.trim() || DEFAULT_TITLE,
      reportDate: document.getElementById('cf-cfg-report-date')?.value || todayIso(),
      customGroupHeading: document.getElementById('cf-cfg-group-heading')?.value?.trim() || '',
      selectedTransactionIds: Array.from(state.selectedIds),
      sections: getSelectedSectionsFromUI(),
      cashReconciliation: {
        endingCashOnHand: document.getElementById('cf-cfg-end-hand')?.value || '',
        endingCashOnBank: document.getElementById('cf-cfg-end-bank')?.value || '',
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

  function applyConfigToUI(cfg) {
    if (!cfg) return;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
    setVal('cf-cfg-title', cfg.title || DEFAULT_TITLE);
    setVal('cf-cfg-report-date', cfg.reportDate || todayIso());
    setVal('cf-cfg-group-heading', cfg.customGroupHeading || '');
    setVal('cf-cfg-end-hand', cfg.cashReconciliation?.endingCashOnHand ?? '');
    setVal('cf-cfg-end-bank', cfg.cashReconciliation?.endingCashOnBank ?? '');

    document.querySelectorAll('#cf-sections-grid input[type="checkbox"][data-section]').forEach((cb) => {
      if (cfg.sections && Object.prototype.hasOwnProperty.call(cfg.sections, cb.dataset.section)) {
        cb.checked = Boolean(cfg.sections[cb.dataset.section]);
      }
    });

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

    syncReconciliationVisibility();
  }

  function syncReconciliationVisibility() {
    const sections = getSelectedSectionsFromUI();
    const box = document.getElementById('cf-reconciliation-box');
    if (box) {
      box.classList.toggle('hidden', !sections.endingCashSplit);
    }
  }

  function setStage(stage) {
    if (stage === 'edit' && !state.documentJson) {
      showToast('Select records and generate a statement first.', 'warning');
      return;
    }
    state.stage = stage;

    document.querySelectorAll('.cf-stage-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.stage === stage);
    });
    document.querySelectorAll('.cf-stage-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `cf-stage-${stage}`);
    });

    const hasDoc = Boolean(state.documentJson);
    const tabEdit = document.getElementById('cf-tab-edit');
    if (tabEdit) tabEdit.disabled = !hasDoc;

    if (stage === 'edit') {
      syncEditorToolbarUI();
      updatePageMetrics();
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function syncStatusAndDirtyUI() {
    const badge = document.getElementById('cf-editor-status-badge');
    const label = state.status === 'final' ? 'Final' : 'Draft';
    if (badge) {
      badge.className = `cf-status-badge ${state.status === 'final' ? 'final' : 'draft'}`;
      badge.textContent = label;
    }

    const dirtyEl = document.getElementById('cf-dirty-indicator');
    if (dirtyEl) {
      dirtyEl.textContent = state.dirty ? 'Unsaved edits' : (state.currentReportId ? 'Saved to DB' : 'Not yet saved');
      dirtyEl.classList.toggle('unsaved', Boolean(state.dirty || !state.currentReportId));
    }
  }

  function updatePageMetrics() {
    const mount = document.getElementById('cf-tiptap-mount');
    const pm = mount?.querySelector('.ProseMirror');
    const labelEl = document.getElementById('cf-page-count-label');
    const pillsEl = document.getElementById('cf-page-pills');
    if (!pm || !labelEl || !pillsEl) return;

    const breaks = Array.from(pm.querySelectorAll('.cf-page-break'));
    const pmTop = pm.getBoundingClientRect().top;
    const offsets = [0];

    let cursorY = 0;
    const bodyHeight = pm.scrollHeight || 800;
    const breakYs = breaks.map((el) => Math.max(0, el.getBoundingClientRect().top - pmTop));

    for (const bY of breakYs) {
      while (cursorY + PAGE_BODY_BUDGET_PX < bY) {
        cursorY += PAGE_BODY_BUDGET_PX;
        offsets.push(cursorY);
      }
      if (bY > offsets[offsets.length - 1] + 40) {
        offsets.push(bY);
      }
      cursorY = bY;
    }
    while (cursorY + PAGE_BODY_BUDGET_PX < bodyHeight - 40) {
      cursorY += PAGE_BODY_BUDGET_PX;
      offsets.push(cursorY);
    }

    state.pageOffsets = offsets;
    state.pageCount = Math.max(1, offsets.length);
    if (state.activePage > state.pageCount) state.activePage = state.pageCount;

    labelEl.textContent = `Page ${state.activePage} of ${state.pageCount} (8.5" × 13" Folio Template)`;
    pillsEl.innerHTML = offsets.map((_, idx) => {
      const pNum = idx + 1;
      return `<button type="button" class="cf-page-pill ${pNum === state.activePage ? 'active' : ''}" data-jump-page="${pNum}">${pNum}</button>`;
    }).join('');
  }

  function mountTiptapEditor(docJson) {
    const mount = document.getElementById('cf-tiptap-mount');
    if (!mount) return;

    if (state.editor) {
      state.editor.destroy();
      state.editor = null;
    }
    mount.innerHTML = '';

    if (!window.PondoSyncTiptap || typeof window.PondoSyncTiptap.createReportEditor !== 'function') {
      showToast('Document editor bundle failed to load.', 'error');
      return;
    }

    state.editor = window.PondoSyncTiptap.createReportEditor({
      element: mount,
      content: docJson,
      onUpdate: () => {
        if (!state.editor) return;
        state.documentJson = state.editor.getJSON();
        state.documentHtml = state.editor.getHTML();
        state.dirty = true;
        syncStatusAndDirtyUI();
        syncEditorToolbarUI();
        requestAnimationFrame(updatePageMetrics);
      },
      onSelectionUpdate: () => {
        syncEditorToolbarUI();
      },
    });

    state.documentJson = state.editor.getJSON();
    state.documentHtml = state.editor.getHTML();
    syncEditorToolbarUI();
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

  async function loadMetadataAndHistory() {
    try {
      const [metaRes, listRes] = await Promise.all([
        apiGet('/reports/metadata'),
        apiGet('/reports'),
      ]);

      if (metaRes && metaRes.success) {
        state.metadata = metaRes.data;
        state.allTransactions = metaRes.data.transactions || [];
        if (!state.config) {
          state.config = getDefaultConfig();
          applyConfigToUI(state.config);
        }
        populatePickerGroupFilter();
        renderTransactionPickerRows();
      }

      if (listRes && listRes.success) {
        state.reportsList = listRes.data || [];
        renderReportsHistory();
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
      tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">No saved reports yet. Choose records above and click "Generate Statement".</td></tr>';
      if (cards) cards.innerHTML = '<div class="empty-state-small">No saved reports yet.</div>';
      return;
    }

    const recLabel = (r) => {
      const cnt = Number(r.selected_count || (Array.isArray(r.selected_transaction_ids) ? r.selected_transaction_ids.length : 0));
      if (cnt > 0) return `${cnt} ${cnt === 1 ? 'record' : 'records'}`;
      if (r.start_date && r.end_date) return `${r.start_date} → ${r.end_date}`;
      return '—';
    };

    tbody.innerHTML = list.map((r) => {
      const cls = r.status === 'final' ? 'final' : 'draft';
      return `
        <tr>
          <td><strong>${escHtml(r.title)}</strong></td>
          <td>${escHtml(r.report_date || '—')}</td>
          <td>${escHtml(recLabel(r))}</td>
          <td>${formatDisplayDateTime(r.updated_at)}</td>
          <td><span class="cf-status-badge ${cls}">${escHtml(r.status)}</span></td>
          <td>
            <div class="cf-history-actions">
              <button type="button" class="btn btn-secondary btn-sm" onclick="openSavedCashFlowReport(${r.id})">Open</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="downloadSavedCashFlowReport(${r.id}, 'docx')">DOCX</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="downloadSavedCashFlowReport(${r.id}, 'pdf')">PDF</button>
              <button type="button" class="btn btn-danger btn-sm" onclick="deleteSavedCashFlowReport(${r.id})">Delete</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    if (cards) {
      cards.innerHTML = list.map((r) => {
        const cls = r.status === 'final' ? 'final' : 'draft';
        return `
          <div class="cf-history-card-item">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
              <strong>${escHtml(r.title)}</strong>
              <span class="cf-status-badge ${cls}">${escHtml(r.status)}</span>
            </div>
            <div style="font-size:0.76rem; color:var(--text-secondary);">Date: ${escHtml(r.report_date || '—')} • ${escHtml(recLabel(r))}</div>
            <div style="font-size:0.74rem; color:var(--text-muted);">Updated ${formatDisplayDateTime(r.updated_at)}</div>
            <div class="cf-history-actions" style="margin-top:4px;">
              <button type="button" class="btn btn-secondary btn-sm" onclick="openSavedCashFlowReport(${r.id})">Open &amp; Edit</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="downloadSavedCashFlowReport(${r.id}, 'docx')">DOCX</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="downloadSavedCashFlowReport(${r.id}, 'pdf')">PDF</button>
              <button type="button" class="btn btn-danger btn-sm" onclick="deleteSavedCashFlowReport(${r.id})">Delete</button>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  async function handleGeneratePreview() {
    if (state.selectedIds.size === 0) {
      showToast('Please select at least one transaction from the list first.', 'warning');
      document.querySelector('.cf-picker-table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const cfg = readConfigFromUI();
    const btn = document.getElementById('cf-btn-generate');
    const orig = btn?.innerHTML;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Generating...';
    }

    try {
      const res = await apiPost('/reports/preview', cfg);
      if (!res || !res.success) throw new Error(res?.message || 'Preview generation failed.');

      state.config = cfg;
      state.currentReportId = null;
      state.status = 'draft';
      state.dirty = true;
      state.lastSavedAt = null;
      state.financialSnapshot = res.data.financialSnapshot;
      state.documentJson = res.data.documentJson;
      state.documentHtml = res.data.documentHtml;

      const titleInput = document.getElementById('cf-editor-title-input');
      if (titleInput) titleInput.value = cfg.title;

      setStage('edit');
      mountTiptapEditor(state.documentJson);
      showToast('Statement generated. Click directly inside the document to edit.');
    } catch (err) {
      showToast(err.message || 'Failed to generate report', 'error');
    } finally {
      if (btn && orig) {
        btn.disabled = false;
        btn.innerHTML = orig;
        if (typeof lucide !== 'undefined') lucide.createIcons();
      }
    }
  }

  async function saveReport(nextStatus = 'draft') {
    if (!state.editor || !state.documentJson) {
      showToast('No generated document to save.', 'warning');
      return null;
    }

    const title = document.getElementById('cf-editor-title-input')?.value?.trim()
      || state.config?.title
      || DEFAULT_TITLE;
    const cfg = { ...(state.config || readConfigFromUI()), title };
    state.config = cfg;
    state.documentJson = state.editor.getJSON();
    state.documentHtml = state.editor.getHTML();

    const payload = {
      title: cfg.title,
      reportDate: cfg.reportDate || todayIso(),
      selectedTransactionIds: Array.from(state.selectedIds),
      eventFilter: cfg.customGroupHeading || null,
      sections: cfg.sections || {},
      signatories: cfg.signatories || {},
      financialSnapshot: state.financialSnapshot || {},
      documentJson: state.documentJson,
      documentHtml: state.documentHtml,
      status: nextStatus,
    };

    try {
      const res = state.currentReportId
        ? await apiPut(`/reports/${state.currentReportId}`, payload)
        : await apiPost('/reports', payload);

      if (!res || !res.success || !res.data) throw new Error(res?.message || 'Save failed.');

      state.currentReportId = res.data.id;
      state.status = res.data.status;
      state.dirty = false;
      state.lastSavedAt = res.data.updated_at;
      syncStatusAndDirtyUI();
      showToast(nextStatus === 'final' ? 'Final report saved.' : 'Draft saved.');
      await loadMetadataAndHistory();
      return res.data;
    } catch (err) {
      showToast(err.message || 'Failed to save report', 'error');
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
    const title = document.getElementById('cf-editor-title-input')?.value?.trim() || state.config?.title || DEFAULT_TITLE;
    const documentJson = state.editor.getJSON();
    try {
      const result = await apiDownloadBlob(`/reports/export/${format}`, {
        method: 'POST',
        body: JSON.stringify({ title, documentJson }),
      });
      if (!result) return;
      triggerBrowserBlobDownload(result.blob, result.filename || `Cash_Flow_Statement.${format}`);
      showToast(`${format.toUpperCase()} downloaded.`);
    } catch (err) {
      showToast(err.message || `Failed to export ${format.toUpperCase()}`, 'error');
    }
  }

  window.openSavedCashFlowReport = async function (id) {
    try {
      const res = await apiGet(`/reports/${id}`);
      if (!res || !res.success || !res.data) throw new Error('Report not found.');
      const r = res.data;

      state.currentReportId = r.id;
      state.status = r.status || 'draft';
      state.dirty = false;
      state.lastSavedAt = r.updated_at;
      state.financialSnapshot = r.financial_snapshot || {};

      const restoredIds = Array.isArray(r.selected_transaction_ids) && r.selected_transaction_ids.length > 0
        ? r.selected_transaction_ids
        : (r.financial_snapshot?.selectedTransactionIds || []);
      state.selectedIds = new Set(restoredIds.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0));

      state.config = {
        title: r.title,
        reportDate: r.report_date,
        customGroupHeading: r.event_filter || r.financial_snapshot?.customGroupHeading || '',
        sections: r.selected_sections || {},
        signatories: r.signatories || {},
        cashReconciliation: {
          endingCashOnHand: r.financial_snapshot?.endingCashOnHand ?? '',
          endingCashOnBank: r.financial_snapshot?.endingCashOnBank ?? '',
        },
      };

      applyConfigToUI(state.config);
      renderTransactionPickerRows();
      const titleInput = document.getElementById('cf-editor-title-input');
      if (titleInput) titleInput.value = r.title;

      state.documentJson = r.document_json;
      state.documentHtml = r.document_html;

      setStage('edit');
      mountTiptapEditor(state.documentJson);
      showToast(`Loaded "${r.title}".`);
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

  function bindEvents() {
    // Stage switcher tabs
    document.querySelectorAll('.cf-stage-tab').forEach((tab) => {
      tab.addEventListener('click', () => setStage(tab.dataset.stage));
    });

    // Picker search & filters
    document.getElementById('cf-tx-search')?.addEventListener('input', (e) => {
      state.pickerFilter.search = e.target.value || '';
      renderTransactionPickerRows();
    });

    document.getElementById('cf-tx-type-filter')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cf-type-pill[data-type]');
      if (!btn) return;
      document.querySelectorAll('#cf-tx-type-filter .cf-type-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.pickerFilter.type = btn.dataset.type;
      renderTransactionPickerRows();
    });

    document.getElementById('cf-tx-group-filter')?.addEventListener('change', (e) => {
      state.pickerFilter.group = e.target.value || '';
      renderTransactionPickerRows();
    });

    // Picker master checkbox
    document.getElementById('cf-tx-check-all')?.addEventListener('change', (e) => {
      const checkAll = e.target.checked;
      getFilteredTransactions().forEach((tx) => {
        if (checkAll) state.selectedIds.add(tx.id);
        else state.selectedIds.delete(tx.id);
      });
      renderTransactionPickerRows();
    });

    // Select Visible / Clear buttons
    document.getElementById('cf-btn-select-visible')?.addEventListener('click', () => {
      const vis = getFilteredTransactions();
      vis.forEach((tx) => state.selectedIds.add(tx.id));
      renderTransactionPickerRows();
    });

    document.getElementById('cf-btn-clear-selected')?.addEventListener('click', () => {
      state.selectedIds.clear();
      renderTransactionPickerRows();
    });

    // Picker row/checkbox click delegation
    document.getElementById('cf-picker-tbody')?.addEventListener('click', (e) => {
      const row = e.target.closest('tr.cf-tx-row[data-tx-id]');
      if (!row) return;
      const txId = parseInt(row.dataset.txId, 10);
      if (!Number.isInteger(txId)) return;

      const isDirectCb = e.target.classList.contains('cf-row-cb');
      const nextChecked = isDirectCb ? e.target.checked : !state.selectedIds.has(txId);
      if (nextChecked) state.selectedIds.add(txId);
      else state.selectedIds.delete(txId);

      row.classList.toggle('selected', nextChecked);
      const cb = row.querySelector('.cf-row-cb');
      if (cb) cb.checked = nextChecked;

      const visible = getFilteredTransactions();
      const masterCb = document.getElementById('cf-tx-check-all');
      if (masterCb) masterCb.checked = visible.length > 0 && visible.every((t) => state.selectedIds.has(t.id));

      updateSelectionSummaryUI();
    });

    // Ending cash split toggle
    document.querySelectorAll('#cf-sections-grid input[type="checkbox"][data-section]').forEach((cb) => {
      cb.addEventListener('change', syncReconciliationVisibility);
    });

    // Load Officers helper
    document.getElementById('cf-btn-autofill-signatories')?.addEventListener('click', () => {
      const officers = state.metadata?.officers || [];
      const findRole = (kw) => officers.find((o) => (o.position || '').toLowerCase().includes(kw));
      const treasurer = findRole('treasurer');
      const auditor = findRole('auditor');
      const president = findRole('president');
      if (treasurer) {
        document.getElementById('cf-sig-prep-name').value = treasurer.name;
        document.getElementById('cf-sig-prep-pos').value = `${treasurer.position}, JPCS`;
      }
      if (auditor) {
        document.getElementById('cf-sig-aud-name').value = auditor.name;
        document.getElementById('cf-sig-aud-pos').value = `${auditor.position}, JPCS`;
      }
      if (president) {
        document.getElementById('cf-sig-not-name').value = president.name;
        document.getElementById('cf-sig-not-pos').value = `${president.position}, JPCS`;
      }
      showToast('Loaded active officer names from PondoSync directory.');
    });

    // New Report reset
    document.getElementById('cf-btn-reset-config')?.addEventListener('click', () => {
      state.currentReportId = null;
      state.status = 'draft';
      state.dirty = false;
      state.documentJson = null;
      state.documentHtml = '';
      state.financialSnapshot = null;
      state.selectedIds.clear();
      state.pickerFilter = { search: '', type: 'all', group: '' };
      const searchEl = document.getElementById('cf-tx-search');
      if (searchEl) searchEl.value = '';
      const grpEl = document.getElementById('cf-tx-group-filter');
      if (grpEl) grpEl.value = '';
      document.querySelectorAll('#cf-tx-type-filter .cf-type-pill').forEach((b) => {
        b.classList.toggle('active', b.dataset.type === 'all');
      });
      state.config = getDefaultConfig();
      applyConfigToUI(state.config);
      renderTransactionPickerRows();
      setStage('configure');
    });

    // Primary generate & history refresh
    document.getElementById('cf-btn-generate')?.addEventListener('click', handleGeneratePreview);
    document.getElementById('cf-btn-refresh-history')?.addEventListener('click', loadMetadataAndHistory);

    // Stage 2 actions
    document.getElementById('cf-btn-back-config')?.addEventListener('click', () => setStage('configure'));
    document.getElementById('cf-editor-title-input')?.addEventListener('input', () => {
      state.dirty = true;
      syncStatusAndDirtyUI();
    });
    document.getElementById('cf-btn-save-draft')?.addEventListener('click', () => saveReport('draft'));
    document.getElementById('cf-btn-save-final')?.addEventListener('click', () => saveReport('final'));
    document.getElementById('cf-btn-download-docx')?.addEventListener('click', () => exportCurrentDocument('docx'));
    document.getElementById('cf-btn-download-pdf')?.addEventListener('click', () => exportCurrentDocument('pdf'));
    document.getElementById('cf-btn-print-doc')?.addEventListener('click', () => {
      if (state.editor) window.print();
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
        case 'page-break':
          chain.insertPageBreak().run();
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
      state.activePage = pageNum;
      const viewport = document.getElementById('cf-doc-viewport');
      const offset = state.pageOffsets[pageNum - 1] || 0;
      if (viewport) {
        viewport.scrollTo({ top: offset + (pageNum === 1 ? 0 : 210), behavior: 'smooth' });
      }
      updatePageMetrics();
    });
  }

  window.initCashFlowReport = function () {
    if (!isAdmin()) return;
    if (state.initialized) return;
    buildShellMarkup();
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
