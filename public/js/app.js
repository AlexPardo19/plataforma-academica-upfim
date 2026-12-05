import {
  apiFetch,
  escapeHtml,
  getStoredToken,
  setOnSessionExpired,
  setStoredToken,
  triggerBlobDownload
} from './api.js';
import { hideAssistantWidget, initAssistantHandlers, loadAssistantHistory } from './assistant-ui.js';
import { handleIncomingPrivateMessage, initChatHandlers, setChatUserId, updateUnreadBadge } from './chat.js';
import {
  initClassroomHandlers,
  refreshActiveClassroomViews,
  setOnClassroomSubmissionChanged,
  switchStudentSection
} from './classroom.js';
import { iconSvg } from './icons.js';
import { resetShownAlerts, showToast } from './notifications.js';
import { initStreakHandlers, refreshStreakWidget, setStreakUserUpdateCallback } from './streak.js';
import { initStudentHandlers, loadStudentTasks } from './student.js';
import { initTeacherHandlers, loadTeacherPortal } from './teacher.js';
import { initPomodoroTimer } from './timer.js';
import { initTutorialHandlers, openTutorial } from './tutorial.js';
import {
  bindModalEscapeAndBackdrop,
  closeAllPopovers,
  closeModal,
  enhanceAllSelects,
  enhancePasswordInputs,
  openModal,
  withButtonLoading
} from './ui.js';

const THEME_STORAGE_KEY = 'upfim_ui_theme';
let currentUser = null;
let eventSource = null;

const networkBanner = document.getElementById('network-banner');
const topbar = document.getElementById('topbar');
const authView = document.getElementById('auth-view');
const studentView = document.getElementById('student-view');
const teacherView = document.getElementById('teacher-view');
const authAlert = document.getElementById('auth-alert');

const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const recoverPanel = document.getElementById('recover-panel');
const regRoleSelect = document.getElementById('reg-role');
const regGroupWrap = document.getElementById('reg-group-wrap');
const regGroupSelect = document.getElementById('reg-group');
const regTeacherCodeWrap = document.getElementById('reg-teacher-code-wrap');
const regTeacherCodeInput = document.getElementById('reg-teacher-code');

const userRoleBadge = document.getElementById('user-role-badge');
const userAvatarChip = document.getElementById('user-avatar-chip');
const userNameLabel = document.getElementById('user-name-label');
const studentGroupSubtitle = document.getElementById('student-group-subtitle');
const pendingCounterPill = document.getElementById('pending-counter-pill');
const streakWidgetWrap = document.getElementById('streak-widget-wrap');

const profileModal = document.getElementById('profile-modal');
const profileForm = document.getElementById('profile-form');
const profileAlert = document.getElementById('profile-alert');
const profName = document.getElementById('prof-name');
const profEmail = document.getElementById('prof-email');
const profAvatar = document.getElementById('prof-avatar');
const profGroup = document.getElementById('prof-group');
const profGroupWrap = document.getElementById('prof-group-wrap');
const activeSessionsList = document.getElementById('active-sessions-list');
const changePasswordForm = document.getElementById('change-password-form');
const passwordChangeAlert = document.getElementById('password-change-alert');
const securityStatusBox = document.getElementById('security-status-box');
const teacherBackupBtn = document.getElementById('teacher-backup-db-btn');

function applyUiTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', normalized);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // Ignorado
  }
  const iconHtml = iconSvg(normalized === 'dark' ? 'sun' : 'moon', { size: 15 });
  const topIcon = document.getElementById('theme-toggle-icon');
  const authIcon = document.getElementById('auth-theme-toggle-icon');
  if (topIcon) topIcon.innerHTML = iconHtml;
  if (authIcon) authIcon.innerHTML = iconHtml;
}

function initThemeControls() {
  let saved = '';
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY) || '';
  } catch {
    saved = '';
  }
  const initial =
    saved || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyUiTheme(initial);

  const toggle = () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    applyUiTheme(cur === 'dark' ? 'light' : 'dark');
  };
  document.getElementById('theme-toggle-btn')?.addEventListener('click', toggle);
  document.getElementById('auth-theme-toggle-btn')?.addEventListener('click', toggle);
}

async function syncServerEnvironmentConfig() {
  try {
    const health = await apiFetch('/api/health');
    const isDemo = health.demoMode !== false;
    document.getElementById('demo-access-box')?.classList.toggle('hidden', !isDemo);
    document.getElementById('demo-teacher-code-hint')?.classList.toggle('hidden', !isDemo);
  } catch {
    // Conservar estado por defecto
  }
}

