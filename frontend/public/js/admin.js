// ============================================
// Admin Panel JS
// User Management & Access Control
// ============================================

let currentUsers = [];
let adminSearchQuery = '';
let adminStatusFilter = 'active';
let adminCurrentPage = 1;
const adminPageSize = 7;
let adminSortColumn = 'name'; // default sort column
let adminSortOrder = 'asc'; // default sort order
let adminSelectionMode = false;
let adminSelectionAnchorId = null;
const selectedAdminUserIds = new Set();
let visibleSelectableAdminIds = [];

// Attach to global scope immediately
window.openAddMemberModal = openAddMemberModal;
window.openEditMemberModal = openEditMemberModal;
window.closeAdminUserModal = closeAdminUserModal;
window.closeAdminPasswordModal = closeAdminPasswordModal;
window.resetUserPassword = resetUserPassword;
window.toggleUserStatus = toggleUserStatus;
window.deleteUserAccount = deleteUserAccount;
window.renderAdminUsers = renderAdminUsers;
window.changeAdminPage = changeAdminPage;
window.toggleAdminSelectionMode = toggleAdminSelectionMode;
window.bulkToggleSelectedUsers = bulkToggleSelectedUsers;
window.bulkDeactivateSelectedUsers = bulkToggleSelectedUsers;
window.bulkDeleteSelectedUsers = bulkDeleteSelectedUsers;

/**
 * Custom Confirmation Dialog
 * Returns a Promise that resolves to true if confirmed, false otherwise
 */
function showConfirm(title, message) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-title');
    const messageEl = document.getElementById('confirm-message');
    const cancelBtn = document.getElementById('confirm-cancel-btn');
    const proceedBtn = document.getElementById('confirm-proceed-btn');

    if (!modal || !titleEl || !messageEl || !cancelBtn || !proceedBtn) {
      console.warn('⚠️ Confirm modal elements missing, falling back to window.confirm');
      resolve(window.confirm(message));
      return;
    }

    titleEl.textContent = title;
    messageEl.textContent = message;
    modal.classList.add('active');
    
    if (typeof lucide !== 'undefined') lucide.createIcons();

    const handleCancel = () => {
      modal.classList.remove('active');
      cleanup();
      resolve(false);
    };

    const handleProceed = () => {
      modal.classList.remove('active');
      cleanup();
      resolve(true);
    };

    const cleanup = () => {
      cancelBtn.removeEventListener('click', handleCancel);
      proceedBtn.removeEventListener('click', handleProceed);
    };

    cancelBtn.addEventListener('click', handleCancel);
    proceedBtn.addEventListener('click', handleProceed);
  });
}

