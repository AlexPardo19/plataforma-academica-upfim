import { apiFetch, escapeHtml, sanitizeHexColor } from './api.js';
import { openChatModal } from './chat.js';
import {
  loadTeacherAssignments,
  loadTeacherGradebook,
  loadTeacherStream,
  setActiveTeacherClassroomTab
} from './classroom.js';
import { iconSvg } from './icons.js';
import { showToast } from './notifications.js';
import {
  closeAllPopovers,
  confirmAction,
  enhanceAllSelects,
  enhanceColorPicker,
  withButtonLoading
} from './ui.js';

const DAY_NAMES = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];
const PRIO_LABEL = { high: 'Alta', medium: 'Media', low: 'Baja' };

const assignmentsPanel = document.getElementById('teacher-assignments-tab');
const streamPanel = document.getElementById('teacher-stream-tab');
const gradebookPanel = document.getElementById('teacher-gradebook-tab');
const groupsPanel = document.getElementById('teacher-groups-tab');
const subjectsPanel = document.getElementById('teacher-subjects-tab');
const schedulePanel = document.getElementById('teacher-schedule-tab');

let selectedGroupId = null;
let selectedStudentId = null;
let cachedGroups = [];
let cachedSubjects = [];

async function loadGroupsAndStudents() {
  const { groups } = await apiFetch('/api/teacher/groups');
  cachedGroups = groups || [];
  if ((!selectedGroupId || !cachedGroups.some((g) => g.id === selectedGroupId)) && cachedGroups.length > 0) {
    selectedGroupId = cachedGroups[0].id;
  }

  let students = [];
  if (selectedGroupId) {
    const res = await apiFetch(`/api/teacher/groups/${selectedGroupId}/students`);
    students = res.students || [];
  }

  let studentDetail = null;
  if (selectedStudentId && students.some((s) => s.id === selectedStudentId)) {
    studentDetail = await apiFetch(`/api/teacher/students/${selectedStudentId}/tasks`);
  } else if (students.length > 0) {
    selectedStudentId = students[0].id;
    studentDetail = await apiFetch(`/api/teacher/students/${selectedStudentId}/tasks`);
  }

  groupsPanel.innerHTML = `
    <div class="teacher-grid">
      <div class="card teacher-list-card">
        <h3>Grupos asignados</h3>
        <p class="small-text muted">Selecciona un grupo para consultar su avance general y sus estudiantes.</p>
        ${
          cachedGroups.length === 0
            ? '<div class="muted small-text">Aún no tienes materias vinculadas a un grupo. Regístralas en "Mis materias".</div>'
            : cachedGroups
                .map(
                  (g) => `
          <button type="button" class="group-pill-card ${g.id === selectedGroupId ? 'active' : ''}" data-group-id="${g.id}">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>Grupo ${escapeHtml(g.name)}</strong>
              <span class="chip-mini">${Number(g.completionRate)}% avance</span>
            </div>
            <div class="small-text muted" style="margin-top:3px;">${Number(g.studentCount)} alumnos · ${Number(g.classroomAssignmentsCount || 0)} act. de clase · ${Number(g.completedTasks)}/${Number(g.totalTasks)} agenda</div>
            <div class="progress-bar"><div class="progress-fill" style="width:${Math.min(100, Math.max(0, Number(g.completionRate)))}%"></div></div>
          </button>
        `
                )
                .join('')
        }
      </div>

      <div class="card teacher-detail-card">
        <h3>Estudiantes del grupo</h3>
        ${
          students.length === 0
            ? '<div class="empty-state">No hay estudiantes inscritos en este grupo.</div>'
            : `
          <div class="cards-3" style="margin-bottom: 18px;">
            ${students
              .map(
                (s) => `
              <div class="card" style="padding:14px; border-color:${s.id === selectedStudentId ? 'var(--primary)' : 'var(--border)'}">
                <strong>${escapeHtml(s.name)}</strong>
                <div class="small-text muted">${escapeHtml(s.email)}</div>
                <div class="student-stat-line" style="flex-wrap:wrap; row-gap:4px;">
                  <span class="student-stat-chip">${iconSvg('flame', { size: 13 })}<span><strong>${Number(s.streakDays)}d</strong> racha</span></span>
                  <span>·</span>
                  <span>Clase: <strong>${Number(s.classroomCompleted || 0)}/${Number(s.classroomTotal || 0)}</strong></span>
                  <span>·</span>
                  <span>Agenda: <strong>${Number(s.completedTasks)}/${Number(s.totalTasks)}</strong></span>
                </div>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <button type="button" class="btn secondary small" data-inspect-student="${s.id}">Ver expediente</button>
                  <button type="button" class="btn primary small" data-chat-student="${s.id}">Mensaje</button>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        `
        }

        ${
          studentDetail
            ? `
          <div style="border-top:1px solid var(--border); padding-top:16px;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:12px;">
              <div>
                <h4 style="margin:0; font-size:0.98rem;">Expediente de ${escapeHtml(studentDetail.student.name)}</h4>
                <small class="muted">Entregas de trabajos de clase y actividades registradas en su agenda personal.</small>
              </div>
              <button type="button" class="btn primary small" data-chat-student="${studentDetail.student.id}">
                ${iconSvg('message', { size: 14 })}<span>Enviar mensaje privado</span>
              </button>
            </div>
            ${
              studentDetail.classroomAssignments?.length
                ? `
              <div style="margin-bottom:16px;">
                <span class="field-caption">Trabajos de clase del grupo (${studentDetail.classroomAssignments.length})</span>
                <div class="cards-3">
                  ${studentDetail.classroomAssignments
                    .map((ca) => {
                      const safeColor = sanitizeHexColor(ca.subject_color);
                      const isDone = ca.status === 'submitted' || ca.status === 'graded';
                      const statusText =
                        ca.status === 'graded'
                          ? `Calificada (${ca.score ?? '—'}/${ca.maxScore})`
                          : ca.status === 'submitted'
                            ? 'Entregada'
                            : ca.status === 'returned'
                              ? 'Devuelta'
                              : 'Pendiente';
                      return `
                    <article class="task-card ${isDone ? 'completed' : ''}" style="border-left-color:${safeColor}">
                      <div class="task-title">${escapeHtml(ca.title)}</div>
                      <div class="task-badges">
                        <span class="subject-tag" style="background:${safeColor}">${escapeHtml(ca.subject_name)}</span>
                        <span class="chip-mini">Clase</span>
                      </div>
                      <div class="task-meta">
                        <span>Límite: ${escapeHtml(ca.due_at.replace('T', ' '))}</span>
                        <span class="status-inline ${isDone ? 'done' : 'pending'}">${escapeHtml(statusText)}</span>
                      </div>
                    </article>
                  `;
                    })
                    .join('')}
                </div>
              </div>
            `
                : ''
            }
            <span class="field-caption">Agenda personal del estudiante (${studentDetail.tasks.length})</span>
            ${
              studentDetail.tasks.length === 0
                ? '<div class="muted small-text">Este estudiante aún no ha registrado tareas personales.</div>'
                : `
              <div class="cards-3">
                ${studentDetail.tasks
                  .map((t) => {
                    const safeColor = sanitizeHexColor(t.subject_color);
                    const prioKey = ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium';
                    const statusBadge = t.completed
                      ? `<span class="status-inline done">${iconSvg('checkCircle', { size: 13 })}<span>Completada</span></span>`
                      : `<span class="status-inline pending">${iconSvg('clock', { size: 13 })}<span>Pendiente</span></span>`;
                    return `
                  <article class="task-card ${t.completed ? 'completed' : ''}" style="border-left-color:${safeColor}">
                    <div class="task-title">${escapeHtml(t.title)}</div>
                    <div class="task-badges">
                      <span class="subject-tag" style="background:${safeColor}">${escapeHtml(t.subject_name)}</span>
                      <span class="prio-tag prio-${prioKey}">${PRIO_LABEL[prioKey]}</span>
                    </div>
                    <div class="task-meta">
                      <span>Límite: ${escapeHtml(t.due_at.replace('T', ' '))}</span>
                      ${statusBadge}
                    </div>
                    ${t.description ? `<div class="task-notes">${escapeHtml(t.description)}</div>` : ''}
                  </article>
                `;
                  })
                  .join('')}
              </div>
            `
            }
          </div>
        `
            : ''
        }
      </div>
    </div>
  `;

  groupsPanel.querySelectorAll('[data-group-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedGroupId = Number(btn.dataset.groupId);
      selectedStudentId = null;
      loadGroupsAndStudents();
    });
  });

  groupsPanel.querySelectorAll('[data-inspect-student]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedStudentId = Number(btn.dataset.inspectStudent);
      loadGroupsAndStudents();
    });
  });

  groupsPanel.querySelectorAll('[data-chat-student]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openChatModal(Number(btn.dataset.chatStudent));
    });
  });
}

async function loadSubjects() {
  const [subRes, grpRes] = await Promise.all([apiFetch('/api/teacher/subjects'), apiFetch('/api/groups')]);
  cachedSubjects = subRes.subjects || [];
  const groups = grpRes.groups || [];

  subjectsPanel.innerHTML = `
    <div class="card" style="padding:20px; margin-bottom:16px;">
      <h3 style="margin-top:0; font-size:1.05rem;">Mis asignaturas del cuatrimestre</h3>
      <div class="cards-3">
        ${cachedSubjects
          .map((s) => {
            const safeColor = sanitizeHexColor(s.color);
            return `
          <article class="card" style="padding:15px; border-top:3px solid ${safeColor}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <span class="chip-mini">${escapeHtml(s.code)}</span>
              <div style="display:flex; align-items:center; gap:8px;">
                <strong style="font-size:0.84rem;">Grupo ${escapeHtml(s.groupName)}</strong>
                <button type="button" class="mini-action del" data-del-subject="${s.id}" data-sub-label="${escapeHtml(s.name)}" title="Eliminar asignatura">
                  ${iconSvg('trash', { size: 12 })}
                </button>
              </div>
            </div>
            <h4 style="margin:10px 0 4px; font-size:0.95rem;">${escapeHtml(s.name)}</h4>
            <div class="small-text muted">${Number(s.enrolledCount)} alumnos inscritos · ${Number(s.weeklyHours)} hrs/semana</div>
          </article>
        `;
          })
          .join('')}
      </div>
    </div>

    <div class="card" style="padding:20px;">
      <h4 style="margin:0 0 12px; font-size:0.95rem;">Registrar nueva asignatura</h4>
      <div id="teacher-subject-alert" class="alert error hidden"></div>
      <form id="teacher-add-subject-form" class="toolbar-filters">
        <input type="text" id="sub-code" placeholder="Clave (ej. TI-705)" required maxlength="30" style="max-width:150px;" />
        <input type="text" id="sub-name" placeholder="Nombre de la asignatura" required maxlength="120" style="flex:1; min-width:200px;" />
        <select id="sub-group" required>
          ${groups.map((g) => `<option value="${g.id}">Grupo ${escapeHtml(g.name)}</option>`).join('')}
        </select>
        <input type="number" id="sub-hours" min="1" max="20" value="4" style="max-width:96px;" title="Horas semanales" />
        <input type="color" id="sub-color" value="#0d9488" data-compact="1" />
        <button type="submit" class="btn primary">Agregar asignatura</button>
      </form>
    </div>
  `;

  enhanceAllSelects(subjectsPanel);
  enhanceColorPicker(document.getElementById('sub-color'));

  subjectsPanel.querySelectorAll('[data-del-subject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const subjectId = Number(btn.dataset.delSubject);
      const label = btn.dataset.subLabel || 'esta asignatura';
      const ok = await confirmAction({
        title: 'Eliminar asignatura',
        message: `¿Deseas eliminar "${label}"? También se eliminarán sus bloques de horario, actividades y avisos vinculados.`,
        confirmLabel: 'Eliminar asignatura',
        variant: 'danger'
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/teacher/subjects/${subjectId}`, { method: 'DELETE' });
        showToast({ title: 'Asignatura eliminada', body: `"${label}" fue removida.`, variant: 'info', autoCloseMs: 4500 });
        await loadSubjects();
      } catch (err) {
        showToast({ title: 'Error al eliminar asignatura', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });

  const addSubjectForm = document.getElementById('teacher-add-subject-form');
  addSubjectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById('teacher-subject-alert');
    alertBox.classList.add('hidden');
    const submitBtn = addSubjectForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        await apiFetch('/api/teacher/subjects', {
          method: 'POST',
          body: {
            code: document.getElementById('sub-code').value,
            name: document.getElementById('sub-name').value,
            groupId: Number(document.getElementById('sub-group').value),
            weeklyHours: Number(document.getElementById('sub-hours').value),
            color: sanitizeHexColor(document.getElementById('sub-color').value, '#0d9488')
          }
        });
        closeAllPopovers();
        await loadSubjects();
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.classList.remove('hidden');
      }
    });
  });
}

