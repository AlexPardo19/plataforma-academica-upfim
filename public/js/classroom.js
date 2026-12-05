import {
  addDaysToDateStr,
  apiDownloadBlob,
  apiFetch,
  escapeHtml,
  getLocalDateStr,
  getLocalDateTimeStr,
  sanitizeHexColor,
  triggerBlobDownload
} from './api.js';
import { iconSvg } from './icons.js';
import { showToast } from './notifications.js';
import { refreshStreakWidget } from './streak.js';
import {
  closeAllPopovers,
  closeModal,
  confirmAction,
  enhanceAllSelects,
  openModal,
  withButtonLoading
} from './ui.js';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 5;

let activeStudentSection = 'classroom';
let activeTeacherClassroomTab = 'assignments';

// Filtros estudiante
let stAsgSubject = 'ALL';
let stAsgStatus = 'all';
let stStreamSubject = 'ALL';

// Estado docente
let tSelectedGroup = 'ALL';
let tSelectedSubject = 'ALL';
let tSelectedAsgId = null;
let tSelectedRosterStudentId = null;
let tStreamSubject = 'ALL';
let tGradebookGroupId = null;
let tCachedSubjects = [];

// Estado modal actividad estudiante
let activeModalAssignmentId = null;
let modalKeepAttachments = [];
let modalNewAttachments = [];

// Estado modal creación/edición docente
let taKeepAttachments = [];
let taNewAttachments = [];

// Estado archivos en compositor tablón docente
let annStagedAttachments = [];
let onClassroomSubmissionChanged = () => {};

export function setOnClassroomSubmissionChanged(cb) {
  onClassroomSubmissionChanged = cb;
}

function getSmartDefaultDueAt() {
  const nowDt = getLocalDateTimeStr();
  const today = nowDt.slice(0, 10);
  const hour = Number(nowDt.slice(11, 13) || 0);
  const targetDay = hour >= 22 ? addDaysToDateStr(today, 1) : today;
  return `${targetDay}T23:59`;
}

const studentSections = {
  classroom: document.getElementById('student-classroom-section'),
  stream: document.getElementById('student-stream-section'),
  grades: document.getElementById('student-grades-section'),
  agenda: document.getElementById('student-agenda-section')
};
const classroomPendingBadge = document.getElementById('classroom-pending-badge');

const cwModal = document.getElementById('classroom-work-modal');
const cwTitleEl = document.getElementById('cw-modal-title');
const cwSubEl = document.getElementById('cw-modal-subtitle');
const cwLeftEl = document.getElementById('cw-detail-left');
const cwRightEl = document.getElementById('cw-detail-right');

const taModal = document.getElementById('teacher-assignment-modal');
const taModalTitle = document.getElementById('ta-modal-title');
const taForm = document.getElementById('teacher-assignment-form');
const taEditId = document.getElementById('ta-edit-id');
const taError = document.getElementById('ta-form-error');
const taSubject = document.getElementById('ta-subject');
const taTopic = document.getElementById('ta-topic');
const taTitle = document.getElementById('ta-title');
const taDue = document.getElementById('ta-due');
const taMaxScore = document.getElementById('ta-max-score');
const taRefUrl = document.getElementById('ta-ref-url');
const taAllowLate = document.getElementById('ta-allow-late');
const taInstructions = document.getElementById('ta-instructions');
const taDropzone = document.getElementById('ta-dropzone');
const taFileInput = document.getElementById('ta-file-input');
const taPickBtn = document.getElementById('ta-pick-file-btn');
const taFilesList = document.getElementById('ta-files-list');
const taSubmitBtn = document.getElementById('ta-submit-btn');

const teacherAssignmentsTab = document.getElementById('teacher-assignments-tab');
const teacherStreamTab = document.getElementById('teacher-stream-tab');
const teacherGradebookTab = document.getElementById('teacher-gradebook-tab');

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDueText(dueAt) {
  return String(dueAt || '').replace('T', ' · ');
}

function statusPillHtml(status, { isOverdue = false, isLate = false, score = null, maxScore = 100 } = {}) {
  if (status === 'graded') {
    const label = score !== null ? `Calificada · ${score}/${maxScore}` : 'Calificada';
    return `<span class="status-pill graded">${iconSvg('checkCircle', { size: 12 })}<span>${escapeHtml(label)}</span></span>`;
  }
  if (status === 'returned') {
    return `<span class="status-pill returned">${iconSvg('cornerDownRight', { size: 12 })}<span>Devuelta</span></span>`;
  }
  if (status === 'submitted') {
    const label = isLate ? 'Entregada (con retraso)' : 'Entregada';
    return `<span class="status-pill submitted">${iconSvg('check', { size: 12 })}<span>${label}</span></span>`;
  }
  if (isOverdue) {
    return `<span class="status-pill overdue">${iconSvg('alert', { size: 12 })}<span>Sin entregar · Vencida</span></span>`;
  }
  return `<span class="status-pill pending">${iconSvg('clock', { size: 12 })}<span>Pendiente</span></span>`;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(';base64,');
      resolve(idx !== -1 ? result.slice(idx + 8) : result);
    };
    reader.onerror = () => reject(new Error(`No se pudo leer el archivo "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

async function uploadSingleFile(file) {
  if (!file) throw new Error('Archivo inválido.');
  if (file.size < 1 || file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" excede el límite de 8 MB por archivo.`);
  }
  const contentBase64 = await readFileAsBase64(file);
  const res = await apiFetch('/api/classroom/uploads', {
    method: 'POST',
    body: {
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      contentBase64
    }
  });
  return res.attachment;
}

async function downloadClassroomAttachment(attachmentId, fileName) {
  const blob = await apiDownloadBlob(`/api/classroom/attachments/${attachmentId}/download`);
  triggerBlobDownload(blob, fileName || 'archivo');
}

function discardStagedAttachmentQuietly(attId) {
  if (!attId) return;
  apiFetch(`/api/classroom/uploads/${attId}`, { method: 'DELETE' }).catch(() => {});
}

function bindDownloadButtons(root) {
  root.querySelectorAll('[data-download-att]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const attId = Number(btn.dataset.downloadAtt);
      const name = btn.dataset.attName || 'archivo';
      try {
        await downloadClassroomAttachment(attId, name);
      } catch (err) {
        showToast({ title: 'Error de descarga', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });
}

function renderDownloadAttachmentList(attachments) {
  if (!attachments || attachments.length === 0) return '';
  return `
    <div class="attachment-list">
      ${attachments
        .map(
          (att) => `
        <div class="attachment-chip">
          <div class="attachment-chip-info">
            ${iconSvg('paperclip', { size: 14 })}
            <span class="attachment-name">${escapeHtml(att.originalName)}</span>
            <span class="attachment-size">${formatBytes(att.sizeBytes)}</span>
          </div>
          <button type="button" class="btn ghost small" data-download-att="${att.id}" data-att-name="${escapeHtml(att.originalName)}">
            ${iconSvg('download', { size: 13 })}
            <span>Descargar</span>
          </button>
        </div>
      `
        )
        .join('')}
    </div>
  `;
}

function wireDropzone(dropzoneEl, fileInputEl, pickBtnEl, onFilesSelected) {
  if (!dropzoneEl || !fileInputEl || !pickBtnEl) return;

  async function runWithUploadIndicator(files) {
    dropzoneEl.classList.add('is-uploading');
    const prevDisabled = pickBtnEl.disabled;
    pickBtnEl.disabled = true;
    try {
      await onFilesSelected(files);
    } finally {
      dropzoneEl.classList.remove('is-uploading');
      pickBtnEl.disabled = prevDisabled;
    }
  }

  pickBtnEl.addEventListener('click', () => fileInputEl.click());
  fileInputEl.addEventListener('change', async () => {
    const files = Array.from(fileInputEl.files || []);
    fileInputEl.value = '';
    if (files.length > 0) await runWithUploadIndicator(files);
  });

  dropzoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzoneEl.classList.add('is-dragover');
  });
  dropzoneEl.addEventListener('dragleave', () => {
    dropzoneEl.classList.remove('is-dragover');
  });
  dropzoneEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzoneEl.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) await runWithUploadIndicator(files);
  });
}