function initAdmin() {
  console.log('🛡️ Admin Panel Initializing...');
  if (!isAdmin()) return;

  // Load members initially when on the admin page
  loadAdminUsers();

  const adminForm = document.getElementById('admin-user-form');
  if (adminForm) {
    adminForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      console.log('💾 Saving admin user...');
      await saveAdminUser();
    });
  }

  // Bind new Status Dropdown filter
  const statusFilterInput = document.getElementById('admin-filter-status');
  if (statusFilterInput) {
    statusFilterInput.addEventListener('change', (e) => {
      adminStatusFilter = e.target.value;
      adminCurrentPage = 1; // Reset page on filter change
      renderAdminUsers();
    });
  }

  // Bind sortable headers for User Management
  const sortHeaders = document.querySelectorAll('#admin-users-table th.sortable');
  sortHeaders.forEach(th => {
    th.addEventListener('click', () => {
      const sort = th.dataset.sort;
      if (adminSortColumn === sort) {
        // Toggle order
        adminSortOrder = adminSortOrder === 'asc' ? 'desc' : 'asc';
      } else {
        // Change column, default to asc
        adminSortColumn = sort;
        adminSortOrder = 'asc';
      }
      renderAdminUsers();
    });
  });

  // Bind real-time Search input
  const searchInput = document.getElementById('admin-search-name');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      adminSearchQuery = e.target.value;
      adminCurrentPage = 1; // Reset page on search change
      renderAdminUsers();
    });
  }

  // Bind Select All & row/card selection events for Admin Panel
  const adminSelectAll = document.getElementById('admin-select-all');
  if (adminSelectAll) {
    adminSelectAll.addEventListener('change', (e) => {
      const checkAll = e.target.checked;
      const userMap = new Map((currentUsers || []).map((u) => [Number(u.id), u]));
      const targetIds = getSelectAllTargetIds(userMap, getSelectionLockedActive(userMap));
      targetIds.forEach((id) => {
        if (checkAll) selectedAdminUserIds.add(id);
        else selectedAdminUserIds.delete(id);
      });
      syncAdminSelectionDOM();
    });
  }

  const adminTbody = document.getElementById('admin-users-tbody');
  if (adminTbody) {
    adminTbody.addEventListener('change', (e) => {
      const cb = e.target.closest('.admin-row-check[data-user-id]');
      if (!cb) return;
      toggleAdminUserSelection(cb.dataset.userId, cb.checked);
    });
    adminTbody.addEventListener('click', (e) => {
      handleAdminSelectionClick(e, adminTbody, 'tr[data-user-id]', '.admin-row-check');
    });
  }

  const adminCards = document.getElementById('admin-users-cards');
  if (adminCards) {
    adminCards.addEventListener('change', (e) => {
      const cb = e.target.closest('.admin-card-check[data-user-id]');
      if (!cb) return;
      toggleAdminUserSelection(cb.dataset.userId, cb.checked);
    });
    adminCards.addEventListener('click', (e) => {
      handleAdminSelectionClick(e, adminCards, '.admin-user-card[data-user-id]', '.admin-card-check');
    });
  }

  // Global click listener for kebab menus
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('.kebab-trigger');
    const allContainers = document.querySelectorAll('.kebab-menu-container');

    if (trigger) {
      const container = trigger.closest('.kebab-menu-container');
      const wasActive = container.classList.contains('active');
      allContainers.forEach(c => c.classList.remove('active'));
      if (!wasActive) {
        container.classList.add('active');
      }
      e.stopPropagation();
    } else {
      allContainers.forEach(c => c.classList.remove('active'));
    }
  });
}

async function loadAdminUsers() {
  try {
    console.log('📥 Loading admin users...');
    
    // Show skeletons
    const tbody = document.getElementById('admin-users-tbody');
    if (tbody) {
      tbody.innerHTML = Array(4).fill(0).map(() => `
        <tr>
          <td class="col-select-check"></td>
          <td><div class="skeleton skeleton-text" style="width: 150px;"></div></td>
          <td><div class="skeleton skeleton-text" style="width: 180px;"></div></td>
          <td><div class="skeleton skeleton-text" style="width: 100px;"></div></td>
          <td><div class="skeleton skeleton-text" style="width: 70px;"></div></td>
          <td><div class="skeleton skeleton-text" style="width: 60px;"></div></td>
          <td><div class="skeleton skeleton-text" style="width: 120px;"></div></td>
        </tr>
      `).join('');
    }

    const data = await apiGet('/auth/users');
    if (data && data.success) {
      currentUsers = data.data;
      renderAdminUsers(data.data);
    }
  } catch (error) {
    console.error('Failed to load admin users:', error);
    showToast('Failed to load users', 'error');
  }
}

function buildAdminUserViewModel(user, avatarTimestamp) {
  const esc = (str) => String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const statusClass = user.is_active ? 'status-active' : 'status-inactive';
  const statusText = user.is_active ? 'Active' : 'Inactive';
  const rowClass = user.is_active ? '' : 'inactive-user-row';
  const isNewMember = Boolean(user.must_change_password);
  const newDotHtml = isNewMember
    ? '<span class="avatar-new-dot" title="New account — must change password"></span>'
    : '';

  const statusActionText = user.is_active ? 'Deactivate User' : 'Activate User';
  const statusActionClass = user.is_active ? 'btn-deactivate' : 'btn-activate';
  const statusActionIcon = user.is_active ? 'user-x' : 'user-check';
  const toggleStatusCall = user.is_active ? `toggleUserStatus(${user.id}, false)` : `toggleUserStatus(${user.id}, true)`;
  const avatarUrl = `${API_BASE}/auth/avatar/${user.id}?t=${avatarTimestamp}`;

  return {
    id: user.id,
    isActive: Boolean(user.is_active),
    nameHtml: esc(user.name),
    emailHtml: esc(user.email),
    positionHtml: esc(user.position || '—'),
    roleClass: user.role === 'admin' ? 'admin' : 'viewer',
    roleHtml: esc(user.role),
    statusClass,
    statusText,
    rowClass,
    statusActionText,
    statusActionClass,
    statusActionIcon,
    toggleStatusCall,
    avatarUrl,
    newDotHtml
  };
}

