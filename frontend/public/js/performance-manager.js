/**
 * PondoSync — Performance Mode Manager
 * Manages manual desktop Performance Mode toggle (persisted in localStorage)
 * and automatically activates Performance Mode on mobile viewports (<= 768px)
 * without overwriting the user's saved desktop preference.
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'pondosync_perf_mode';
  const MOBILE_BREAKPOINT_PX = 768;
  const mobileMedia = window.matchMedia
    ? window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`)
    : null;
  const listeners = new Set();

  function isMobileViewport() {
    if (mobileMedia) return mobileMedia.matches;
    return (window.innerWidth || document.documentElement.clientWidth || 1024) <= MOBILE_BREAKPOINT_PX;
  }

  function getDesktopPreference() {
    try {
      const val = localStorage.getItem(STORAGE_KEY);
      if (val !== null) return val === 'true';
    } catch (e) {
      console.warn('[PondoSyncPerf] localStorage access error:', e);
    }
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function computeEffectiveMode() {
    return isMobileViewport() || getDesktopPreference();
  }

  let enabled = computeEffectiveMode();

  function applyDOMClass(isPerf) {
    document.documentElement.classList.toggle('performance-mode', isPerf);
    if (document.body) {
      document.body.classList.toggle('performance-mode', isPerf);
    }
  }

  // Apply synchronously before first paint
  applyDOMClass(enabled);

  function syncToggleButtons() {
    const btns = document.querySelectorAll('.perf-toggle-btn');
    btns.forEach(btn => {
      btn.setAttribute('aria-checked', enabled ? 'true' : 'false');
      btn.classList.toggle('active', enabled);
      const label = enabled ? 'Performance Mode: ON' : 'Performance Mode: OFF';
      btn.setAttribute('title', label);
      btn.setAttribute('aria-label', label);
    });
  }

  function notifyListeners(nextEnabled) {
    listeners.forEach(cb => {
      try {
        cb(nextEnabled);
      } catch (err) {
        console.warn('[PondoSyncPerf] Listener error:', err);
      }
    });
    window.dispatchEvent(new CustomEvent('pondosync-perf-change', {
      detail: { enabled: nextEnabled }
    }));
  }

  function setMode(isPerf, save = true) {
    const onMobile = isMobileViewport();
    // On mobile viewports, keep Performance Mode active and never overwrite desktop preference
    const next = onMobile ? true : Boolean(isPerf);

    if (save && !onMobile) {
      try {
        localStorage.setItem(STORAGE_KEY, next ? 'true' : 'false');
      } catch (e) {
        console.warn('[PondoSyncPerf] Failed to save preference:', e);
      }
    }

    const changed = next !== enabled;
    enabled = next;
    applyDOMClass(enabled);
    syncToggleButtons();

    if (changed) {
      notifyListeners(enabled);
    }
  }

  function toggle() {
    if (isMobileViewport()) return;
    setMode(!enabled, true);
  }

  function syncWithViewport() {
    // Recompute without overwriting desktop localStorage preference
    setMode(computeEffectiveMode(), false);
  }

  window.PondoSyncPerf = {
    isEnabled: () => enabled,
    isMobile: isMobileViewport,
    setMode,
    toggle,
    addListener: (cb) => {
      if (typeof cb === 'function') listeners.add(cb);
    },
    removeListener: (cb) => {
      listeners.delete(cb);
    }
  };

  function bindToggleButtons() {
    document.querySelectorAll('.perf-toggle-btn').forEach(btn => {
      if (btn.dataset.perfBound === '1') return;
      btn.dataset.perfBound = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggle();
      });
    });
  }

  function initUI() {
    applyDOMClass(enabled);
    syncWithViewport();
    bindToggleButtons();
  }

  if (mobileMedia) {
    if (typeof mobileMedia.addEventListener === 'function') {
      mobileMedia.addEventListener('change', syncWithViewport);
    } else if (typeof mobileMedia.addListener === 'function') {
      mobileMedia.addListener(syncWithViewport);
    }
  }
  window.addEventListener('resize', syncWithViewport, { passive: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI);
  } else {
    initUI();
  }
})();