function showAuthAlert(msg, type = 'error') {
  authAlert.textContent = msg;
  authAlert.className = `alert ${type}`;
  authAlert.classList.remove('hidden');
}

function clearAuthAlert() {
  authAlert.classList.add('hidden');
}

function renderAvatarSafely(user) {
  userAvatarChip.textContent = '';
  const initial = (user.name || 'U').charAt(0).toUpperCase();
  if (user.avatarUrl) {
    const img = document.createElement('img');
    img.src = user.avatarUrl;
    img.alt = 'Foto de perfil';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      userAvatarChip.textContent = initial;
    });
    userAvatarChip.appendChild(img);
  } else {
    userAvatarChip.textContent = initial;
  }
}

function updateTopbarUser(user) {
  currentUser = user;
  userNameLabel.textContent = user.name;
  userRoleBadge.textContent =
    user.role === 'teacher'
      ? 'Portal Docente'
      : `Estudiante · Grupo ${user.groupName || 'Sin grupo'}`;

  renderAvatarSafely(user);

  if (user.role === 'student') {
    studentGroupSubtitle.textContent = `Grupo ${user.groupName || 'General'} · ${user.groupProgram || 'UPFIM'}`;
  }
}

let sseReconnectTimer = null;

async function connectSse() {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }

  let sseUrl = '/api/events';
  try {
    const ticketRes = await apiFetch('/api/events/ticket', { method: 'POST' });
    if (ticketRes.ticket) {
      sseUrl = `/api/events?ticket=${encodeURIComponent(ticketRes.ticket)}`;
    }
  } catch {
    // Respaldo transparente con sesión por cookie
  }

  const es = new EventSource(sseUrl);
  eventSource = es;

  es.addEventListener('private_message', (ev) => {
    const payload = JSON.parse(ev.data);
    handleIncomingPrivateMessage(payload);
    showToast({
      title: `Nuevo mensaje de ${payload.senderName}`,
      body: payload.message.content.slice(0, 90),
      variant: 'info',
      icon: 'message',
      autoCloseMs: 7000
    });
  });
  es.addEventListener('unread_update', (ev) => {
    const payload = JSON.parse(ev.data);
    updateUnreadBadge(payload.unreadMessages);
  });
  es.addEventListener('classroom_update', (ev) => {
    const payload = JSON.parse(ev.data);
    const toastIcon =
      payload.kind === 'submission_graded' || payload.kind === 'submission_returned'
        ? 'award'
        : payload.kind === 'announcement'
          ? 'megaphone'
          : 'fileText';
    showToast({
      title: payload.title || 'Actualización en clase',
      body: payload.body || '',
      variant: payload.kind === 'submission_graded' ? 'success' : 'info',
      icon: toastIcon,
      autoCloseMs: 8000
    });
    if (currentUser?.role) {
      refreshActiveClassroomViews(currentUser.role);
      if (currentUser.role === 'student') {
        loadStudentTasks();
      }
    }
  });
  es.addEventListener('error', () => {
    if (es.readyState === EventSource.CLOSED && currentUser && eventSource === es) {
      sseReconnectTimer = setTimeout(() => {
        if (currentUser) connectSse();
      }, 3000);
    }
  });
}

function switchToAuthScreen(expiredMsg = '') {
  closeAllPopovers();
  document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => closeModal(m));
  currentUser = null;
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  resetShownAlerts();
  topbar.classList.add('hidden');
  studentView.classList.add('hidden');
  teacherView.classList.add('hidden');
  pendingCounterPill.classList.add('hidden');
  streakWidgetWrap.classList.add('hidden');
  hideAssistantWidget();
  authView.classList.remove('hidden');
  if (expiredMsg) showAuthAlert(expiredMsg, 'error');
}