function renderAdminUsers(users = currentUsers) {
  const tbody = document.getElementById('admin-users-tbody');
  const cardsContainer = document.getElementById('admin-users-cards');
  if (!tbody) return;

  tbody.classList.add('content-fade-in');

  // Filter users based on search query and status filter
  let filteredUsers = users.filter(user => {
    // 1. Status Filter
    if (adminStatusFilter === 'active' && !user.is_active) return false;
    if (adminStatusFilter === 'inactive' && user.is_active) return false;
    
    // 2. Search Query Filter
    if (adminSearchQuery.trim() !== '') {
      const query = adminSearchQuery.toLowerCase();
      const matchesName = (user.name || '').toLowerCase().includes(query);
      const matchesEmail = (user.email || '').toLowerCase().includes(query);
      if (!matchesName && !matchesEmail) return false;
    }
    
    return true;
  });

  // Apply Sorting
  filteredUsers.sort((a, b) => {
    let comparison = 0;
    
    if (adminSortColumn === 'name') {
      comparison = (a.name || '').localeCompare(b.name || '');
    } else if (adminSortColumn === 'position') {
      const rankA = window.POSITION_HIERARCHY ? (window.POSITION_HIERARCHY[a.position] || 99) : 99;
      const rankB = window.POSITION_HIERARCHY ? (window.POSITION_HIERARCHY[b.position] || 99) : 99;
      
      if (rankA !== rankB) {
        comparison = rankA - rankB;
      } else {
        comparison = (a.name || '').localeCompare(b.name || '');
      }
    }
    
    return adminSortOrder === 'asc' ? comparison : -comparison;
  });

  const totalRecords = filteredUsers.length;
  const totalPages = Math.max(1, Math.ceil(totalRecords / adminPageSize));
  
  // Guard page index bounds
  if (adminCurrentPage > totalPages) {
    adminCurrentPage = totalPages;
  }
  if (adminCurrentPage < 1) {
    adminCurrentPage = 1;
  }

  const startIdx = (adminCurrentPage - 1) * adminPageSize;
  const paginatedUsers = filteredUsers.slice(startIdx, startIdx + adminPageSize);

  if (!paginatedUsers || paginatedUsers.length === 0) {
    visibleSelectableAdminIds = [];
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state" style="padding: 40px; color: var(--text-secondary);">No users found</td></tr>';
    if (cardsContainer) {
      cardsContainer.innerHTML = '<div class="empty-state" style="padding: 32px 16px;">No users found</div>';
    }
    syncAdminSelectionDOM();
    renderAdminPagination(0);
    return;
  }

  const selfId = getCurrentAdminUserId();
  const avatarStamp = Date.now();
  const models = paginatedUsers.map(u => buildAdminUserViewModel(u, avatarStamp));
  visibleSelectableAdminIds = models.filter(m => Number(m.id) !== selfId).map(m => Number(m.id));

  tbody.innerHTML = models.map(m => {
    const uid = Number(m.id);
    const isSelf = uid === selfId;
    const isSelected = !isSelf && selectedAdminUserIds.has(uid);
    const deleteBtnHtml = !m.isActive
      ? `<button class="btn-deactivate" onclick="deleteUserAccount(${m.id})">
           <i data-lucide="trash-2" style="color: var(--danger);"></i> 
           <span style="color: var(--danger);">Delete Account</span>
         </button>`
      : '';

    return `
      <tr class="${m.rowClass} ${isSelected ? 'row-selected' : ''}" data-user-id="${m.id}">
        <td class="col-select-check">
          <input type="checkbox" class="bulk-select-check admin-row-check" data-user-id="${m.id}" ${isSelf ? 'disabled title="Cannot select your own account"' : (isSelected ? 'checked' : '')} aria-label="Select user ${m.nameHtml}">
        </td>
        <td>
          <div style="display: flex; align-items: center; gap: 10px;">
            <div class="avatar-new-wrap">
              <div class="topbar-avatar" style="width: 32px; height: 32px; font-size: 0.8rem;">
                <img src="${m.avatarUrl}" class="user-avatar-${m.id}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">
              </div>
              ${m.newDotHtml}
              <span class="iv-badge-slot iv-badge-slot-pfp" data-iv-user-id="${m.id}"></span>
            </div>
            <strong>${m.nameHtml}</strong>
          </div>
        </td>
        <td>${m.emailHtml}</td>
        <td>${m.positionHtml}</td>
        <td><span class="type-badge role-${m.roleClass}">${m.roleHtml}</span></td>
        <td><span class="type-badge ${m.statusClass}">${m.statusText}</span></td>
        <td style="text-align: center;">
          <div class="kebab-menu-container">
            <button class="kebab-trigger" title="More Actions">
              <i data-lucide="more-vertical" style="width: 18px; height: 18px;"></i>
            </button>
            <div class="kebab-dropdown">
              <button onclick="openEditMemberModal(${m.id})">
                <i data-lucide="edit-2"></i> Edit User
              </button>
              <button onclick="resetUserPassword(${m.id})">
                <i data-lucide="key"></i> Reset Password
              </button>
              <button class="${m.statusActionClass}" onclick="${m.toggleStatusCall}">
                <i data-lucide="${m.statusActionIcon}"></i> ${m.statusActionText}
              </button>
              ${deleteBtnHtml}
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  if (cardsContainer) {
    cardsContainer.innerHTML = models.map(m => {
      const uid = Number(m.id);
      const isSelf = uid === selfId;
      const isSelected = !isSelf && selectedAdminUserIds.has(uid);
      const mobileToggleLabel = m.isActive ? 'Deactivate' : 'Activate';
      const mobileDeleteAction = !m.isActive
        ? `<button class="btn-deactivate" onclick="deleteUserAccount(${m.id})">
             <i data-lucide="trash-2" style="color: var(--danger);"></i>
             <span style="color: var(--danger);">Delete Account</span>
           </button>`
        : '';

      return `
        <article class="admin-user-card ${m.rowClass} ${isSelected ? 'row-selected' : ''}" data-user-id="${m.id}">
          <div class="admin-user-card-top">
            <div class="admin-user-card-identity">
              <div class="admin-card-select-wrap">
                <input type="checkbox" class="bulk-select-check admin-card-check" data-user-id="${m.id}" ${isSelf ? 'disabled title="Cannot select your own account"' : (isSelected ? 'checked' : '')} aria-label="Select user ${m.nameHtml}">
              </div>
              <div class="avatar-new-wrap">
                <div class="topbar-avatar admin-user-card-avatar">
                  <img src="${m.avatarUrl}" class="user-avatar-${m.id}" alt="${m.nameHtml}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">
                </div>
                ${m.newDotHtml}
                <span class="iv-badge-slot iv-badge-slot-pfp" data-iv-user-id="${m.id}"></span>
              </div>
              <div class="admin-user-card-meta">
                <h4 class="admin-user-card-name">${m.nameHtml}</h4>
                <p class="admin-user-card-email">${m.emailHtml}</p>
              </div>
            </div>
            <div class="kebab-menu-container admin-user-card-menu">
              <button type="button" class="kebab-trigger" title="More actions for ${m.nameHtml}" aria-label="More actions for ${m.nameHtml}">
                <i data-lucide="more-vertical" style="width: 18px; height: 18px;"></i>
              </button>
              <div class="kebab-dropdown">
                <button type="button" onclick="openEditMemberModal(${m.id})">
                  <i data-lucide="edit-2"></i> Edit User
                </button>
                <button type="button" onclick="resetUserPassword(${m.id})">
                  <i data-lucide="key"></i> Reset Password
                </button>
                <button type="button" class="${m.statusActionClass}" onclick="${m.toggleStatusCall}">
                  <i data-lucide="${m.statusActionIcon}"></i> ${mobileToggleLabel}
                </button>
                ${mobileDeleteAction}
              </div>
            </div>
          </div>

          <div class="admin-user-card-details">
            <div class="admin-user-detail-item">
              <span class="admin-user-detail-label">Position</span>
              <span class="admin-user-detail-value">${m.positionHtml}</span>
            </div>
            <div class="admin-user-detail-item">
              <span class="admin-user-detail-label">Role</span>
              <span class="admin-user-detail-badges">
                <span class="type-badge role-${m.roleClass}">${m.roleHtml}</span>
                <span class="admin-user-status-dot ${m.isActive ? 'is-active' : 'is-inactive'}" role="img" aria-label="${m.statusText}" title="${m.statusText}"></span>
              </span>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  syncAdminSelectionDOM();

  if (typeof lucide !== 'undefined') lucide.createIcons();
  if (window.PondoSyncIdentityVerification?.hydrateBadges) {
    window.PondoSyncIdentityVerification.hydrateBadges();
  }
  
  // Render centered bottom pagination bar
  renderAdminPagination(totalPages);
}

function renderAdminPagination(totalPages) {
  const container = document.getElementById('admin-users-pagination');
  if (!container) return;

  if (totalPages <= 1) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = buildCompactPaginationHtml({
    currentPage: adminCurrentPage,
    totalPages,
    onPageExpr: 'changeAdminPage(__PAGE__)'
  });

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function changeAdminPage(pageNumber) {
  adminCurrentPage = pageNumber;
  renderAdminUsers();
}

function openAddMemberModal() {
  const form = document.getElementById('admin-user-form');
  if (form) form.reset();
  
  document.getElementById('admin-user-id').value = '';
  document.getElementById('admin-modal-title').textContent = 'Add New User';
  
  // Set default values for custom dropdowns
  setCustomDropdownValue('admin-user-position-dropdown', '');
  setCustomDropdownValue('admin-user-role-dropdown', 'viewer');

  // Enable email for new users
  document.getElementById('admin-user-email').disabled = false;
  
  document.getElementById('admin-user-modal').classList.add('active');
}

function openEditMemberModal(userId) {
  const user = currentUsers.find(u => u.id === userId);
  if (!user) return;

  const form = document.getElementById('admin-user-form');
  if (form) form.reset();

  document.getElementById('admin-user-id').value = user.id;
  document.getElementById('admin-user-name').value = user.name;
  document.getElementById('admin-user-email').value = user.email;
  
  // Use custom dropdown setter
  setCustomDropdownValue('admin-user-position-dropdown', user.position || '');
  setCustomDropdownValue('admin-user-role-dropdown', user.role || 'viewer');
  
  // Email is non-editable in this flow for existing users to avoid conflicts,
  // or it can be left editable depending on requirements. Let's leave it editable.
  // document.getElementById('admin-user-email').disabled = true;

  document.getElementById('admin-modal-title').textContent = 'Edit User';
  document.getElementById('admin-user-modal').classList.add('active');
}

function closeAdminUserModal() {
  document.getElementById('admin-user-modal').classList.remove('active');
}

async function saveAdminUser() {
  const id = document.getElementById('admin-user-id').value;
  const payload = {
    name: document.getElementById('admin-user-name').value,
    email: document.getElementById('admin-user-email').value,
    position: document.getElementById('admin-user-position').value,
    role: document.getElementById('admin-user-role').value
  };

  try {
    if (id) {
      // Update
      const res = await apiPut(`/users/${id}`, payload);
      if (res && res.success) {
        showToast('User updated successfully');
        closeAdminUserModal();
        loadAdminUsers();
      }
    } else {
      // Create
      const res = await apiPost('/users', payload);
      if (res && res.success) {
        showToast('User created successfully');
        closeAdminUserModal();
        loadAdminUsers();
        
        // Show generated password
        showGeneratedPassword(res.generatedPassword);
      }
    }
  } catch (error) {
    showToast(error.message || 'Error saving user', 'error');
  }
}

async function resetUserPassword(userId) {
  try {
    console.log(`🔑 resetUserPassword called for user: ${userId}`);
    
    const confirmed = await showConfirm(
      "Reset Password", 
      "Are you sure you want to reset this user's password? They will be forced to create a new one on next login."
    );

    if (!confirmed) {
      console.log('❌ Reset password cancelled by user.');
      return;
    }

    console.log('📡 Sending reset password request...');
    const res = await apiRequest(`/users/${userId}/password`, { 
      method: 'PATCH',
      body: JSON.stringify({}) 
    });
    
    if (res && res.success) {
      console.log('✅ Password reset successful!');
      showToast('Password reset successfully');
      loadAdminUsers();
      showGeneratedPassword(res.generatedPassword);
    }
  } catch (error) {
    console.error('‼️ CRITICAL ERROR [resetUserPassword]:', error);
    showToast(error.message || 'Error resetting password', 'error');
  }
}

async function toggleUserStatus(userId, makeActive) {
  try {
    console.log(`👤 toggleUserStatus called for user: ${userId}, makeActive: ${makeActive}`);
    const actionText = makeActive ? 'activate' : 'deactivate';
    
    const confirmed = await showConfirm(
      `${actionText.charAt(0).toUpperCase() + actionText.slice(1)} User`, 
      `Are you sure you want to ${actionText} this user's access?`
    );

    if (!confirmed) {
      console.log(`❌ ${actionText} cancelled by user.`);
      return;
    }

    console.log(`📡 Sending ${actionText} request...`);
    const res = await apiRequest(`/users/${userId}/status`, { 
      method: 'PATCH',
      body: JSON.stringify({ is_active: makeActive })
    });
    
    if (res && res.success) {
      console.log(`✅ User ${actionText} successful!`);
      showToast(res.message);
      loadAdminUsers();
    }
  } catch (error) {
    console.error('‼️ CRITICAL ERROR [toggleUserStatus]:', error);
    showToast(error.message || `Error ${actionText}ing user`, 'error');
  }
}

async function deleteUserAccount(userId) {
  try {
    console.log(`🗑️ deleteUserAccount called for user: ${userId}`);
    
    const confirmed = await showConfirm(
      "Permanently Delete Account", 
      "Are you sure you want to permanently delete this account from the database? Their email will be freed immediately while past financial records remain preserved."
    );

    if (!confirmed) {
      console.log('❌ Delete cancelled by user.');
      return;
    }

    console.log('📡 Sending delete request...');
    // Add an apiDelete call directly or use apiRequest
    const res = await apiRequest(`/users/${userId}`, { method: 'DELETE' });
    
    if (res && res.success) {
      console.log('✅ User deleted from database!');
      showToast('User permanently deleted from the database.', 'success');
      loadAdminUsers();
    }
  } catch (error) {
    console.error('‼️ CRITICAL ERROR [deleteUserAccount]:', error);
    showToast(error.message || 'Error deleting user', 'error');
  }
}

function showGeneratedPassword(password) {
  const modal = document.getElementById('admin-password-modal');
  const display = document.getElementById('generated-password-display');
  
  if (modal && display) {
    display.textContent = password;
    modal.classList.add('active');
  }
}

function getCurrentAdminUserId() {
  try {
    if (typeof getCurrentUser === 'function') {
      const u = getCurrentUser();
      if (u && u.id) return Number(u.id);
    }
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('bb_user') : null;
    return raw ? Number(JSON.parse(raw).id || 0) : 0;
  } catch (_) {
    return 0;
  }
}

function getSelectionLockedActive(userMap) {
  for (const id of selectedAdminUserIds) {
    const u = userMap.get(Number(id));
    if (u) return Boolean(u.is_active);
  }
  return null;
}

function getSelectAllTargetIds(userMap, lockedActive) {
  const visibleUsers = visibleSelectableAdminIds.map((id) => userMap.get(id)).filter(Boolean);
  if (visibleUsers.length === 0) return [];
  const targetActive = lockedActive !== null ? lockedActive : Boolean(visibleUsers[0].is_active);
  return visibleUsers.filter((u) => Boolean(u.is_active) === targetActive).map((u) => Number(u.id));
}

function syncAdminSelectionDOM() {
  const selfId = getCurrentAdminUserId();
  const userMap = new Map((currentUsers || []).map((u) => [Number(u.id), u]));
  for (const id of Array.from(selectedAdminUserIds)) {
    if (!userMap.has(id) || id === selfId) selectedAdminUserIds.delete(id);
  }

  const lockedActive = getSelectionLockedActive(userMap);
  if (lockedActive !== null) {
    for (const id of Array.from(selectedAdminUserIds)) {
      if (Boolean(userMap.get(id).is_active) !== lockedActive) selectedAdminUserIds.delete(id);
    }
  }

  const targetMakeActive = lockedActive === false || (lockedActive === null && adminStatusFilter === 'inactive');
  const countEl = document.getElementById('admin-selected-count');
  const statusBtn = document.getElementById('btn-admin-bulk-deactivate');
  const delBtn = document.getElementById('btn-admin-bulk-delete');
  if (countEl) countEl.textContent = String(selectedAdminUserIds.size);
  if (delBtn) delBtn.disabled = selectedAdminUserIds.size === 0;
  if (statusBtn) {
    statusBtn.disabled = selectedAdminUserIds.size === 0;
    const mode = targetMakeActive ? 'activate' : 'deactivate';
    if (statusBtn.dataset.mode !== mode) {
      statusBtn.dataset.mode = mode;
      statusBtn.classList.toggle('btn-success-soft', targetMakeActive);
      statusBtn.classList.toggle('btn-warning-soft', !targetMakeActive);
      statusBtn.innerHTML = targetMakeActive
        ? '<i data-lucide="user-check"></i> Activate'
        : '<i data-lucide="user-x"></i> Deactivate';
      if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
      }
    }
  }

  const syncTargets = [
    ['#admin-users-tbody tr[data-user-id]', '.admin-row-check'],
    ['#admin-users-cards .admin-user-card[data-user-id]', '.admin-card-check'],
  ];
  syncTargets.forEach(([rowSel, checkSel]) => {
    document.querySelectorAll(rowSel).forEach((el) => {
      const id = Number(el.dataset.userId);
      const u = userMap.get(id);
      const isSelf = id === selfId;
      const incompatible = !isSelf && lockedActive !== null && Boolean(u && u.is_active) !== lockedActive;
      const isSel = !isSelf && !incompatible && selectedAdminUserIds.has(id);
      el.classList.toggle('row-selected', isSel);
      el.classList.toggle('row-select-disabled', incompatible);
      const cb = el.querySelector(checkSel);
      if (cb) {
        cb.disabled = isSelf || incompatible;
        cb.checked = isSel;
        cb.title = isSelf
          ? 'Cannot select your own account'
          : (incompatible
            ? `Deselect ${lockedActive ? 'active' : 'inactive'} users to select ${lockedActive ? 'inactive' : 'active'} users`
            : '');
      }
    });
  });

  const masterCb = document.getElementById('admin-select-all');
  if (masterCb) {
    const selectAllIds = getSelectAllTargetIds(userMap, lockedActive);
    masterCb.disabled = selectAllIds.length === 0;
    masterCb.checked = selectAllIds.length > 0 && selectAllIds.every((id) => selectedAdminUserIds.has(id));
  }
}

function toggleAdminSelectionMode(forceState) {
  if (typeof isAdmin === 'function' && !isAdmin()) return;
  const page = document.getElementById('page-admin');
  const btn = document.getElementById('btn-admin-select-mode');
  const next = typeof forceState === 'boolean' ? forceState : !adminSelectionMode;
  adminSelectionMode = next;

  if (!adminSelectionMode) {
    selectedAdminUserIds.clear();
    adminSelectionAnchorId = null;
  }
  if (page) page.classList.toggle('selection-mode', adminSelectionMode);
  if (btn) {
    btn.classList.toggle('active', adminSelectionMode);
    const lbl = btn.querySelector('span');
    if (lbl) lbl.textContent = adminSelectionMode ? 'Done' : 'Select';
  }
  syncAdminSelectionDOM();
}

function toggleAdminUserSelection(userId, forceChecked) {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0 || numId === getCurrentAdminUserId()) return;
  const userMap = new Map((currentUsers || []).map((u) => [Number(u.id), u]));
  const user = userMap.get(numId);
  if (!user) return;

  const lockedActive = getSelectionLockedActive(userMap);
  if (lockedActive !== null && Boolean(user.is_active) !== lockedActive) {
    syncAdminSelectionDOM();
    return;
  }

  const next = typeof forceChecked === 'boolean' ? forceChecked : !selectedAdminUserIds.has(numId);
  if (next) selectedAdminUserIds.add(numId);
  else selectedAdminUserIds.delete(numId);
  syncAdminSelectionDOM();
}

function handleAdminSelectionClick(event, container, itemSelector, checkboxSelector) {
  if (!adminSelectionMode) return;

  const item = event.target.closest(itemSelector);
  if (!item) return;

  const checkbox = event.target.closest(checkboxSelector);
  const userId = Number(item.dataset.userId);
  if (checkbox) {
    if (checkbox.disabled) return;
    if (event.shiftKey) {
      event.preventDefault();
      selectAdminUserRange(userId, checkbox.checked, container, itemSelector);
    } else {
      adminSelectionAnchorId = userId;
    }
    return;
  }

  if (event.target.closest('button, a, input, label, .kebab-menu-container')) return;
  const rowCheckbox = item.querySelector(checkboxSelector);
  if (rowCheckbox?.disabled) return;

  const checked = !selectedAdminUserIds.has(userId);
  if (event.shiftKey) {
    selectAdminUserRange(userId, checked, container, itemSelector);
  } else {
    adminSelectionAnchorId = userId;
    toggleAdminUserSelection(userId, checked);
  }
}

function selectAdminUserRange(userId, checked, container, itemSelector) {
  const visibleIds = Array.from(container.querySelectorAll(itemSelector), (item) => Number(item.dataset.userId));
  const targetIndex = visibleIds.indexOf(Number(userId));
  let anchorIndex = visibleIds.indexOf(Number(adminSelectionAnchorId));
  if (targetIndex === -1) return;
  if (anchorIndex === -1) {
    anchorIndex = targetIndex;
    adminSelectionAnchorId = Number(userId);
  }

  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);

  // Apply the clicked user's state first so existing active/inactive limits stay anchored to it.
  toggleAdminUserSelection(userId, checked);
  for (let index = start; index <= end; index += 1) {
    const rangeId = visibleIds[index];
    if (rangeId !== Number(userId)) toggleAdminUserSelection(rangeId, checked);
  }
  setTimeout(syncAdminSelectionDOM, 0);
}