function renderEditableFileList(containerEl, keepList, newList, onRemove) {
  const combined = [
    ...keepList.map((a) => ({ ...a, _kind: 'keep' })),
    ...newList.map((a) => ({ ...a, _kind: 'new' }))
  ];
  if (combined.length === 0) {
    containerEl.innerHTML = '';
    return;
  }
  containerEl.innerHTML = combined
    .map(
      (att) => `
      <div class="attachment-chip">
        <div class="attachment-chip-info">
          ${iconSvg('fileText', { size: 14 })}
          <span class="attachment-name">${escapeHtml(att.originalName)}</span>
          <span class="attachment-size">${formatBytes(att.sizeBytes)}</span>
        </div>
        <div style="display:flex; gap:5px; align-items:center;">
          <button type="button" class="mini-action" data-download-att="${att.id}" data-att-name="${escapeHtml(att.originalName)}">
            ${iconSvg('download', { size: 12 })}
          </button>
          <button type="button" class="mini-action del" data-remove-att="${att.id}" data-remove-kind="${att._kind}" title="Quitar archivo">
            ${iconSvg('x', { size: 12 })}
          </button>
        </div>
      </div>
    `
    )
    .join('');

  bindDownloadButtons(containerEl);
  containerEl.querySelectorAll('[data-remove-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onRemove(Number(btn.dataset.removeAtt), btn.dataset.removeKind);
    });
  });
}

function renderCommentsHtml(comments) {
  if (!comments || comments.length === 0) {
    return '<div class="small-text muted">Aún no hay comentarios en esta entrega.</div>';
  }
  return comments
    .map(
      (c) => `
      <div class="comment-item">
        <div class="comment-head">
          <strong>${escapeHtml(c.authorName)} <span class="muted" style="font-weight:500;">(${c.authorRole === 'teacher' ? 'Docente' : 'Estudiante'})</span></strong>
          <span class="muted">${escapeHtml(String(c.createdAt || '').slice(0, 16).replace('T', ' '))}</span>
        </div>
        <div>${escapeHtml(c.content)}</div>
      </div>
    `
    )
    .join('');
}

// =====================================================================
// SECCIÓN ESTUDIANTE: TRABAJOS DE CLASE, TABLÓN Y CALIFICACIONES
// =====================================================================
export async function switchStudentSection(section) {
  closeAllPopovers();
  activeStudentSection = section;
  document.querySelectorAll('[data-student-section]').forEach((btn) => {
    const isActive = btn.dataset.studentSection === section;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  Object.entries(studentSections).forEach(([key, el]) => {
    if (el) el.classList.toggle('hidden', key !== section);
  });

  try {
    if (section === 'classroom') await loadStudentClassroom();
    if (section === 'stream') await loadStudentStream();
    if (section === 'grades') await loadStudentGrades();
  } catch (err) {
    showToast({ title: 'Error al cargar sección', body: err.message, variant: 'danger', autoCloseMs: 6000 });
  }
}

export async function loadStudentClassroom() {
  const container = studentSections.classroom;
  if (!container) return;

  const params = new URLSearchParams();
  if (stAsgSubject && stAsgSubject !== 'ALL') params.set('subjectId', stAsgSubject);
  if (stAsgStatus && stAsgStatus !== 'all') params.set('status', stAsgStatus);

  const data = await apiFetch(`/api/classroom/assignments?${params.toString()}`);
  const summary = data.summary || {};
  const assignments = data.assignments || [];
  const subjects = data.subjects || [];

  classroomPendingBadge.textContent = String(summary.pendingCount ?? 0);

  container.innerHTML = `
    <div class="kpi-strip">
      <div class="card kpi-card">
        <span class="kpi-label">Pendientes por entregar</span>
        <strong class="kpi-value">${Number(summary.pendingCount ?? 0)}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">Entregadas en revisión</span>
        <strong class="kpi-value">${Number(summary.submittedCount ?? 0)}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">Actividades calificadas</span>
        <strong class="kpi-value">${Number(summary.gradedCount ?? 0)}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">Promedio actual</span>
        <strong class="kpi-value">${summary.averagePercent !== null && summary.averagePercent !== undefined ? `${summary.averagePercent}%` : '—'}</strong>
      </div>
    </div>

    <div class="card classroom-toolbar">
      <div class="toolbar-filters" style="width:100%;">
        <select id="cw-filter-subject" data-select-icon="book" aria-label="Filtrar trabajos por materia">
          <option value="ALL">Todas las asignaturas</option>
          ${subjects
            .map(
              (s) =>
                `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}" ${String(s.id) === String(stAsgSubject) ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
            )
            .join('')}
        </select>
        <select id="cw-filter-status" data-select-icon="filter" aria-label="Filtrar trabajos por estado">
          <option value="all" ${stAsgStatus === 'all' ? 'selected' : ''}>Todos los estados</option>
          <option value="pending" ${stAsgStatus === 'pending' ? 'selected' : ''}>Pendientes / Devueltas</option>
          <option value="submitted" ${stAsgStatus === 'submitted' ? 'selected' : ''}>Entregadas</option>
          <option value="graded" ${stAsgStatus === 'graded' ? 'selected' : ''}>Calificadas</option>
        </select>
      </div>
    </div>

    ${
      assignments.length === 0
        ? '<div class="empty-state">No hay trabajos de clase que coincidan con el filtro seleccionado.</div>'
        : `
      <div class="assignments-grid">
        ${assignments
          .map((a) => {
            const safeColor = sanitizeHexColor(a.subjectColor);
            const sub = a.mySubmission;
            const pill = statusPillHtml(a.effectiveStatus, {
              isOverdue: a.isOverdue,
              isLate: sub?.isLate,
              score: sub?.score,
              maxScore: a.maxScore
            });
            const btnLabel =
              a.effectiveStatus === 'pending' || a.effectiveStatus === 'returned'
                ? 'Entregar trabajo'
                : 'Ver entrega';
            return `
              <article class="card assignment-card" style="border-top-color:${safeColor}">
                <div class="assignment-head">
                  <span class="subject-tag" style="background:${safeColor}">${escapeHtml(a.subjectName)}</span>
                  ${pill}
                </div>
                <div>
                  <div class="small-text muted" style="margin-bottom:3px;">${escapeHtml(a.topic)} · ${escapeHtml(a.teacherName)}</div>
                  <h3 class="assignment-title">${escapeHtml(a.title)}</h3>
                </div>
                <p class="assignment-desc">${escapeHtml(a.instructions || 'Consulta el detalle para revisar las indicaciones.')}</p>
                <div class="meta-inline-group">
                  <span class="meta-inline-item">${iconSvg('clock', { size: 13 })}<span>Límite: ${escapeHtml(formatDueText(a.dueAt))}</span></span>
                  <span class="meta-inline-item">${iconSvg('award', { size: 13 })}<span>${Number(a.maxScore)} pts</span></span>
                </div>
                <div class="assignment-footer">
                  <div class="meta-inline-group">
                    <span class="meta-inline-item">${iconSvg('paperclip', { size: 13 })}<span>${a.attachments.length} guía(s)</span></span>
                    <span class="meta-inline-item">${iconSvg('message', { size: 13 })}<span>${Number(a.commentsCount || 0)}</span></span>
                  </div>
                  <button type="button" class="btn primary small" data-open-assignment="${a.id}">${btnLabel}</button>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `
    }
  `;

  enhanceAllSelects(container);
  document.getElementById('cw-filter-subject').addEventListener('change', (e) => {
    stAsgSubject = e.target.value;
    loadStudentClassroom();
  });
  document.getElementById('cw-filter-status').addEventListener('change', (e) => {
    stAsgStatus = e.target.value;
    loadStudentClassroom();
  });
  container.querySelectorAll('[data-open-assignment]').forEach((btn) => {
    btn.addEventListener('click', () => openStudentAssignmentModal(Number(btn.dataset.openAssignment)));
  });
}

