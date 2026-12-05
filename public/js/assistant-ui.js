import { apiFetch, escapeHtml } from './api.js';
import { confirmAction, withButtonLoading } from './ui.js';

const shell = document.getElementById('assistant-shell');
const fab = document.getElementById('assistant-fab');
const win = document.getElementById('assistant-window');
const minBtn = document.getElementById('assistant-min-btn');
const clearBtn = document.getElementById('assistant-clear-btn');
const messagesEl = document.getElementById('assistant-messages');
const form = document.getElementById('assistant-form');
const input = document.getElementById('assistant-input');
const submitBtn = form?.querySelector('button[type="submit"]');

let isSending = false;

function formatAssistantContent(text) {
  const safe = escapeHtml(text);
  return safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function appendBubbleEl(sender, content) {
  const div = document.createElement('div');
  div.className = `bubble ${sender}`;
  div.innerHTML = formatAssistantContent(content);
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function renderMessages(messages) {
  messagesEl.innerHTML = messages
    .map((m) => `<div class="bubble ${m.sender}">${formatAssistantContent(m.content)}</div>`)
    .join('');
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

export async function loadAssistantHistory() {
  shell.classList.remove('hidden');
  try {
    const data = await apiFetch('/api/assistant/messages');
    renderMessages(data.messages || []);
  } catch {
    // Silencioso
  }
}

export function hideAssistantWidget() {
  shell.classList.add('hidden');
  win.classList.add('hidden');
  fab.classList.remove('hidden');
}

async function sendAssistantQuestion(text) {
  const clean = text.trim();
  if (!clean || isSending) return;

  isSending = true;
  if (submitBtn) submitBtn.disabled = true;

  const userBubble = appendBubbleEl('user', clean);
  const thinkingBubble = document.createElement('div');
  thinkingBubble.className = 'bubble assistant muted';
  thinkingBubble.textContent = 'Analizando tus actividades...';
  messagesEl.appendChild(thinkingBubble);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  const previousInput = input.value;
  input.value = '';

  try {
    const res = await apiFetch('/api/assistant/messages', {
      method: 'POST',
      body: { content: clean }
    });
    thinkingBubble.remove();
    if (res.assistantMessage?.content) {
      appendBubbleEl('assistant', res.assistantMessage.content);
    }
  } catch (err) {
    thinkingBubble.remove();
    userBubble.remove();
    input.value = previousInput || clean;
    appendBubbleEl('assistant', `No se pudo procesar tu mensaje: ${err.message}`);
  } finally {
    isSending = false;
    if (submitBtn) submitBtn.disabled = false;
    input.focus();
  }
}

export function initAssistantHandlers() {
  fab.addEventListener('click', () => {
    fab.classList.add('hidden');
    win.classList.remove('hidden');
    loadAssistantHistory();
    input.focus();
  });

  minBtn.addEventListener('click', () => {
    win.classList.add('hidden');
    fab.classList.remove('hidden');
    fab.focus();
  });

  clearBtn.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Vaciar conversación',
      message: '¿Deseas borrar el historial actual de preguntas con el Asistente Académico?',
      confirmLabel: 'Vaciar historial',
      variant: 'danger'
    });
    if (!ok) return;
    await withButtonLoading(clearBtn, async () => {
      try {
        const data = await apiFetch('/api/assistant/messages', { method: 'DELETE' });
        renderMessages(data.messages || []);
      } catch {
        // Ignorar
      }
    });
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    sendAssistantQuestion(input.value);
  });

  document.querySelectorAll('[data-quick-ask]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendAssistantQuestion(btn.dataset.quickAsk || '');
    });
  });
}
