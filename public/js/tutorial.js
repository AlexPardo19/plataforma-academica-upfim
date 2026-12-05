import { apiFetch } from './api.js';
import { iconSvg } from './icons.js';
import { closeModal, openModal } from './ui.js';

const STUDENT_STEPS = [
  {
    icon: 'fileText',
    title: 'Trabajos de clase y entregas',
    desc: 'Consulta las actividades publicadas por tus docentes, descarga guías adjuntas, sube tus archivos o enlaces de entrega, recibe calificaciones con retroalimentación y conversa mediante comentarios privados.'
  },
  {
    icon: 'megaphone',
    title: 'Tablón de avisos y calificaciones',
    desc: 'Revisa comunicados fijados por asignatura en el Tablón de avisos y consulta tu promedio acumulado junto con las observaciones de evaluación en la pestaña Calificaciones.'
  },
  {
    icon: 'calendar',
    title: 'Agenda personal y Pomodoro',
    desc: 'Organiza tus pendientes propios en vista semanal, diaria o historial, usa el reloj Pomodoro integrado y gana puntos de racha por entregar puntualmente.'
  },
  {
    icon: 'sparkles',
    title: 'Asistente académico y mensajes',
    desc: 'Usa el asistente inferior para planear tus bloques de estudio sobre tareas y entregas reales, o escribe por texto plano a tus docentes desde Mensajes.'
  }
];

const TEACHER_STEPS = [
  {
    icon: 'fileText',
    title: 'Publicar actividades y calificar entregas',
    desc: 'Crea trabajos de clase con fecha límite, puntaje máximo y material adjunto. Selecciona cada alumno para descargar su entrega, asignar calificación, devolver trabajos y dejar comentarios.'
  },
  {
    icon: 'megaphone',
    title: 'Tablón y libro de calificaciones',
    desc: 'Publica avisos con archivos para tus grupos, consulta la matriz completa de evaluaciones por grupo en Calificaciones y exporta el concentrado en formato CSV.'
  },
  {
    icon: 'users',
    title: 'Seguimiento de grupos, materias y horario',
    desc: 'Consulta el avance de tus alumnos, administra tus asignaturas y revisa tu horario cuatrimestral de Lunes a Viernes, además de atender dudas por chat privado.'
  }
];

let currentStep = 0;
let activeSteps = STUDENT_STEPS;

const modal = document.getElementById('tutorial-modal');
const stepBadge = document.getElementById('tutorial-step-badge');
const iconEl = document.getElementById('tutorial-icon');
const titleEl = document.getElementById('tutorial-title');
const descEl = document.getElementById('tutorial-desc');
const prevBtn = document.getElementById('tutorial-prev-btn');
const nextBtn = document.getElementById('tutorial-next-btn');
const skipBtn = document.getElementById('tutorial-skip-btn');
const skipX = document.getElementById('tutorial-skip-x');

function renderStep() {
  const step = activeSteps[currentStep];
  stepBadge.textContent = `Paso ${currentStep + 1} de ${activeSteps.length}`;
  iconEl.innerHTML = iconSvg(step.icon, { size: 24 });
  titleEl.textContent = step.title;
  descEl.textContent = step.desc;
  prevBtn.disabled = currentStep === 0;
  nextBtn.textContent = currentStep === activeSteps.length - 1 ? 'Finalizar' : 'Siguiente';
}

async function closeTutorial(markCompleted = true) {
  closeModal(modal);
  if (markCompleted) {
    try {
      await apiFetch('/api/profile/tutorial', { method: 'POST', body: { completed: true } });
    } catch {
      // No bloquear cierre en UI
    }
  }
}

export function openTutorial(role = 'student') {
  activeSteps = role === 'teacher' ? TEACHER_STEPS : STUDENT_STEPS;
  currentStep = 0;
  renderStep();
  openModal(modal);
}

export function initTutorialHandlers() {
  prevBtn.addEventListener('click', () => {
    if (currentStep > 0) {
      currentStep -= 1;
      renderStep();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (currentStep < activeSteps.length - 1) {
      currentStep += 1;
      renderStep();
    } else {
      closeTutorial(true);
    }
  });

  skipBtn.addEventListener('click', () => closeTutorial(true));
  skipX.addEventListener('click', () => closeTutorial(true));
}