export async function openStudentAssignmentModal(assignmentId) {
  activeModalAssignmentId = assignmentId;
  const data = await apiFetch(`/api/classroom/assignments/${assignmentId}`);
  const asg = data.assignment;
  const sub = data.mySubmission;
  const comments = data.comments || [];
  const safeColor = sanitizeHexColor(asg.subjectColor);

  modalKeepAttachments = sub?.attachments ? [...sub.attachments] : [];
  modalNewAttachments = [];

  cwTitleEl.textContent = asg.title;
  cwSubEl.textContent = `${asg.subjectName} (${asg.subjectCode}) · ${asg.teacherName}`;

  cwLeftEl.innerHTML = `
    <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
      <span class="subject-tag" style="background:${safeColor}">${escapeHtml(asg.subjectName)}</span>
      <span class="chip-mini">${escapeHtml(asg.topic)}</span>
      <span class="chip-mini">${Number(asg.maxScore)} pts máx.</span>
    </div>
    <div class="meta-inline-group">
      <span class="meta-inline-item">${iconSvg('clock', { size: 14 })}<span>Entrega límite: <strong>${escapeHtml(formatDueText(asg.dueAt))}</strong></span></span>
      <span>·</span>
      <span>${asg.allowLate ? 'Admite envío tardío' : 'Cierre estricto en fecha límite'}</span>
    </div>
    <div class="cw-instructions-box">${escapeHtml(asg.instructions || 'Sin instrucciones adicionales.')}</div>
    ${
      asg.referenceUrl
        ? `<a href="${escapeHtml(asg.referenceUrl)}" target="_blank" rel="noopener noreferrer" class="btn ghost small" style="align-self:flex-start;">
             ${iconSvg('externalLink', { size: 13 })}<span>Abrir enlace de referencia</span>
           </a>`
        : ''
    }
    ${
      asg.attachments?.length
        ? `<div>
             <span class="field-caption">Material adjunto del docente</span>
             ${renderDownloadAttachmentList(asg.attachments)}
           </div>`
        : ''
    }
    <div class="comments-panel">
      <span class="field-caption" style="margin:0;">Comentarios privados con el docente</span>
      <div id="cw-comments-list" class="comments-list">${renderCommentsHtml(comments)}</div>
      <form id="cw-comment-form" class="comment-form-inline">
        <input type="text" id="cw-comment-text" placeholder="Escribe un comentario o duda sobre la entrega..." maxlength="2000" required />
        <button type="submit" class="btn secondary small">Enviar</button>
      </form>
    </div>
  `;

  bindDownloadButtons(cwLeftEl);

  const effStatus = !sub || sub.status === 'draft' ? 'pending' : sub.status;
  const isGraded = effStatus === 'graded';
  const isSubmitted = effStatus === 'submitted';
  const isLateNow = (data.nowLocal || '') > asg.dueAt;
  const blockedLate = !isSubmitted && !isGraded && isLateNow && !asg.allowLate;

  cwRightEl.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
      <strong style="font-size:0.96rem;">Tu trabajo</strong>
      ${statusPillHtml(effStatus, {
        isOverdue: (effStatus === 'pending' || effStatus === 'returned') && isLateNow,
        isLate: sub?.isLate,
        score: sub?.score,
        maxScore: asg.maxScore
      })}
    </div>

    ${
      sub && (sub.score !== null || sub.teacherFeedback)
        ? `<div class="cw-grade-card ${effStatus === 'returned' ? 'returned' : ''}">
             ${
               sub.score !== null
                 ? `<div class="cw-grade-score">${sub.score} / ${asg.maxScore} pts</div>`
                 : '<strong>Retroalimentación del docente</strong>'
             }
             ${sub.teacherFeedback ? `<p style="margin:6px 0 0; font-size:0.83rem; line-height:1.45;">${escapeHtml(sub.teacherFeedback)}</p>` : ''}
           </div>`
        : ''
    }

    <div id="cw-sub-alert" class="alert error hidden"></div>

    ${
      isGraded
        ? `<div>
             <span class="field-caption">Archivos enviados</span>
             ${sub?.attachments?.length ? renderDownloadAttachmentList(sub.attachments) : '<div class="small-text muted">Sin archivos adjuntos.</div>'}
             ${sub?.linkUrl ? `<div style="margin-top:8px;"><a href="${escapeHtml(sub.linkUrl)}" target="_blank" rel="noopener noreferrer" class="small-text">${escapeHtml(sub.linkUrl)}</a></div>` : ''}
             ${sub?.studentComment ? `<div class="task-notes" style="margin-top:8px;">${escapeHtml(sub.studentComment)}</div>` : ''}
           </div>`
        : `
      <div>
        <span class="field-caption">Archivos de tu entrega (máx. 5 archivos · 8 MB c/u)</span>
        <div id="cw-dropzone" class="upload-dropzone ${isSubmitted ? 'hidden' : ''}">
          <input type="file" id="cw-file-input" class="ui-sr-only" multiple />
          <button type="button" id="cw-pick-btn" class="btn ghost small">
            ${iconSvg('upload', { size: 14 })}<span>Subir archivo</span>
          </button>
          <span class="small-text muted">o arrastra aquí</span>
        </div>
        <div id="cw-files-list"></div>
      </div>

      <label>
        Enlace externo (opcional)
        <input type="url" id="cw-link-input" value="${escapeHtml(sub?.linkUrl || '')}" placeholder="https://..." ${isSubmitted ? 'disabled' : ''} />
      </label>

      <label>
        Nota de entrega (opcional)
        <textarea id="cw-note-input" rows="2" placeholder="Describe brevemente tu trabajo..." ${isSubmitted ? 'disabled' : ''}>${escapeHtml(sub?.studentComment || '')}</textarea>
      </label>

      ${
        blockedLate
          ? '<div class="alert error" style="margin:0;">El plazo de entrega venció y esta actividad no admite envíos tardíos.</div>'
          : isSubmitted
            ? `<button type="button" id="cw-unsubmit-btn" class="btn secondary full">Anular entrega para editar</button>`
            : `<button type="button" id="cw-submit-btn" class="btn primary full">${effStatus === 'returned' ? 'Volver a entregar trabajo' : 'Entregar trabajo'}</button>`
      }
    `
    }
  `;

  bindDownloadButtons(cwRightEl);

  const filesListEl = document.getElementById('cw-files-list');
  function syncModalFiles() {
    if (!filesListEl) return;
    if (isSubmitted) {
      filesListEl.innerHTML = renderDownloadAttachmentList(modalKeepAttachments) || '<div class="small-text muted">Sin archivos adjuntos.</div>';
      bindDownloadButtons(filesListEl);
      return;
    }
    renderEditableFileList(filesListEl, modalKeepAttachments, modalNewAttachments, (id, kind) => {
      if (kind === 'keep') {
        modalKeepAttachments = modalKeepAttachments.filter((a) => a.id !== id);
      } else {
        modalNewAttachments = modalNewAttachments.filter((a) => a.id !== id);
        discardStagedAttachmentQuietly(id);
      }
      syncModalFiles();
    });
  }
  syncModalFiles();

  if (!isGraded && !isSubmitted) {
    wireDropzone(
      document.getElementById('cw-dropzone'),
      document.getElementById('cw-file-input'),
      document.getElementById('cw-pick-btn'),
      async (files) => {
        const alertEl = document.getElementById('cw-sub-alert');
        alertEl.classList.add('hidden');
        for (const f of files) {
          if (modalKeepAttachments.length + modalNewAttachments.length >= MAX_FILES) {
            alertEl.textContent = 'Máximo 5 archivos por entrega.';
            alertEl.classList.remove('hidden');
            break;
          }
          try {
            const uploaded = await uploadSingleFile(f);
            modalNewAttachments.push(uploaded);
            syncModalFiles();
          } catch (err) {
            alertEl.textContent = err.message;
            alertEl.classList.remove('hidden');
          }
        }
      }
    );
  }

  const submitBtn = document.getElementById('cw-submit-btn');
  submitBtn?.addEventListener('click', () =>
    withButtonLoading(submitBtn, async () => {
      const alertEl = document.getElementById('cw-sub-alert');
      alertEl.classList.add('hidden');
      try {
        const res = await apiFetch(`/api/classroom/assignments/${assignmentId}/submit`, {
          method: 'POST',
          body: {
            studentComment: document.getElementById('cw-note-input')?.value || '',
            linkUrl: document.getElementById('cw-link-input')?.value || '',
            attachmentIds: modalNewAttachments.map((a) => a.id),
            keepAttachmentIds: modalKeepAttachments.map((a) => a.id)
          }
        });
        await refreshStreakWidget();
        showToast({
          title: 'Trabajo entregado',
          body:
            res.pointsDelta > 0
              ? `Entrega registrada a tiempo (+${res.pointsDelta} puntos de racha).`
              : 'Tu trabajo fue enviado correctamente.',
          variant: 'success',
          icon: 'checkCircle',
          autoCloseMs: 6000
        });
        await openStudentAssignmentModal(assignmentId);
        await loadStudentClassroom();
        onClassroomSubmissionChanged();
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.classList.remove('hidden');
      }
    })
  );

  const unsubmitBtn = document.getElementById('cw-unsubmit-btn');
  unsubmitBtn?.addEventListener('click', () =>
    withButtonLoading(unsubmitBtn, async () => {
      const alertEl = document.getElementById('cw-sub-alert');
      alertEl.classList.add('hidden');
      try {
        await apiFetch(`/api/classroom/assignments/${assignmentId}/unsubmit`, { method: 'POST' });
        await refreshStreakWidget();
        await openStudentAssignmentModal(assignmentId);
        await loadStudentClassroom();
        onClassroomSubmissionChanged();
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.classList.remove('hidden');
      }
    })
  );

  const cwCommentForm = document.getElementById('cw-comment-form');
  cwCommentForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('cw-comment-text');
    const text = input.value.trim();
    if (!text) return;
    const cmtBtn = cwCommentForm.querySelector('button[type="submit"]');
    await withButtonLoading(cmtBtn, async () => {
      try {
        const res = await apiFetch(`/api/classroom/assignments/${assignmentId}/comments`, {
          method: 'POST',
          body: { content: text }
        });
        input.value = '';
        comments.push(res.comment);
        const listEl = document.getElementById('cw-comments-list');
        listEl.innerHTML = renderCommentsHtml(comments);
        listEl.scrollTop = listEl.scrollHeight;
      } catch (err) {
        showToast({ title: 'No se pudo enviar comentario', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });

  openModal(cwModal);
}

export async function loadStudentStream() {
  const container = studentSections.stream;
  if (!container) return;

  const params = new URLSearchParams();
  if (stStreamSubject && stStreamSubject !== 'ALL') params.set('subjectId', stStreamSubject);

  const annRes = await apiFetch(`/api/classroom/announcements?${params.toString()}`);
  const announcements = annRes.announcements || [];
  const subjects = annRes.subjects || [];

  container.innerHTML = `
    <div class="card classroom-toolbar">
      <div>
        <strong style="font-size:0.96rem;">Tablón de avisos y material</strong>
        <div class="small-text muted">Publicaciones de tus docentes por asignatura</div>
      </div>
      <select id="st-stream-subject" data-select-icon="book" aria-label="Filtrar avisos por asignatura">
        <option value="ALL">Todas las asignaturas</option>
        ${subjects
          .map(
            (s) =>
              `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}" ${String(s.id) === String(stStreamSubject) ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
          )
          .join('')}
      </select>
    </div>

    ${
      announcements.length === 0
        ? '<div class="empty-state">No hay avisos publicados en el tablón para esta selección.</div>'
        : `
      <div class="stream-stack">
        ${announcements
          .map((ann) => {
            const safeColor = sanitizeHexColor(ann.subjectColor);
            return `
              <article class="card announcement-card ${ann.pinned ? 'pinned' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                  <div>
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:5px;">
                      <span class="subject-tag" style="background:${safeColor}">${escapeHtml(ann.subjectName)}</span>
                      ${ann.pinned ? '<span class="chip-mini">Fijado</span>' : ''}
                    </div>
                    <h3 style="margin:0; font-size:1.02rem;">${escapeHtml(ann.title)}</h3>
                    <div class="small-text muted">${escapeHtml(ann.teacherName)} · ${escapeHtml(String(ann.createdAt).slice(0, 16).replace('T', ' '))}</div>
                  </div>
                </div>
                <div class="announcement-body">${escapeHtml(ann.content)}</div>
                ${renderDownloadAttachmentList(ann.attachments)}
                <div class="comments-panel">
                  <div class="comments-list">${renderCommentsHtml(ann.comments)}</div>
                  <form class="comment-form-inline" data-ann-comment-form="${ann.id}">
                    <input type="text" placeholder="Añadir un comentario en clase..." maxlength="1500" required />
                    <button type="submit" class="btn secondary small">Comentar</button>
                  </form>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `
    }
  `;

  enhanceAllSelects(container);
  bindDownloadButtons(container);

  document.getElementById('st-stream-subject').addEventListener('change', (e) => {
    stStreamSubject = e.target.value;
    loadStudentStream();
  });

  container.querySelectorAll('[data-ann-comment-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const annId = Number(form.dataset.annCommentForm);
      const input = form.querySelector('input');
      const text = input.value.trim();
      if (!text) return;
      const cmtBtn = form.querySelector('button[type="submit"]');
      await withButtonLoading(cmtBtn, async () => {
        try {
          await apiFetch(`/api/classroom/announcements/${annId}/comments`, {
            method: 'POST',
            body: { content: text }
          });
          input.value = '';
          await loadStudentStream();
        } catch (err) {
          showToast({ title: 'Error al publicar comentario', body: err.message, variant: 'danger', autoCloseMs: 6000 });
        }
      });
    });
  });
}

export async function loadStudentGrades() {
  const container = studentSections.grades;
  if (!container) return;

  const data = await apiFetch('/api/classroom/gradebook');
  const summary = data.summary || {};
  const items = data.items || [];

  container.innerHTML = `
    <div class="kpi-strip">
      <div class="card kpi-card">
        <span class="kpi-label">Promedio general</span>
        <strong class="kpi-value">${summary.averagePercent !== null && summary.averagePercent !== undefined ? `${summary.averagePercent}%` : '—'}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">Actividades calificadas</span>
        <strong class="kpi-value">${Number(summary.gradedCount ?? 0)} / ${Number(summary.totalAssignments ?? 0)}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">En revisión</span>
        <strong class="kpi-value">${Number(summary.submittedCount ?? 0)}</strong>
      </div>
      <div class="card kpi-card">
        <span class="kpi-label">Pendientes</span>
        <strong class="kpi-value">${Number(summary.pendingCount ?? 0)}</strong>
      </div>
    </div>

    ${
      items.length === 0
        ? '<div class="empty-state">Aún no hay actividades registradas en tus asignaturas.</div>'
        : `
      <div class="table-scroll">
        <table class="gradebook-table">
          <thead>
            <tr>
              <th>Actividad</th>
              <th>Asignatura</th>
              <th>Estado</th>
              <th>Calificación</th>
              <th>Retroalimentación del docente</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((it) => {
                const safeColor = sanitizeHexColor(it.subjectColor);
                const pill = statusPillHtml(it.status, {
                  isLate: it.isLate,
                  score: it.score,
                  maxScore: it.maxScore
                });
                const scoreText =
                  it.score !== null && it.score !== undefined
                    ? `<strong>${it.score}</strong> / ${it.maxScore} (${it.percent}%)`
                    : `<span class="muted">— / ${it.maxScore}</span>`;
                return `
                  <tr>
                    <td>
                      <button type="button" class="mini-action" style="border:none; background:transparent; padding:0; font-size:0.84rem; color:var(--text);" data-open-grade-asg="${it.assignmentId}">
                        ${escapeHtml(it.title)}
                      </button>
                      <div class="small-text muted">Límite: ${escapeHtml(formatDueText(it.dueAt))}</div>
                    </td>
                    <td><span class="subject-tag" style="background:${safeColor}">${escapeHtml(it.subjectName)}</span></td>
                    <td>${pill}</td>
                    <td style="font-variant-numeric:tabular-nums;">${scoreText}</td>
                    <td class="small-text">${it.teacherFeedback ? escapeHtml(it.teacherFeedback) : '<span class="muted">Sin observaciones</span>'}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `
    }
  `;

  container.querySelectorAll('[data-open-grade-asg]').forEach((btn) => {
    btn.addEventListener('click', () => openStudentAssignmentModal(Number(btn.dataset.openGradeAsg)));
  });
}

// =====================================================================
// SECCIÓN DOCENTE: ACTIVIDADES, REVISIÓN, CALIFICAR, TABLÓN Y LIBRO
// =====================================================================
export async function loadTeacherAssignments() {
  activeTeacherClassroomTab = 'assignments';
  const [subRes, grpRes] = await Promise.all([
    apiFetch('/api/teacher/subjects'),
    apiFetch('/api/teacher/groups')
  ]);
  tCachedSubjects = subRes.subjects || [];
  const groups = grpRes.groups || [];

  const params = new URLSearchParams();
  if (tSelectedGroup !== 'ALL') params.set('groupId', tSelectedGroup);
  if (tSelectedSubject !== 'ALL') params.set('subjectId', tSelectedSubject);

  const asgRes = await apiFetch(`/api/classroom/assignments?${params.toString()}`);
  const assignments = asgRes.assignments || [];

  if (assignments.length > 0 && (!tSelectedAsgId || !assignments.some((a) => a.id === tSelectedAsgId))) {
    tSelectedAsgId = assignments[0].id;
    tSelectedRosterStudentId = null;
  } else if (assignments.length === 0) {
    tSelectedAsgId = null;
  }

  let detail = null;
  if (tSelectedAsgId) {
    detail = await apiFetch(`/api/classroom/assignments/${tSelectedAsgId}`);
  }

  teacherAssignmentsTab.innerHTML = `
    <div class="card classroom-toolbar">
      <div class="toolbar-filters">
        <select id="t-filter-group" data-select-icon="users" aria-label="Filtrar por grupo">
          <option value="ALL">Todos los grupos</option>
          ${groups
            .map(
              (g) =>
                `<option value="${g.id}" ${String(g.id) === String(tSelectedGroup) ? 'selected' : ''}>Grupo ${escapeHtml(g.name)}</option>`
            )
            .join('')}
        </select>
        <select id="t-filter-subject" data-select-icon="book" aria-label="Filtrar por materia">
          <option value="ALL">Todas las asignaturas</option>
          ${tCachedSubjects
            .map(
              (s) =>
                `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}" ${String(s.id) === String(tSelectedSubject) ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.groupName)})</option>`
            )
            .join('')}
        </select>
      </div>
      <button type="button" id="t-new-asg-btn" class="btn primary">
        ${iconSvg('plus', { size: 15 })}<span>Nueva actividad</span>
      </button>
    </div>

    ${
      assignments.length === 0
        ? '<div class="empty-state">No hay actividades publicadas para esta selección. Crea una nueva actividad con el botón superior.</div>'
        : `
      <div class="teacher-classroom-split">
        <div class="teacher-asg-list">
          ${assignments
            .map((a) => {
              const safeColor = sanitizeHexColor(a.subjectColor);
              const active = a.id === tSelectedAsgId ? 'active' : '';
              return `
                <button type="button" class="teacher-asg-item ${active}" style="border-left-color:${safeColor}" data-t-asg-id="${a.id}">
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:6px;">
                    <span class="subject-tag" style="background:${safeColor}">${escapeHtml(a.subjectName)}</span>
                    <span class="chip-mini">Grupo ${escapeHtml(a.groupName)}</span>
                  </div>
                  <strong style="display:block; font-size:0.93rem; margin-bottom:4px;">${escapeHtml(a.title)}</strong>
                  <div class="small-text muted">Límite: ${escapeHtml(formatDueText(a.dueAt))} · ${Number(a.maxScore)} pts</div>
                  <div class="meta-inline-group" style="margin-top:8px;">
                    <span>Entregadas: <strong>${Number(a.submittedCount)}/${Number(a.enrolledCount)}</strong></span>
                    <span>Por calificar: <strong>${Number(a.pendingReviewCount)}</strong></span>
                    <span>Calificadas: <strong>${Number(a.gradedCount)}</strong></span>
                  </div>
                </button>
              `;
            })
            .join('')}
        </div>

        <div class="card teacher-review-card" id="teacher-review-stage"></div>
      </div>
    `
    }
  `;

  enhanceAllSelects(teacherAssignmentsTab);

  document.getElementById('t-filter-group').addEventListener('change', (e) => {
    tSelectedGroup = e.target.value;
    loadTeacherAssignments();
  });
  document.getElementById('t-filter-subject').addEventListener('change', (e) => {
    tSelectedSubject = e.target.value;
    loadTeacherAssignments();
  });
  document.getElementById('t-new-asg-btn').addEventListener('click', () => openTeacherAssignmentModal());

  teacherAssignmentsTab.querySelectorAll('[data-t-asg-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tSelectedAsgId = Number(btn.dataset.tAsgId);
      tSelectedRosterStudentId = null;
      loadTeacherAssignments();
    });
  });

  if (detail) {
    renderTeacherReviewPanel(detail);
  }
}

function renderTeacherReviewPanel(detail) {
  const stage = document.getElementById('teacher-review-stage');
  if (!stage) return;

  const asg = detail.assignment;
  const roster = detail.roster || [];
  const safeColor = sanitizeHexColor(asg.subjectColor);

  if (
    roster.length > 0 &&
    (!tSelectedRosterStudentId || !roster.some((r) => r.student.id === tSelectedRosterStudentId))
  ) {
    const firstSubmitted = roster.find((r) => r.effectiveStatus === 'submitted');
    tSelectedRosterStudentId = (firstSubmitted || roster[0]).student.id;
  }

  const selectedEntry = roster.find((r) => r.student.id === tSelectedRosterStudentId) || null;

  stage.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap; border-bottom:1px solid var(--border); padding-bottom:14px;">
      <div>
        <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:5px;">
          <span class="subject-tag" style="background:${safeColor}">${escapeHtml(asg.subjectName)}</span>
          <span class="chip-mini">Grupo ${escapeHtml(asg.groupName)}</span>
          <span class="chip-mini">${Number(asg.maxScore)} pts máx.</span>
        </div>
        <h3 style="margin:0; font-size:1.12rem;">${escapeHtml(asg.title)}</h3>
        <div class="small-text muted" style="margin-top:3px;">Fecha límite: ${escapeHtml(formatDueText(asg.dueAt))} · ${escapeHtml(asg.topic)}</div>
      </div>
      <div style="display:flex; gap:6px;">
        <button type="button" id="t-edit-asg-btn" class="btn ghost small">${iconSvg('edit', { size: 13 })}<span>Editar</span></button>
        <button type="button" id="t-del-asg-btn" class="btn ghost small" style="color:var(--danger);">${iconSvg('trash', { size: 13 })}<span>Eliminar</span></button>
      </div>
    </div>

    ${asg.instructions ? `<div class="cw-instructions-box" style="margin-top:12px;">${escapeHtml(asg.instructions)}</div>` : ''}
    ${renderDownloadAttachmentList(asg.attachments)}

    <div class="roster-split">
      <div class="roster-list">
        <div class="small-text muted" style="margin-bottom:4px; font-weight:600;">Estudiantes (${roster.length})</div>
        ${
          roster.length === 0
            ? '<div class="small-text muted">No hay alumnos inscritos en este grupo.</div>'
            : roster
                .map((r) => {
                  const active = r.student.id === tSelectedRosterStudentId ? 'active' : '';
                  const sub = r.submission;
                  return `
                    <button type="button" class="roster-btn ${active}" data-roster-student="${r.student.id}">
                      <strong style="font-size:0.84rem;">${escapeHtml(r.student.name)}</strong>
                      ${statusPillHtml(r.effectiveStatus, {
                        isLate: sub?.isLate,
                        score: sub?.score,
                        maxScore: asg.maxScore
                      })}
                    </button>
                  `;
                })
                .join('')
        }
      </div>

      <div id="teacher-student-grade-panel"></div>
    </div>
  `;

  bindDownloadButtons(stage);

  document.getElementById('t-edit-asg-btn')?.addEventListener('click', () => openTeacherAssignmentModal(asg));
  document.getElementById('t-del-asg-btn')?.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Eliminar actividad de clase',
      message: `¿Deseas eliminar "${asg.title}"? Se borrarán permanentemente las entregas, archivos adjuntos y calificaciones asociadas.`,
      confirmLabel: 'Eliminar actividad',
      variant: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/classroom/assignments/${asg.id}`, { method: 'DELETE' });
      tSelectedAsgId = null;
      showToast({ title: 'Actividad eliminada', body: `"${asg.title}" fue eliminada.`, variant: 'info', autoCloseMs: 5000 });
      await loadTeacherAssignments();
    } catch (err) {
      showToast({ title: 'No se pudo eliminar la actividad', body: err.message, variant: 'danger', autoCloseMs: 6000 });
    }
  });

  stage.querySelectorAll('[data-roster-student]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tSelectedRosterStudentId = Number(btn.dataset.rosterStudent);
      renderTeacherReviewPanel(detail);
    });
  });

  const gradePanel = document.getElementById('teacher-student-grade-panel');
  if (!selectedEntry) {
    gradePanel.innerHTML = '<div class="empty-state">Selecciona un estudiante para revisar y calificar su entrega.</div>';
    return;
  }

  const st = selectedEntry.student;
  const sub = selectedEntry.submission;
  const comments = selectedEntry.comments || [];

  gradePanel.innerHTML = `
    <div class="grade-panel-box">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <div>
          <strong style="font-size:0.96rem;">${escapeHtml(st.name)}</strong>
          <div class="small-text muted">${escapeHtml(st.email)}</div>
        </div>
        ${statusPillHtml(selectedEntry.effectiveStatus, {
          isLate: sub?.isLate,
          score: sub?.score,
          maxScore: asg.maxScore
        })}
      </div>

      ${
        sub && (sub.attachments?.length || sub.studentComment || sub.linkUrl || sub.submittedAt)
          ? `
        <div style="background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:12px;">
          <div class="small-text muted" style="margin-bottom:6px;">
            ${sub.submittedAt ? `Enviado: ${escapeHtml(formatDueText(sub.submittedAt))}${sub.isLate ? ' (con retraso)' : ''}` : 'Sin envío final'}
          </div>
          ${sub.studentComment ? `<div class="small-text" style="margin-bottom:8px;">${escapeHtml(sub.studentComment)}</div>` : ''}
          ${
            sub.linkUrl
              ? `<div style="margin-bottom:8px;">
                   <a href="${escapeHtml(sub.linkUrl)}" target="_blank" rel="noopener noreferrer" class="btn ghost small">
                     ${iconSvg('externalLink', { size: 13 })}<span>Abrir enlace entregado</span>
                   </a>
                 </div>`
              : ''
          }
          ${sub.attachments?.length ? renderDownloadAttachmentList(sub.attachments) : '<div class="small-text muted">Sin archivos adjuntos en esta entrega.</div>'}
        </div>
      `
          : '<div class="small-text muted" style="padding:8px 0;">El estudiante aún no ha subido archivos ni entregado su trabajo.</div>'
      }

      <div id="t-grade-alert" class="alert hidden" style="margin:0;"></div>

      <div class="form-row-2">
        <label>
          Calificación (0 – ${Number(asg.maxScore)} pts)
          <input type="number" id="t-score-input" min="0" max="${Number(asg.maxScore)}" step="0.5" value="${sub?.score !== null && sub?.score !== undefined ? sub.score : ''}" placeholder="Ej. 95" />
        </label>
        <div style="display:flex; align-items:end; gap:8px;">
          <button type="button" id="t-grade-save-btn" class="btn primary full">Calificar</button>
          <button type="button" id="t-grade-return-btn" class="btn secondary">Devolver</button>
        </div>
      </div>

      <label>
        Retroalimentación para el estudiante
        <textarea id="t-feedback-input" rows="2" maxlength="4000" placeholder="Comentarios de evaluación, fortalezas o aspectos a corregir...">${escapeHtml(sub?.teacherFeedback || '')}</textarea>
      </label>

      <div class="comments-panel">
        <span class="field-caption" style="margin:0;">Comentarios de la entrega</span>
        <div id="t-sub-comments-list" class="comments-list">${renderCommentsHtml(comments)}</div>
        <form id="t-sub-comment-form" class="comment-form-inline">
          <input type="text" id="t-sub-comment-text" placeholder="Responder al estudiante..." maxlength="2000" required />
          <button type="submit" class="btn secondary small">Enviar</button>
        </form>
      </div>
    </div>
  `;

  bindDownloadButtons(gradePanel);

  async function submitEvaluation(action) {
    const alertEl = document.getElementById('t-grade-alert');
    alertEl.classList.add('hidden');
    try {
      const scoreVal = document.getElementById('t-score-input').value;
      await apiFetch(`/api/classroom/assignments/${asg.id}/grade`, {
        method: 'POST',
        body: {
          studentId: st.id,
          score: scoreVal === '' ? null : Number(scoreVal),
          teacherFeedback: document.getElementById('t-feedback-input').value,
          action
        }
      });
      showToast({
        title: action === 'return' ? 'Entrega devuelta' : 'Calificación guardada',
        body: `Evaluación registrada para ${st.name}.`,
        variant: 'success',
        icon: 'award',
        autoCloseMs: 5000
      });
      await loadTeacherAssignments();
    } catch (err) {
      alertEl.className = 'alert error';
      alertEl.textContent = err.message;
      alertEl.classList.remove('hidden');
    }
  }

  const gradeSaveBtn = document.getElementById('t-grade-save-btn');
  const gradeReturnBtn = document.getElementById('t-grade-return-btn');
  gradeSaveBtn.addEventListener('click', () => withButtonLoading(gradeSaveBtn, () => submitEvaluation('grade')));
  gradeReturnBtn.addEventListener('click', () => withButtonLoading(gradeReturnBtn, () => submitEvaluation('return')));

  const subCmtForm = document.getElementById('t-sub-comment-form');
  subCmtForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('t-sub-comment-text');
    const text = input.value.trim();
    if (!text) return;
    const cmtBtn = subCmtForm.querySelector('button[type="submit"]');
    await withButtonLoading(cmtBtn, async () => {
      try {
        const res = await apiFetch(`/api/classroom/assignments/${asg.id}/comments`, {
          method: 'POST',
          body: { studentId: st.id, content: text }
        });
        input.value = '';
        comments.push(res.comment);
        const listEl = document.getElementById('t-sub-comments-list');
        listEl.innerHTML = renderCommentsHtml(comments);
        listEl.scrollTop = listEl.scrollHeight;
      } catch (err) {
        showToast({ title: 'Error al enviar comentario', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });
}

function syncTeacherModalFiles() {
  renderEditableFileList(taFilesList, taKeepAttachments, taNewAttachments, (id, kind) => {
    if (kind === 'keep') {
      taKeepAttachments = taKeepAttachments.filter((a) => a.id !== id);
    } else {
      taNewAttachments = taNewAttachments.filter((a) => a.id !== id);
      discardStagedAttachmentQuietly(id);
    }
    syncTeacherModalFiles();
  });
}

async function openTeacherAssignmentModal(asg = null) {
  taError.classList.add('hidden');
  if (tCachedSubjects.length === 0) {
    const subRes = await apiFetch('/api/teacher/subjects');
    tCachedSubjects = subRes.subjects || [];
  }

  taSubject.innerHTML = tCachedSubjects
    .map(
      (s) =>
        `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}">${escapeHtml(s.name)} — Grupo ${escapeHtml(s.groupName)}</option>`
    )
    .join('');

  if (asg) {
    taModalTitle.textContent = 'Editar actividad de clase';
    taSubmitBtn.textContent = 'Guardar cambios';
    taEditId.value = String(asg.id);
    taSubject.value = String(asg.subjectId);
    taSubject.disabled = true;
    taTopic.value = asg.topic || 'General';
    taTitle.value = asg.title || '';
    taDue.value = asg.dueAt || '';
    taMaxScore.value = String(asg.maxScore ?? 100);
    taRefUrl.value = asg.referenceUrl || '';
    taAllowLate.checked = Boolean(asg.allowLate);
    taInstructions.value = asg.instructions || '';
    taKeepAttachments = [...(asg.attachments || [])];
    taNewAttachments = [];
  } else {
    taModalTitle.textContent = 'Nueva actividad de clase';
    taSubmitBtn.textContent = 'Publicar actividad';
    taEditId.value = '';
    const preferredSubject =
      (tSelectedSubject !== 'ALL' &&
        tCachedSubjects.find((s) => String(s.id) === String(tSelectedSubject))) ||
      (tSelectedGroup !== 'ALL' &&
        tCachedSubjects.find((s) => String(s.groupId) === String(tSelectedGroup))) ||
      tCachedSubjects[0];
    if (preferredSubject) taSubject.value = String(preferredSubject.id);
    taSubject.disabled = false;
    taTopic.value = 'General';
    taTitle.value = '';
    taDue.value = getSmartDefaultDueAt();
    taMaxScore.value = '100';
    taRefUrl.value = '';
    taAllowLate.checked = true;
    taInstructions.value = '';
    taKeepAttachments = [];
    taNewAttachments = [];
  }

  enhanceAllSelects(taModal);
  syncTeacherModalFiles();
  openModal(taModal);
  taTitle.focus();
}