async function bulkToggleSelectedUsers(forceMakeActive) {
  const selfId = getCurrentAdminUserId();
  const userMap = new Map((currentUsers || []).map((u) => [Number(u.id), u]));
  const lockedActive = getSelectionLockedActive(userMap);
  if (lockedActive === null && typeof forceMakeActive !== 'boolean') return;

  const makeActive = typeof forceMakeActive === 'boolean' ? forceMakeActive : !lockedActive;
  const targetIds = Array.from(selectedAdminUserIds).filter((id) => {
    const u = userMap.get(id);
    return u && id !== selfId && Boolean(u.is_active) !== makeActive;
  });
  if (targetIds.length === 0) return;

  const verb = makeActive ? 'Activate' : 'Deactivate';
  const detail = makeActive
    ? 'They will regain access to sign in to the portal.'
    : 'They will no longer be able to sign in.';
  const confirmed = await showConfirm(
    `${verb} Selected Users`,
    `Are you sure you want to ${verb.toLowerCase()} ${targetIds.length} selected user${targetIds.length === 1 ? '' : 's'}? ${detail}`
  );
  if (!confirmed) return;

  try {
    const res = await apiRequest('/users/bulk-status', {
      method: 'POST',
      body: JSON.stringify({ ids: targetIds, is_active: makeActive }),
    });
    if (res && res.success) {
      showToast(res.message || `${targetIds.length} user(s) ${verb.toLowerCase()}d.`);
      toggleAdminSelectionMode(false);
      await loadAdminUsers();
    }
  } catch (error) {
    showToast(error.message || `Error ${makeActive ? 'activating' : 'deactivating'} selected users`, 'error');
  }
}

async function bulkDeleteSelectedUsers() {
  const selfId = getCurrentAdminUserId();
  const ids = Array.from(selectedAdminUserIds).filter((id) => id !== selfId);
  if (ids.length === 0) return;

  const confirmed = await showConfirm(
    'Permanently Delete Selected Users',
    `Are you sure you want to permanently delete ${ids.length} selected user${ids.length === 1 ? '' : 's'} from the database? Their emails will be freed while past financial records remain preserved.`
  );
  if (!confirmed) return;

  try {
    const res = await apiRequest('/users/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    if (res && res.success) {
      showToast(res.message || `${ids.length} user(s) deleted.`, 'success');
      toggleAdminSelectionMode(false);
      await loadAdminUsers();
    }
  } catch (error) {
    showToast(error.message || 'Error deleting selected users', 'error');
  }
}

function closeAdminPasswordModal() {
  document.getElementById('admin-password-modal').classList.remove('active');
  // Clear the password from DOM for security
  document.getElementById('generated-password-display').textContent = '';
}

