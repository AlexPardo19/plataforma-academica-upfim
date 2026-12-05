import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ASSISTANT_WELCOME } from './assistant.js';
import { hashPassword } from './auth.js';
import {
  addCalendarDays,
  appendAuditLog,
  DEFAULT_TIMEZONE,
  getLocalDateString,
  getLocalDateTimeString,
  withTransaction
} from './db.js';

/**
 * Inserta datos semilla académicos (grupos UPFIM, docente, alumnos, materias, horario, tareas y chats)
 * únicamente cuando la tabla de grupos está vacía.
 */
export function seedDatabaseIfEmpty(db, timeZone = DEFAULT_TIMEZONE) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM groups').get();
  if (existing.count > 0) return;

  const now = new Date();
  const todayStr = getLocalDateString(timeZone, now);
  const yesterdayStr = addCalendarDays(todayStr, -1);
  const tomorrowStr = addCalendarDays(todayStr, 1);
  const inTwoDaysStr = addCalendarDays(todayStr, 2);
  const inThreeDaysStr = addCalendarDays(todayStr, 3);
  const twoDaysAgoStr = addCalendarDays(todayStr, -2);
  const fiveDaysAgoStr = addCalendarDays(todayStr, -5);
  const soonDateTime = getLocalDateTimeString(timeZone, new Date(now.getTime() + 75 * 60 * 1000));
  const nowIso = now.toISOString();

  // 1. Grupos
  const insertGroup = db.prepare('INSERT INTO groups (name, program) VALUES (?, ?)');
  const g7 = insertGroup.run('7TIDG2', 'Ing. en Tecnologías de la Información e Innovación Digital').lastInsertRowid;
  const g4 = insertGroup.run('4° B', 'Ing. en Tecnologías de la Información e Innovación Digital').lastInsertRowid;

  // 2. Usuarios demo (contraseña común: Demo1234!)
  const demoPass = hashPassword('Demo1234!');
  const insertUser = db.prepare(`
    INSERT INTO users (
      name, email, password_hash, role, group_id, avatar_url,
      tutorial_completed, streak_days, best_streak, streak_points,
      last_streak_date, streak_theme, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const teacherId = insertUser.run(
    'Ing. Daniel Hernández Pérez',
    'daniel.hernandez@upfim.edu.mx',
    demoPass,
    'teacher',
    null,
    '',
    1,
    0,
    0,
    0,
    null,
    'classic',
    nowIso
  ).lastInsertRowid;

  const student1Id = insertUser.run(
    'Heidy Areli Hernández',
    'estudiante@upfim.edu.mx',
    demoPass,
    'student',
    g7,
    '',
    0, // Primera sesión muestra tutorial emergente (HU-07)
    7,
    12,
    140,
    yesterdayStr, // Al iniciar hoy sumará +1 -> 8 días de racha
    'arctic',
    nowIso
  ).lastInsertRowid;

  const student2Id = insertUser.run(
    'Ivonne Andrade Candelaria',
    'ivonne.andrade@upfim.edu.mx',
    demoPass,
    'student',
    g7,
    '',
    1,
    15,
    15,
    310,
    todayStr,
    'golden',
    nowIso
  ).lastInsertRowid;

  const student3Id = insertUser.run(
    'Carlos Méndez Pérez',
    'carlos.mendez@upfim.edu.mx',
    demoPass,
    'student',
    g4,
    '',
    1,
    3,
    6,
    60,
    todayStr,
    'emerald',
    nowIso
  ).lastInsertRowid;

  // 3. Materias por grupo asignadas al docente
  const insertSubject = db.prepare(`
    INSERT INTO subjects (code, name, color, weekly_hours, group_id, teacher_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const subForm = insertSubject.run('TI-701', 'Formulación de Proyectos de TI', '#4f46e5', 5, g7, teacherId).lastInsertRowid;
  const subIng = insertSubject.run('TI-702', 'Ingeniería de Software', '#0d9488', 5, g7, teacherId).lastInsertRowid;
  const subCloud = insertSubject.run('TI-703', 'Arquitectura Cloud', '#d97706', 4, g7, teacherId).lastInsertRowid;
  const subWeb = insertSubject.run('TI-704', 'Desarrollo Web Avanzado', '#db2777', 5, g7, teacherId).lastInsertRowid;
  const subMath = insertSubject.run('TI-401', 'Matemáticas para Ingeniería', '#0284c7', 5, g4, teacherId).lastInsertRowid;

  // 4. Horario semanal del docente (Lunes=1 .. Viernes=5)
  const insertSchedule = db.prepare(`
    INSERT INTO schedules (subject_id, day_of_week, start_time, end_time, classroom, building)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertSchedule.run(subForm, 1, '08:00', '10:00', 'Aula 204', 'Edificio Docencia II');
  insertSchedule.run(subIng, 1, '10:00', '12:00', 'Lab. Cómputo 2', 'Centro de Cómputo');
  insertSchedule.run(subCloud, 2, '08:00', '10:00', 'Lab. Redes 1', 'Centro de Cómputo');
  insertSchedule.run(subWeb, 2, '11:00', '13:00', 'Lab. Cómputo 1', 'Centro de Cómputo');
  insertSchedule.run(subForm, 3, '09:00', '11:00', 'Aula 204', 'Edificio Docencia II');
  insertSchedule.run(subMath, 3, '11:00', '13:00', 'Aula 102', 'Edificio Docencia I');
  insertSchedule.run(subIng, 4, '08:00', '10:00', 'Lab. Cómputo 2', 'Centro de Cómputo');
  insertSchedule.run(subWeb, 4, '10:00', '12:00', 'Lab. Cómputo 1', 'Centro de Cómputo');
  insertSchedule.run(subCloud, 5, '09:00', '11:00', 'Lab. Redes 1', 'Centro de Cómputo');
  insertSchedule.run(subMath, 5, '11:00', '13:00', 'Aula 102', 'Edificio Docencia I');

  // 5. Tareas iniciales realistas
  const insertTask = db.prepare(`
    INSERT INTO tasks (
      user_id, subject_name, subject_color, title, description, due_at,
      priority, completed, completed_at, points_awarded, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Tarea que vence pronto (< 2 horas) para probar alertas internas HU-25
  insertTask.run(
    student1Id,
    'Formulación de Proyectos de TI',
    '#4f46e5',
    'Subir Diagrama de Ishikawa v2 y matriz 6M',
    'Revisar las 6 categorías principales y verificar que las subcausas correspondan a problemas reales.',
    soonDateTime,
    'high',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  insertTask.run(
    student1Id,
    'Ingeniería de Software',
    '#0d9488',
    'Validar criterios de aceptación Sprint 1',
    'Comprobar los 50 casos de prueba derivados de las historias de usuario.',
    `${todayStr}T23:59`,
    'medium',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  insertTask.run(
    student1Id,
    'Desarrollo Web Avanzado',
    '#db2777',
    'Práctica de endpoints REST con validación JSON',
    'Implementar pruebas de integración para rutas protegidas por rol.',
    `${tomorrowStr}T18:00`,
    'high',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  insertTask.run(
    student1Id,
    'Arquitectura Cloud',
    '#d97706',
    'Cuadro comparativo de servicios serverless vs IaaS',
    'Incluir estimación de costos mensuales para 200 estudiantes activos.',
    `${inTwoDaysStr}T20:00`,
    'low',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  insertTask.run(
    student1Id,
    'Formulación de Proyectos de TI',
    '#4f46e5',
    'Repasar cálculos PERT/CPM y ruta crítica',
    'Confirmar holguras de actividades A, B, C, D y E antes del examen.',
    `${inThreeDaysStr}T17:00`,
    'medium',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  // Tareas completadas en el historial (HU-24)
  insertTask.run(
    student1Id,
    'Formulación de Proyectos de TI',
    '#4f46e5',
    'Cargar 50 Historias de Usuario en Jira',
    'Asignar épicas y fechas límite en el backlog del equipo.',
    `${twoDaysAgoStr}T23:59`,
    'high',
    1,
    `${twoDaysAgoStr}T19:15`,
    30,
    nowIso,
    nowIso
  );

  insertTask.run(
    student1Id,
    'Ingeniería de Software',
    '#0d9488',
    'Definir Matriz RACI del equipo',
    'Delimitar responsables A/R/C/I por cada módulo del sistema.',
    `${fiveDaysAgoStr}T20:00`,
    'medium',
    1,
    `${fiveDaysAgoStr}T16:40`,
    20,
    nowIso,
    nowIso
  );

  // Tareas de otros estudiantes (para el Portal Docente HU-43)
  insertTask.run(
    student2Id,
    'Formulación de Proyectos de TI',
    '#4f46e5',
    'Documentar Matriz RACI en reporte final',
    'Integrar tabla comparativa de EDT por entregables.',
    `${tomorrowStr}T21:00`,
    'high',
    0,
    null,
    0,
    nowIso,
    nowIso
  );
  insertTask.run(
    student2Id,
    'Arquitectura Cloud',
    '#d97706',
    'Configurar certificados TLS y variables de entorno',
    'Verificar HTTPS en entorno de pruebas.',
    `${yesterdayStr}T20:00`,
    'medium',
    1,
    `${yesterdayStr}T18:10`,
    20,
    nowIso,
    nowIso
  );
  insertTask.run(
    student3Id,
    'Matemáticas para Ingeniería',
    '#0284c7',
    'Serie de ejercicios de ecuaciones lineales',
    'Resolver guía de ejercicios del capítulo 3.',
    `${tomorrowStr}T23:59`,
    'medium',
    0,
    null,
    0,
    nowIso,
    nowIso
  );

  // 6. Mensaje inicial en chat privado Docente -> Alumno (cifrado en reposo AES-256-GCM)
  const rawWelcomeChat =
    'Hola Heidy, recuerda revisar las fechas límite de tus entregas de esta semana. Si tienes alguna duda de organización puedes escribirme por aquí.';
  const storedWelcomeChat = db.vault ? db.vault.encrypt(rawWelcomeChat) : rawWelcomeChat;
  db.prepare(
    `INSERT INTO private_messages (sender_id, receiver_id, content, is_read, created_at)
     VALUES (?, ?, ?, 0, ?)`
  ).run(teacherId, student1Id, storedWelcomeChat, nowIso);

  // 7. Saludo inicial del Asistente Inteligente
  db.prepare(
    `INSERT INTO assistant_messages (user_id, sender, content, created_at)
     VALUES (?, 'assistant', ?, ?)`
  ).run(student1Id, ASSISTANT_WELCOME, nowIso);

  appendAuditLog(db, {
    userId: null,
    action: 'SYSTEM_SEED_INITIALIZED',
    severity: 'info',
    ipAddress: '127.0.0.1',
    details: { groups: 2, users: 4, encryptedPrivateMessages: true }
  });
}

function writeSeedAttachment(
  db,
  { uploaderId, parentType, parentId, originalName, mimeType, textBody, createdAt }
) {
  if (!db.uploadsDir) return;
  const buf = Buffer.from(textBody, 'utf8');
  const ext = path.extname(originalName).toLowerCase() || '.txt';
  const storedName = `${crypto.randomBytes(20).toString('hex')}${ext}`;
  const fullPath = path.join(db.uploadsDir, storedName);
  fs.writeFileSync(fullPath, buf, { mode: 0o600 });
  try {
    fs.chmodSync(fullPath, 0o600);
  } catch {
    // Ignorado
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  db.prepare(
    `INSERT INTO classroom_attachments (
       uploader_id, parent_type, parent_id, original_name, stored_name, mime_type, size_bytes, sha256_hash, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(uploaderId, parentType, parentId, originalName, storedName, mimeType, buf.length, sha256, createdAt);
}

/**
 * Inserta anuncios, actividades, entregas de ejemplo, calificaciones y archivos reales del módulo Classroom
 * únicamente cuando la tabla assignments está vacía.
 */
export function seedClassroomIfEmpty(db, timeZone = DEFAULT_TIMEZONE) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM assignments').get();
  if (existing.count > 0) return;

  const teacher = db.prepare("SELECT id FROM users WHERE role = 'teacher' ORDER BY id ASC LIMIT 1").get();
  const g7 = db.prepare("SELECT id FROM groups WHERE name = '7TIDG2'").get();
  const g4 = db.prepare("SELECT id FROM groups WHERE name = '4° B'").get();
  const student1 = db.prepare("SELECT id FROM users WHERE email = 'estudiante@upfim.edu.mx'").get();
  const student2 = db.prepare("SELECT id FROM users WHERE email = 'ivonne.andrade@upfim.edu.mx'").get();

  if (!teacher || !g7) return;

  const subForm = db
    .prepare("SELECT id FROM subjects WHERE code = 'TI-701' AND group_id = ?")
    .get(g7.id);
  const subIng = db
    .prepare("SELECT id FROM subjects WHERE code = 'TI-702' AND group_id = ?")
    .get(g7.id);
  const subWeb = db
    .prepare("SELECT id FROM subjects WHERE code = 'TI-704' AND group_id = ?")
    .get(g7.id);
  const subMath = g4
    ? db.prepare("SELECT id FROM subjects WHERE code = 'TI-401' AND group_id = ?").get(g4.id)
    : null;

  if (!subForm || !subIng || !subWeb) return;

  const now = new Date();
  const todayStr = getLocalDateString(timeZone, now);
  const yesterdayStr = addCalendarDays(todayStr, -1);
  const tomorrowStr = addCalendarDays(todayStr, 1);
  const inTwoDaysStr = addCalendarDays(todayStr, 2);
  const inThreeDaysStr = addCalendarDays(todayStr, 3);
  const twoDaysAgoStr = addCalendarDays(todayStr, -2);
  const nowIso = now.toISOString();

  withTransaction(db, () => {
    // 1. Anuncios del tablón (2 anuncios para 7TIDG2)
    const ann1Id = Number(
      db
        .prepare(
          `INSERT INTO announcements (subject_id, group_id, teacher_id, title, content, pinned, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          subForm.id,
          g7.id,
          teacher.id,
          'Lineamientos de entrega y rúbrica de proyectos (Cuatrimestre 2026)',
          'Bienvenidos al módulo de entregas. Cada trabajo debe incluir portada, desarrollo técnico y conclusiones en archivo PDF, documento de texto o código fuente comprimido. Recuerden respetar las fechas límite para obtener puntos de constancia.',
          nowIso
        ).lastInsertRowid
    );

    writeSeedAttachment(db, {
      uploaderId: teacher.id,
      parentType: 'announcement',
      parentId: ann1Id,
      originalName: 'guia_entregables_upfim.txt',
      mimeType: 'text/plain',
      textBody:
        'GUIA DE ENTREGABLES UPFIM - 7TIDG2\n\n1. Portada institucional\n2. Objetivo y alcance del entregable\n3. Desarrollo tecnico con evidencia\n4. Conclusiones y referencias\n',
      createdAt: nowIso
    });

    if (student1) {
      db.prepare(
        `INSERT INTO announcement_comments (announcement_id, author_id, content, created_at)
         VALUES (?, ?, ?, ?)`
      ).run(
        ann1Id,
        student1.id,
        'Enterada ingeniero, ya revisamos los lineamientos con el equipo.',
        nowIso
      );
    }

    db.prepare(
      `INSERT INTO announcements (subject_id, group_id, teacher_id, title, content, pinned, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(
      subIng.id,
      g7.id,
      teacher.id,
      'Revisión de criterios de aceptación y pruebas de integración',
      'Ya se encuentran habilitadas las evaluaciones del primer entregable. Pueden revisar su retroalimentación individual en Trabajos de clase o dejar comentarios en su entrega si requieren aclaración.',
      nowIso
    );

    // 2. Actividades de clase (3 para 7TIDG2, 1 para 4° B)
    const insertAssignment = db.prepare(`
      INSERT INTO assignments (
        subject_id, group_id, teacher_id, title, instructions, topic,
        due_at, max_score, allow_late, reference_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const a1Id = Number(
      insertAssignment.run(
        subForm.id,
        g7.id,
        teacher.id,
        'Matriz RACI y Red PERT/CPM del Proyecto',
        'Elabora la matriz de responsabilidades A/R/C/I por módulo del sistema y calcula la ruta crítica con holguras para las actividades A–E. Adjunta tu archivo de respaldo y un breve comentario resumen.',
        'Unidad 2 · Planeación',
        `${inTwoDaysStr}T23:59`,
        100,
        1,
        '',
        nowIso,
        nowIso
      ).lastInsertRowid
    );

    writeSeedAttachment(db, {
      uploaderId: teacher.id,
      parentType: 'assignment',
      parentId: a1Id,
      originalName: 'plantilla_matriz_raci.txt',
      mimeType: 'text/plain',
      textBody:
        'PLANTILLA MATRIZ RACI Y PERT/CPM\n\nModulo | Responsable (R) | Aprobador (A) | Consultado (C) | Informado (I)\nAutenticacion | ...\nAgenda y Tareas | ...\nClassroom y Entregas | ...\n',
      createdAt: nowIso
    });

    if (student2) {
      const subIvonneId = Number(
        db
          .prepare(
            `INSERT INTO submissions (
               assignment_id, student_id, status, student_comment, link_url,
               is_late, submitted_at, score, teacher_feedback, graded_at, graded_by, points_awarded, updated_at
             ) VALUES (?, ?, 'submitted', ?, '', 0, ?, NULL, '', NULL, NULL, 30, ?)`
          )
          .run(
            a1Id,
            student2.id,
            'Adjunto la matriz RACI completa y la tabla de tiempos optimista, probable y pesimista.',
            `${todayStr}T10:15`,
            nowIso
          ).lastInsertRowid
      );

      writeSeedAttachment(db, {
        uploaderId: student2.id,
        parentType: 'submission',
        parentId: subIvonneId,
        originalName: 'entrega_raci_ivonne.txt',
        mimeType: 'text/plain',
        textBody:
          'ENTREGA MATRIZ RACI - IVONNE ANDRADE\n\nRuta critica identificada: A -> B -> C -> E (52 dias).\nMatriz RACI validada por todo el equipo 7TIDG2.\n',
        createdAt: nowIso
      });
    }

    const a2Id = Number(
      insertAssignment.run(
        subIng.id,
        g7.id,
        teacher.id,
        'Especificación de Historias de Usuario y Criterios de Aceptación',
        'Sube el documento con las historias de usuario priorizadas, criterios de aceptación en formato Dado / Cuando / Entonces y trazabilidad hacia los casos de prueba.',
        'Unidad 1 · Requisitos',
        `${twoDaysAgoStr}T23:59`,
        100,
        1,
        '',
        nowIso,
        nowIso
      ).lastInsertRowid
    );

    if (student1) {
      const subHeidyId = Number(
        db
          .prepare(
            `INSERT INTO submissions (
               assignment_id, student_id, status, student_comment, link_url,
               is_late, submitted_at, score, teacher_feedback, graded_at, graded_by, points_awarded, updated_at
             ) VALUES (?, ?, 'graded', ?, '', 0, ?, 96, ?, ?, ?, 30, ?)`
          )
          .run(
            a2Id,
            student1.id,
            'Entrego la especificación completa con las 50 historias de usuario y matriz de pruebas.',
            `${twoDaysAgoStr}T19:40`,
            'Excelente desglose de criterios Dado/Cuando/Entonces y trazabilidad completa con los módulos del sistema.',
            `${yesterdayStr}T11:20`,
            teacher.id,
            nowIso
          ).lastInsertRowid
      );

      writeSeedAttachment(db, {
        uploaderId: student1.id,
        parentType: 'submission',
        parentId: subHeidyId,
        originalName: 'historias_usuario_heidy.md',
        mimeType: 'text/markdown',
        textBody:
          '# Especificación de Historias de Usuario - 7TIDG2\n\n- HU-01 a HU-10: Autenticación y perfil.\n- HU-11 a HU-28: Agenda, filtros y alertas.\n- HU-29 a HU-50: Gamificación, asistente y portal docente.\n',
        createdAt: nowIso
      });

      db.prepare(
        `INSERT INTO submission_comments (assignment_id, student_id, author_id, content, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(
        a2Id,
        student1.id,
        teacher.id,
        'Buen trabajo Heidy, puedes tomar esta misma estructura para la siguiente iteración.',
        nowIso
      );
    }

    insertAssignment.run(
      subWeb.id,
      g7.id,
      teacher.id,
      'Implementación de API REST Segura',
      'Sube tu colección de endpoints protegidos por rol junto con la evidencia de pruebas automatizadas y validación de entrada.',
      'Unidad 2 · Servicios Web',
      `${tomorrowStr}T23:59`,
      100,
      1,
      '',
      nowIso,
      nowIso
    );

    if (g4 && subMath) {
      insertAssignment.run(
        subMath.id,
        g4.id,
        teacher.id,
        'Serie de Sistemas Lineales',
        'Resuelve los ejercicios 1 al 10 por eliminación gaussiana y adjunta el procedimiento escaneado o en PDF.',
        'Unidad 1 · Álgebra Lineal',
        `${inThreeDaysStr}T23:59`,
        100,
        1,
        '',
        nowIso,
        nowIso
      );
    }

    appendAuditLog(db, {
      userId: null,
      action: 'CLASSROOM_SEED_INITIALIZED',
      severity: 'info',
      ipAddress: '127.0.0.1',
      details: { announcements: 2, assignments: g4 && subMath ? 4 : 3 }
    });
  });
}