export async function loadTeacherStream() {
  activeTeacherClassroomTab = 'stream';
  if (tCachedSubjects.length === 0) {
    const subRes = await apiFetch('/api/teacher/subjects');
    tCachedSubjects = subRes.subjects || [];
  }

  const params = new URLSearchParams();
  if (tStreamSubject !== 'ALL') params.set('subjectId', tStreamSubject);
  const annRes = await apiFetch(`/api/classroom/announcements?${params.toString()}`);
  const announcements = annRes.announcements || [];

  teacherStreamTab.innerHTML = `
    <div class="card" style="padding:18px 20px; margin-bottom:16px;">
      <h3 style="margin:0 0 12px; font-size:1rem;">Publicar aviso en el tablón de clase</h3>
      <div id="t-ann-alert" class="alert error hidden"></div>
      <form id="t-ann-form" class="stack-md">
        <div class="form-row-2">
          <label>
            Asignatura y grupo *
            <select id="t-ann-subject" required>
              ${tCachedSubjects
                .map(
                  (s) =>
                    `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}">${escapeHtml(s.name)} — Grupo ${escapeHtml(s.groupName)}</option>`
                )
                .join('')}
            </select>
          </label>
          <label>
            Título del aviso *
            <input type="text" id="t-ann-title" required maxlength="180" placeholder="Ej. Material de apoyo para el examen parcial" />
          </label>
        </div>
        <label>
          Mensaje para el grupo *
          <textarea id="t-ann-content" rows="2" required maxlength="4000" placeholder="Comparte indicaciones, enlaces o recordatorios..."></textarea>
        </label>
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap;">
            <input type="file" id="t-ann-file-input" class="ui-sr-only" multiple />
            <button type="button" id="t-ann-pick-btn" class="btn ghost small">
              ${iconSvg('paperclip', { size: 14 })}<span>Adjuntar material</span>
            </button>
            <label class="inline-check-label" style="height:auto;">
              <input type="checkbox" id="t-ann-pinned" class="task-check" />
              <span>Fijar al inicio</span>
            </label>
          </div>
          <button type="submit" class="btn primary">Publicar aviso</button>
        </div>
        <div id="t-ann-files-list"></div>
      </form>
    </div>

    <div class="card classroom-toolbar">
      <strong>Avisos publicados (${announcements.length})</strong>
      <select id="t-stream-filter-subject" data-select-icon="book" aria-label="Filtrar avisos por materia">
        <option value="ALL">Todas mis asignaturas</option>
        ${tCachedSubjects
          .map(
            (s) =>
              `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}" ${String(s.id) === String(tStreamSubject) ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.groupName)})</option>`
          )
          .join('')}
      </select>
    </div>

    ${
      announcements.length === 0
        ? '<div class="empty-state">No hay avisos publicados para esta selección.</div>'
        : `
      <div class="stream-stack">
        ${announcements
          .map((ann) => {
            const safeColor = sanitizeHexColor(ann.subjectColor);
            return `
              <article class="card announcement-card ${ann.pinned ? 'pinned' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
                  <div>
                    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:5px;">
                      <span class="subject-tag" style="background:${safeColor}">${escapeHtml(ann.subjectName)}</span>
                      <span class="chip-mini">Grupo ${escapeHtml(ann.groupName)}</span>
                      ${ann.pinned ? '<span class="chip-mini">Fijado</span>' : ''}
                    </div>
                    <h3 style="margin:0; font-size:1rem;">${escapeHtml(ann.title)}</h3>
                    <div class="small-text muted">${escapeHtml(String(ann.createdAt).slice(0, 16).replace('T', ' '))}</div>
                  </div>
                  <button type="button" class="mini-action del" data-del-ann="${ann.id}">
                    ${iconSvg('trash', { size: 12 })}<span>Eliminar</span>
                  </button>
                </div>
                <div class="announcement-body">${escapeHtml(ann.content)}</div>
                ${renderDownloadAttachmentList(ann.attachments)}
                <div class="comments-panel">
                  <div class="comments-list">${renderCommentsHtml(ann.comments)}</div>
                  <form class="comment-form-inline" data-t-ann-comment="${ann.id}">
                    <input type="text" placeholder="Responder al grupo..." maxlength="1500" required />
                    <button type="submit" class="btn secondary small">Responder</button>
                  </form>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `
    }
  `;

  enhanceAllSelects(teacherStreamTab);
  bindDownloadButtons(teacherStreamTab);

  const annFilesList = document.getElementById('t-ann-files-list');
  function syncAnnFiles() {
    renderEditableFileList(annFilesList, [], annStagedAttachments, (id) => {
      annStagedAttachments = annStagedAttachments.filter((a) => a.id !== id);
      discardStagedAttachmentQuietly(id);
      syncAnnFiles();
    });
  }
  syncAnnFiles();

  const annFileInput = document.getElementById('t-ann-file-input');
  const annPickBtn = document.getElementById('t-ann-pick-btn');
  annPickBtn.addEventListener('click', () => annFileInput.click());
  annFileInput.addEventListener('change', async () => {
    const files = Array.from(annFileInput.files || []);
    annFileInput.value = '';
    const alertBox = document.getElementById('t-ann-alert');
    alertBox.classList.add('hidden');
    await withButtonLoading(annPickBtn, async () => {
      for (const f of files) {
        if (annStagedAttachments.length >= MAX_FILES) {
          alertBox.textContent = 'Máximo 5 archivos adjuntos por aviso.';
          alertBox.classList.remove('hidden');
          break;
        }
        try {
          const up = await uploadSingleFile(f);
          annStagedAttachments.push(up);
          syncAnnFiles();
        } catch (err) {
          alertBox.textContent = err.message;
          alertBox.classList.remove('hidden');
        }
      }
    });
  });

  const annForm = document.getElementById('t-ann-form');
  annForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById('t-ann-alert');
    alertBox.classList.add('hidden');
    const submitBtn = annForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        const res = await apiFetch('/api/classroom/announcements', {
          method: 'POST',
          body: {
            subjectId: Number(document.getElementById('t-ann-subject').value),
            title: document.getElementById('t-ann-title').value,
            content: document.getElementById('t-ann-content').value,
            pinned: document.getElementById('t-ann-pinned').checked,
            attachmentIds: annStagedAttachments.map((a) => a.id)
          }
        });
        annStagedAttachments = [];
        if (tStreamSubject !== 'ALL' && String(res.announcement?.subjectId) !== String(tStreamSubject)) {
          tStreamSubject = 'ALL';
        }
        showToast({
          title: 'Aviso publicado',
          body: `Publicado en ${res.announcement?.subjectName || 'la asignatura'} (Grupo ${res.announcement?.groupName || ''}).`,
          variant: 'success',
          icon: 'megaphone',
          autoCloseMs: 5000
        });
        await loadTeacherStream();
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.classList.remove('hidden');
      }
    });
  });

  document.getElementById('t-stream-filter-subject').addEventListener('change', (e) => {
    tStreamSubject = e.target.value;
    loadTeacherStream();
  });

  teacherStreamTab.querySelectorAll('[data-del-ann]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const annId = Number(btn.dataset.delAnn);
      const ok = await confirmAction({
        title: 'Eliminar aviso del tablón',
        message: '¿Deseas eliminar permanentemente este aviso y todos sus comentarios?',
        confirmLabel: 'Eliminar aviso',
        variant: 'danger'
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/classroom/announcements/${annId}`, { method: 'DELETE' });
        await loadTeacherStream();
      } catch (err) {
        showToast({ title: 'Error al eliminar aviso', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });

  teacherStreamTab.querySelectorAll('[data-t-ann-comment]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const annId = Number(form.dataset.tAnnComment);
      const input = form.querySelector('input');
      const text = input.value.trim();
      if (!text) return;
      const cmtBtn = form.querySelector('button[type="submit"]');
      await withButtonLoading(cmtBtn, async () => {
        try {
          await apiFetch(`/api/classroom/announcements/${annId}/comments`, {
            method: 'POST',
            body: { content: text }
          });
          input.value = '';
          await loadTeacherStream();
        } catch (err) {
          showToast({ title: 'Error al responder en tablón', body: err.message, variant: 'danger', autoCloseMs: 6000 });
        }
      });
    });
  });
}

function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@]/.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
}

export async function loadTeacherGradebook() {
  activeTeacherClassroomTab = 'gradebook';
  const query = tGradebookGroupId ? `?groupId=${tGradebookGroupId}` : '';
  const data = await apiFetch(`/api/classroom/gradebook${query}`);
  const groups = data.groups || [];
  tGradebookGroupId = data.selectedGroupId;
  const assignments = data.assignments || [];
  const rows = data.rows || [];

  teacherGradebookTab.innerHTML = `
    <div class="card classroom-toolbar">
      <div class="toolbar-filters">
        <select id="t-gb-group" data-select-icon="users" aria-label="Seleccionar grupo">
          ${groups
            .map(
              (g) =>
                `<option value="${g.id}" ${g.id === tGradebookGroupId ? 'selected' : ''}>Grupo ${escapeHtml(g.name)}</option>`
            )
            .join('')}
        </select>
        <span class="small-text muted">${rows.length} estudiantes · ${assignments.length} actividades</span>
      </div>
      <button type="button" id="t-gb-export-csv" class="btn secondary small" ${rows.length === 0 ? 'disabled' : ''}>
        ${iconSvg('download', { size: 14 })}<span>Exportar CSV</span>
      </button>
    </div>

    ${
      rows.length === 0 || assignments.length === 0
        ? '<div class="empty-state">No hay suficientes actividades o estudiantes en este grupo para mostrar el libro de calificaciones.</div>'
        : `
      <div class="table-scroll">
        <table class="gradebook-table">
          <thead>
            <tr>
              <th>Estudiante</th>
              ${assignments
                .map(
                  (a) =>
                    `<th>
                       <div>${escapeHtml(a.title)}</div>
                       <div class="muted" style="font-weight:500; font-size:0.7rem;">${escapeHtml(a.subjectCode)} · /${Number(a.maxScore)}</div>
                     </th>`
                )
                .join('')}
              <th>Promedio</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
                <tr>
                  <td>
                    <strong>${escapeHtml(r.student.name)}</strong>
                    <div class="small-text muted">${escapeHtml(r.student.email)}</div>
                  </td>
                  ${r.cells
                    .map((c) => {
                      if (c.status === 'graded' && c.score !== null) {
                        return `<td style="font-variant-numeric:tabular-nums;"><span class="status-pill graded">${c.score}/${c.maxScore}</span></td>`;
                      }
                      if (c.status === 'submitted') {
                        return `<td><span class="status-pill submitted">Por revisar</span></td>`;
                      }
                      if (c.status === 'returned') {
                        return `<td><span class="status-pill returned">Devuelta</span></td>`;
                      }
                      return `<td class="muted">—</td>`;
                    })
                    .join('')}
                  <td style="font-weight:700; font-variant-numeric:tabular-nums;">
                    ${r.averagePercent !== null ? `${r.averagePercent}%` : '<span class="muted">—</span>'}
                  </td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `
    }
  `;

  enhanceAllSelects(teacherGradebookTab);

  document.getElementById('t-gb-group')?.addEventListener('change', (e) => {
    tGradebookGroupId = Number(e.target.value);
    loadTeacherGradebook();
  });

  document.getElementById('t-gb-export-csv')?.addEventListener('click', () => {
    const header = [
      'Estudiante',
      'Correo',
      ...assignments.map((a) => `${a.title} (/${a.maxScore})`),
      'Promedio %'
    ];
    const lines = [header.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      const cells = r.cells.map((c) =>
        c.score !== null && c.score !== undefined ? c.score : c.status === 'submitted' ? 'Entregada' : ''
      );
      lines.push(
        [r.student.name, r.student.email, ...cells, r.averagePercent ?? '']
          .map(escapeCsvCell)
          .join(',')
      );
    }
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, `calificaciones-grupo-${tGradebookGroupId || 'upfim'}.csv`);
  });
}

export async function refreshActiveClassroomViews(role) {
  if (role === 'student') {
    if (activeStudentSection === 'classroom') await loadStudentClassroom();
    else if (activeStudentSection === 'stream') await loadStudentStream();
    else if (activeStudentSection === 'grades') await loadStudentGrades();
    if (!cwModal.classList.contains('hidden') && activeModalAssignmentId) {
      await openStudentAssignmentModal(activeModalAssignmentId);
    }
    return;
  }

  if (role === 'teacher') {
    if (activeTeacherClassroomTab === 'assignments') await loadTeacherAssignments();
    else if (activeTeacherClassroomTab === 'stream') await loadTeacherStream();
    else if (activeTeacherClassroomTab === 'gradebook') await loadTeacherGradebook();
  }
}

export function setActiveTeacherClassroomTab(tabName) {
  activeTeacherClassroomTab = tabName;
}

export function initClassroomHandlers() {
  document.querySelectorAll('[data-student-section]').forEach((btn) => {
    btn.addEventListener('click', () => switchStudentSection(btn.dataset.studentSection));
  });

  wireDropzone(taDropzone, taFileInput, taPickBtn, async (files) => {
    taError.classList.add('hidden');
    for (const f of files) {
      if (taKeepAttachments.length + taNewAttachments.length >= MAX_FILES) {
        taError.textContent = 'Máximo 5 archivos por actividad.';
        taError.classList.remove('hidden');
        break;
      }
      try {
        const uploaded = await uploadSingleFile(f);
        taNewAttachments.push(uploaded);
        syncTeacherModalFiles();
      } catch (err) {
        taError.textContent = err.message;
        taError.classList.remove('hidden');
      }
    }
  });

  taForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    taError.classList.add('hidden');

    const editId = taEditId.value;
    const payload = {
      subjectId: Number(taSubject.value),
      title: taTitle.value.trim(),
      topic: taTopic.value.trim() || 'General',
      dueAt: taDue.value.trim(),
      maxScore: Number(taMaxScore.value || 100),
      referenceUrl: taRefUrl.value.trim(),
      allowLate: taAllowLate.checked,
      instructions: taInstructions.value.trim(),
      attachmentIds: taNewAttachments.map((a) => a.id),
      keepAttachmentIds: taKeepAttachments.map((a) => a.id)
    };

    await withButtonLoading(taSubmitBtn, async () => {
      try {
        if (editId) {
          const res = await apiFetch(`/api/classroom/assignments/${editId}`, { method: 'PUT', body: payload });
          showToast({
            title: 'Actividad actualizada',
            body: `"${res.assignment?.title || payload.title}" se guardó correctamente.`,
            variant: 'success',
            icon: 'checkCircle',
            autoCloseMs: 5000
          });
        } else {
          const res = await apiFetch('/api/classroom/assignments', { method: 'POST', body: payload });
          const created = res.assignment;
          tSelectedAsgId = created?.id || tSelectedAsgId;
          if (tSelectedSubject !== 'ALL' && String(created?.subjectId) !== String(tSelectedSubject)) {
            tSelectedSubject = 'ALL';
          }
          if (tSelectedGroup !== 'ALL' && String(created?.groupId) !== String(tSelectedGroup)) {
            tSelectedGroup = 'ALL';
          }
          showToast({
            title: 'Actividad publicada',
            body: `"${created?.title || payload.title}" ya está activa para Grupo ${created?.groupName || ''} (${created?.subjectName || ''}).`,
            variant: 'success',
            icon: 'checkCircle',
            autoCloseMs: 6000
          });
        }
        closeModal(taModal);
        await loadTeacherAssignments();
        if (tSelectedAsgId) {
          teacherAssignmentsTab
            .querySelector(`[data-t-asg-id="${tSelectedAsgId}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      } catch (err) {
        taError.textContent = err.message;
        taError.classList.remove('hidden');
      }
    });
  });
}