async function enterAuthenticatedApp(user, { unreadMessages = 0, streakEvent = null, isFreshLogin = false } = {}) {
  closeAllPopovers();
  updateTopbarUser(user);
  setChatUserId(user.id);
  updateUnreadBadge(unreadMessages);

  authView.classList.add('hidden');
  topbar.classList.remove('hidden');
  await connectSse();

  if (user.role === 'teacher') {
    studentView.classList.add('hidden');
    pendingCounterPill.classList.add('hidden');
    streakWidgetWrap.classList.add('hidden');
    hideAssistantWidget();
    teacherView.classList.remove('hidden');
    await loadTeacherPortal();
  } else {
    teacherView.classList.add('hidden');
    studentView.classList.remove('hidden');
    await refreshStreakWidget();
    await switchStudentSection('classroom');
    await loadStudentTasks(isFreshLogin);
    await loadAssistantHistory();

    if (streakEvent && streakEvent.message) {
      showToast({
        title: streakEvent.status === 'reset' ? 'Ciclo de racha reiniciado' : 'Racha actualizada',
        body: streakEvent.message,
        variant: streakEvent.status === 'reset' ? 'warning' : 'success',
        icon: 'flame',
        autoCloseMs: 9000
      });
    }
  }

  // Tutorial emergente en primera sesión (HU-07)
  if (!user.tutorialCompleted) {
    openTutorial(user.role);
  }
}

async function loadGroupsCatalog() {
  try {
    const { groups } = await apiFetch('/api/groups');
    const html = (groups || [])
      .map((g) => `<option value="${Number(g.id)}">${escapeHtml(g.name)} — ${escapeHtml(g.program)}</option>`)
      .join('');
    regGroupSelect.innerHTML = html;
    profGroup.innerHTML = html;
  } catch {
    // Silencioso
  }
}

async function performLogin(email, password) {
  clearAuthAlert();
  const data = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: { email, password }
  });
  setStoredToken(data.token);
  await enterAuthenticatedApp(data.user, {
    unreadMessages: data.unreadMessages,
    streakEvent: data.streakEvent,
    isFreshLogin: true
  });
}

function initAuthHandlers() {
  const tabs = document.querySelectorAll('[data-auth-tab]');
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      closeAllPopovers();
      clearAuthAlert();
      tabs.forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      const target = btn.dataset.authTab;
      loginForm.classList.toggle('hidden', target !== 'login');
      registerForm.classList.toggle('hidden', target !== 'register');
      recoverPanel.classList.toggle('hidden', target !== 'recover');
    });
  });

  regRoleSelect.addEventListener('change', () => {
    const isTeacher = regRoleSelect.value === 'teacher';
    regGroupWrap.classList.toggle('hidden', isTeacher);
    regTeacherCodeWrap.classList.toggle('hidden', !isTeacher);
    regTeacherCodeInput.required = isTeacher;
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        await performLogin(
          document.getElementById('login-email').value,
          document.getElementById('login-password').value
        );
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    });
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAuthAlert();
    const submitBtn = registerForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const role = regRoleSelect.value;
        const data = await apiFetch('/api/auth/register', {
          method: 'POST',
          body: {
            name: document.getElementById('reg-name').value,
            email: document.getElementById('reg-email').value,
            password: document.getElementById('reg-password').value,
            role,
            groupId: role === 'student' ? Number(regGroupSelect.value) : null,
            teacherCode: role === 'teacher' ? regTeacherCodeInput.value : undefined
          }
        });
        setStoredToken(data.token);
        await enterAuthenticatedApp(data.user, {
          unreadMessages: 0,
          streakEvent: data.streakEvent,
          isFreshLogin: true
        });
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    });
  });

  const demoStudentBtn = document.getElementById('demo-student-btn');
  demoStudentBtn?.addEventListener('click', () =>
    withButtonLoading(demoStudentBtn, async () => {
      try {
        await performLogin('estudiante@upfim.edu.mx', 'Demo1234!');
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    })
  );

  const demoTeacherBtn = document.getElementById('demo-teacher-btn');
  demoTeacherBtn?.addEventListener('click', () =>
    withButtonLoading(demoTeacherBtn, async () => {
      try {
        await performLogin('daniel.hernandez@upfim.edu.mx', 'Demo1234!');
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    })
  );

  const forgotForm = document.getElementById('forgot-form');
  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAuthAlert();
    const submitBtn = forgotForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const res = await apiFetch('/api/auth/forgot-password', {
          method: 'POST',
          body: { email: document.getElementById('forgot-email').value }
        });
        showAuthAlert(res.message, 'success');
        const inbox = document.getElementById('demo-inbox-box');
        if (res.demoInbox) {
          inbox.classList.remove('hidden');
          document.getElementById('demo-inbox-note').textContent = res.demoInbox.note;
          document.getElementById('demo-reset-token').textContent = res.demoInbox.resetToken;
          document.getElementById('reset-token-input').value = res.demoInbox.resetToken;
        } else {
          inbox.classList.add('hidden');
        }
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    });
  });

  const resetForm = document.getElementById('reset-form');
  resetForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAuthAlert();
    const submitBtn = resetForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const res = await apiFetch('/api/auth/reset-password', {
          method: 'POST',
          body: {
            token: document.getElementById('reset-token-input').value,
            newPassword: document.getElementById('reset-new-password').value
          }
        });
        showAuthAlert(res.message, 'success');
        document.getElementById('demo-inbox-box').classList.add('hidden');
      } catch (err) {
        showAuthAlert(err.message, 'error');
      }
    });
  });
}

