import { apiFetch, escapeHtml, formatTimeFromIso } from './api.js';
import { showToast } from './notifications.js';
import { openModal, withButtonLoading } from './ui.js';

let currentUserId = null;
let activeContactId = null;
let cachedContacts = [];
let cachedMessages = [];

const modal = document.getElementById('chat-modal');
const contactsEl = document.getElementById('chat-contacts-list');
const headerEl = document.getElementById('chat-active-header');
const boxEl = document.getElementById('chat-messages-box');
const form = document.getElementById('chat-send-form');
const input = document.getElementById('chat-text-input');
const sendBtn = document.getElementById('chat-send-btn');
const unreadBadge = document.getElementById('chat-unread-badge');

export function setChatUserId(userId) {
  currentUserId = userId;
}

export function updateUnreadBadge(count) {
  const n = Number(count || 0);
  if (n > 0) {
    unreadBadge.textContent = `+${n}`;
    unreadBadge.classList.remove('hidden');
  } else {
    unreadBadge.textContent = '0';
    unreadBadge.classList.add('hidden');
  }
}

function renderMessages(messages) {
  if (!messages.length) {
    boxEl.innerHTML = '<div class="muted small-text">Aún no hay mensajes en esta conversación. Escribe el primero abajo.</div>';
    return;
  }
  boxEl.innerHTML = messages
    .map((m) => {
      const cls = m.senderId === currentUserId ? 'user' : 'other';
      return `
        <div class="bubble ${cls}">
          <div>${escapeHtml(m.content)}</div>
          <span class="msg-time">${escapeHtml(formatTimeFromIso(m.createdAt))}</span>
        </div>
      `;
    })
    .join('');
  boxEl.scrollTop = boxEl.scrollHeight;
}

function renderContactsList() {
  if (!cachedContacts.length) {
    contactsEl.innerHTML = '<div class="muted small-text">No hay contactos disponibles todavía.</div>';
    return;
  }

  contactsEl.innerHTML = cachedContacts
    .map((c) => {
      const active = c.id === activeContactId ? 'active' : '';
      const sub = c.role === 'teacher' ? (c.subjectsLabel || 'Docente') : (c.groupName || 'Estudiante');
      const badge = c.unreadCount > 0 ? `<span class="badge danger">+${c.unreadCount}</span>` : '';
      return `
        <button type="button" class="contact-item ${active}" data-contact-id="${c.id}">
          <div style="min-width:0;">
            <strong style="display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(c.name)}</strong>
            <div class="small-text muted" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(sub)}</div>
          </div>
          ${badge}
        </button>
      `;
    })
    .join('');

  contactsEl.querySelectorAll('.contact-item').forEach((btn) => {
    btn.addEventListener('click', () => selectContact(btn.dataset.contactId));
  });
}

async function selectContact(contactId) {
  const nextId = Number(contactId);
  activeContactId = nextId;
  input.disabled = false;
  sendBtn.disabled = false;

  try {
    const data = await apiFetch(`/api/messages/${nextId}`);
    cachedMessages = data.messages || [];
    updateUnreadBadge(data.unreadMessages);
    headerEl.textContent = `${data.contact.name} (${data.contact.role === 'teacher' ? 'Docente' : data.contact.groupName || 'Estudiante'})`;
    renderMessages(cachedMessages);

    const entry = cachedContacts.find((c) => c.id === nextId);
    if (entry) entry.unreadCount = 0;
    renderContactsList();
    input.focus();
  } catch (err) {
    showToast({ title: 'Error al abrir conversación', body: err.message, variant: 'danger', autoCloseMs: 6000 });
  }
}

async function loadContacts() {
  try {
    const data = await apiFetch('/api/messages/contacts');
    cachedContacts = data.contacts || [];
    renderContactsList();
  } catch (err) {
    contactsEl.innerHTML = `<div class="muted small-text">${escapeHtml(err.message)}</div>`;
  }
}

export async function openChatModal(preselectContactId = null, triggerEl = null) {
  openModal(modal, triggerEl);
  await loadContacts();
  if (preselectContactId) {
    await selectContact(preselectContactId);
  } else if (!activeContactId && cachedContacts.length === 1) {
    await selectContact(cachedContacts[0].id);
  }
}

export async function handleIncomingPrivateMessage(payload) {
  updateUnreadBadge(payload.unreadMessages);
  const isModalOpen = !modal.classList.contains('hidden');
  if (isModalOpen && payload.message && payload.message.senderId === activeContactId) {
    await selectContact(activeContactId);
  } else if (isModalOpen) {
    await loadContacts();
  }
}

export function initChatHandlers() {
  const openBtn = document.getElementById('open-chat-btn');
  openBtn.addEventListener('click', () => {
    openChatModal(null, openBtn);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeContactId) return;
    const text = input.value.trim();
    if (!text) return;

    await withButtonLoading(sendBtn, async () => {
      try {
        const res = await apiFetch(`/api/messages/${activeContactId}`, {
          method: 'POST',
          body: { content: text }
        });
        input.value = '';
        if (res.message) {
          cachedMessages.push(res.message);
          renderMessages(cachedMessages);
        }
        input.focus();
      } catch (err) {
        showToast({ title: 'No se pudo enviar el mensaje', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });
}
