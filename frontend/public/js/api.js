// ============================================
// API Wrapper — Centralized fetch utility
// ============================================

// API base URL — uses relative '/api' in production, localhost in dev
const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
const API_BASE = window.API_URL || (isLocalhost ? 'http://localhost:3000/api' : '/api');
window.API_BASE = API_BASE;

/**
 * Make an authenticated API request
 */
async function apiRequest(endpoint, options = {}) {
  const token = localStorage.getItem('bb_token');
  const url = `${API_BASE}${endpoint}`;
  
  console.log(`🚀 API Request: ${options.method || 'GET'} ${url}`);

  const config = {
    headers: {
      'Content-Type': 'application/json',
      ...options.headers
    },
    ...options
  };

  // Add auth token if available
  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`;
  }

  // Remove Content-Type for FormData (let browser set it)
  if (options.body instanceof FormData) {
    delete config.headers['Content-Type'];
  }

  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 0;
  let timeoutId = null;
  let controller = null;
  if (timeoutMs > 0 && !options.signal && typeof AbortController !== 'undefined') {
    controller = new AbortController();
    config.signal = controller.signal;
    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const response = await fetch(`${API_BASE}${endpoint}`, config);

    // Handle 401 — redirect to login
    if (response.status === 401) {
      localStorage.removeItem('bb_token');
      localStorage.removeItem('bb_user');
      window.location.href = '/';
      return null;
    }

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || data.errors?.[0]?.msg || 'Request failed');
    }

    return data;
  } catch (error) {
    if (error && error.name === 'AbortError') {
      const timeoutErr = new Error('Request timed out. Please check your connection and try again.');
      console.error(`API Error [${endpoint}]:`, timeoutErr);
      throw timeoutErr;
    }
    console.error(`API Error [${endpoint}]:`, error);
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * GET request
 */
function apiGet(endpoint) {
  return apiRequest(endpoint, { method: 'GET' });
}

/**
 * POST request with JSON body
 */
function apiPost(endpoint, body) {
  return apiRequest(endpoint, {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

/**
 * PUT request with JSON body
 */
function apiPut(endpoint, body) {
  return apiRequest(endpoint, {
    method: 'PUT',
    body: JSON.stringify(body)
  });
}

/**
 * PATCH request with JSON body
 */
function apiPatch(endpoint, body) {
  return apiRequest(endpoint, {
    method: 'PATCH',
    body: JSON.stringify(body)
  });
}

/**
 * DELETE request
 */
function apiDelete(endpoint) {
  return apiRequest(endpoint, { method: 'DELETE' });
}

/**
 * POST with FormData (file uploads)
 */
function apiUpload(endpoint, formData, options = {}) {
  return apiRequest(endpoint, {
    method: 'POST',
    body: formData,
    ...options
  });
}

/**
 * Authenticated binary download (DOCX / PDF exports)
 */
async function apiDownloadBlob(endpoint, options = {}) {
  const token = localStorage.getItem('bb_token');
  const headers = {
    ...(options.headers || {})
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (options.body && typeof options.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body
  });

  if (response.status === 401) {
    localStorage.removeItem('bb_token');
    localStorage.removeItem('bb_user');
    window.location.href = '/';
    return null;
  }

  if (!response.ok) {
    let msg = 'Download failed.';
    try {
      const errData = await response.json();
      msg = errData.message || errData.errors?.[0]?.msg || msg;
    } catch {}
    throw new Error(msg);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : null;
  const blob = await response.blob();
  return { blob, filename };
}

/**
 * Show toast notification
 */
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const iconMap = {
    success: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    error: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
  };

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    ${iconMap[type] || ''}
    <span>${message}</span>
    <button class="toast-close" onclick="this.parentElement.remove()">&times;</button>
  `;

  container.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

/**
 * Format number to Philippine Peso
 */
function formatPeso(amount) {
  return '₱' + parseFloat(amount || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Format date string
 */
function formatDate(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString('en-PH', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

/**
 * Get current user from localStorage
 */
function getCurrentUser() {
  try {
    return JSON.parse(localStorage.getItem('bb_user'));
  } catch {
    return null;
  }
}

/**
 * Check if current user is an admin
 */
function isAdmin() {
  const user = getCurrentUser();
  return user && user.role === 'admin';
}

/**
 * Build compact pagination HTML with a 3-consecutive-page sliding window.
 * Near the end of totalPages it avoids duplicating the final page button.
 */
function buildCompactPaginationHtml({ currentPage, totalPages, onPageExpr }) {
  if (!totalPages || totalPages <= 1) return '';

  const total = Math.max(1, Number(totalPages) || 1);
  const cur = Math.max(1, Math.min(Number(currentPage) || 1, total));
  const clickAttr = (page) => onPageExpr.replace(/__PAGE__/g, String(page));

  let start;
  let end;

  if (total <= 4) {
    start = 1;
    end = total;
  } else if (cur >= total - 2) {
    start = total - 2;
    end = total;
  } else if (cur <= 2) {
    start = 1;
    end = 3;
  } else {
    start = cur - 1;
    end = cur + 1;
  }

  let html = `
    <button type="button" class="pagination-btn" ${cur === 1 ? 'disabled' : ''} onclick="${clickAttr(cur - 1)}">
      <i data-lucide="chevron-left" style="width: 14px; height: 14px;"></i> Previous
    </button>
  `;

  for (let i = start; i <= end; i++) {
    html += `
      <button type="button" class="pagination-number ${i === cur ? 'active' : ''}" onclick="${clickAttr(i)}">
        ${i}
      </button>
    `;
  }

  if (end < total) {
    if (end < total - 1) {
      html += '<span class="pagination-ellipsis" aria-hidden="true">...</span>';
    }
    html += `
      <button type="button" class="pagination-number ${total === cur ? 'active' : ''}" onclick="${clickAttr(total)}">
        ${total}
      </button>
    `;
  }

  html += `
    <button type="button" class="pagination-btn" ${cur === total ? 'disabled' : ''} onclick="${clickAttr(cur + 1)}">
      Next <i data-lucide="chevron-right" style="width: 14px; height: 14px;"></i>
    </button>
  `;

  return html;
}