async function loadActiveSessionsUI() {
  try {
    const { sessions } = await apiFetch('/api/auth/sessions');
    if (!sessions || sessions.length === 0) {
      activeSessionsList.innerHTML = '<div class="small-text muted">Sin sesiones registradas.</div>';
      return;
    }
    activeSessionsList.innerHTML = sessions
      .map(
        (s) => `
        <div class="session-row">
          <div>
            <strong>${escapeHtml(s.userAgent)}</strong>
            <div class="muted" style="font-size:0.74rem;">Actividad reciente: ${escapeHtml(s.lastActivityAt.slice(0, 19).replace('T', ' '))}</div>
          </div>
          ${s.isCurrent ? '<span class="chip-mini">Este equipo</span>' : '<span class="badge neutral">Activa</span>'}
        </div>
      `
      )
      .join('');
  } catch {
    activeSessionsList.innerHTML = '<div class="small-text muted">No se pudieron consultar las sesiones.</div>';
  }
}

async function loadSecurityStatusUI() {
  if (!securityStatusBox) return;
  teacherBackupBtn?.classList.toggle('hidden', currentUser?.role !== 'teacher');
  try {
    const status = await apiFetch('/api/security/status');
    const ok = status.integrityOk && status.auditChain?.ok && status.encryption?.allEncryptedAtRest;
    const backupNote =
      status.storage?.backups?.length > 0
        ? ` · Último respaldo: ${escapeHtml(status.storage.backups[0].createdAt.slice(0, 16).replace('T', ' '))}`
        : '';
    securityStatusBox.innerHTML = `
      <div class="session-row">
        <div style="display:flex; align-items:center; gap:8px;">
          <span style="color:${ok ? 'var(--success)' : 'var(--warning)'}; display:inline-flex;">${iconSvg('shield', { size: 16 })}</span>
          <div>
            <strong>${ok ? 'Integridad y cifrado verificados' : 'Revisión de integridad requerida'}</strong>
            <div class="muted" style="font-size:0.74rem;">${escapeHtml(status.engine || 'SQLite 3')} · ${escapeHtml(status.encryption?.algorithm || 'AES-256-GCM')} · Bitácora: ${Number(status.auditChain?.totalEntries || 0)} eventos${backupNote}</div>
          </div>
        </div>
        <span class="chip-mini">${ok ? 'Protegido' : 'Alerta'}</span>
      </div>
    `;
  } catch {
    securityStatusBox.textContent = 'No se pudo consultar el diagnóstico de seguridad.';
  }
}