async function loadSchedule() {
  const [schRes, subRes] = await Promise.all([apiFetch('/api/teacher/schedule'), apiFetch('/api/teacher/subjects')]);
  const blocks = schRes.schedule || [];
  const subjects = subRes.subjects || [];

  schedulePanel.innerHTML = `
    <div class="card" style="padding:20px; margin-bottom:16px;">
      <h3 style="margin-top:0; font-size:1.05rem;">Mi horario del cuatrimestre (Lunes a Viernes)</h3>
      <p class="small-text muted">Selecciona cualquier bloque de clase para desplegar el aula y edificio asignado.</p>
      <div class="schedule-grid">
        ${[1, 2, 3, 4, 5]
          .map((day) => {
            const dayBlocks = blocks.filter((b) => b.dayOfWeek === day);
            return `
            <div class="day-col">
              <div class="day-header"><strong>${DAY_NAMES[day]}</strong><small>${dayBlocks.length} clases</small></div>
              ${
                dayBlocks.length === 0
                  ? '<div class="small-text muted">Sin clases</div>'
                  : dayBlocks
                      .map((b) => {
                        const safeColor = sanitizeHexColor(b.subjectColor);
                        return `
                  <div class="schedule-block" style="border-left-color:${safeColor}" data-toggle-block="${b.id}">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                      <div class="small-text muted">${escapeHtml(b.startTime)} – ${escapeHtml(b.endTime)}</div>
                      <button type="button" class="mini-action del" data-del-schedule="${b.id}" title="Eliminar bloque horario">
                        ${iconSvg('x', { size: 11 })}
                      </button>
                    </div>
                    <strong style="font-size:0.86rem; display:block; margin:2px 0;">${escapeHtml(b.subjectName)}</strong>
                    <div class="small-text muted">${escapeHtml(b.subjectCode)} · Grupo ${escapeHtml(b.groupName)}</div>
                    <div class="schedule-extra hidden" id="sch-extra-${b.id}">
                      ${iconSvg('pin', { size: 14 })}
                      <div><strong>${escapeHtml(b.classroom)}</strong><br/>${escapeHtml(b.building)}</div>
                    </div>
                  </div>
                `;
                      })
                      .join('')
              }
            </div>
          `;
          })
          .join('')}
      </div>
    </div>

    <div class="card" style="padding:20px;">
      <h4 style="margin:0 0 12px; font-size:0.95rem;">Agregar bloque de horario</h4>
      <div id="teacher-schedule-alert" class="alert error hidden"></div>
      <form id="teacher-add-schedule-form" class="toolbar-filters">
        <select id="sch-subject" required>
          ${subjects
            .map(
              (s) =>
                `<option value="${s.id}" data-dot-color="${sanitizeHexColor(s.color)}">${escapeHtml(s.name)} (${escapeHtml(s.groupName)})</option>`
            )
            .join('')}
        </select>
        <select id="sch-day" required>
          ${[1, 2, 3, 4, 5].map((d) => `<option value="${d}">${DAY_NAMES[d]}</option>`).join('')}
        </select>
        <input type="time" id="sch-start" value="13:00" style="max-width:120px;" required />
        <input type="time" id="sch-end" value="15:00" style="max-width:120px;" required />
        <input type="text" id="sch-room" placeholder="Aula (ej. Aula 105)" maxlength="80" style="max-width:170px;" required />
        <input type="text" id="sch-building" placeholder="Edificio" maxlength="120" style="flex:1; min-width:170px;" required />
        <button type="submit" class="btn primary">Agregar bloque</button>
      </form>
    </div>
  `;

  enhanceAllSelects(schedulePanel);

  schedulePanel.querySelectorAll('[data-toggle-block]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-schedule]')) return;
      const id = card.dataset.toggleBlock;
      document.getElementById(`sch-extra-${id}`)?.classList.toggle('hidden');
    });
  });

  schedulePanel.querySelectorAll('[data-del-schedule]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const schId = Number(btn.dataset.delSchedule);
      const ok = await confirmAction({
        title: 'Eliminar bloque de horario',
        message: '¿Deseas eliminar este bloque de horario cuatrimestral?',
        confirmLabel: 'Eliminar bloque',
        variant: 'danger'
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/teacher/schedule/${schId}`, { method: 'DELETE' });
        await loadSchedule();
      } catch (err) {
        showToast({ title: 'Error al eliminar bloque', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });

  const addSchForm = document.getElementById('teacher-add-schedule-form');
  addSchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById('teacher-schedule-alert');
    alertBox.classList.add('hidden');
    const submitBtn = addSchForm.querySelector('button[type="submit"]');
    await withButtonLoading(submitBtn, async () => {
      try {
        await apiFetch('/api/teacher/schedule', {
          method: 'POST',
          body: {
            subjectId: Number(document.getElementById('sch-subject').value),
            dayOfWeek: Number(document.getElementById('sch-day').value),
            startTime: document.getElementById('sch-start').value,
            endTime: document.getElementById('sch-end').value,
            classroom: document.getElementById('sch-room').value,
            building: document.getElementById('sch-building').value
          }
        });
        closeAllPopovers();
        await loadSchedule();
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.classList.remove('hidden');
      }
    });
  });
}

function activateTeacherTab(target) {
  document.querySelectorAll('[data-teacher-tab]').forEach((b) => {
    const isActive = b.dataset.teacherTab === target;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  assignmentsPanel.classList.toggle('hidden', target !== 'assignments');
  streamPanel.classList.toggle('hidden', target !== 'stream');
  gradebookPanel.classList.toggle('hidden', target !== 'gradebook');
  groupsPanel.classList.toggle('hidden', target !== 'groups');
  subjectsPanel.classList.toggle('hidden', target !== 'subjects');
  schedulePanel.classList.toggle('hidden', target !== 'schedule');
  setActiveTeacherClassroomTab(target);
}

export async function loadTeacherPortal() {
  activateTeacherTab('assignments');
  await loadTeacherAssignments();
}

export function initTeacherHandlers() {
  const tabBtns = document.querySelectorAll('[data-teacher-tab]');
  tabBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      closeAllPopovers();
      const target = btn.dataset.teacherTab;
      activateTeacherTab(target);

      try {
        if (target === 'assignments') await loadTeacherAssignments();
        if (target === 'stream') await loadTeacherStream();
        if (target === 'gradebook') await loadTeacherGradebook();
        if (target === 'groups') await loadGroupsAndStudents();
        if (target === 'subjects') await loadSubjects();
        if (target === 'schedule') await loadSchedule();
      } catch (err) {
        showToast({ title: 'Error al cargar módulo', body: err.message, variant: 'danger', autoCloseMs: 6000 });
      }
    });
  });
}
