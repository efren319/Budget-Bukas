// ============================================
// Optional Identity Verification Module (Frontend)
// Self-contained detachable module for ID OCR + Live Face Verification + Verified Badge.
// Automatically stays inert when IDENTITY_VERIFICATION_ENABLED is false or backend routes are removed.
// ============================================

(function () {
  'use strict';

  const STATE_LABELS = {
    not_verified: { label: 'Not Verified', cls: '' },
    verified: { label: 'Verified', cls: 'verified' },
  };
  const MAX_ID_FILE_BYTES = 5 * 1024 * 1024;
  const MAX_SOURCE_ID_FILE_BYTES = 12 * 1024 * 1024;
  const CENTER_STABLE_FRAMES = 4;
  const DISTANCE_STABLE_FRAMES = 4;

  let config = { enabled: false, supportedIds: [], disclaimer: '', privacyNotice: '' };
  let ownStatus = null;
  let badgesMap = {};
  let initialized = false;
  let hasInProgressAttempt = false;

  // Wizard modal state (kept strictly in memory — never localStorage)
  let wizardStep = 1; // 1: Upload, 2: Scan, 3: Face capture, 4: Matching, 5: Review, 6: Complete
  let maxReachedStep = 1;
  let selectedIdType = 'philsys_id';
  let selectedIdFile = null;
  let selectedOriginalIdFile = null;
  let selectedIdPreviewUrl = null;
  let idCropper = null;
  let cropImageElement = null;
  let cropPoints = null;
  let cropScale = 1;
  let cropOffset = { x: 0, y: 0 };
  let cropCorner = -1;
  let consentChecked = false;
  let cameraStream = null;
  let cameraSessionId = 0;
  let browserFaceGuidancePromise = null;
  let browserOcrScriptPromise = null;
  let browserOcrWorkerPromise = null;
  let browserOcrIdleTimer = null;
  let guidanceTimer = null;
  let posePhase = 'center'; // 'center' -> 'closer' -> 'farther' -> 'left' -> 'right' -> 'verifying'
  let poseConfirmStreak = 0;
  let poseChecks = { center: false, closer: false, farther: false, left: false, right: false, lightingOk: false };
  let baselineHeightRatio = 0.36;
  let baselineYawRatio = 0.50;
  let closePeakHeightRatio = 0.48;
  let yawSamples = [];
  let heightSamples = [];
  let centerPoseFrame = null;
  let poseFrames = {};

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDisplayDate(val) {
    if (!val) return '—';
    const dateParts = String(val).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const d = dateParts
      ? new Date(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]))
      : new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function getStatusMeta(status) {
    return status === 'verified' ? STATE_LABELS.verified : STATE_LABELS.not_verified;
  }

  function getAuthToken() {
    return localStorage.getItem('bb_token');
  }

  function getOwnerUser() {
    return typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  }

  function isOwnerPersistedUser() {
    const u = getOwnerUser();
    return Boolean(u && Number(u.id) > 0);
  }

  // ---- API Helpers (gracefully handle 404 when disabled/detached) ----
  async function fetchConfigSafe() {
    try {
      const res = await fetch(`${API_BASE}/identity-verification/config`, { cache: 'no-store' });
      if (!res.ok) return { enabled: false };
      const json = await res.json();
      return json && json.enabled ? json : { enabled: false };
    } catch {
      return { enabled: false };
    }
  }

  async function refreshBadges() {
    if (!config.enabled) return;
    try {
      const res = await apiGet('/identity-verification/badges');
      if (res && res.success && res.badges) {
        badgesMap = res.badges;
        hydrateBadges();
      }
    } catch {
      // Keep badges empty if request fails
    }
  }

  async function refreshOwnStatus() {
    if (!config.enabled || !isOwnerPersistedUser()) return null;
    try {
      const res = await apiGet('/identity-verification/status');
      if (res && res.success && res.data) {
        ownStatus = res.data;
        renderSettingsSection();
        return ownStatus;
      }
    } catch {
      // Ignore if unavailable
    }
    return null;
  }

  // ---- Badge Rendering & Click Handling ----
  const VERIFIED_SEAL_PATH =
    'M10.85,2.1 Q12,0.8 13.15,2.1 Q14.3,3.4 15.95,2.85 Q17.6,2.3 17.95,4 Q18.29,5.71 19.99,6.05 Q21.7,6.4 21.15,8.05 Q20.6,9.7 21.9,10.85 Q23.2,12 21.9,13.15 Q20.6,14.3 21.15,15.95 Q21.7,17.6 19.99,17.95 Q18.29,18.29 17.95,19.99 Q17.6,21.7 15.95,21.15 Q14.3,20.6 13.15,21.9 Q12,23.2 10.85,21.9 Q9.7,20.6 8.05,21.15 Q6.4,21.7 6.05,19.99 Q5.71,18.29 4,17.95 Q2.3,17.6 2.85,15.95 Q3.4,14.3 2.1,13.15 Q0.8,12 2.1,10.85 Q3.4,9.7 2.85,8.05 Q2.3,6.4 4,6.05 Q5.71,5.71 6.05,4 Q6.4,2.3 8.05,2.85 Q9.7,3.4 10.85,2.1 Z';
  let badgeSeq = 0;

  function buildSealSvgHtml() {
    badgeSeq += 1;
    const gradId = `iv-gold-grad-${badgeSeq}`;
    const shineId = `iv-shine-grad-${badgeSeq}`;
    const clipId = `iv-seal-clip-${badgeSeq}`;
    return `
      <svg class="iv-seal-svg" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="12%" y1="8%" x2="88%" y2="92%">
            <stop offset="0%" stop-color="#f7b915"/>
            <stop offset="52%" stop-color="#df8f00"/>
            <stop offset="100%" stop-color="#b86b00"/>
          </linearGradient>
          <linearGradient id="${shineId}" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="rgba(255,255,255,0)"/>
            <stop offset="50%" stop-color="rgba(255,255,255,0.52)"/>
            <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
          </linearGradient>
          <clipPath id="${clipId}">
            <path d="${VERIFIED_SEAL_PATH}"/>
          </clipPath>
        </defs>
        <path d="${VERIFIED_SEAL_PATH}" fill="url(#${gradId})" stroke="#140e05" stroke-width="0.95"/>
        <g clip-path="url(#${clipId})">
          <rect class="iv-seal-shine" x="0" y="-4" width="10" height="32" fill="url(#${shineId})"/>
        </g>
        <path d="M8.1 12.4 L10.7 15.0 L16.1 9.3" fill="none" stroke="rgba(74, 38, 0, 0.55)" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M8.1 12.4 L10.7 15.0 L16.1 9.3" fill="none" stroke="#ffffff" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;
  }

  function hydrateBadges(root = document) {
    if (!config.enabled) return;
    const slots = root.querySelectorAll('.iv-badge-slot[data-iv-user-id]');
    slots.forEach((slot) => {
      const uid = String(slot.dataset.ivUserId || '').trim();
      if (!uid || !badgesMap[uid]?.verified) {
        slot.innerHTML = '';
        return;
      }
      const isPfp = slot.classList.contains('iv-badge-slot-pfp');
      const isCompact = slot.dataset.ivCompact === 'true';
      slot.innerHTML = `
        <button type="button" class="iv-verified-badge ${isPfp ? 'iv-pfp-badge' : ''} ${isCompact ? 'compact' : ''}" data-iv-open-user="${esc(uid)}" title="Identity Verified — Click for details" aria-label="Identity Verified — Click for details">
          ${buildSealSvgHtml()}
        </button>
      `;
    });
  }

  function handleBadgeClick(userId) {
    if (!config.enabled) return;
    const targetId = Number(userId);
    const currentUser = getOwnerUser();
    const selfId = Number(currentUser?.id || 0);

    if (targetId === selfId && isOwnerPersistedUser()) {
      openDetailsModal({ mode: 'owner', userId: targetId });
      return;
    }

    if (typeof isAdmin === 'function' && isAdmin()) {
      openDetailsModal({ mode: 'admin', userId: targetId });
      return;
    }

    openDetailsModal({ mode: 'public_badge', userId: targetId });
  }

  // ---- Minimal Profile Settings Trigger (Lower-Right Verify Button) ----
  async function discardIncompleteVerification() {
    hasInProgressAttempt = false;
    try {
      const res = await apiDelete('/identity-verification/me?abandon=1');
      if (res && res.success && res.data) {
        ownStatus = res.data;
        renderSettingsSection();
        return;
      }
    } catch {
      // Non-fatal: unverified status stays clean
    }
    if (ownStatus && ownStatus.status !== 'verified') {
      ownStatus = { status: 'not_verified', disclaimer: config.disclaimer };
      renderSettingsSection();
    }
  }

  function renderSettingsSection() {
    const slot = document.getElementById('identity-verification-settings-slot');
    if (!slot) return;
    if (!config.enabled || !isOwnerPersistedUser()) {
      slot.innerHTML = '';
      return;
    }

    const st = ownStatus || { status: 'not_verified', disclaimer: config.disclaimer };
    if (st.status === 'verified') {
      slot.innerHTML = '';
      return;
    }

    slot.innerHTML = `
      <div class="iv-settings-minimal">
        <button type="button" class="btn btn-sm btn-secondary iv-minimal-verify-btn" id="iv-btn-start">
          <i data-lucide="shield-check"></i> Verify
        </button>
      </div>
    `;

    slot.querySelector('#iv-btn-start')?.addEventListener('click', () => openWizardModal());
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  // ---- Dynamic Modal Mounting (Zero bloat in dashboard.html) ----
  function renderGlassCardModalShell(innerHtml, extraBoxClass = '') {
    return `
      <div class="iv-modal-box glass-card ${extraBoxClass}">
        <div class="glass-glow-bottom"></div>
        <div class="glass-glow-bright"></div>
        <div class="glass-glow-top"></div>
        <div class="glass-sheen"></div>
        <div class="glass-edge"></div>
        <div class="glass-card-content iv-modal-content">
          ${innerHtml}
        </div>
      </div>
    `;
  }

  function ensureModalsMounted() {
    if (document.getElementById('iv-wizard-modal')) return;

    const host = document.createElement('div');
    host.id = 'iv-modals-host';
    host.innerHTML = `
      <!-- Verification Wizard Modal -->
      <div class="modal-overlay iv-modal-overlay" id="iv-wizard-modal" role="dialog" aria-modal="true" aria-labelledby="iv-wizard-title">
        ${renderGlassCardModalShell(`
          <div class="iv-modal-header">
            <div class="iv-modal-title-row">
              <h3 id="iv-wizard-title">Verify your identity</h3>
            </div>
            <button type="button" class="iv-modal-close" id="iv-wizard-close" aria-label="Close"><i data-lucide="x"></i></button>
          </div>
          <div class="iv-modal-body" id="iv-wizard-body"></div>
        `)}
      </div>

      <!-- Verification Details Modal -->
      <div class="modal-overlay iv-modal-overlay" id="iv-details-modal" role="dialog" aria-modal="true" aria-labelledby="iv-details-title">
        ${renderGlassCardModalShell(`
          <div class="iv-modal-header">
            <h3 id="iv-details-title"><i data-lucide="badge-check"></i> Verification Summary</h3>
            <button type="button" class="iv-modal-close" id="iv-details-close" aria-label="Close"><i data-lucide="x"></i></button>
          </div>
          <div class="iv-modal-body" id="iv-details-body"></div>
        `)}
      </div>

      <!-- Remove Verification Confirmation Modal -->
      <div class="modal-overlay iv-modal-overlay" id="iv-remove-modal" role="dialog" aria-modal="true" aria-labelledby="iv-remove-title">
        ${renderGlassCardModalShell(`
          <div class="iv-modal-header">
            <h3 id="iv-remove-title"><i data-lucide="alert-triangle"></i> Remove Verification</h3>
            <button type="button" class="iv-modal-close" id="iv-remove-close" aria-label="Close"><i data-lucide="x"></i></button>
          </div>
          <div class="iv-modal-body">
            <p class="iv-settings-desc" style="color: var(--text-primary); margin-bottom: 10px;">
              Are you sure you want to remove your identity verification?
            </p>
            <ul style="margin: 0 0 16px 18px; padding: 0; font-size: 0.8rem; color: var(--text-secondary); line-height: 1.55;">
              <li>Your Verified badge will be removed from all PondoSync interfaces.</li>
              <li>Your uploaded ID image, face comparison records, and sensitive extracted details will be permanently deleted.</li>
              <li>Your PondoSync account and existing financial permissions will remain completely unaffected.</li>
              <li>You will need to complete verification again if you want the badge back later.</li>
            </ul>
            <div class="iv-wizard-actions iv-actions-center">
              <button type="button" class="btn btn-danger" id="iv-remove-confirm">Remove</button>
            </div>
          </div>
        `, 'iv-modal-narrow')}
      </div>
    `;
    document.body.appendChild(host);
    host.addEventListener('click', (e) => e.stopPropagation());
    host.addEventListener('mousemove', (e) => {
      if (window.PondoSyncPerf && window.PondoSyncPerf.isEnabled()) return;
      const box = e.target.closest?.('.iv-modal-box.glass-card') || host.querySelector('.modal-overlay.active .iv-modal-box.glass-card');
      if (!box) return;
      const rect = box.getBoundingClientRect();
      box.style.setProperty('--mouse-x', `${e.clientX - rect.left}px`);
      box.style.setProperty('--mouse-y', `${e.clientY - rect.top}px`);
    }, { passive: true });

    document.getElementById('iv-wizard-close')?.addEventListener('click', closeWizardModal);
    document.getElementById('iv-details-close')?.addEventListener('click', closeDetailsModal);
    document.getElementById('iv-remove-close')?.addEventListener('click', closeRemoveConfirmModal);
    document.getElementById('iv-remove-confirm')?.addEventListener('click', executeRemoveOwnVerification);

    ['iv-wizard-modal', 'iv-details-modal', 'iv-remove-modal'].forEach((id) => {
      const overlay = document.getElementById(id);
      overlay?.addEventListener('click', (e) => {
        if (e.target !== overlay) return;
        if (id === 'iv-wizard-modal') closeWizardModal();
        else if (id === 'iv-details-modal') closeDetailsModal();
        else overlay.classList.remove('active');
      });
    });
  }

  // ---- Verification Progress Stepper ----
  function canNavigateToStep(targetStep, activeStep, isBusy = false) {
    if (isBusy || activeStep === 4 || activeStep === 6) return false;
    if (targetStep === 4 || targetStep === 6) return false;
    if (targetStep === activeStep || targetStep > maxReachedStep) return false;
    if (targetStep === 3) {
      return ownStatus?.nameMatchResult === 'matched';
    }
    if (targetStep === 5) return ownStatus?.faceMatchResult === 'matched';
    return true;
  }

  function renderStepperHtml(activeStep, isBusy = false) {
    const steps = [
      { n: 1, title: 'ID Upload', label: 'ID' },
      { n: 2, title: 'ID Scan', label: 'Scan' },
      { n: 3, title: 'Face Check', label: 'Face' },
      { n: 4, title: 'Face Match', label: 'Match' },
      { n: 5, title: 'Review Information', label: 'Review' },
      { n: 6, title: 'Verified', label: 'Done' },
    ];

    return `
      <nav class="iv-stage-stepper" aria-label="Verification Progress">
        ${steps
          .map((s, idx) => {
            const isActive = s.n === activeStep;
            const isCompleted = s.n < activeStep;
            const clickable = canNavigateToStep(s.n, activeStep, isBusy);
            const cls = [
              'iv-stage-tab',
              isActive ? 'active' : '',
              isCompleted ? 'completed' : '',
            ].filter(Boolean).join(' ');
            const lineHtml = idx < steps.length - 1 ? '<hr class="iv-step-line" aria-hidden="true">' : '';
            return `
              <button
                type="button"
                class="${cls}"
                data-iv-step="${s.n}"
                data-iv-clickable="${clickable ? 'true' : 'false'}"
                title="${esc(s.title)}"
                aria-label="Step ${s.n}: ${esc(s.title)}"
                ${isActive || clickable ? '' : 'disabled'}
              >
                <i class="iv-stage-num">${isCompleted ? '✓' : s.n}</i><span>${esc(s.label)}</span>
              </button>${lineHtml}
            `;
          })
          .join('')}
      </nav>
    `;
  }

  // ---- Wizard Modal Flow ----
  function resetPoseTracking() {
    posePhase = 'center';
    poseConfirmStreak = 0;
    poseChecks = { center: false, closer: false, farther: false, left: false, right: false, lightingOk: false };
    baselineHeightRatio = 0.36;
    baselineYawRatio = 0.50;
    closePeakHeightRatio = 0.48;
    yawSamples = [];
    heightSamples = [];
    centerPoseFrame = null;
    poseFrames = {};
  }

  function openWizardModal() {
    ensureModalsMounted();
    stopCamera();
    if (ownStatus && ownStatus.status !== 'verified' && ownStatus.hasDocument) {
      discardIncompleteVerification();
    }
    wizardStep = 1;
    maxReachedStep = 1;
    hasInProgressAttempt = false;
    selectedIdFile = null;
    if (selectedIdPreviewUrl) {
      URL.revokeObjectURL(selectedIdPreviewUrl);
      selectedIdPreviewUrl = null;
    }
    resetPoseTracking();
    consentChecked = false;

    document.getElementById('iv-wizard-modal')?.classList.add('active');
    renderWizardStep();
    // Preload browser OCR only when backend Vision API is disabled; always preload face guidance
    if (!config.serverVisionOcr) {
      loadBrowserOcrScript().catch(() => {});
    }
    loadBrowserFaceGuidance().catch(() => {});
  }

  function closeWizardModal() {
    const shouldDiscardDraft = hasInProgressAttempt && ownStatus?.status !== 'verified';
    hasInProgressAttempt = false;
    wizardStep = 1;
    maxReachedStep = 1;
    stopCamera();
    selectedIdFile = null;
    if (selectedIdPreviewUrl) {
      URL.revokeObjectURL(selectedIdPreviewUrl);
      selectedIdPreviewUrl = null;
    }
    resetPoseTracking();
    consentChecked = false;
    document.getElementById('iv-wizard-modal')?.classList.remove('active');
    window.dispatchEvent(new Event('pondosync-resume-3d'));
    if (shouldDiscardDraft) {
      discardIncompleteVerification();
    }
  }

  function renderPoseCoachSvg(phaseClass = 'pose-center') {
    return `
      <svg id="iv-pose-coach-icon" class="iv-coach-face ${phaseClass}" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="19" fill="rgba(211, 172, 119, 0.08)" stroke="currentColor" stroke-width="2.4"/>
        <circle cx="17.5" cy="20" r="2.1" fill="currentColor"/>
        <circle cx="30.5" cy="20" r="2.1" fill="currentColor"/>
        <path d="M16.5 29 C19 33, 29 33, 31.5 29" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
      </svg>
    `;
  }

  function buildCompletionAvatarHtml() {
    const user = getOwnerUser();
    const uid = Number(user?.id || 0);
    const fullName = String(user?.name || 'User').trim();
    const initial = (fullName.charAt(0) || 'U').toUpperCase();

    const domImg = document.querySelector('#settings-avatar-preview img, #user-avatar img');
    const domSrc = domImg && domImg.getAttribute('src') ? domImg.getAttribute('src') : '';
    const avatarSrc = domSrc || (uid > 0 ? `${API_BASE}/auth/avatar/${uid}` : '');

    return `
      <div class="iv-step5-pfp-wrap">
        <div class="iv-step5-pfp-ring">
          ${avatarSrc ? `<img id="iv-step5-pfp-img" class="iv-step5-pfp-img" src="${esc(avatarSrc)}" alt="${esc(fullName)}">` : ''}
          <span id="iv-step5-pfp-fallback" style="display:${avatarSrc ? 'none' : 'flex'}; width:100%; height:100%; align-items:center; justify-content:center;">${esc(initial)}</span>
        </div>
        <span class="iv-badge-slot iv-badge-slot-pfp iv-step5-pfp-badge" aria-hidden="true">
          <span class="iv-verified-badge iv-pfp-badge">
            ${buildSealSvgHtml()}
          </span>
        </span>
      </div>
    `;
  }

  function renderExtractedInformation(st) {
    return `
      <div class="iv-summary-grid">
        <div class="iv-summary-item">
          <span class="iv-summary-label">Full Name</span>
          <span class="iv-summary-val">${esc(st.extractedName || 'Not detected')}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Date of Birth / Age</span>
          <span class="iv-summary-val">${st.dateOfBirth ? `${esc(st.dateOfBirth)}${st.calculatedAge !== null ? ` (${st.calculatedAge} yrs)` : ''}` : 'Not detected'}</span>
        </div>
        ${st.idType === 'drivers_license' ? `
          <div class="iv-summary-item">
            <span class="iv-summary-label">Expiration Date</span>
            <span class="iv-summary-val">${esc(st.expirationDate || 'Not detected')}</span>
          </div>
        ` : ''}
        <div class="iv-summary-item">
          <span class="iv-summary-label">Masked ID Number</span>
          <span class="iv-summary-val">${esc(st.maskedIdNumber || 'Not detected')}</span>
        </div>
        <div class="iv-summary-item full">
          <span class="iv-summary-label">Address</span>
          <span class="iv-summary-val">${esc(st.address || 'Not detected')}</span>
        </div>
      </div>
    `;
  }

  function renderWizardStep(errorMsg = '') {
    const body = document.getElementById('iv-wizard-body');
    if (!body) return;

    const isStep2Busy = wizardStep === 2 && !ownStatus;
    const errorHtml = errorMsg
      ? `<div class="iv-settings-alert" style="border-color: rgba(255,59,92,0.45); background: rgba(255,59,92,0.1);">${esc(errorMsg)}</div>`
      : '';
    const bindStepperClicks = () => {
      body.querySelectorAll('.iv-stage-tab[data-iv-clickable="true"]').forEach((tab) => {
        tab.addEventListener('click', () => {
          const targetStep = Number(tab.dataset.ivStep);
          if (!targetStep || targetStep === wizardStep) return;
          if (wizardStep === 3) stopCamera();
          wizardStep = targetStep;
          renderWizardStep();
        });
      });
    };

    if (wizardStep === 1) {
      const idTypeCards = [
        {
          type: 'philsys_id',
          title: 'Philippine National ID',
          subtitle: 'PhilSys · PhilID / ePhilID',
        },
        {
          type: 'drivers_license',
          title: "Driver's License",
          subtitle: 'LTO',
        },
      ];
      const idCards = idTypeCards.map((item) => `
        <button type="button" class="iv-id-type-card ${selectedIdType === item.type ? 'selected' : ''}" data-iv-idtype="${esc(item.type)}">
          <strong>${esc(item.title)}</strong>
          <span>${esc(item.subtitle)}</span>
        </button>
      `).join('');

      body.innerHTML = `
        ${renderStepperHtml(1)}
        ${errorHtml}
        <div class="iv-privacy-mini">
          <i data-lucide="lock"></i>
          <div>
            <span>Your ID and selfie are encrypted and visible only to you and authorized admins. You can delete them anytime.</span>
            <button type="button" class="iv-learn-more-btn" id="iv-learn-more-toggle">Learn more</button>
            <div class="iv-privacy-extra hidden" id="iv-privacy-extra">
              <p>${esc(config.privacyNotice)}</p>
              <p style="margin-bottom:0;">${esc(config.disclaimer)}</p>
            </div>
          </div>
        </div>

        <label class="iv-field-label">ID type</label>
        <div class="iv-id-type-grid">${idCards}</div>
        <div class="iv-unsupported-note">Passport, Student ID, UMID, Postal ID and Voter's ID can't be processed.</div>

        <label class="iv-field-label">Front of ID</label>
        <input type="file" id="iv-id-file-input" accept="image/jpeg,image/png,image/webp" hidden>
        <div class="iv-upload-zone" id="iv-id-dropzone">
          <div id="iv-id-placeholder" style="${selectedIdPreviewUrl ? 'display:none;' : ''}">
            <i data-lucide="upload" style="width:22px; height:22px; color:var(--gold); margin-bottom:6px;"></i>
            <div style="font-size:0.84rem; font-weight:600; color:var(--text-primary);">Click or drop a photo of your ID</div>
            <div style="font-size:0.72rem; color:var(--text-muted); margin-top:4px;">JPG, PNG or WebP · up to 12 MB · resized for scanning · well-lit, nothing covering the text or photo</div>
          </div>
          <div class="iv-upload-preview-wrap" id="iv-id-preview-wrap" style="${selectedIdPreviewUrl ? '' : 'display:none;'}">
            <img id="iv-id-preview-img" class="iv-upload-preview-img" src="${selectedIdPreviewUrl || ''}" alt="Uploaded ID Preview">
            <span style="font-size:0.72rem; color:var(--gold-light);">Click or drop another image to replace</span>
          </div>
        </div>
        <div class="iv-capture-actions">
          <button type="button" class="btn btn-secondary" id="iv-id-camera-button">
            <i data-lucide="camera"></i> Take a photo
          </button>
          <span>or use the upload area above</span>
        </div>

        <label class="iv-consent-check">
          <input type="checkbox" id="iv-consent-checkbox" ${consentChecked ? 'checked' : ''}>
          <span>I consent to processing my uploaded government ID and live facial image for optional PondoSync identity verification.</span>
        </label>

        <div class="iv-wizard-actions iv-actions-center">
          <button type="button" class="btn btn-primary iv-primary-pill" id="iv-step1-submit" ${!selectedIdFile || !consentChecked ? 'disabled' : ''}>
            Scan
          </button>
        </div>
      `;

      bindStepperClicks();

      const learnToggle = body.querySelector('#iv-learn-more-toggle');
      const privacyExtra = body.querySelector('#iv-privacy-extra');
      learnToggle?.addEventListener('click', () => {
        const isHidden = privacyExtra?.classList.toggle('hidden');
        learnToggle.textContent = isHidden ? 'Learn more' : 'See less';
      });

      body.querySelectorAll('[data-iv-idtype]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (selectedIdType !== btn.dataset.ivIdtype) {
            selectedIdType = btn.dataset.ivIdtype;
            maxReachedStep = 1;
          }
          renderWizardStep();
        });
      });

      const fileInput = body.querySelector('#iv-id-file-input');
      const cameraButton = body.querySelector('#iv-id-camera-button');
      const dropzone = body.querySelector('#iv-id-dropzone');
      const consentBox = body.querySelector('#iv-consent-checkbox');
      const submitBtn = body.querySelector('#iv-step1-submit');

      const updateStep1Btn = () => {
        if (submitBtn) submitBtn.disabled = !(selectedIdFile && consentChecked);
      };

      const acceptIdFile = async (file) => {
        if (!file) return;
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          renderWizardStep('Unsupported file format. Please select a JPG, PNG, or WebP image.');
          return;
        }
        if (file.size > MAX_SOURCE_ID_FILE_BYTES) {
          renderWizardStep('Image exceeds the 12 MB limit. Please take or upload a smaller photo.');
          return;
        }
        try {
          selectedOriginalIdFile = file;
          const cropSource = await prepareIdUploadBlob(file);
          if (cropSource.size > MAX_ID_FILE_BYTES) {
            throw new Error('This photo is still larger than 5 MB after resizing. Please use a smaller image.');
          }
          selectedOriginalIdFile = cropSource;
          const cropped = await cropUploadedId(cropSource);
          if (!cropped) { selectedOriginalIdFile = null; return; }
          if (selectedIdPreviewUrl) URL.revokeObjectURL(selectedIdPreviewUrl);
          selectedIdFile = cropped;
          selectedIdPreviewUrl = URL.createObjectURL(cropped);
          maxReachedStep = 1;
          renderWizardStep();
        } catch (error) {
          renderWizardStep(error.message || 'Could not crop this image.');
        }
      };

      const openIdCamera = async () => {
        if (cameraButton?.disabled) return;
        if (!navigator.mediaDevices?.getUserMedia) {
          renderWizardStep('Camera access is unavailable. Use HTTPS or localhost, or upload a photo instead.');
          return;
        }
        cameraButton.disabled = true;

        const overlay = document.createElement('div');
        overlay.className = 'iv-id-camera-modal';
        overlay.innerHTML = `
          <div class="iv-id-camera-dialog" role="dialog" aria-modal="true" aria-labelledby="iv-id-camera-title">
            <div class="iv-id-camera-header">
              <div>
                <h3 id="iv-id-camera-title">Capture your ID</h3>
                <p>Show the full front of your ID and avoid glare.</p>
              </div>
              <button type="button" class="iv-crop-close" data-id-camera-close aria-label="Close">&times;</button>
            </div>
            <video class="iv-id-camera-video" autoplay playsinline muted></video>
            <p class="iv-id-camera-status" aria-live="polite">Starting camera…</p>
            <div class="iv-id-camera-actions">
              <button type="button" class="btn btn-secondary" data-id-camera-close>Cancel</button>
              <button type="button" class="btn btn-primary iv-primary-pill" data-id-camera-capture disabled>Capture photo</button>
            </div>
          </div>
        `;
        document.body.appendChild(overlay);
        window.dispatchEvent(new Event('pondosync-pause-3d'));

        const video = overlay.querySelector('video');
        const status = overlay.querySelector('.iv-id-camera-status');
        const captureButton = overlay.querySelector('[data-id-camera-capture]');
        let stream = null;
        let closed = false;

        const close = () => {
          if (closed) return;
          closed = true;
          stream?.getTracks().forEach((track) => track.stop());
          overlay.remove();
          if (cameraButton?.isConnected) cameraButton.disabled = false;
          window.dispatchEvent(new Event('pondosync-resume-3d'));
        };

        overlay.querySelectorAll('[data-id-camera-close]').forEach((button) => {
          button.addEventListener('click', close);
        });
        overlay.addEventListener('click', (event) => {
          if (event.target === overlay) close();
        });

        try {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
              audio: false,
            });
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }

          if (closed) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }

          video.srcObject = stream;
          await video.play();
          captureButton.disabled = false;
          status.textContent = 'Center the ID, hold steady, then capture.';
        } catch {
          close();
          renderWizardStep('Could not open the camera. Allow camera access or use the upload area instead.');
          return;
        }

        captureButton.addEventListener('click', async () => {
          const videoWidth = video.videoWidth;
          const videoHeight = video.videoHeight;
          if (!videoWidth || !videoHeight) {
            status.textContent = 'Waiting for the camera image. Try again in a moment.';
            return;
          }

          captureButton.disabled = true;
          status.textContent = 'Capturing photo…';
          const scale = Math.min(1, 2000 / videoWidth);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(videoWidth * scale);
          canvas.height = Math.round(videoHeight * scale);
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.93));
          if (closed) return;
          if (!blob) {
            captureButton.disabled = false;
            status.textContent = 'Could not capture the photo. Please try again.';
            return;
          }

          close();
          await acceptIdFile(new File([blob], 'captured-id.jpg', { type: 'image/jpeg' }));
        });
      };

      consentBox?.addEventListener('change', () => {
        consentChecked = Boolean(consentBox.checked);
        updateStep1Btn();
      });

      dropzone?.addEventListener('click', () => fileInput?.click());
      dropzone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('drag-over');
      });
      dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
      dropzone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) acceptIdFile(file);
      });

      fileInput?.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) acceptIdFile(file);
        fileInput.value = '';
      });

      cameraButton?.addEventListener('click', openIdCamera);

      submitBtn?.addEventListener('click', submitIdUploadForScanning);
    } else if (wizardStep === 2) {
      const st = ownStatus;
      if (!st) {
        body.innerHTML = `
          ${renderStepperHtml(2, true)}
          <div style="text-align:center; padding: 34px 12px;">
            <i data-lucide="loader-2" class="spin" style="width:30px; height:30px; color:var(--gold); margin-bottom:10px;"></i>
            <p id="iv-scan-status-text" style="margin:0; font-size:0.9rem; color:var(--text-primary);">Scanning uploaded ID...</p>
          </div>
        `;
      } else {
        const matched = st.nameMatchResult === 'matched';
        const mismatchAlert = !matched
          ? `<div class="iv-settings-alert" style="border-color:rgba(255,59,92,0.4); background:rgba(255,59,92,0.1);"><strong>Name mismatch</strong> — ${esc(st.nameMatchReason || 'Click step 1 above to upload a matching ID.')}</div>`
          : '';
        body.innerHTML = `
          ${renderStepperHtml(2)}
          ${errorHtml}
          ${mismatchAlert}

          <div class="iv-settings-alert" style="border-color:rgba(211,172,119,0.35);">
            ID scan complete. Review these details now. They will appear again after face matching before you submit.
          </div>
          <div class="iv-summary-grid">
            <div class="iv-summary-item">
              <span class="iv-summary-label">ID Type</span>
              <span class="iv-summary-val">${esc(st.idTypeLabel || st.idType || '—')}</span>
            </div>
            <div class="iv-summary-item">
              <span class="iv-summary-label">Account Name Check</span>
              <span class="iv-summary-val">${matched ? 'Matched' : 'Not matched'}</span>
            </div>
          </div>
          ${renderExtractedInformation(st)}

          ${
            matched
              ? `<div class="iv-wizard-actions iv-actions-center"><button type="button" class="btn btn-primary iv-primary-pill" id="iv-step2-next">Continue to face check</button></div>`
              : ''
          }
        `;

        bindStepperClicks();
        body.querySelector('#iv-step2-next')?.addEventListener('click', () => {
          wizardStep = 3;
          maxReachedStep = Math.max(maxReachedStep, 3);
          renderWizardStep();
        });
      }
    } else if (wizardStep === 3) {
      resetPoseTracking();

      body.innerHTML = `
        ${renderStepperHtml(3)}
        ${errorHtml}
        <div class="iv-camera-stage">
          <div class="iv-camera-layout">
            <div class="iv-camera-frame">
              <video id="iv-camera-video" class="iv-camera-video" autoplay playsinline muted></video>
              <div class="iv-cam-top-overlay">
                <div class="iv-camera-guidance" id="iv-camera-guidance">Starting camera...</div>
                <div class="iv-camera-subhint" id="iv-camera-subhint">Position your face inside the oval.</div>
              </div>
              <div class="iv-face-oval" id="iv-face-oval"></div>
              <div class="iv-cam-bottom-overlay">
                ${renderPoseCoachSvg('pose-center')}
              </div>
              <canvas id="iv-camera-canvas" hidden></canvas>
            </div>

            <div class="iv-pose-steps-vert" aria-label="Face pose checklist">
              <div class="iv-pose-pill active" id="iv-pill-center"><span class="iv-pose-dot"></span><span>1. Look straight</span></div>
              <div class="iv-pose-pill" id="iv-pill-closer"><span class="iv-pose-dot"></span><span>2. Move closer</span></div>
              <div class="iv-pose-pill" id="iv-pill-farther"><span class="iv-pose-dot"></span><span>3. Move farther</span></div>
              <div class="iv-pose-pill" id="iv-pill-left"><span class="iv-pose-dot"></span><span>4. Turn left</span></div>
              <div class="iv-pose-pill" id="iv-pill-right"><span class="iv-pose-dot"></span><span>5. Turn right</span></div>
            </div>
          </div>
        </div>
        ${
          errorMsg
            ? `<div class="iv-wizard-actions iv-actions-center"><button type="button" class="btn btn-primary iv-primary-pill" id="iv-step3-retry">Try Again</button></div>`
            : ''
        }
      `;

      bindStepperClicks();

      if (errorMsg) {
        body.querySelector('#iv-step3-retry')?.addEventListener('click', () => {
          renderWizardStep();
        });
      } else {
        startCameraAndGuidance();
      }
    } else if (wizardStep === 4) {
      body.innerHTML = `
        ${renderStepperHtml(4, true)}
        <div style="text-align:center; padding: 38px 12px;">
          <i data-lucide="loader-2" class="spin" style="width:30px; height:30px; color:var(--gold); margin-bottom:10px;"></i>
          <p style="margin:0; font-size:0.9rem; color:var(--text-primary);">Comparing your face with the ID photo...</p>
          <p style="margin:6px 0 0; font-size:0.74rem; color:var(--text-muted);">Live frames are discarded immediately after matching.</p>
        </div>
      `;
    } else if (wizardStep === 5) {
      const st = ownStatus || {};
      body.innerHTML = `
        ${renderStepperHtml(5)}
        ${errorHtml}
        <h4 style="margin:0 0 5px; color:var(--text-primary);">Review your information</h4>
        <p style="margin:0 0 16px; font-size:0.78rem; color:var(--text-muted);">These details were read from your ID. Submit to finish verification.</p>
        ${renderExtractedInformation(st)}
        <div class="iv-wizard-actions iv-actions-center">
          <button type="button" class="btn btn-primary iv-primary-pill" id="iv-step5-submit">Submit Verification</button>
        </div>
      `;
      body.querySelector('#iv-step5-submit')?.addEventListener('click', submitFinalVerification);
    } else if (wizardStep === 6) {
      const st = ownStatus || {};
      const faceComp = st.faceComparison || {};
      const simPct = faceComp.similarityScore !== null && faceComp.similarityScore !== undefined
        ? `${Math.round(faceComp.similarityScore * 1000) / 10}%`
        : 'Passed';
      body.innerHTML = `
        ${renderStepperHtml(6, true)}
        <div class="iv-step5-hero">
          ${buildCompletionAvatarHtml()}
          <h4 style="margin:0 0 6px; font-family:var(--font-display); color:var(--gold-light);">Identity verified</h4>
          <p style="margin:0 auto; max-width:380px; font-size:0.82rem; color:var(--text-secondary); line-height:1.45;">
            Your Verified badge is active (${esc(simPct)} face similarity).
          </p>
          <p style="margin:6px auto 0; max-width:380px; font-size:0.7rem; color:var(--text-muted);">Similarity is a model score, not a probability of identity.</p>
        </div>
        <div class="iv-wizard-actions iv-actions-center">
          <button type="button" class="btn btn-primary iv-primary-pill" id="iv-step6-done">Done</button>
        </div>
      `;
      const step5Img = body.querySelector('#iv-step5-pfp-img');
      const step5Fallback = body.querySelector('#iv-step5-pfp-fallback');
      step5Img?.addEventListener('error', () => {
        step5Img.style.display = 'none';
        if (step5Fallback) step5Fallback.style.display = 'flex';
      });
      body.querySelector('#iv-step6-done')?.addEventListener('click', closeWizardModal);
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
    void isStep2Busy;
  }

  function solveCropSystem(matrix, values) {
    const rows = matrix.map((row, index) => [...row, values[index]]);
    const size = values.length;
    for (let col = 0; col < size; col += 1) {
      let pivot = col;
      for (let row = col + 1; row < size; row += 1) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
      if (Math.abs(rows[pivot][col]) < 1e-10) throw new Error('Invalid crop corners.');
      [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
      const divisor = rows[col][col];
      for (let cell = col; cell <= size; cell += 1) rows[col][cell] /= divisor;
      for (let row = 0; row < size; row += 1) {
        if (row === col) continue;
        const factor = rows[row][col];
        for (let cell = col; cell <= size; cell += 1) rows[row][cell] -= factor * rows[col][cell];
      }
    }
    return rows.map(row => row[size]);
  }

  function drawPerspectiveCrop(context, image, corners, width, height) {
    const outputCorners = [{x:0,y:0},{x:width,y:0},{x:width,y:height},{x:0,y:height}];
    const matrix = [], values = [];
    outputCorners.forEach((point, index) => {
      const source = corners[index];
      matrix.push([point.x,point.y,1,0,0,0,-source.x*point.x,-source.x*point.y]); values.push(source.x);
      matrix.push([0,0,0,point.x,point.y,1,-source.y*point.x,-source.y*point.y]); values.push(source.y);
    });
    const h = solveCropSystem(matrix, values);
    const sourceAt = (x,y) => { const d=h[6]*x+h[7]*y+1; return {x:(h[0]*x+h[1]*y+h[2])/d,y:(h[3]*x+h[4]*y+h[5])/d}; };
    const transform = (src,dst) => {
      const m=src.map(p=>[p.x,p.y,1]); const x=solveCropSystem(m,dst.map(p=>p.x)); const y=solveCropSystem(m,dst.map(p=>p.y));
      return [x[0],y[0],x[1],y[1],x[2],y[2]];
    };
    const triangle = (dst) => {
      const src=dst.map(p=>sourceAt(p.x,p.y)); const t=transform(src,dst);
      context.save(); context.beginPath(); context.moveTo(dst[0].x,dst[0].y); context.lineTo(dst[1].x,dst[1].y); context.lineTo(dst[2].x,dst[2].y); context.closePath(); context.clip();
      context.setTransform(t[0],t[1],t[2],t[3],t[4],t[5]); context.drawImage(image,0,0); context.restore();
    };
    const rows=14, cols=14;
    for(let row=0;row<rows;row+=1) for(let col=0;col<cols;col+=1) {
      const x=width*col/cols, x2=width*(col+1)/cols, y=height*row/rows, y2=height*(row+1)/rows;
      const a={x,y}, b={x:x2,y}, c={x:x2,y:y2}, d={x,y:y2}; triangle([a,b,c]); triangle([a,c,d]);
    }
    context.setTransform(1,0,0,1,0,0);
  }

  async function cropUploadedId(file) {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
      cropImageElement = image;
      cropPoints = [{ x: 0, y: 0 }, { x: image.naturalWidth, y: 0 }, { x: image.naturalWidth, y: image.naturalHeight }, { x: 0, y: image.naturalHeight }];
      const modal = document.createElement('div');
      modal.className = 'iv-crop-modal';
      modal.innerHTML = `<section class="iv-crop-dialog" role="dialog" aria-modal="true" aria-labelledby="iv-crop-title">
        <header class="iv-crop-header"><span class="iv-crop-icon">⌗</span><div><h3 id="iv-crop-title">Adjust your ID</h3><p>Drag corners or double-click on the photo to move the closest corner. Drag elsewhere to pan.</p></div><button type="button" class="iv-crop-close" data-crop-cancel aria-label="Cancel crop">×</button></header>
        <div class="iv-crop-stage"><canvas aria-label="Move the four crop corners independently"></canvas></div>
        <footer class="iv-crop-actions"><button type="button" class="btn btn-secondary" data-crop-reset>Reset</button><button type="button" class="btn btn-secondary" data-crop-cancel>Cancel</button><button type="button" class="btn btn-primary" data-crop-confirm>Confirm crop →</button></footer>
      </section>`;
      document.body.appendChild(modal);
      const canvas = modal.querySelector('canvas');
      const draw = () => {
        const rect = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, rect.width * dpr); canvas.height = Math.max(1, rect.height * dpr);
        const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = 'var(--surface, #f7f8ff)'; ctx.fillRect(0, 0, rect.width, rect.height);
        cropScale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight) * 0.92;
        const ox = (rect.width - image.naturalWidth * cropScale) / 2 + cropOffset.x;
        const oy = (rect.height - image.naturalHeight * cropScale) / 2 + cropOffset.y;
        ctx.drawImage(image, ox, oy, image.naturalWidth * cropScale, image.naturalHeight * cropScale);
        const points = cropPoints.map(p => ({ x: ox + p.x * cropScale, y: oy + p.y * cropScale }));
        ctx.fillStyle = 'rgba(30,40,75,.42)'; ctx.beginPath(); ctx.rect(0, 0, rect.width, rect.height);
        points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.fill('evenodd');
        ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 5; ctx.stroke(); ctx.strokeStyle = 'var(--gold, #5262ff)'; ctx.lineWidth = 2.5; ctx.stroke();
        points.forEach(p => { ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, Math.PI * 2); ctx.fillStyle = 'var(--gold, #5262ff)'; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); });
        canvas._cropMap = { ox, oy };
      };
      draw();
      return await new Promise(resolve => {
        let down = null;
        let lastTap = null;
        const snapClosestCornerAtClientPoint = (clientX, clientY) => {
          const r = canvas.getBoundingClientRect();
          const map = canvas._cropMap;
          if (!map || !cropPoints || cropPoints.length !== 4) return;
          const imgX = Math.max(0, Math.min(image.naturalWidth, (clientX - r.left - map.ox) / cropScale));
          const imgY = Math.max(0, Math.min(image.naturalHeight, (clientY - r.top - map.oy) / cropScale));
          let closestIdx = 0;
          let closestDist = Infinity;
          cropPoints.forEach((pt, idx) => {
            const dist = Math.hypot(pt.x - imgX, pt.y - imgY);
            if (dist < closestDist) {
              closestDist = dist;
              closestIdx = idx;
            }
          });
          cropPoints[closestIdx] = { x: imgX, y: imgY };
          draw();
        };
        const close = blob => { modal.remove(); cropImageElement = null; cropPoints = null; URL.revokeObjectURL(url); resolve(blob); };
        canvas.onpointerdown = e => {
          const r = canvas.getBoundingClientRect(), p = { x: e.clientX - r.left, y: e.clientY - r.top }, map = canvas._cropMap;
          const handles = cropPoints.map(q => ({ x: map.ox + q.x * cropScale, y: map.oy + q.y * cropScale }));
          cropCorner = handles.findIndex(h => Math.hypot(h.x-p.x,h.y-p.y) < 24); down = { x:e.clientX, y:e.clientY, offset:{...cropOffset}, pointerType:e.pointerType, moved:false }; canvas.setPointerCapture(e.pointerId);
        };
        canvas.onpointermove = e => { if (!down) return; const r=canvas.getBoundingClientRect(), map=canvas._cropMap;
          if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) down.moved = true;
          if(cropCorner>=0){const p={x:(e.clientX-r.left-map.ox)/cropScale,y:(e.clientY-r.top-map.oy)/cropScale}; cropPoints[cropCorner]={x:Math.max(0,Math.min(image.naturalWidth,p.x)),y:Math.max(0,Math.min(image.naturalHeight,p.y))};}
          else cropOffset={x:down.offset.x+e.clientX-down.x,y:down.offset.y+e.clientY-down.y}; draw(); };
        canvas.onpointerup = canvas.onpointercancel = e => {
          if (down && !down.moved && e.type === 'pointerup' && down.pointerType !== 'mouse' && cropCorner < 0) {
            const now = Date.now();
            if (lastTap && now - lastTap.time < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 28) {
              snapClosestCornerAtClientPoint(e.clientX, e.clientY);
              lastTap = null;
            } else {
              lastTap = { time: now, x: e.clientX, y: e.clientY };
            }
          }
          down=null; cropCorner=-1;
        };
        canvas.ondblclick = e => {
          e.preventDefault();
          snapClosestCornerAtClientPoint(e.clientX, e.clientY);
        };
        modal.querySelectorAll('[data-crop-cancel]').forEach(b=>b.onclick=()=>close(null));
        modal.querySelector('[data-crop-reset]').onclick=()=>{cropPoints=[{x:0,y:0},{x:image.naturalWidth,y:0},{x:image.naturalWidth,y:image.naturalHeight},{x:0,y:image.naturalHeight}];cropOffset={x:0,y:0};draw();};
        modal.querySelector('[data-crop-confirm]').onclick=()=>{
          const p=cropPoints, width=Math.round((Math.hypot(p[1].x-p[0].x,p[1].y-p[0].y)+Math.hypot(p[2].x-p[3].x,p[2].y-p[3].y))/2), height=Math.round((Math.hypot(p[3].x-p[0].x,p[3].y-p[0].y)+Math.hypot(p[2].x-p[1].x,p[2].y-p[1].y))/2);
          const outScale = Math.min(1, 1550 / Math.max(1, width, height));
          const out = document.createElement('canvas');
          out.width = Math.max(1, Math.round(width * outScale));
          out.height = Math.max(1, Math.round(height * outScale));
          const ctx = out.getContext('2d');
          drawPerspectiveCrop(ctx, image, p, out.width, out.height);
          out.toBlob(blob=>close(blob?new File([blob],'id-cropped.jpg',{type:'image/jpeg'}):null),'image/jpeg',.94);
        };
        modal.addEventListener('click',e=>{if(e.target===modal)close(null);});
      });
    } catch (error) { cropImageElement = null; cropPoints = null; URL.revokeObjectURL(url); throw new Error('Could not open the selected image for cropping.'); }
  }

  async function prepareIdUploadBlob(file) {
    if (!file || file.size < 220 * 1024) return file;
    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = objectUrl;
        });
        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        const maxDim = 1550;
        if (!w || !h) return file;
        const scale = Math.min(1, maxDim / w, maxDim / h);
        if (scale === 1 && file.size <= MAX_ID_FILE_BYTES) return file;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.90));
        return blob && blob.size > 0 && blob.size < file.size ? blob : file;
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      return file;
    }
  }

  function setScanStatusMessage(text) {
    const el = document.getElementById('iv-scan-status-text');
    if (el) el.textContent = text;
  }

  function scheduleBrowserOcrIdleTermination() {
    if (browserOcrIdleTimer) clearTimeout(browserOcrIdleTimer);
    browserOcrIdleTimer = setTimeout(async () => {
      browserOcrIdleTimer = null;
      const pending = browserOcrWorkerPromise;
      browserOcrWorkerPromise = null;
      if (pending) {
        try {
          const worker = await pending;
          await worker.terminate();
        } catch {}
      }
    }, 45_000);
  }

  function loadBrowserOcrScript() {
    if (!browserOcrScriptPromise) {
      browserOcrScriptPromise = (async () => {
        if (window.Tesseract && typeof window.Tesseract.createWorker === 'function') {
          return window.Tesseract;
        }
        const apiBase = (window.API_BASE || window.API_URL || '/api').replace(/\/+$/, '');
        const vendorTesseractUrl = `${apiBase}/identity-verification/vendor/tesseract/tesseract.min.js`;
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = vendorTesseractUrl;
          script.async = true;
          script.onload = resolve;
          script.onerror = () => reject(new Error('Could not load browser ID OCR script.'));
          document.head.appendChild(script);
        });
        if (!window.Tesseract || typeof window.Tesseract.createWorker !== 'function') {
          throw new Error('Browser ID OCR engine did not initialize.');
        }
        return window.Tesseract;
      })().catch((err) => {
        browserOcrScriptPromise = null;
        throw err;
      });
    }
    return browserOcrScriptPromise;
  }

  async function getBrowserOcrWorker() {
    if (!browserOcrWorkerPromise) {
      browserOcrWorkerPromise = (async () => {
        const TesseractLib = await loadBrowserOcrScript();
        const apiBase = (window.API_BASE || window.API_URL || '/api').replace(/\/+$/, '');
        const tesseractBase = `${apiBase}/identity-verification/vendor/tesseract`;
        return TesseractLib.createWorker('eng', 1, {
          workerPath: `${tesseractBase}/worker.min.js`,
          corePath: tesseractBase,
          langPath: tesseractBase,
          gzip: false,
        });
      })().catch((err) => {
        browserOcrWorkerPromise = null;
        throw err;
      });
    }
    scheduleBrowserOcrIdleTermination();
    return browserOcrWorkerPromise;
  }

  async function loadImageElementFromBlob(blob) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode uploaded ID image.'));
        el.src = objectUrl;
      });
      return img;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  function applyLocalClahe(gray, width, height, tilesX = 8, tilesY = 8, clipFactor = 3.0) {
    const numTiles = tilesX * tilesY;
    const luts = new Array(numTiles);
    for (let ty = 0; ty < tilesY; ty += 1) {
      const y0 = Math.floor((ty * height) / tilesY);
      const y1 = Math.floor(((ty + 1) * height) / tilesY);
      for (let tx = 0; tx < tilesX; tx += 1) {
        const x0 = Math.floor((tx * width) / tilesX);
        const x1 = Math.floor(((tx + 1) * width) / tilesX);
        const tileHist = new Uint32Array(256);
        let tilePixels = 0;
        for (let y = y0; y < y1; y += 1) {
          const row = y * width;
          for (let x = x0; x < x1; x += 1) {
            tileHist[gray[row + x]] += 1;
            tilePixels += 1;
          }
        }
        const clipLimit = Math.max(1, Math.round((tilePixels / 256) * clipFactor));
        let excess = 0;
        for (let i = 0; i < 256; i += 1) {
          if (tileHist[i] > clipLimit) {
            excess += tileHist[i] - clipLimit;
            tileHist[i] = clipLimit;
          }
        }
        const redist = Math.floor(excess / 256);
        for (let i = 0; i < 256; i += 1) tileHist[i] += redist;
        const lut = new Uint8ClampedArray(256);
        let cdf = 0;
        const denom = Math.max(1, tilePixels - tileHist[0]);
        for (let i = 0; i < 256; i += 1) {
          cdf += tileHist[i];
          lut[i] = Math.max(0, Math.min(255, Math.round(((cdf - tileHist[0]) * 255) / denom)));
        }
        luts[ty * tilesX + tx] = lut;
      }
    }

    const out = new Uint8ClampedArray(width * height);
    const tileW = width / tilesX;
    const tileH = height / tilesY;
    for (let y = 0; y < height; y += 1) {
      const fy = (y + 0.5) / tileH - 0.5;
      const ty0 = Math.max(0, Math.min(tilesY - 1, Math.floor(fy)));
      const ty1 = Math.max(0, Math.min(tilesY - 1, ty0 + 1));
      const wy = Math.max(0, Math.min(1, fy - ty0));
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const fx = (x + 0.5) / tileW - 0.5;
        const tx0 = Math.max(0, Math.min(tilesX - 1, Math.floor(fx)));
        const tx1 = Math.max(0, Math.min(tilesX - 1, tx0 + 1));
        const wx = Math.max(0, Math.min(1, fx - tx0));
        const val = gray[row + x];
        const a = luts[ty0 * tilesX + tx0][val];
        const b = luts[ty0 * tilesX + tx1][val];
        const c = luts[ty1 * tilesX + tx0][val];
        const d = luts[ty1 * tilesX + tx1][val];
        out[row + x] = Math.round((a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy);
      }
    }
    return out;
  }

  function applyHistogramStretchAndSharpen(gray, width, height, { contrastStretch = false, clahe = false } = {}) {
    const work = clahe ? applyLocalClahe(gray, width, height, 8, 8, contrastStretch ? 3.5 : 2.5) : gray;
    const total = width * height;
    const hist = new Uint32Array(256);
    for (let i = 0; i < total; i += 1) hist[work[i]] += 1;

    const lowTarget = Math.floor(total * 0.01);
    const highTarget = Math.ceil(total * 0.99);
    let cum = 0;
    let lo = 0;
    let hi = 255;
    for (let v = 0; v < 256; v += 1) {
      cum += hist[v];
      if (cum >= lowTarget) { lo = v; break; }
    }
    cum = 0;
    for (let v = 0; v < 256; v += 1) {
      cum += hist[v];
      if (cum >= highTarget) { hi = v; break; }
    }
    const span = Math.max(12, hi - lo);
    for (let i = 0; i < total; i += 1) {
      let norm = ((work[i] - lo) * 255) / span;
      if (contrastStretch) {
        norm = norm * 1.25 - 30;
      }
      work[i] = Math.max(0, Math.min(255, Math.round(norm)));
    }
    return work;
  }

  function buildOcrCanvasFromImage(img, { cropArea = null, channel = null, contrastStretch = false, clahe = false, maxDim = 1350 } = {}) {
    const natW = img.naturalWidth || 1;
    const natH = img.naturalHeight || 1;
    const sx = cropArea ? Math.max(0, Math.round(natW * cropArea.left)) : 0;
    const sy = cropArea ? Math.max(0, Math.round(natH * cropArea.top)) : 0;
    const sw = cropArea ? Math.max(1, Math.min(natW - sx, Math.round(natW * cropArea.width))) : natW;
    const sh = cropArea ? Math.max(1, Math.min(natH - sy, Math.round(natH * cropArea.height))) : natH;

    const scale = cropArea
      ? Math.min(3.5, maxDim / Math.max(sw, sh))
      : Math.min(1.5, maxDim / Math.max(sw, sh));
    const dstW = Math.max(1, Math.round(sw * scale));
    const dstH = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dstW, dstH);

    const imgData = ctx.getImageData(0, 0, dstW, dstH);
    const px = imgData.data;
    const total = dstW * dstH;
    const gray = new Uint8ClampedArray(total);
    for (let i = 0, p = 0; i < total; i += 1, p += 4) {
      if (channel === 'red') gray[i] = px[p];
      else if (channel === 'green') gray[i] = px[p + 1];
      else if (channel === 'blue') gray[i] = px[p + 2];
      else gray[i] = Math.round(0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2]);
    }

    const processed = applyHistogramStretchAndSharpen(gray, dstW, dstH, { contrastStretch, clahe });
    for (let i = 0, p = 0; i < total; i += 1, p += 4) {
      const v = processed[i];
      px[p] = v;
      px[p + 1] = v;
      px[p + 2] = v;
      px[p + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  function buildDarkInkOcrCanvas(img, maxDim = 1400) {
    const natW = img.naturalWidth || 1;
    const natH = img.naturalHeight || 1;
    const scale = Math.min(2.0, maxDim / Math.max(natW, natH));
    const dstW = Math.max(1, Math.round(natW * scale));
    const dstH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, dstW, dstH);

    const imgData = ctx.getImageData(0, 0, dstW, dstH);
    const px = imgData.data;
    const total = dstW * dstH;
    const hist = new Uint32Array(256);
    for (let p = 0; p < px.length; p += 4) {
      const maxCh = Math.max(px[p], px[p + 1], px[p + 2]);
      hist[maxCh] += 1;
    }
    const target90 = Math.floor(total * 0.90);
    let cum = 0;
    let whiteRef = 255;
    for (let v = 0; v < 256; v += 1) {
      cum += hist[v];
      if (cum >= target90) { whiteRef = v; break; }
    }
    const whiteCeiling = Math.min(205, Math.max(155, Math.round(whiteRef * 0.78)));
    const blackFloor = Math.min(60, Math.max(28, Math.round(whiteRef * 0.18)));
    const span = Math.max(1, whiteCeiling - blackFloor);

    for (let p = 0; p < px.length; p += 4) {
      const r = px[p], g = px[p + 1], b = px[p + 2];
      const maxCh = Math.max(r, g, b);
      const minCh = Math.min(r, g, b);
      const saturation = maxCh - minCh;
      const isVividColored = maxCh >= Math.round(whiteCeiling * 0.45) && saturation > Math.max(58, Math.round(maxCh * 0.45));
      let out;
      if (maxCh >= whiteCeiling || isVividColored) out = 255;
      else if (maxCh <= blackFloor) out = 0;
      else out = Math.round(((maxCh - blackFloor) / span) * 255);
      px[p] = out;
      px[p + 1] = out;
      px[p + 2] = out;
      px[p + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  async function extractBrowserIdOcr(fileBlob, idType) {
    setScanStatusMessage('Starting ID text scanner...');
    const worker = await getBrowserOcrWorker();
    const img = await loadImageElementFromBlob(fileBlob);
    const isPortrait = (img.naturalWidth || 0) < (img.naturalHeight || 0);

    const runPass = async (canvas, psm = '3', withTsv = true) => {
      await worker.setParameters({
        user_defined_dpi: '300',
        tessedit_char_whitelist: '',
        tessedit_pageseg_mode: psm,
      });
      const result = await worker.recognize(canvas, {}, { text: true, tsv: withTsv });
      return {
        text: String(result?.data?.text || '').trim(),
        tsv: withTsv ? String(result?.data?.tsv || '') : '',
        confidence: Number(result?.data?.confidence || 0),
      };
    };

    const hasExpectedIdNumber = (text) => {
      if (idType === 'drivers_license') {
        return /\b[A-Z]\d{2}[-\s]?\d{2}[-\s]?\d{6}\b/i.test(text);
      }
      return /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/.test(text);
    };
    const isUnsupportedOrWrong = (text) => {
      if (/\b(?:PASSPORT|POSTAL\s+IDENT|UNIFIED\s+MULTI|UMID|PAG[\s-]*IBIG|PHILHEALTH|VOTER['’]?S?\s+ID|PRC\s+ID|STUDENT\s+ID)\b/i.test(text)) {
        return true;
      }
      if (idType === 'philsys_id' && /\b(?:LAND\s+TRANSPORTATION\s+OFFICE|DRIVER['’]?S\s+LICENSE)\b/i.test(text)) return true;
      if (idType === 'drivers_license' && /\b(?:PAMBANSANG\s+PAGKAKAKILANLAN|PHILIPPINE\s+IDENTIFICATION)\b/i.test(text)) return true;
      return false;
    };

    const hasExplicitFullDate = (text) =>
      /\b(?:JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEP(?:T|TEMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\.?\s+\d{1,2},?\s+(?:19|20)\d{2}\b|\b(?:19|20)\d{2}[\/\-]\d{1,2}[\/\-]\d{1,2}\b|\b\d{1,2}[\/\-]\d{1,2}[\/\-](?:19|20)\d{2}\b/i.test(text);
    const hasNameCue = (text) =>
      /(?:APELY[I1L]DO|LAST\s*NA[MN]E|MGA\s*PA[NG]{1,2}ALAN|GIVEN\s*NA[MN]ES?|\b[A-Z]{2,},\s*[A-Z]{2,})/i.test(text);

    setScanStatusMessage('Reading ID text on your device...');
    const pass1Canvas = buildOcrCanvasFromImage(img, { maxDim: 1450 });
    const pass1 = await runPass(pass1Canvas, '3', true);
    let combinedText = pass1.text;

    const pass1AlphaLen = pass1.text.replace(/[^A-Za-z0-9]/g, '').length;
    const pass1LooksRich =
      pass1AlphaLen >= 65 &&
      hasExpectedIdNumber(pass1.text) &&
      hasExplicitFullDate(pass1.text) &&
      hasNameCue(pass1.text) &&
      /(?:TIRAHAN|ADDRESS|CITY|BRGY|BARANGAY)/i.test(pass1.text);

    if (isUnsupportedOrWrong(pass1.text) || pass1LooksRich) {
      scheduleBrowserOcrIdleTermination();
      return {
        primaryText: pass1.text,
        primaryTsv: pass1.tsv,
        confidence: pass1.confidence,
        altText: '',
        altTsv: '',
        altConfidence: 0,
        pcnText: '',
        extraTexts: [],
        addressText: '',
        addressReads: [],
      };
    }

    setScanStatusMessage('Enhancing contrast for ID details...');
    const darkCanvas = buildDarkInkOcrCanvas(img, 1450);
    const pass2 = await runPass(darkCanvas, '3', true);
    if (pass2.text) combinedText += `\n${pass2.text}`;

    let altTextOut = pass2.text;
    let altTsvOut = pass2.tsv;
    let altConfOut = pass2.confidence;
    const extraTexts = [];

    if (!hasExplicitFullDate(combinedText) || !hasNameCue(combinedText) || !hasExpectedIdNumber(combinedText)) {
      const claheCanvas = buildOcrCanvasFromImage(img, { clahe: true, contrastStretch: false, maxDim: 1450 });
      const pass3 = await runPass(claheCanvas, '3', true);
      if (pass3.text) {
        combinedText += `\n${pass3.text}`;
        // Never concatenate two raw TSV dumps together (overlapping block/line IDs interleave unrelated words)
        const pass3Score = (hasExplicitFullDate(pass3.text) ? 2 : 0) + (hasNameCue(pass3.text) ? 2 : 0) + (pass3.confidence / 100);
        const pass2Score = (hasExplicitFullDate(pass2.text) ? 2 : 0) + (hasNameCue(pass2.text) ? 2 : 0) + (pass2.confidence / 100);
        if (!altTextOut || pass3Score > pass2Score) {
          if (altTextOut) extraTexts.push(altTextOut);
          altTextOut = pass3.text;
          altTsvOut = pass3.tsv;
          altConfOut = pass3.confidence;
        } else {
          extraTexts.push(pass3.text);
        }
      }
    }

    let pcnText = '';
    if (!hasExpectedIdNumber(combinedText)) {
      setScanStatusMessage('Reading ID number closely...');
      const numberCrop = idType === 'drivers_license'
        ? (isPortrait ? { left: 0.03, top: 0.42, width: 0.94, height: 0.46 } : { left: 0.14, top: 0.44, width: 0.84, height: 0.44 })
        : (isPortrait ? { left: 0.04, top: 0.34, width: 0.92, height: 0.36 } : { left: 0.01, top: 0.11, width: 0.66, height: 0.29 });

      const cropVariants = [
        { cropArea: numberCrop, clahe: true, contrastStretch: true, maxDim: 1400 },
        { cropArea: numberCrop, contrastStretch: false, maxDim: 1400 },
        { cropArea: numberCrop, channel: 'red', clahe: true, contrastStretch: true, maxDim: 1400 },
      ];
      for (const variant of cropVariants) {
        const cropCanvas = buildOcrCanvasFromImage(img, variant);
        const cropRes = await runPass(cropCanvas, '6', false);
        if (cropRes.text) {
          pcnText = pcnText ? `${pcnText}\n${cropRes.text}` : cropRes.text;
          combinedText += `\n${cropRes.text}`;
          if (hasExpectedIdNumber(combinedText)) break;
        }
      }
    }

    const addressReads = [];
    const hasTruncatedCityOf = /\b(?:CITY\s+OF|MUNICIPALITY\s+OF)\s*$/im.test(combinedText);
    const hasAddressHint = /(?:TIRAHAN|ADDRESS|BRGY\.?|BARANGAY|CITY\s*,|MUNICIPALITY)/i.test(combinedText) && combinedText.length >= 65 && !hasTruncatedCityOf;
    if (idType === 'philsys_id' && (!hasExplicitFullDate(combinedText) || !hasAddressHint || hasTruncatedCityOf)) {
      setScanStatusMessage('Reading birth date and address...');
      const lowerArea = { left: 0.02, top: 0.60, width: 0.96, height: 0.40 };
      for (const variant of [
        { cropArea: lowerArea, channel: null, maxDim: 1500 },
        { cropArea: lowerArea, channel: 'green', clahe: true, maxDim: 1500 },
      ]) {
        const addrCanvas = buildOcrCanvasFromImage(img, variant);
        const addrRes = await runPass(addrCanvas, '6', true);
        if (addrRes.text) {
          addressReads.push({ text: addrRes.text, tsv: addrRes.tsv, confidence: addrRes.confidence });
          combinedText += `\n${addrRes.text}`;
        }
      }
    } else if (idType === 'drivers_license' && (!hasExplicitFullDate(combinedText) || !hasNameCue(combinedText))) {
      setScanStatusMessage('Reading license details closely...');
      const dlArea = { left: 0.14, top: 0.20, width: 0.84, height: 0.62 };
      const dlCanvas = buildOcrCanvasFromImage(img, { cropArea: dlArea, contrastStretch: true, maxDim: 1450 });
      const dlRes = await runPass(dlCanvas, '6', false);
      if (dlRes.text) {
        extraTexts.push(dlRes.text);
        combinedText += `\n${dlRes.text}`;
      }
    }

    scheduleBrowserOcrIdleTermination();
    return {
      primaryText: pass1.text,
      primaryTsv: pass1.tsv,
      confidence: pass1.confidence,
      altText: altTextOut,
      altTsv: altTsvOut,
      altConfidence: altConfOut,
      pcnText,
      extraTexts,
      addressText: addressReads[0]?.text || '',
      addressReads,
    };
  }

  async function submitIdUploadForScanning() {
    if (!selectedIdFile || !consentChecked) return;
    hasInProgressAttempt = true;
    wizardStep = 2;
    maxReachedStep = Math.max(maxReachedStep, 2);
    const prevStatus = ownStatus;
    ownStatus = null;
    renderWizardStep();

    try {
      const sendImage = async (file, forceBrowserOcr = false) => {
        const uploadBlob = await prepareIdUploadBlob(file);
        const useBrowserOcr = forceBrowserOcr || !config.serverVisionOcr;
        const formData = new FormData();
        formData.append('idType', selectedIdType);
        formData.append('consent', 'true');
        formData.append('idImage', uploadBlob, file.name || 'id.jpg');
        if (useBrowserOcr) {
          const clientOcr = await extractBrowserIdOcr(uploadBlob, selectedIdType);
          formData.append('clientOcr', JSON.stringify(clientOcr));
        }
        setScanStatusMessage('Reading and verifying ID details...');
        try {
          const response = await apiUpload('/identity-verification/id/upload', formData, { timeoutMs: 45000 });
          if (!response || !response.success) {
            throw new Error(response?.message || 'Failed to scan ID.');
          }
          return response;
        } catch (err) {
          if (!useBrowserOcr && /temporarily busy|backup scanner/i.test(err?.message || '')) {
            return sendImage(file, true);
          }
          throw err;
        }
      };
      let res;
      let usedOriginalImage = false;
      try {
        res = await sendImage(selectedIdFile);
      } catch (error) {
        const retryOriginal = selectedOriginalIdFile && selectedOriginalIdFile !== selectedIdFile &&
          /could not (?:read|recognize)/i.test(error.message || '');
        if (!retryOriginal) throw error;
        res = await sendImage(selectedOriginalIdFile);
        usedOriginalImage = true;
      }
      const cropSummary = res?.data;
      const cropNeedsRetry = !usedOriginalImage && selectedOriginalIdFile && selectedOriginalIdFile !== selectedIdFile &&
        (!cropSummary?.maskedIdNumber || !cropSummary?.dateOfBirth || !cropSummary?.address);
      if (cropNeedsRetry) {
        try {
          const originalResponse = await sendImage(selectedOriginalIdFile);
          const originalSummary = originalResponse?.data;
          const scoreSummary = (summary) => [
            Boolean(summary?.extractedName), Boolean(summary?.dateOfBirth),
            Boolean(summary?.address), Boolean(summary?.maskedIdNumber),
            summary?.nameMatchResult === 'matched',
          ].filter(Boolean).length;
          if (scoreSummary(originalSummary) >= scoreSummary(cropSummary)) res = originalResponse;
        } catch {
          // Keep the working crop scan result when uncropped background fallback fails OCR.
        }
      }
      if (!res || !res.success) {
        throw new Error(res?.message || 'Failed to scan ID.');
      }
      ownStatus = res.data;
      renderSettingsSection();
      renderWizardStep();
    } catch (err) {
      ownStatus = prevStatus;
      hasInProgressAttempt = false;
      maxReachedStep = 1;
      wizardStep = 1;
      renderWizardStep(err.message || 'Could not process the uploaded ID image.');
    }
  }

  // ---- Live Camera and Local Face Guidance ----
  function stopCamera() {
    cameraSessionId += 1;
    document.body.classList.remove('iv-camera-active');
    if (guidanceTimer) {
      clearTimeout(guidanceTimer);
      clearInterval(guidanceTimer);
      guidanceTimer = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    const video = document.getElementById('iv-camera-video');
    if (video) {
      try { video.pause(); } catch {}
      video.srcObject = null;
    }
  }

  function updateCameraGuidanceText(mainText, subText, readyOval = false, angleVerified = false) {
    const g = document.getElementById('iv-camera-guidance');
    const s = document.getElementById('iv-camera-subhint');
    const o = document.getElementById('iv-face-oval');
    const coach = document.getElementById('iv-pose-coach-icon');
    if (g) g.textContent = mainText;
    if (s && subText) s.textContent = subText;
    if (o) {
      o.classList.toggle('ready', Boolean(readyOval && !angleVerified));
      o.classList.toggle('angle-verified', Boolean(angleVerified));
      o.classList.toggle('hint-closer', !angleVerified && posePhase === 'closer');
      o.classList.toggle('hint-farther', !angleVerified && posePhase === 'farther');
    }
    if (coach) {
      const coachClass = angleVerified || posePhase === 'verifying'
        ? 'pose-verified'
        : `pose-${posePhase}`;
      coach.setAttribute('class', `iv-coach-face ${coachClass}`);
    }
  }

  function updatePosePills() {
    const c = document.getElementById('iv-pill-center');
    const cl = document.getElementById('iv-pill-closer');
    const f = document.getElementById('iv-pill-farther');
    const l = document.getElementById('iv-pill-left');
    const r = document.getElementById('iv-pill-right');
    if (c) c.className = `iv-pose-pill ${poseChecks.center ? 'done' : (posePhase === 'center' ? 'active' : '')}`;
    if (cl) cl.className = `iv-pose-pill ${poseChecks.closer ? 'done' : (posePhase === 'closer' ? 'active' : '')}`;
    if (f) f.className = `iv-pose-pill ${poseChecks.farther ? 'done' : (posePhase === 'farther' ? 'active' : '')}`;
    if (l) l.className = `iv-pose-pill ${poseChecks.left ? 'done' : (posePhase === 'left' ? 'active' : '')}`;
    if (r) r.className = `iv-pose-pill ${poseChecks.right ? 'done' : (posePhase === 'right' ? 'active' : '')}`;
  }

  const VIRTUAL_OR_IR_CAM_RE = /\b(virtual|obs|snap|manycam|splitcam|iriun|droidcam|broadcast|ir\b|infrared|depth)\b/i;

  async function requestCameraStreamWithFallback(preferredDeviceId = null) {
    if (preferredDeviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: preferredDeviceId }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
          audio: false,
        });
      } catch {
        return navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: preferredDeviceId } },
          audio: false,
        });
      }
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
        audio: false,
      });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', frameRate: { ideal: 30 } },
          audio: false,
        });
      } catch {
        return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
    }
  }

  function loadBrowserFaceGuidance() {
    if (!browserFaceGuidancePromise) {
      browserFaceGuidancePromise = (async () => {
        const apiBase = (window.API_BASE || window.API_URL || '/api').replace(/\/+$/, '');
        const vendorUrl = `${apiBase}/identity-verification/vendor`;

        if (!window.faceapi) {
          await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = `${vendorUrl}/face-api.js`;
            script.async = true;
            script.onload = resolve;
            script.onerror = () => reject(new Error('Local face guidance could not be loaded.'));
            document.head.appendChild(script);
          });
        }

        const faceApi = window.faceapi;
        if (!faceApi?.tf || !faceApi.nets?.tinyFaceDetector || !faceApi.nets?.faceLandmark68TinyNet) {
          throw new Error('Local face guidance is unavailable.');
        }

        const tf = faceApi.tf;
        let backendReady = false;
        try {
          backendReady = await tf.setBackend('webgl');
        } catch {
          backendReady = false;
        }

        if (!backendReady) {
          const setWasmPaths = tf.setWasmPaths || tf.wasm?.setWasmPaths;
          if (setWasmPaths) {
            try {
              setWasmPaths(`${vendorUrl}/`);
              backendReady = await tf.setBackend('wasm').catch(() => false);
            } catch {
              backendReady = false;
            }
          }
        }

        if (!backendReady) {
          backendReady = await tf.setBackend('cpu').catch(() => false);
        }
        if (!backendReady) throw new Error('No browser face detection backend is available.');
        await tf.ready();

        const modelUrl = `${vendorUrl}/models`;
        await Promise.all([
          faceApi.nets.tinyFaceDetector.loadFromUri(modelUrl),
          faceApi.nets.faceLandmark68TinyNet.loadFromUri(modelUrl),
        ]);
        // Warm WebGL/WASM shaders on a tiny canvas so Step 3 first frame runs at full speed
        try {
          const warmupCanvas = document.createElement('canvas');
          warmupCanvas.width = 64;
          warmupCanvas.height = 64;
          const wctx = warmupCanvas.getContext('2d');
          if (wctx) {
            wctx.fillStyle = '#222222';
            wctx.fillRect(0, 0, 64, 64);
            await faceApi
              .detectAllFaces(warmupCanvas, new faceApi.TinyFaceDetectorOptions({ inputSize: 128, scoreThreshold: 0.35 }))
              .withFaceLandmarks(true);
          }
        } catch {
          // Non-fatal shader warmup skip
        }
        return faceApi;
      })().catch((error) => {
        browserFaceGuidancePromise = null;
        throw error;
      });
    }
    return browserFaceGuidancePromise;
  }

  async function inspectBrowserCameraFrame(faceApi, canvas, context) {
    const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let luminanceSum = 0;
    let luminanceSquareSum = 0;
    let sampledPixels = 0;

    for (let index = 0; index < image.length; index += 16) {
      const luminance = 0.299 * image[index] + 0.587 * image[index + 1] + 0.114 * image[index + 2];
      luminanceSum += luminance;
      luminanceSquareSum += luminance * luminance;
      sampledPixels += 1;
    }

    const meanLum = luminanceSum / Math.max(1, sampledPixels);
    const variance = Math.max(0, luminanceSquareSum / Math.max(1, sampledPixels) - meanLum * meanLum);
    const stdevLum = Math.sqrt(variance);
    if (meanLum < 3) {
      return { blackFeed: true, lightingOk: false, faceCount: 0, meanLum: 0 };
    }
    if (meanLum < 36 || stdevLum < 9) {
      return { blackFeed: false, lightingOk: false, faceCount: 0, meanLum: Math.round(meanLum) };
    }

    const detections = await faceApi
      .detectAllFaces(canvas, new faceApi.TinyFaceDetectorOptions({ inputSize: 192, scoreThreshold: 0.28 }))
      .withFaceLandmarks(true);

    if (!detections.length) {
      return { blackFeed: false, lightingOk: true, faceCount: 0, meanLum: Math.round(meanLum) };
    }
    if (detections.length > 1) {
      return { blackFeed: false, lightingOk: true, faceCount: detections.length, meanLum: Math.round(meanLum) };
    }

    const detection = detections[0];
    const box = detection.detection.box;
    const landmarks = detection.landmarks;
    const leftEye = landmarks.getLeftEye();
    const rightEye = landmarks.getRightEye();
    const nose = landmarks.getNose();
    const leftEyeX = leftEye.reduce((sum, point) => sum + point.x, 0) / leftEye.length;
    const rightEyeX = rightEye.reduce((sum, point) => sum + point.x, 0) / rightEye.length;
    const noseX = nose[3]?.x ?? nose[0]?.x ?? (box.x + box.width / 2);
    const eyeMin = Math.min(leftEyeX, rightEyeX);
    const eyeMax = Math.max(leftEyeX, rightEyeX);

    return {
      blackFeed: false,
      lightingOk: true,
      faceCount: 1,
      meanLum: Math.round(meanLum),
      faceRatio: box.height / canvas.height,
      faceCenterX: (box.x + box.width / 2) / canvas.width,
      faceCenterY: (box.y + box.height / 2) / canvas.height,
      yawRatio: (noseX - eyeMin) / Math.max(1, eyeMax - eyeMin),
    };
  }

  async function capturePoseSnapshot(phaseKey) {
    const video = document.getElementById('iv-camera-video');
    const canvas = document.getElementById('iv-camera-canvas');
    if (!video || !canvas || video.readyState < 2) return null;

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const maxW = 400;
    const scale = vw > maxW ? maxW / vw : 1;
    const cw = Math.round(vw * scale);
    const ch = Math.round(vh * scale);
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, cw, ch);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84));
    if (blob) {
      poseFrames[phaseKey] = blob;
      if (phaseKey === 'center') centerPoseFrame = blob;
    }
    return blob;
  }

  async function startCameraAndGuidance({ preferredDeviceId = null, attemptedDeviceIds = new Set() } = {}) {
    const video = document.getElementById('iv-camera-video');
    if (!video) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      stopCamera();
      renderWizardStep('Camera access is unavailable in this browser context. Use HTTPS or localhost.');
      return;
    }

    stopCamera();
    document.body.classList.add('iv-camera-active');
    window.dispatchEvent(new Event('pondosync-pause-3d'));
    const mySessionId = cameraSessionId;
    updateCameraGuidanceText('Starting camera...', 'Allow webcam access if prompted.');

    let activeLabel = 'Default Camera';
    let activeDeviceId = preferredDeviceId;
    let camerasList = [];

    try {
      const stream = await requestCameraStreamWithFallback(preferredDeviceId);
      if (mySessionId !== cameraSessionId || !document.getElementById('iv-camera-video')) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const track = stream.getVideoTracks()[0];
      activeLabel = track?.label || 'Webcam';
      activeDeviceId = track?.getSettings?.().deviceId || activeDeviceId;
      cameraStream = stream;
      if (activeDeviceId) attemptedDeviceIds.add(activeDeviceId);

      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = stream;
      video.play().catch(() => {});

      if (navigator.mediaDevices.enumerateDevices) {
        navigator.mediaDevices.enumerateDevices().then((allDevices) => {
          if (mySessionId !== cameraSessionId) return;
          camerasList = allDevices.filter((d) => d.kind === 'videoinput');
          if (!preferredDeviceId && camerasList.length > 1 && VIRTUAL_OR_IR_CAM_RE.test(activeLabel)) {
            const rgbCam = camerasList.find((d) => d.deviceId !== activeDeviceId && !VIRTUAL_OR_IR_CAM_RE.test(d.label || ''));
            if (rgbCam) {
              startCameraAndGuidance({ preferredDeviceId: rgbCam.deviceId, attemptedDeviceIds });
            }
          }
        }).catch(() => {});
      }
    } catch {
      if (mySessionId !== cameraSessionId) return;
      stopCamera();
      renderWizardStep('Camera permission denied or camera unavailable.');
      return;
    }

    updateCameraGuidanceText('Loading face guidance...', 'Keep your face in view.');

    let faceApi;
    try {
      faceApi = await loadBrowserFaceGuidance();
    } catch {
      if (mySessionId === cameraSessionId) {
        stopCamera();
        renderWizardStep('Face guidance models could not load. Please try again.');
      }
      return;
    }
    if (mySessionId !== cameraSessionId || wizardStep !== 3) return;

    updateCameraGuidanceText('Look straight at the camera', 'Face the camera directly and hold still.');

    let blackFrameCount = 0;
    let angleTransitionUntil = 0;
    const guidanceIntervalMs = 50;
    let lastInspectStartedAt = 0;
    let ovalTx = 0;
    let ovalTy = 0;
    const updateOvalTracking = (faceCenterX = null, faceCenterY = null) => {
      const oval = document.getElementById('iv-face-oval');
      const frame = oval?.parentElement;
      if (!oval || !frame) return;
      if (faceCenterX === null || faceCenterY === null) {
        ovalTx *= 0.6;
        ovalTy *= 0.6;
      } else {
        // Video preview is horizontally mirrored (scaleX(-1)), so mirror X for visual tracking without changing oval size
        const mirroredX = 1 - faceCenterX;
        const maxShiftX = frame.clientWidth * 0.22;
        const maxShiftY = frame.clientHeight * 0.18;
        const targetX = Math.max(-maxShiftX, Math.min(maxShiftX, (mirroredX - 0.5) * frame.clientWidth));
        const targetY = Math.max(-maxShiftY, Math.min(maxShiftY, (faceCenterY - 0.5) * frame.clientHeight));
        ovalTx = ovalTx * 0.5 + targetX * 0.5;
        ovalTy = ovalTy * 0.5 + targetY * 0.5;
      }
      oval.style.setProperty('--oval-tx', `${Math.round(ovalTx)}px`);
      oval.style.setProperty('--oval-ty', `${Math.round(ovalTy)}px`);
    };
    const probeCanvas = document.createElement('canvas');
    const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

    const scheduleNextInspect = () => {
      if (mySessionId !== cameraSessionId || wizardStep !== 3 || posePhase === 'verifying') return;
      const elapsed = lastInspectStartedAt ? performance.now() - lastInspectStartedAt : guidanceIntervalMs;
      guidanceTimer = setTimeout(runInspectTick, Math.max(0, guidanceIntervalMs - elapsed));
    };

    const advancePose = async (nextPhase, mainText, subText) => {
      angleTransitionUntil = performance.now() + 90;
      updateCameraGuidanceText('Great — angle verified', subText, true, true);
      updatePosePills();
      await new Promise((r) => setTimeout(r, 90));
      if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
      posePhase = nextPhase;
      poseConfirmStreak = 0;
      updatePosePills();
      updateCameraGuidanceText(mainText, subText, false, false);
    };

    const runInspectTick = async () => {
      lastInspectStartedAt = performance.now();
      const liveVideo = document.getElementById('iv-camera-video');
      if (!liveVideo || mySessionId !== cameraSessionId || wizardStep !== 3 || posePhase === 'verifying') return;

      if (performance.now() < angleTransitionUntil) {
        scheduleNextInspect();
        return;
      }

      const vw = liveVideo.videoWidth || 0;
      const vh = liveVideo.videoHeight || 0;
      if (liveVideo.readyState < 2 || vw === 0 || vh === 0) {
        blackFrameCount += 1;
        if (blackFrameCount >= 10) {
          updateCameraGuidanceText('Waiting for camera feed...', 'Ensure no other app is locking your webcam.', false);
        }
        scheduleNextInspect();
        return;
      }

      const dw = 224;
      const dh = Math.max(126, Math.round((vh / vw) * dw));
      if (probeCanvas.width !== dw || probeCanvas.height !== dh) {
        probeCanvas.width = dw;
        probeCanvas.height = dh;
      }
      probeCtx.drawImage(liveVideo, 0, 0, dw, dh);

      try {
        const obs = await inspectBrowserCameraFrame(faceApi, probeCanvas, probeCtx);
        if (mySessionId !== cameraSessionId || wizardStep !== 3 || posePhase === 'verifying') return;

        if (obs.blackFeed) {
          blackFrameCount += 1;
          if (blackFrameCount >= 6) {
            const nextCam =
              camerasList.find((d) => d.deviceId && !attemptedDeviceIds.has(d.deviceId) && !VIRTUAL_OR_IR_CAM_RE.test(d.label || '')) ||
              camerasList.find((d) => d.deviceId && !attemptedDeviceIds.has(d.deviceId));
            if (nextCam) {
              startCameraAndGuidance({ preferredDeviceId: nextCam.deviceId, attemptedDeviceIds });
              return;
            }
            poseConfirmStreak = 0;
            updateCameraGuidanceText('Camera feed appears blank.', 'Check your camera shutter or webcam permissions.', false);
          }
          scheduleNextInspect();
          return;
        }

        blackFrameCount = 0;
        if (!obs.lightingOk) {
          poseChecks.lightingOk = false;
          poseConfirmStreak = 0;
          updateCameraGuidanceText('More light needed', 'Move to a brighter spot so your face is visible.', false);
          scheduleNextInspect();
          return;
        }
        poseChecks.lightingOk = true;

        if (obs.faceCount === 0) {
          poseConfirmStreak = 0;
          updateOvalTracking(null, null);
          updateCameraGuidanceText('Position face in oval', 'Keep your entire face visible inside the frame.', false);
          scheduleNextInspect();
          return;
        }
        if (obs.faceCount > 1) {
          poseConfirmStreak = 0;
          updateOvalTracking(null, null);
          updateCameraGuidanceText('One person only', 'Make sure only your face is visible in the frame.', false);
          scheduleNextInspect();
          return;
        }

        updateOvalTracking(obs.faceCenterX, obs.faceCenterY);

        const heightRatio = obs.faceRatio;
        const yawRatio = obs.yawRatio;
        const centerX = obs.faceCenterX ?? 0.5;
        const minH = posePhase === 'farther' ? 0.16 : 0.20;
        const maxH = posePhase === 'closer' ? 0.88 : (posePhase === 'center' ? 0.70 : 0.80);

        if (heightRatio < minH) {
          poseConfirmStreak = 0;
          updateCameraGuidanceText('Move closer', 'Bring your face closer inside the oval.', false);
          scheduleNextInspect();
          return;
        }
        if (heightRatio > maxH) {
          poseConfirmStreak = 0;
          updateCameraGuidanceText('Move farther', 'Step slightly back so your whole face fits.', false);
          scheduleNextInspect();
          return;
        }
        const centerMinX = posePhase === 'center' ? 0.35 : 0.20;
        const centerMaxX = posePhase === 'center' ? 0.65 : 0.80;
        if (centerX < centerMinX || centerX > centerMaxX) {
          poseConfirmStreak = 0;
          yawSamples = [];
          heightSamples = [];
          updateCameraGuidanceText('Center your face', 'Keep your nose in the middle of the oval.', false);
          scheduleNextInspect();
          return;
        }

        if (posePhase === 'center') {
          if (yawRatio >= 0.44 && yawRatio <= 0.56) {
            poseConfirmStreak += 1;
            yawSamples.push(yawRatio);
            heightSamples.push(heightRatio);
            updateCameraGuidanceText('Hold still...', 'Keeping your face straight for a clear ID match photo.', true);
            if (poseConfirmStreak >= CENTER_STABLE_FRAMES) {
              poseChecks.center = true;
              baselineYawRatio = yawSamples.reduce((a, b) => a + b, 0) / yawSamples.length;
              baselineHeightRatio = heightSamples.reduce((a, b) => a + b, 0) / heightSamples.length;
              closePeakHeightRatio = baselineHeightRatio;
              await capturePoseSnapshot('center');
              await advancePose('closer', 'Move closer', 'Lean in closer to fill the oval.');
              if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
            }
          } else {
            poseConfirmStreak = 0;
            yawSamples = [];
            heightSamples = [];
            updateCameraGuidanceText('Look straight at the camera', 'Keep your eyes and nose facing forward.', false);
          }
        } else if (posePhase === 'closer') {
          const closerTarget = baselineHeightRatio + 0.095;
          if (heightRatio >= closerTarget) {
            poseConfirmStreak += 1;
            updateCameraGuidanceText('Hold closer position...', 'Keep this closer distance steady until it confirms.', true);
            if (poseConfirmStreak >= DISTANCE_STABLE_FRAMES) {
              poseChecks.closer = true;
              closePeakHeightRatio = heightRatio;
              await capturePoseSnapshot('closer');
              await advancePose('farther', 'Move farther', 'Pull back slightly from the camera.');
              if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
            }
          } else {
            poseConfirmStreak = 0;
            updateCameraGuidanceText('Move closer', 'Lean forward until your face is clearly larger in the oval.', false);
          }
        } else if (posePhase === 'farther') {
          const fartherTarget = Math.max(
            0.18,
            Math.min(baselineHeightRatio + 0.06, closePeakHeightRatio - 0.09)
          );
          if (heightRatio <= fartherTarget) {
            poseConfirmStreak += 1;
            updateCameraGuidanceText('Hold farther position...', 'Keep this distance steady until it confirms.', true);
            if (poseConfirmStreak >= DISTANCE_STABLE_FRAMES) {
              poseChecks.farther = true;
              await capturePoseSnapshot('farther');
              await advancePose('left', 'Turn left', 'Slowly turn your face to the left.');
              if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
            }
          } else {
            poseConfirmStreak = 0;
            updateCameraGuidanceText('Move farther', 'Step back until your face is clearly smaller in the oval.', false);
          }
        } else if (posePhase === 'left') {
          const leftThreshold = Math.max(0.62, baselineYawRatio + 0.13);
          if (yawRatio >= leftThreshold) {
            poseConfirmStreak += 1;
            updateCameraGuidanceText('Hold left turn...', 'Left angle detected.', true);
            if (poseConfirmStreak >= 2) {
              poseChecks.left = true;
              await capturePoseSnapshot('left');
              await advancePose('right', 'Turn right', 'Slowly turn your face to the right.');
              if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
            }
          } else {
            poseConfirmStreak = Math.max(0, poseConfirmStreak - 1);
            updateCameraGuidanceText('Turn left', 'Turn your head clearly to your left.', false);
          }
        } else if (posePhase === 'right') {
          const rightThreshold = Math.min(0.38, baselineYawRatio - 0.13);
          if (yawRatio <= rightThreshold) {
            poseConfirmStreak += 1;
            updateCameraGuidanceText('Hold right turn...', 'Right angle detected.', true);
            if (poseConfirmStreak >= 2) {
              poseChecks.right = true;
              posePhase = 'verifying';
              poseConfirmStreak = 0;
              await capturePoseSnapshot('right');
              updateCameraGuidanceText('All angles captured', 'Verifying your identity automatically...', true, true);
              updatePosePills();
              await new Promise((r) => setTimeout(r, 160));
              if (mySessionId !== cameraSessionId || wizardStep !== 3) return;
              stopCamera();
              submitFaceVerification(centerPoseFrame);
              return;
            }
          } else {
            poseConfirmStreak = Math.max(0, poseConfirmStreak - 1);
            updateCameraGuidanceText('Turn right', 'Turn your head clearly to your right.', false);
          }
        }
      } catch {
        if (mySessionId !== cameraSessionId || wizardStep !== 3 || posePhase === 'verifying') return;
      }

      scheduleNextInspect();
    };

    scheduleNextInspect();
  }

  async function submitFaceVerification(faceBlob) {
    if (!faceBlob) {
      wizardStep = 3;
      renderWizardStep('No clear front-facing capture was saved. Please try again.');
      return;
    }

    wizardStep = 4;
    renderWizardStep();

    try {
      const formData = new FormData();
      const captureOrder = ['center', 'closer', 'farther', 'left', 'right'];
      for (const phase of captureOrder) {
        const frame = poseFrames[phase];
        if (!frame) throw new Error('A guided camera view was not saved. Please repeat face capture.');
        formData.append('faceImages', frame, `${phase}.jpg`);
      }

      const res = await apiUpload('/identity-verification/face/verify', formData, { timeoutMs: 90000 });
      if (!res || !res.success) {
        throw new Error(res?.message || 'Face comparison failed.');
      }

      ownStatus = res.data;
      if (res.data.faceMatched) {
        hasInProgressAttempt = true;
        maxReachedStep = 5;
        renderSettingsSection();
        wizardStep = 5;
        renderWizardStep();
      } else {
        maxReachedStep = 3;
        renderSettingsSection();
        wizardStep = 3;
        renderWizardStep(res.message || 'Face comparison did not pass. Please try again with clearer lighting.');
      }
    } catch (err) {
      wizardStep = 3;
      renderWizardStep(err.message || 'Could not complete face verification.');
    } finally {
      poseFrames = {};
      centerPoseFrame = null;
    }
  }

  async function submitFinalVerification(event) {
    const submitButton = event?.currentTarget || document.getElementById('iv-step5-submit');
    if (!submitButton || submitButton.disabled) return;
    submitButton.disabled = true;
    submitButton.textContent = 'Submitting...';

    try {
      const res = await apiPost('/identity-verification/finalize', {});
      if (!res || !res.success) {
        throw new Error(res?.message || 'Could not submit your verification.');
      }

      ownStatus = res.data;
      hasInProgressAttempt = false;
      maxReachedStep = 6;
      await Promise.all([refreshOwnStatus(), refreshBadges()]);
      renderSettingsSection();
      wizardStep = 6;
      renderWizardStep();
    } catch (err) {
      renderWizardStep(err.message || 'Could not submit your verification.');
    }
  }

  // ---- Details Modal (Owner / Read-Only Admin / Public Badge Views) ----
  function closeDetailsModal() {
    document.getElementById('iv-details-modal')?.classList.remove('active');
  }

  async function openDetailsModal({ mode, userId = null }) {
    ensureModalsMounted();
    const modal = document.getElementById('iv-details-modal');
    const body = document.getElementById('iv-details-body');
    const titleEl = document.getElementById('iv-details-title');
    if (!modal || !body) return;

    body.innerHTML = `<div style="text-align:center; padding: 28px; color:var(--text-secondary);">Loading verification details...</div>`;
    modal.classList.add('active');

    if (mode === 'public_badge') {
      if (titleEl) titleEl.innerHTML = `<i data-lucide="badge-check"></i> Verified Member Badge`;
      const badge = badgesMap[String(userId)] || {};
      body.innerHTML = `
        <div class="iv-summary-grid">
          <div class="iv-summary-item">
            <span class="iv-summary-label">Verification Status</span>
            <span class="iv-summary-val"><span class="iv-status-pill verified">Verified</span></span>
          </div>
          <div class="iv-summary-item">
            <span class="iv-summary-label">Verification Date</span>
            <span class="iv-summary-val">${esc(formatDisplayDate(badge.verificationDate))}</span>
          </div>
          <div class="iv-summary-item full">
            <span class="iv-summary-label">Privacy Notice</span>
            <span class="iv-summary-val" style="font-size:0.8rem; color:var(--text-secondary);">
              Private identity details (ID type, extracted name, birth date, and address) are restricted to the account owner and authorized administrators.
            </span>
          </div>
        </div>
        <p class="iv-disclaimer-note">${esc(config.disclaimer)}</p>
      `;
      if (typeof lucide !== 'undefined') lucide.createIcons();
      return;
    }

    try {
      if (mode === 'owner') {
        if (titleEl) titleEl.innerHTML = `<i data-lucide="badge-check"></i> My Verification Summary`;
        const data = await refreshOwnStatus();
        if (!data) throw new Error('Unable to load your verification details.');
        renderDetailedSummaryInto(body, { verification: data, isAdminMode: false });
      } else if (mode === 'admin') {
        if (titleEl) titleEl.innerHTML = `<i data-lucide="badge-check"></i> Verification Summary`;
        const res = await apiGet(`/identity-verification/admin/users/${userId}`);
        if (!res || !res.success) throw new Error(res?.message || 'Unable to load user verification.');
        renderDetailedSummaryInto(body, {
          user: res.data.user,
          verification: res.data.verification,
          isAdminMode: true,
        });
      }
    } catch (err) {
      body.innerHTML = `
        <div class="iv-settings-alert" style="border-color:rgba(255,59,92,0.4); background:rgba(255,59,92,0.1);">${esc(err.message || 'Failed to load details.')}</div>
      `;
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function renderDetailedSummaryInto(body, { user = null, verification: v, isAdminMode }) {
    const meta = getStatusMeta(v.status);
    const faceComp = v.faceComparison || {};
    const faceLabel = v.faceMatchResult
      ? `${v.faceMatchResult}${faceComp.similarityScore !== null && faceComp.similarityScore !== undefined ? ` (${Math.round(faceComp.similarityScore * 1000) / 10}% face similarity)` : ''}`
      : '—';

    const userHeaderHtml = isAdminMode && user
      ? `<div style="margin-bottom:12px; font-size:0.84rem; color:var(--text-secondary);">Account: <strong style="color:var(--text-primary);">${esc(user.name)}</strong> (${esc(user.email)} · ${esc(user.role)})</div>`
      : '';

    body.innerHTML = `
      ${userHeaderHtml}
      <div class="iv-summary-grid">
        <div class="iv-summary-item">
          <span class="iv-summary-label">Verification Status</span>
          <span class="iv-summary-val"><span class="iv-status-pill ${meta.cls}">${esc(meta.label)}</span></span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Verification Date</span>
          <span class="iv-summary-val">${esc(formatDisplayDate(v.verificationDate))}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">ID Type</span>
          <span class="iv-summary-val">${esc(v.idTypeLabel || '—')}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Masked ID Number</span>
          <span class="iv-summary-val">${esc(v.maskedIdNumber || '—')}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Extracted Full Name</span>
          <span class="iv-summary-val">${esc(v.extractedName || '—')}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Date of Birth / Calculated Age</span>
          <span class="iv-summary-val">${v.dateOfBirth ? `${esc(v.dateOfBirth)}${v.calculatedAge !== null ? ` (${v.calculatedAge} yrs)` : ''}` : '—'}</span>
        </div>
        ${v.idType === 'drivers_license' ? `
          <div class="iv-summary-item">
            <span class="iv-summary-label">Expiration Date</span>
            <span class="iv-summary-val">${esc(v.expirationDate || '—')}</span>
          </div>
        ` : ''}
        <div class="iv-summary-item full">
          <span class="iv-summary-label">Address</span>
          <span class="iv-summary-val">${esc(v.address || '—')}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">ID Name Matching Result</span>
          <span class="iv-summary-val">${esc(v.nameMatchResult || '—')}${v.nameMatchScore !== null ? ` (${Math.round(v.nameMatchScore * 100)}%)` : ''}</span>
        </div>
        <div class="iv-summary-item">
          <span class="iv-summary-label">Face Comparison Result</span>
          <div class="iv-summary-face-result">
            <span class="iv-summary-val">${esc(faceLabel)}</span>
            ${!isAdminMode && v.status === 'verified' ? `
            <button type="button" class="iv-summary-remove-btn" id="iv-owner-remove-btn" aria-label="Remove Verification" title="Remove Verification">
              <i data-lucide="trash-2"></i>
            </button>
            ` : ''}
          </div>
        </div>
      </div>

      <p class="iv-disclaimer-note">${esc(config.disclaimer)}</p>
    `;

    body.querySelector('#iv-owner-remove-btn')?.addEventListener('click', () => {
      closeDetailsModal();
      openRemoveConfirmModal();
    });
  }

  // ---- Remove Own Verification ----
  function openRemoveConfirmModal() {
    ensureModalsMounted();
    document.getElementById('iv-remove-modal')?.classList.add('active');
  }

  function closeRemoveConfirmModal() {
    document.getElementById('iv-remove-modal')?.classList.remove('active');
  }

  async function executeRemoveOwnVerification() {
    const btn = document.getElementById('iv-remove-confirm');
    if (btn) btn.disabled = true;
    try {
      const res = await apiDelete('/identity-verification/me');
      if (res && res.success) {
        ownStatus = res.data;
        closeRemoveConfirmModal();
        renderSettingsSection();
        await refreshBadges();
        showToast('Identity verification removed.');
      }
    } catch (err) {
      showToast(err.message || 'Failed to remove verification.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---- Global Event Delegation & Bootstrap ----
  async function init() {
    if (initialized) return;
    initialized = true;

    if (!getAuthToken()) return;

    config = await fetchConfigSafe();
    if (!config.enabled) return;

    document.addEventListener('click', (e) => {
      const badgeBtn = e.target.closest('[data-iv-open-user]');
      if (!badgeBtn) return;
      e.preventDefault();
      e.stopPropagation();
      handleBadgeClick(badgeBtn.dataset.ivOpenUser);
    });

    await Promise.all([refreshBadges(), refreshOwnStatus()]);
    if (ownStatus && ownStatus.status !== 'verified' && ownStatus.hasDocument) {
      await discardIncompleteVerification();
    }
    hydrateBadges();
  }

  window.PondoSyncIdentityVerification = {
    init,
    hydrateBadges,
    refreshBadges,
    refreshOwnStatus,
    isEnabled: () => Boolean(config.enabled),
    isUserVerified: (userId) => Boolean(config.enabled && badgesMap[String(userId)]?.verified),
    isModalTarget: (target) => Boolean(
      target?.closest?.('#iv-modals-host') ||
      document.querySelector('#iv-modals-host .modal-overlay.active')
    ),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      init();
    });
  } else {
    init();
  }
})();