function initProfileAndTopbarHandlers() {
  document.getElementById('logout-btn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignorar si ya expiró
    }
    setStoredToken('');
    switchToAuthScreen();
  });

  document.getElementById('open-tutorial-btn').addEventListener('click', () => {
    openTutorial(currentUser?.role || 'student');
  });

  const openProfileBtn = document.getElementById('open-profile-btn');
  openProfileBtn.addEventListener('click', async () => {
    if (!currentUser) return;
    profileAlert.classList.add('hidden');
    passwordChangeAlert.classList.add('hidden');
    profName.value = currentUser.name;
    profEmail.value = currentUser.email;
    profAvatar.value = currentUser.avatarUrl || '';
    profGroupWrap.classList.toggle('hidden', currentUser.role !== 'student');
    if (currentUser.groupId) profGroup.value = String(currentUser.groupId);
    openModal(profileModal, openProfileBtn);
    await Promise.all([loadActiveSessionsUI(), loadSecurityStatusUI()]);
  });

  teacherBackupBtn?.addEventListener('click', () =>
    withButtonLoading(teacherBackupBtn, async () => {
      try {
        const res = await apiFetch('/api/security/backup', { method: 'POST' });
        await loadSecurityStatusUI();
        showToast({
          title: 'Respaldo atómico creado',
          body: `Archivo ${res.backup.fileName} guardado correctamente.`,
          variant: 'success',
          icon: 'shield',
          autoCloseMs: 6000
        });
      } catch (err) {
        showToast({ title: 'Error al respaldar', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    })
  );

  profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    profileAlert.classList.add('hidden');
    const submitBtn = profileForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const res = await apiFetch('/api/profile', {
          method: 'PUT',
          body: {
            name: profName.value,
            email: profEmail.value,
            avatarUrl: profAvatar.value,
            groupId: currentUser.role === 'student' ? Number(profGroup.value) : null
          }
        });
        updateTopbarUser(res.user);
        closeModal(profileModal);
        if (res.user.role === 'student') {
          await loadStudentTasks(false, { reloadSubjects: true });
          await refreshActiveClassroomViews('student');
        }
        showToast({
          title: 'Perfil actualizado',
          body: 'Tus datos personales se guardaron correctamente.',
          variant: 'success',
          autoCloseMs: 5000
        });
      } catch (err) {
        profileAlert.className = 'alert error';
        profileAlert.textContent = err.message;
        profileAlert.classList.remove('hidden');
      }
    });
  });

  changePasswordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    passwordChangeAlert.classList.add('hidden');
    const submitBtn = changePasswordForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const res = await apiFetch('/api/auth/change-password', {
          method: 'POST',
          body: {
            currentPassword: document.getElementById('prof-current-password').value,
            newPassword: document.getElementById('prof-new-password').value
          }
        });
        changePasswordForm.reset();
        passwordChangeAlert.className = 'alert success';
        passwordChangeAlert.textContent = res.message;
        passwordChangeAlert.classList.remove('hidden');
        await loadActiveSessionsUI();
      } catch (err) {
        passwordChangeAlert.className = 'alert error';
        passwordChangeAlert.textContent = err.message;
        passwordChangeAlert.classList.remove('hidden');
      }
    });
  });

  document.getElementById('revoke-other-sessions-btn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/auth/sessions/others', { method: 'DELETE' });
      await loadActiveSessionsUI();
      showToast({
        title: 'Sesiones actualizadas',
        body: `Se cerraron ${res.closedCount} sesiones adicionales.`,
        variant: 'info',
        autoCloseMs: 5000
      });
    } catch (err) {
      showToast({ title: 'Error', body: err.message, variant: 'danger', autoCloseMs: 5000 });
    }
  });

  const exportBtn = document.getElementById('export-user-data-btn');
  exportBtn.addEventListener('click', () =>
    withButtonLoading(exportBtn, async () => {
      try {
        const bundle = await apiFetch('/api/profile/export');
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        triggerBlobDownload(blob, `respaldo-upfim-${currentUser?.id || 'usuario'}.json`);
      } catch (err) {
        profileAlert.className = 'alert error';
        profileAlert.textContent = err.message;
        profileAlert.classList.remove('hidden');
      }
    })
  );
}

async function bootstrap() {
  initThemeControls();
  window.addEventListener('online', () => networkBanner.classList.add('hidden'));
  window.addEventListener('offline', () => networkBanner.classList.remove('hidden'));
  if (!navigator.onLine) networkBanner.classList.remove('hidden');

  setOnSessionExpired((msg) => switchToAuthScreen(msg));
  setStreakUserUpdateCallback((user) => updateTopbarUser(user));
  setOnClassroomSubmissionChanged(() => {
    if (currentUser?.role === 'student') {
      loadStudentTasks();
    }
  });

  // Reemplazar <select> estáticos y enriquecer campos de contraseña
  enhanceAllSelects(document);
  enhancePasswordInputs(document);
  bindModalEscapeAndBackdrop();

  initAuthHandlers();
  initProfileAndTopbarHandlers();
  initTutorialHandlers();
  initStreakHandlers();
  initPomodoroTimer();
  initAssistantHandlers();
  initChatHandlers();
  initStudentHandlers();
  initTeacherHandlers();
  initClassroomHandlers();

  document.getElementById('pending-counter-pill')?.addEventListener('click', () => {
    if (currentUser?.role === 'student') {
      switchStudentSection('agenda');
    }
  });

  await Promise.all([loadGroupsCatalog(), syncServerEnvironmentConfig()]);

  try {
    const data = await apiFetch('/api/auth/me');
    if (data.token && !getStoredToken()) {
      setStoredToken(data.token);
    }
    await enterAuthenticatedApp(data.user, { unreadMessages: data.unreadMessages, isFreshLogin: false });
    return;
  } catch {
    if (getStoredToken()) setStoredToken('');
  }
  switchToAuthScreen();
}

bootstrap();
