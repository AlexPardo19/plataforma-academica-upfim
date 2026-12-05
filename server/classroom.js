import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appendAuditLog,
  getLocalDateTimeString,
  purgeExpiredArtifacts,
  removeDiskAttachmentSafe,
  withTransaction
} from './db.js';
import {
  cleanControlChars,
  getSecurityHeaders,
  isValidLocalDateTime,
  validateUploadedFileContent
} from './security.js';

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_ATTACHMENTS_PER_ITEM = 5;
const MAX_STAGED_FILES_PER_USER = 15;
const CLASSROOM_SUBMISSION_POINTS = 30;

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.md',
  '.csv',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.zip',
  '.json',
  '.js',
  '.py',
  '.html',
  '.css',
  '.sql',
  '.java',
  '.cpp',
  '.c'
]);

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.sh',
  '.bat',
  '.cmd',
  '.app',
  '.dmg',
  '.msi',
  '.dll',
  '.com',
  '.vbs',
  '.ps1',
  '.jar'
]);

const DEFAULT_MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
  '.json': 'application/json',
  '.js': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.html': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
  '.java': 'text/plain; charset=utf-8',
  '.cpp': 'text/plain; charset=utf-8',
  '.c': 'text/plain; charset=utf-8'
};

function validateOptionalHttpUrl(rawUrl) {
  const clean = cleanControlChars(rawUrl);
  if (!clean) return { ok: true, value: '' };
  if (/[\s"'<>\\`]/.test(clean)) {
    return { ok: false, error: 'El enlace contiene espacios o caracteres no permitidos.' };
  }
  if (clean.length > 1024) {
    return { ok: false, error: 'El enlace no puede exceder 1024 caracteres.' };
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'El enlace debe comenzar con http:// o https://.' };
    }
    return { ok: true, value: parsed.href };
  } catch {
    return { ok: false, error: 'El enlace proporcionado no es una URL válida.' };
  }
}

function formatAttachment(row) {
  return {
    id: row.id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at
  };
}

function getAttachmentsMap(db, parentType, parentIds) {
  const map = new Map();
  if (!parentIds || parentIds.length === 0) return map;
  const placeholders = parentIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, parent_id, original_name, mime_type, size_bytes, created_at
       FROM classroom_attachments
       WHERE parent_type = ? AND parent_id IN (${placeholders})
       ORDER BY id ASC`
    )
    .all(parentType, ...parentIds);

  for (const r of rows) {
    if (!map.has(r.parent_id)) map.set(r.parent_id, []);
    map.get(r.parent_id).push(formatAttachment(r));
  }
  return map;
}

const ASSIGNMENT_SELECT_SQL = `
  SELECT a.id, a.subject_id AS subjectId, a.group_id AS groupId, a.teacher_id AS teacherId,
         a.title, a.instructions, a.topic, a.due_at AS dueAt, a.max_score AS maxScore,
         a.allow_late AS allowLate, a.reference_url AS referenceUrl,
         a.created_at AS createdAt, a.updated_at AS updatedAt,
         s.name AS subjectName, s.code AS subjectCode, s.color AS subjectColor,
         g.name AS groupName, u.name AS teacherName
  FROM assignments a
  JOIN subjects s ON s.id = a.subject_id
  JOIN groups g ON g.id = a.group_id
  JOIN users u ON u.id = a.teacher_id
`;

function getAssignmentRowById(db, assignmentId) {
  return db.prepare(`${ASSIGNMENT_SELECT_SQL} WHERE a.id = ?`).get(assignmentId);
}

function getClassroomSubjectsForGroup(db, groupId) {
  if (!groupId) return [];
  return db
    .prepare('SELECT id, code, name, color FROM subjects WHERE group_id = ? ORDER BY name ASC')
    .all(groupId);
}

function emitToGroupStudents(db, sseHub, groupId, payload) {
  const students = db
    .prepare("SELECT id FROM users WHERE role = 'student' AND group_id = ?")
    .all(groupId);
  for (const s of students) {
    sseHub.emitToUser(s.id, 'classroom_update', payload);
  }
}

function sanitizeIdList(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  const unique = new Set();
  for (const val of rawIds) {
    const n = Number(val);
    if (Number.isInteger(n) && n > 0) unique.add(n);
  }
  return Array.from(unique);
}

function bindStagedAttachments(db, uploaderId, stagedIds, parentType, parentId) {
  if (stagedIds.length === 0) return;
  const checkStmt = db.prepare(
    "SELECT id FROM classroom_attachments WHERE id = ? AND uploader_id = ? AND parent_type = 'staged'"
  );
  const updStmt = db.prepare(
    'UPDATE classroom_attachments SET parent_type = ?, parent_id = ? WHERE id = ?'
  );

  for (const attId of stagedIds) {
    const found = checkStmt.get(attId, uploaderId);
    if (!found) {
      throw Object.assign(
        new Error('Uno de los archivos adjuntos no es válido o ya fue asignado.'),
        { status: 400 }
      );
    }
    updStmt.run(parentType, parentId, attId);
  }
}

function formatSubmission(row, attachments = []) {
  if (!row) return null;
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    studentId: row.student_id,
    status: row.status,
    studentComment: row.student_comment || '',
    linkUrl: row.link_url || '',
    isLate: Boolean(row.is_late),
    submittedAt: row.submitted_at || null,
    score: row.score ?? null,
    teacherFeedback: row.teacher_feedback || '',
    gradedAt: row.graded_at || null,
    gradedBy: row.graded_by ?? null,
    pointsAwarded: row.points_awarded || 0,
    updatedAt: row.updated_at,
    attachments
  };
}

function getSubmissionComments(db, assignmentId, studentId) {
  return db
    .prepare(
      `SELECT c.id, c.assignment_id AS assignmentId, c.student_id AS studentId,
              c.author_id AS authorId, u.name AS authorName, u.role AS authorRole,
              c.content, c.created_at AS createdAt
       FROM submission_comments c
       JOIN users u ON u.id = c.author_id
       WHERE c.assignment_id = ? AND c.student_id = ?
       ORDER BY c.id ASC`
    )
    .all(assignmentId, studentId);
}

/**
 * Manejador central de endpoints REST para el módulo Classroom (/api/classroom/*).
 * Retorna true si atendió la ruta; false en caso contrario.
 */
export async function handleClassroomApi(ctx) {
  const {
    req,
    res,
    urlObj,
    pathname,
    method,
    db,
    auth,
    tz,
    sseHub,
    clientIp,
    parseJsonBody,
    sendJson,
    checkRate,
    requireRole,
    teacherTeachesGroup
  } = ctx;

  if (!pathname.startsWith('/api/classroom/')) {
    return false;
  }

  // ------------------------------------------------------------------
  // 1. Subida y descarga segura de archivos adjuntos
  // ------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/classroom/uploads') {
    if (!checkRate(res, `upload:${auth.user.id}`, 30, 60_000)) return true;

    const body = await parseJsonBody(req, 12_582_912); // ~12 MB JSON para base64 de hasta 8 MB binarios
    const rawName = cleanControlChars(path.basename(String(body.fileName || '')));
    if (!rawName || rawName.length > 140) {
      sendJson(res, 400, { error: 'Nombre de archivo inválido (1 a 140 caracteres).' });
      return true;
    }

    const ext = path.extname(rawName).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext) || !ALLOWED_EXTENSIONS.has(ext)) {
      sendJson(res, 400, {
        error:
          'Tipo de archivo no permitido por seguridad. Sube documentos (.pdf, .docx, .xlsx, .pptx, .txt, .md), imágenes, .zip o código fuente académico.'
      });
      return true;
    }

    let rawB64 = String(body.contentBase64 || '').trim();
    const dataPrefixIdx = rawB64.indexOf(';base64,');
    if (rawB64.startsWith('data:') && dataPrefixIdx !== -1) {
      rawB64 = rawB64.slice(dataPrefixIdx + 8);
    }
    rawB64 = rawB64.replace(/\s+/g, '');

    if (!rawB64 || !/^[A-Za-z0-9+/=]+$/.test(rawB64)) {
      sendJson(res, 400, { error: 'Contenido del archivo en formato inválido.' });
      return true;
    }

    const fileBuffer = Buffer.from(rawB64, 'base64');
    if (fileBuffer.length < 1 || fileBuffer.length > MAX_UPLOAD_BYTES) {
      sendJson(res, 400, {
        error: 'El archivo debe pesar entre 1 byte y 8 MB.'
      });
      return true;
    }

    const sigCheck = validateUploadedFileContent(ext, fileBuffer);
    if (!sigCheck.ok) {
      sendJson(res, 400, { error: sigCheck.error });
      return true;
    }

    purgeExpiredArtifacts(db);
    const activeStagedCount = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM classroom_attachments WHERE uploader_id = ? AND parent_type = 'staged'"
      )
      .get(auth.user.id).cnt;
    if (activeStagedCount >= MAX_STAGED_FILES_PER_USER) {
      sendJson(res, 429, {
        error: 'Tienes demasiados archivos temporales sin publicar. Publica o descarta adjuntos antes de subir más.'
      });
      return true;
    }

    const storedName = `${crypto.randomBytes(20).toString('hex')}${ext}`;
    const targetPath = path.join(db.uploadsDir, storedName);
    fs.writeFileSync(targetPath, fileBuffer, { mode: 0o600 });
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // Ignorado
    }

    const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const safeMime = DEFAULT_MIME_BY_EXT[ext] || 'application/octet-stream';
    const nowIso = new Date().toISOString();

    let createdRow;
    try {
      const attId = withTransaction(db, () => {
        const id = Number(
          db
            .prepare(
              `INSERT INTO classroom_attachments (
                 uploader_id, parent_type, parent_id, original_name, stored_name,
                 mime_type, size_bytes, sha256_hash, created_at
               ) VALUES (?, 'staged', NULL, ?, ?, ?, ?, ?, ?)`
            )
            .run(auth.user.id, rawName, storedName, safeMime, fileBuffer.length, sha256Hash, nowIso)
            .lastInsertRowid
        );

        appendAuditLog(db, {
          userId: auth.user.id,
          action: 'CLASSROOM_FILE_UPLOADED',
          severity: 'info',
          ipAddress: clientIp,
          details: { attachmentId: id, originalName: rawName, sizeBytes: fileBuffer.length }
        });

        return id;
      });
      createdRow = db.prepare('SELECT * FROM classroom_attachments WHERE id = ?').get(attId);
    } catch (err) {
      removeDiskAttachmentSafe(db.uploadsDir, storedName);
      throw err;
    }

    sendJson(res, 201, { attachment: formatAttachment(createdRow) });
    return true;
  }

  const stagedDeleteMatch = pathname.match(/^\/api\/classroom\/uploads\/(\d+)$/);
  if (method === 'DELETE' && stagedDeleteMatch) {
    const attId = Number(stagedDeleteMatch[1]);
    const att = db
      .prepare(
        "SELECT id, uploader_id, stored_name FROM classroom_attachments WHERE id = ? AND parent_type = 'staged'"
      )
      .get(attId);
    if (!att) {
      sendJson(res, 404, { error: 'Archivo temporal no encontrado o ya vinculado.' });
      return true;
    }
    if (att.uploader_id !== auth.user.id) {
      sendJson(res, 403, { error: 'No puedes eliminar un archivo subido por otro usuario.' });
      return true;
    }
    db.prepare('DELETE FROM classroom_attachments WHERE id = ?').run(attId);
    removeDiskAttachmentSafe(db.uploadsDir, att.stored_name);
    sendJson(res, 200, { ok: true, deletedId: attId });
    return true;
  }

  const downloadMatch = pathname.match(/^\/api\/classroom\/attachments\/(\d+)\/download$/);
  if (method === 'GET' && downloadMatch) {
    const attachmentId = Number(downloadMatch[1]);
    const att = db.prepare('SELECT * FROM classroom_attachments WHERE id = ?').get(attachmentId);
    if (!att) {
      sendJson(res, 404, { error: 'Archivo adjunto no encontrado.' });
      return true;
    }

    let allowed = false;
    if (att.parent_type === 'staged') {
      allowed = att.uploader_id === auth.user.id;
    } else if (att.parent_type === 'assignment') {
      const asg = db
        .prepare('SELECT id, group_id, teacher_id FROM assignments WHERE id = ?')
        .get(att.parent_id);
      if (!asg) {
        sendJson(res, 404, { error: 'Actividad asociada no encontrada.' });
        return true;
      }
      allowed =
        auth.user.role === 'student'
          ? auth.user.groupId === asg.group_id
          : asg.teacher_id === auth.user.id || teacherTeachesGroup(db, auth.user.id, asg.group_id);
    } else if (att.parent_type === 'announcement') {
      const ann = db
        .prepare('SELECT id, group_id, teacher_id FROM announcements WHERE id = ?')
        .get(att.parent_id);
      if (!ann) {
        sendJson(res, 404, { error: 'Aviso asociado no encontrado.' });
        return true;
      }
      allowed =
        auth.user.role === 'student'
          ? auth.user.groupId === ann.group_id
          : ann.teacher_id === auth.user.id || teacherTeachesGroup(db, auth.user.id, ann.group_id);
    } else if (att.parent_type === 'submission') {
      const sub = db
        .prepare(
          `SELECT s.id, s.student_id, a.group_id, a.teacher_id
           FROM submissions s
           JOIN assignments a ON a.id = s.assignment_id
           WHERE s.id = ?`
        )
        .get(att.parent_id);
      if (!sub) {
        sendJson(res, 404, { error: 'Entrega asociada no encontrada.' });
        return true;
      }
      allowed =
        auth.user.role === 'student'
          ? sub.student_id === auth.user.id
          : sub.teacher_id === auth.user.id || teacherTeachesGroup(db, auth.user.id, sub.group_id);
    }

    if (!allowed) {
      sendJson(res, 403, { error: 'No tienes autorización para descargar este archivo.' });
      return true;
    }

    const baseDir = path.resolve(db.uploadsDir);
    const fullPath = path.resolve(baseDir, att.stored_name);
    if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath)) {
      sendJson(res, 404, { error: 'El archivo no está disponible en almacenamiento.' });
      return true;
    }

    const fileBuf = fs.readFileSync(fullPath);
    const actualHash = crypto.createHash('sha256').update(fileBuf).digest('hex');
    if (actualHash !== att.sha256_hash) {
      appendAuditLog(db, {
        userId: auth.user.id,
        action: 'CLASSROOM_FILE_INTEGRITY_MISMATCH',
        severity: 'critical',
        ipAddress: clientIp,
        details: { attachmentId: att.id }
      });
      sendJson(res, 500, { error: 'Error de verificación de integridad del archivo.' });
      return true;
    }

    const asciiName = att.original_name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
    res.writeHead(200, {
      ...getSecurityHeaders(),
      'Content-Type': att.mime_type || 'application/octet-stream',
      'Content-Length': String(fileBuf.length),
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(att.original_name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store'
    });
    res.end(fileBuf);
    return true;
  }

  // ------------------------------------------------------------------
  // 2. Tablón de Avisos y Comentarios (/api/classroom/announcements)
  // ------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/classroom/announcements') {
    const groupIdParam = urlObj.searchParams.get('groupId');
    const subjectIdParam = urlObj.searchParams.get('subjectId');

    const conditions = [];
    const params = [];

    if (auth.user.role === 'student') {
      if (groupIdParam && Number(groupIdParam) !== auth.user.groupId) {
        sendJson(res, 403, { error: 'No puedes consultar avisos de otro grupo académico.' });
        return true;
      }
      conditions.push('a.group_id = ?');
      params.push(auth.user.groupId || -1);
    } else {
      if (groupIdParam) {
        const gId = Number(groupIdParam);
        if (!teacherTeachesGroup(db, auth.user.id, gId)) {
          sendJson(res, 403, { error: 'No impartes asignaturas en el grupo solicitado.' });
          return true;
        }
        conditions.push('a.group_id = ?');
        params.push(gId);
      } else {
        conditions.push('a.teacher_id = ?');
        params.push(auth.user.id);
      }
    }

    if (subjectIdParam && subjectIdParam !== 'ALL') {
      conditions.push('a.subject_id = ?');
      params.push(Number(subjectIdParam));
    }

    const rows = db
      .prepare(
        `SELECT a.id, a.subject_id AS subjectId, a.group_id AS groupId, a.teacher_id AS teacherId,
                a.title, a.content, a.pinned, a.created_at AS createdAt,
                s.name AS subjectName, s.code AS subjectCode, s.color AS subjectColor,
                g.name AS groupName, u.name AS teacherName
         FROM announcements a
         JOIN subjects s ON s.id = a.subject_id
         JOIN groups g ON g.id = a.group_id
         JOIN users u ON u.id = a.teacher_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY a.pinned DESC, a.id DESC`
      )
      .all(...params);

    const annIds = rows.map((r) => r.id);
    const attMap = getAttachmentsMap(db, 'announcement', annIds);
    const commentsMap = new Map();
    if (annIds.length > 0) {
      const ph = annIds.map(() => '?').join(',');
      const cRows = db
        .prepare(
          `SELECT c.id, c.announcement_id AS announcementId, c.author_id AS authorId,
                  u.name AS authorName, u.role AS authorRole, c.content, c.created_at AS createdAt
           FROM announcement_comments c
           JOIN users u ON u.id = c.author_id
           WHERE c.announcement_id IN (${ph})
           ORDER BY c.id ASC`
        )
        .all(...annIds);
      for (const c of cRows) {
        if (!commentsMap.has(c.announcementId)) commentsMap.set(c.announcementId, []);
        commentsMap.get(c.announcementId).push(c);
      }
    }

    const announcements = rows.map((r) => ({
      ...r,
      pinned: Boolean(r.pinned),
      attachments: attMap.get(r.id) || [],
      comments: commentsMap.get(r.id) || []
    }));

    const subjects =
      auth.user.role === 'student' ? getClassroomSubjectsForGroup(db, auth.user.groupId) : undefined;

    sendJson(res, 200, subjects !== undefined ? { announcements, subjects } : { announcements });
    return true;
  }

  if (method === 'POST' && pathname === '/api/classroom/announcements') {
    if (!requireRole(auth, res, 'teacher')) return true;
    if (!checkRate(res, `ann:${auth.user.id}`, 20, 60_000)) return true;

    const body = await parseJsonBody(req);
    const subjectId = Number(body.subjectId);
    const title = cleanControlChars(body.title);
    const content = cleanControlChars(body.content, { multiline: true });
    const pinned = body.pinned ? 1 : 0;
    const attachmentIds = sanitizeIdList(body.attachmentIds);

    if (!subjectId || title.length < 2 || title.length > 180 || content.length < 1 || content.length > 4000) {
      sendJson(res, 400, {
        error: 'Asignatura, título (2–180 caracteres) y contenido del aviso son obligatorios.'
      });
      return true;
    }
    if (attachmentIds.length > MAX_ATTACHMENTS_PER_ITEM) {
      sendJson(res, 400, { error: 'Máximo 5 archivos adjuntos por publicación.' });
      return true;
    }

    const subject = db
      .prepare('SELECT id, name, group_id, teacher_id FROM subjects WHERE id = ? AND teacher_id = ?')
      .get(subjectId, auth.user.id);
    if (!subject) {
      sendJson(res, 404, { error: 'Materia no encontrada para este docente.' });
      return true;
    }

    const nowIso = new Date().toISOString();
    const annId = withTransaction(db, () => {
      const id = Number(
        db
          .prepare(
            `INSERT INTO announcements (subject_id, group_id, teacher_id, title, content, pinned, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(subject.id, subject.group_id, auth.user.id, title, content, pinned, nowIso).lastInsertRowid
      );
      bindStagedAttachments(db, auth.user.id, attachmentIds, 'announcement', id);
      appendAuditLog(db, {
        userId: auth.user.id,
        action: 'CLASSROOM_ANNOUNCEMENT_CREATED',
        severity: 'info',
        ipAddress: clientIp,
        details: { announcementId: id, subjectId: subject.id, groupId: subject.group_id }
      });
      return id;
    });

    const created = db
      .prepare(
        `SELECT a.id, a.subject_id AS subjectId, a.group_id AS groupId, a.teacher_id AS teacherId,
                a.title, a.content, a.pinned, a.created_at AS createdAt,
                s.name AS subjectName, s.code AS subjectCode, s.color AS subjectColor,
                g.name AS groupName, u.name AS teacherName
         FROM announcements a
         JOIN subjects s ON s.id = a.subject_id
         JOIN groups g ON g.id = a.group_id
         JOIN users u ON u.id = a.teacher_id
         WHERE a.id = ?`
      )
      .get(annId);
    const attMap = getAttachmentsMap(db, 'announcement', [annId]);

    emitToGroupStudents(db, sseHub, subject.group_id, {
      kind: 'announcement',
      title: `Nuevo aviso en ${subject.name}`,
      body: title,
      announcementId: annId
    });

    sendJson(res, 201, {
      announcement: {
        ...created,
        pinned: Boolean(created.pinned),
        attachments: attMap.get(annId) || [],
        comments: []
      }
    });
    return true;
  }

  const annDeleteMatch = pathname.match(/^\/api\/classroom\/announcements\/(\d+)$/);
  if (method === 'DELETE' && annDeleteMatch) {
    if (!requireRole(auth, res, 'teacher')) return true;
    const annId = Number(annDeleteMatch[1]);
    const ann = db
      .prepare('SELECT id, teacher_id FROM announcements WHERE id = ?')
      .get(annId);
    if (!ann) {
      sendJson(res, 404, { error: 'Aviso no encontrado.' });
      return true;
    }
    if (ann.teacher_id !== auth.user.id) {
      sendJson(res, 403, { error: 'Solo el docente autor puede eliminar este aviso.' });
      return true;
    }

    const storedFiles = withTransaction(db, () => {
      const files = db
        .prepare("SELECT stored_name FROM classroom_attachments WHERE parent_type = 'announcement' AND parent_id = ?")
        .all(annId)
        .map((r) => r.stored_name);
      db.prepare("DELETE FROM classroom_attachments WHERE parent_type = 'announcement' AND parent_id = ?").run(annId);
      db.prepare('DELETE FROM announcements WHERE id = ?').run(annId);
      appendAuditLog(db, {
        userId: auth.user.id,
        action: 'CLASSROOM_ANNOUNCEMENT_DELETED',
        severity: 'info',
        ipAddress: clientIp,
        details: { announcementId: annId }
      });
      return files;
    });

    for (const sf of storedFiles) removeDiskAttachmentSafe(db.uploadsDir, sf);
    sendJson(res, 200, { ok: true, deletedId: annId });
    return true;
  }

  const annCommentMatch = pathname.match(/^\/api\/classroom\/announcements\/(\d+)\/comments$/);
  if (method === 'POST' && annCommentMatch) {
    if (!checkRate(res, `ann_cmt:${auth.user.id}`, 30, 60_000)) return true;
    const annId = Number(annCommentMatch[1]);
    const ann = db
      .prepare('SELECT id, group_id, teacher_id, title FROM announcements WHERE id = ?')
      .get(annId);
    if (!ann) {
      sendJson(res, 404, { error: 'Aviso no encontrado.' });
      return true;
    }

    const hasAccess =
      auth.user.role === 'student'
        ? auth.user.groupId === ann.group_id
        : ann.teacher_id === auth.user.id || teacherTeachesGroup(db, auth.user.id, ann.group_id);
    if (!hasAccess) {
      sendJson(res, 403, { error: 'No perteneces al grupo de este aviso.' });
      return true;
    }

    const body = await parseJsonBody(req);
    const content = cleanControlChars(body.content, { multiline: true });
    if (!content || content.length > 1500) {
      sendJson(res, 400, { error: 'El comentario debe tener entre 1 y 1500 caracteres.' });
      return true;
    }

    const nowIso = new Date().toISOString();
    const commentId = Number(
      db
        .prepare(
          'INSERT INTO announcement_comments (announcement_id, author_id, content, created_at) VALUES (?, ?, ?, ?)'
        )
        .run(annId, auth.user.id, content, nowIso).lastInsertRowid
    );

    const comment = db
      .prepare(
        `SELECT c.id, c.announcement_id AS announcementId, c.author_id AS authorId,
                u.name AS authorName, u.role AS authorRole, c.content, c.created_at AS createdAt
         FROM announcement_comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.id = ?`
      )
      .get(commentId);

    if (auth.user.role === 'student') {
      sseHub.emitToUser(ann.teacher_id, 'classroom_update', {
        kind: 'announcement_comment',
        title: `Comentario en aviso: ${ann.title}`,
        body: `${auth.user.name}: ${content.slice(0, 80)}`,
        announcementId: annId
      });
    } else {
      emitToGroupStudents(db, sseHub, ann.group_id, {
        kind: 'announcement_comment',
        title: `Respuesta en aviso: ${ann.title}`,
        body: `${auth.user.name}: ${content.slice(0, 80)}`,
        announcementId: annId
      });
    }

    sendJson(res, 201, { comment });
    return true;
  }

  // ------------------------------------------------------------------
  // 3. Trabajos de Clase (/api/classroom/assignments)
  // ------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/classroom/assignments') {
    const subjectIdParam = urlObj.searchParams.get('subjectId');
    const groupIdParam = urlObj.searchParams.get('groupId');
    const statusParam = (urlObj.searchParams.get('status') || 'all').trim();
    const nowLocal = getLocalDateTimeString(tz);

    if (auth.user.role === 'student') {
      if (groupIdParam && Number(groupIdParam) !== auth.user.groupId) {
        sendJson(res, 403, { error: 'Acceso restringido a las actividades de tu grupo asignado.' });
        return true;
      }
      const conditions = ['a.group_id = ?'];
      const params = [auth.user.groupId || -1];
      if (subjectIdParam && subjectIdParam !== 'ALL') {
        conditions.push('a.subject_id = ?');
        params.push(Number(subjectIdParam));
      }

      const rows = db
        .prepare(
          `${ASSIGNMENT_SELECT_SQL}
           WHERE ${conditions.join(' AND ')}
           ORDER BY a.due_at ASC, a.id DESC`
        )
        .all(...params);

      const asgIds = rows.map((r) => r.id);
      const asgAttMap = getAttachmentsMap(db, 'assignment', asgIds);

      const subMap = new Map();
      const subAttMap = new Map();
      const commentCountMap = new Map();

      if (asgIds.length > 0) {
        const ph = asgIds.map(() => '?').join(',');
        const subs = db
          .prepare(
            `SELECT * FROM submissions WHERE student_id = ? AND assignment_id IN (${ph})`
          )
          .all(auth.user.id, ...asgIds);
        const subIds = subs.map((s) => s.id);
        const loadedSubAtts = getAttachmentsMap(db, 'submission', subIds);
        for (const [k, v] of loadedSubAtts.entries()) subAttMap.set(k, v);
        for (const s of subs) subMap.set(s.assignment_id, s);

        const cCounts = db
          .prepare(
            `SELECT assignment_id, COUNT(*) AS cnt
             FROM submission_comments
             WHERE student_id = ? AND assignment_id IN (${ph})
             GROUP BY assignment_id`
          )
          .all(auth.user.id, ...asgIds);
        for (const cc of cCounts) commentCountMap.set(cc.assignment_id, cc.cnt);
      }

      let pendingCount = 0;
      let submittedCount = 0;
      let gradedCount = 0;
      let earnedSum = 0;
      let maxSum = 0;

      const enrichedAll = rows.map((r) => {
        const subRow = subMap.get(r.id);
        const mySubmission = subRow ? formatSubmission(subRow, subAttMap.get(subRow.id) || []) : null;
        const effectiveStatus = !mySubmission || mySubmission.status === 'draft'
          ? 'pending'
          : mySubmission.status;

        if (effectiveStatus === 'pending' || effectiveStatus === 'returned') pendingCount += 1;
        else if (effectiveStatus === 'submitted') submittedCount += 1;
        else if (effectiveStatus === 'graded') {
          gradedCount += 1;
          if (mySubmission.score !== null) {
            earnedSum += Number(mySubmission.score);
            maxSum += Number(r.maxScore);
          }
        }

        return {
          ...r,
          allowLate: Boolean(r.allowLate),
          attachments: asgAttMap.get(r.id) || [],
          mySubmission,
          effectiveStatus,
          isOverdue: (effectiveStatus === 'pending' || effectiveStatus === 'returned') && nowLocal > r.dueAt,
          commentsCount: commentCountMap.get(r.id) || 0
        };
      });

      const statusRank = (it) => {
        if (it.effectiveStatus === 'pending' || it.effectiveStatus === 'returned') {
          return it.isOverdue ? 1 : 0;
        }
        return 2;
      };

      const filtered = enrichedAll
        .filter((item) => {
          if (statusParam === 'all' || !statusParam) return true;
          if (statusParam === 'pending') {
            return item.effectiveStatus === 'pending' || item.effectiveStatus === 'returned';
          }
          return item.effectiveStatus === statusParam;
        })
        .sort((a, b) => {
          const rA = statusRank(a);
          const rB = statusRank(b);
          if (rA !== rB) return rA - rB;
          return b.id - a.id;
        });

      const subjects = getClassroomSubjectsForGroup(db, auth.user.groupId);

      sendJson(res, 200, {
        assignments: filtered,
        subjects,
        nowLocal,
        summary: {
          totalCount: enrichedAll.length,
          pendingCount,
          submittedCount,
          gradedCount,
          averagePercent: maxSum > 0 ? Math.round((earnedSum / maxSum) * 1000) / 10 : null
        }
      });
      return true;
    }

    // Vista Docente
    const conditions = ['a.teacher_id = ?'];
    const params = [auth.user.id];
    if (groupIdParam && groupIdParam !== 'ALL') {
      const gId = Number(groupIdParam);
      if (!teacherTeachesGroup(db, auth.user.id, gId)) {
        sendJson(res, 403, { error: 'No impartes clases en el grupo seleccionado.' });
        return true;
      }
      conditions.push('a.group_id = ?');
      params.push(gId);
    }
    if (subjectIdParam && subjectIdParam !== 'ALL') {
      conditions.push('a.subject_id = ?');
      params.push(Number(subjectIdParam));
    }

    const rows = db
      .prepare(
        `SELECT a.id, a.subject_id AS subjectId, a.group_id AS groupId, a.teacher_id AS teacherId,
                a.title, a.instructions, a.topic, a.due_at AS dueAt, a.max_score AS maxScore,
                a.allow_late AS allowLate, a.reference_url AS referenceUrl,
                a.created_at AS createdAt, a.updated_at AS updatedAt,
                s.name AS subjectName, s.code AS subjectCode, s.color AS subjectColor,
                g.name AS groupName,
                (SELECT COUNT(*) FROM users u WHERE u.group_id = a.group_id AND u.role = 'student') AS enrolledCount,
                (SELECT COUNT(*) FROM submissions sb WHERE sb.assignment_id = a.id AND sb.status IN ('submitted', 'graded')) AS submittedCount,
                (SELECT COUNT(*) FROM submissions sb WHERE sb.assignment_id = a.id AND sb.status = 'submitted') AS pendingReviewCount,
                (SELECT COUNT(*) FROM submissions sb WHERE sb.assignment_id = a.id AND sb.status = 'graded') AS gradedCount
         FROM assignments a
         JOIN subjects s ON s.id = a.subject_id
         JOIN groups g ON g.id = a.group_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY a.id DESC`
      )
      .all(...params);

    const asgAttMap = getAttachmentsMap(
      db,
      'assignment',
      rows.map((r) => r.id)
    );

    const assignments = rows.map((r) => ({
      ...r,
      allowLate: Boolean(r.allowLate),
      attachments: asgAttMap.get(r.id) || []
    }));

    sendJson(res, 200, { assignments, nowLocal });
    return true;
  }

  if (method === 'POST' && pathname === '/api/classroom/assignments') {
    if (!requireRole(auth, res, 'teacher')) return true;
    if (!checkRate(res, `asg:${auth.user.id}`, 30, 60_000)) return true;

    const body = await parseJsonBody(req);
    const subjectId = Number(body.subjectId);
    const title = cleanControlChars(body.title);
    const instructions = cleanControlChars(body.instructions, { multiline: true });
    const topic = cleanControlChars(body.topic || 'General') || 'General';
    const dueAt = cleanControlChars(body.dueAt);
    const rawScore = Number(body.maxScore ?? 100);
    const maxScore = Number.isFinite(rawScore) ? Math.round(rawScore) : 100;
    const allowLate = body.allowLate === false ? 0 : 1;
    const urlCheck = validateOptionalHttpUrl(body.referenceUrl || '');
    const attachmentIds = sanitizeIdList(body.attachmentIds);

    if (!subjectId || title.length < 2 || title.length > 200) {
      sendJson(res, 400, { error: 'Selecciona una asignatura e ingresa un título (2–200 caracteres).' });
      return true;
    }
    if (instructions.length > 6000 || topic.length < 1 || topic.length > 80) {
      sendJson(res, 400, { error: 'Las instrucciones (máx. 6000) o el tema (1–80) exceden el límite permitido.' });
      return true;
    }
    if (!isValidLocalDateTime(dueAt)) {
      sendJson(res, 400, { error: 'Fecha y hora límite inválida (usa formato YYYY-MM-DDTHH:MM).' });
      return true;
    }
    const nowLocal = getLocalDateTimeString(tz);
    if (dueAt < nowLocal) {
      sendJson(res, 400, { error: 'La fecha límite de entrega debe ser igual o posterior al momento actual.' });
      return true;
    }
    if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 1000) {
      sendJson(res, 400, { error: 'La calificación máxima debe ser un entero entre 1 y 1000 puntos.' });
      return true;
    }
    if (!urlCheck.ok) {
      sendJson(res, 400, { error: urlCheck.error });
      return true;
    }
    if (attachmentIds.length > MAX_ATTACHMENTS_PER_ITEM) {
      sendJson(res, 400, { error: 'Máximo 5 archivos de apoyo por actividad.' });
      return true;
    }

    const subject = db
      .prepare('SELECT id, name, group_id, teacher_id FROM subjects WHERE id = ? AND teacher_id = ?')
      .get(subjectId, auth.user.id);
    if (!subject) {
      sendJson(res, 404, { error: 'Asignatura no encontrada para este docente.' });
      return true;
    }

    const nowIso = new Date().toISOString();
    const asgId = withTransaction(db, () => {
      const id = Number(
        db
          .prepare(
            `INSERT INTO assignments (
               subject_id, group_id, teacher_id, title, instructions, topic,
               due_at, max_score, allow_late, reference_url, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            subject.id,
            subject.group_id,
            auth.user.id,
            title,
            instructions,
            topic,
            dueAt,
            maxScore,
            allowLate,
            urlCheck.value,
            nowIso,
            nowIso
          ).lastInsertRowid
      );

      bindStagedAttachments(db, auth.user.id, attachmentIds, 'assignment', id);
      appendAuditLog(db, {
        userId: auth.user.id,
        action: 'CLASSROOM_ASSIGNMENT_CREATED',
        severity: 'info',
        ipAddress: clientIp,
        details: { assignmentId: id, subjectId: subject.id, groupId: subject.group_id, maxScore }
      });
      return id;
    });

    const assignment = getAssignmentRowById(db, asgId);

    const attMap = getAttachmentsMap(db, 'assignment', [asgId]);
    emitToGroupStudents(db, sseHub, subject.group_id, {
      kind: 'assignment_created',
      title: `Nueva actividad en ${subject.name}`,
      body: `${title} · Vence ${dueAt.replace('T', ' ')}`,
      assignmentId: asgId
    });

    sendJson(res, 201, {
      assignment: {
        ...assignment,
        allowLate: Boolean(assignment.allowLate),
        attachments: attMap.get(asgId) || []
      }
    });
    return true;
  }

  const asgItemMatch = pathname.match(/^\/api\/classroom\/assignments\/(\d+)$/);
  if (asgItemMatch) {
    const assignmentId = Number(asgItemMatch[1]);
    const asg = getAssignmentRowById(db, assignmentId);

    if (!asg) {
      sendJson(res, 404, { error: 'Actividad de clase no encontrada.' });
      return true;
    }

    if (method === 'GET') {
      const nowLocal = getLocalDateTimeString(tz);
      const asgAttachments = getAttachmentsMap(db, 'assignment', [assignmentId]).get(assignmentId) || [];
      const formattedAsg = {
        ...asg,
        allowLate: Boolean(asg.allowLate),
        attachments: asgAttachments
      };

      if (auth.user.role === 'student') {
        if (auth.user.groupId !== asg.groupId) {
          sendJson(res, 403, { error: 'Esta actividad pertenece a otro grupo académico.' });
          return true;
        }
        const subRow = db
          .prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?')
          .get(assignmentId, auth.user.id);
        const subAtts = subRow
          ? getAttachmentsMap(db, 'submission', [subRow.id]).get(subRow.id) || []
          : [];
        const comments = getSubmissionComments(db, assignmentId, auth.user.id);
        sendJson(res, 200, {
          assignment: formattedAsg,
          mySubmission: formatSubmission(subRow, subAtts),
          comments,
          nowLocal
        });
        return true;
      }

      if (asg.teacherId !== auth.user.id) {
        sendJson(res, 403, { error: 'Solo el docente titular puede revisar las entregas de esta actividad.' });
        return true;
      }

      const students = db
        .prepare(
          `SELECT id, name, email FROM users WHERE role = 'student' AND group_id = ? ORDER BY name ASC`
        )
        .all(asg.groupId);
      const subRows = db
        .prepare('SELECT * FROM submissions WHERE assignment_id = ?')
        .all(assignmentId);
      const subByStudent = new Map(subRows.map((s) => [s.student_id, s]));
      const subAttMap = getAttachmentsMap(
        db,
        'submission',
        subRows.map((s) => s.id)
      );
      const allComments = db
        .prepare(
          `SELECT c.id, c.assignment_id AS assignmentId, c.student_id AS studentId,
                  c.author_id AS authorId, u.name AS authorName, u.role AS authorRole,
                  c.content, c.created_at AS createdAt
           FROM submission_comments c
           JOIN users u ON u.id = c.author_id
           WHERE c.assignment_id = ?
           ORDER BY c.id ASC`
        )
        .all(assignmentId);
      const commentsByStudent = new Map();
      for (const c of allComments) {
        if (!commentsByStudent.has(c.studentId)) commentsByStudent.set(c.studentId, []);
        commentsByStudent.get(c.studentId).push(c);
      }

      const roster = students.map((st) => {
        const subRow = subByStudent.get(st.id);
        const submission = subRow ? formatSubmission(subRow, subAttMap.get(subRow.id) || []) : null;
        const effectiveStatus = !submission || submission.status === 'draft' ? 'pending' : submission.status;
        return {
          student: st,
          submission,
          effectiveStatus,
          comments: commentsByStudent.get(st.id) || []
        };
      });

      sendJson(res, 200, { assignment: formattedAsg, roster, nowLocal });
      return true;
    }

    if (method === 'PUT') {
      if (!requireRole(auth, res, 'teacher')) return true;
      if (asg.teacherId !== auth.user.id) {
        sendJson(res, 403, { error: 'Solo el docente titular puede editar esta actividad.' });
        return true;
      }

      const body = await parseJsonBody(req);
      const title = cleanControlChars(body.title ?? asg.title);
      const instructions = cleanControlChars(body.instructions ?? asg.instructions, { multiline: true });
      const topic = cleanControlChars(body.topic ?? asg.topic) || 'General';
      const dueAt = cleanControlChars(body.dueAt ?? asg.dueAt);
      const rawScore = Number(body.maxScore ?? asg.maxScore);
      const maxScore = Number.isFinite(rawScore) ? Math.round(rawScore) : asg.maxScore;
      const allowLate = body.allowLate !== undefined ? (body.allowLate ? 1 : 0) : asg.allowLate;
      const urlCheck = validateOptionalHttpUrl(body.referenceUrl ?? asg.referenceUrl);

      if (title.length < 2 || title.length > 200 || instructions.length > 6000 || topic.length > 80) {
        sendJson(res, 400, { error: 'Datos de actividad fuera de rango permitido.' });
        return true;
      }
      if (!isValidLocalDateTime(dueAt)) {
        sendJson(res, 400, { error: 'Fecha límite inválida.' });
        return true;
      }
      const nowLocal = getLocalDateTimeString(tz);
      if (dueAt !== asg.dueAt && dueAt < nowLocal) {
        sendJson(res, 400, { error: 'La nueva fecha límite no puede estar en el pasado.' });
        return true;
      }
      if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 1000) {
        sendJson(res, 400, { error: 'El puntaje máximo debe estar entre 1 y 1000.' });
        return true;
      }
      if (!urlCheck.ok) {
        sendJson(res, 400, { error: urlCheck.error });
        return true;
      }

      const highestGraded = db
        .prepare('SELECT MAX(score) AS maxGiven FROM submissions WHERE assignment_id = ? AND score IS NOT NULL')
        .get(assignmentId)?.maxGiven;
      if (highestGraded !== null && highestGraded !== undefined && maxScore < highestGraded) {
        sendJson(res, 400, {
          error: `No puedes bajar el puntaje máximo por debajo de una calificación ya otorgada (${highestGraded}).`
        });
        return true;
      }

      const newAttIds = sanitizeIdList(body.attachmentIds);
      const keepIds = body.keepAttachmentIds !== undefined ? new Set(sanitizeIdList(body.keepAttachmentIds)) : null;

      const existingAtts = db
        .prepare("SELECT id, stored_name FROM classroom_attachments WHERE parent_type = 'assignment' AND parent_id = ?")
        .all(assignmentId);
      const survivingCount =
        keepIds !== null ? existingAtts.filter((ea) => keepIds.has(ea.id)).length : existingAtts.length;

      if (survivingCount + newAttIds.length > MAX_ATTACHMENTS_PER_ITEM) {
        sendJson(res, 400, { error: 'Máximo 5 archivos de apoyo por actividad.' });
        return true;
      }

      const removedDiskFiles = [];
      const nowIso = new Date().toISOString();

      withTransaction(db, () => {
        db.prepare(
          `UPDATE assignments
           SET title = ?, instructions = ?, topic = ?, due_at = ?, max_score = ?,
               allow_late = ?, reference_url = ?, updated_at = ?
           WHERE id = ?`
        ).run(title, instructions, topic, dueAt, maxScore, allowLate, urlCheck.value, nowIso, assignmentId);

        if (keepIds !== null) {
          for (const ea of existingAtts) {
            if (!keepIds.has(ea.id)) {
              db.prepare('DELETE FROM classroom_attachments WHERE id = ?').run(ea.id);
              removedDiskFiles.push(ea.stored_name);
            }
          }
        }
        bindStagedAttachments(db, auth.user.id, newAttIds, 'assignment', assignmentId);
      });

      for (const sf of removedDiskFiles) removeDiskAttachmentSafe(db.uploadsDir, sf);

      const updated = getAssignmentRowById(db, assignmentId);
      const attMap = getAttachmentsMap(db, 'assignment', [assignmentId]);
      sendJson(res, 200, {
        assignment: {
          ...updated,
          allowLate: Boolean(updated.allowLate),
          attachments: attMap.get(assignmentId) || []
        }
      });
      return true;
    }

    if (method === 'DELETE') {
      if (!requireRole(auth, res, 'teacher')) return true;
      if (asg.teacherId !== auth.user.id) {
        sendJson(res, 403, { error: 'Solo el docente titular puede eliminar esta actividad.' });
        return true;
      }

      const storedFiles = withTransaction(db, () => {
        const asgFiles = db
          .prepare("SELECT stored_name FROM classroom_attachments WHERE parent_type = 'assignment' AND parent_id = ?")
          .all(assignmentId)
          .map((r) => r.stored_name);
        const subIds = db
          .prepare('SELECT id FROM submissions WHERE assignment_id = ?')
          .all(assignmentId)
          .map((r) => r.id);
        let subFiles = [];
        if (subIds.length > 0) {
          const ph = subIds.map(() => '?').join(',');
          subFiles = db
            .prepare(
              `SELECT stored_name FROM classroom_attachments WHERE parent_type = 'submission' AND parent_id IN (${ph})`
            )
            .all(...subIds)
            .map((r) => r.stored_name);
          db.prepare(
            `DELETE FROM classroom_attachments WHERE parent_type = 'submission' AND parent_id IN (${ph})`
          ).run(...subIds);
        }
        db.prepare("DELETE FROM classroom_attachments WHERE parent_type = 'assignment' AND parent_id = ?").run(
          assignmentId
        );
        db.prepare('DELETE FROM assignments WHERE id = ?').run(assignmentId);
        appendAuditLog(db, {
          userId: auth.user.id,
          action: 'CLASSROOM_ASSIGNMENT_DELETED',
          severity: 'warning',
          ipAddress: clientIp,
          details: { assignmentId }
        });
        return [...asgFiles, ...subFiles];
      });

      for (const sf of storedFiles) removeDiskAttachmentSafe(db.uploadsDir, sf);
      sendJson(res, 200, { ok: true, deletedId: assignmentId });
      return true;
    }
  }

  // ------------------------------------------------------------------
  // 4. Entregar y anular entrega del Estudiante (/submit, /unsubmit)
  // ------------------------------------------------------------------
  const submitMatch = pathname.match(/^\/api\/classroom\/assignments\/(\d+)\/(submit|unsubmit)$/);
  if (method === 'POST' && submitMatch) {
    if (!requireRole(auth, res, 'student')) return true;
    const assignmentId = Number(submitMatch[1]);
    const action = submitMatch[2];

    const asg = db
      .prepare(
        `SELECT a.*, s.name AS subjectName
         FROM assignments a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.id = ?`
      )
      .get(assignmentId);
    if (!asg) {
      sendJson(res, 404, { error: 'Actividad no encontrada.' });
      return true;
    }
    if (auth.user.groupId !== asg.group_id) {
      sendJson(res, 403, { error: 'No perteneces al grupo asignado a esta actividad.' });
      return true;
    }

    const nowLocal = getLocalDateTimeString(tz);
    const nowIso = new Date().toISOString();

    if (action === 'unsubmit') {
      const existing = db
        .prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?')
        .get(assignmentId, auth.user.id);
      if (!existing || existing.status === 'draft') {
        sendJson(res, 400, { error: 'Aún no has entregado esta actividad.' });
        return true;
      }
      if (existing.status === 'graded') {
        sendJson(res, 400, {
          error: 'No puedes anular una entrega ya calificada por el docente.'
        });
        return true;
      }

      const result = withTransaction(db, () => {
        let pointsDelta = 0;
        if (existing.points_awarded > 0) {
          pointsDelta = -existing.points_awarded;
          db.prepare('UPDATE users SET streak_points = MAX(0, streak_points - ?) WHERE id = ?').run(
            existing.points_awarded,
            auth.user.id
          );
        }
        db.prepare(
          "UPDATE submissions SET status = 'draft', submitted_at = NULL, points_awarded = 0, updated_at = ? WHERE id = ?"
        ).run(nowIso, existing.id);

        appendAuditLog(db, {
          userId: auth.user.id,
          action: 'CLASSROOM_SUBMISSION_UNSUBMITTED',
          severity: 'info',
          ipAddress: clientIp,
          details: { assignmentId, submissionId: existing.id }
        });

        const updatedSub = db.prepare('SELECT * FROM submissions WHERE id = ?').get(existing.id);
        const subAtts = getAttachmentsMap(db, 'submission', [existing.id]).get(existing.id) || [];
        const userRow = db.prepare('SELECT streak_points FROM users WHERE id = ?').get(auth.user.id);
        return {
          submission: formatSubmission(updatedSub, subAtts),
          pointsDelta,
          streakPoints: userRow?.streak_points || 0
        };
      });

      sendJson(res, 200, result);
      return true;
    }

    // action === 'submit'
    if (!checkRate(res, `submit:${auth.user.id}`, 30, 60_000)) return true;
    const isLate = nowLocal > asg.due_at ? 1 : 0;
    if (isLate && !asg.allow_late) {
      sendJson(res, 400, {
        error: 'El plazo de entrega ha cerrado y esta actividad no admite envíos tardíos.'
      });
      return true;
    }

    const body = await parseJsonBody(req);
    const studentComment = cleanControlChars(body.studentComment || '', { multiline: true });
    if (studentComment.length > 4000) {
      sendJson(res, 400, { error: 'El comentario de entrega no puede exceder 4000 caracteres.' });
      return true;
    }
    const urlCheck = validateOptionalHttpUrl(body.linkUrl || '');
    if (!urlCheck.ok) {
      sendJson(res, 400, { error: urlCheck.error });
      return true;
    }

    const newAttIds = sanitizeIdList(body.attachmentIds);
    const keepIds = sanitizeIdList(body.keepAttachmentIds);
    if (newAttIds.length + keepIds.length > MAX_ATTACHMENTS_PER_ITEM) {
      sendJson(res, 400, { error: 'Máximo 5 archivos adjuntos por entrega.' });
      return true;
    }

    const existing = db
      .prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?')
      .get(assignmentId, auth.user.id);
    if (existing && existing.status === 'graded') {
      sendJson(res, 400, {
        error: 'Esta entrega ya fue calificada. Solicita al docente devolverla para poder reenviar.'
      });
      return true;
    }

    let validKeepCount = 0;
    if (existing && keepIds.length > 0) {
      const ph = keepIds.map(() => '?').join(',');
      validKeepCount = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM classroom_attachments
           WHERE parent_type = 'submission' AND parent_id = ? AND id IN (${ph})`
        )
        .get(existing.id, ...keepIds).cnt;
    }

    if (newAttIds.length === 0 && validKeepCount === 0 && !studentComment && !urlCheck.value) {
      sendJson(res, 400, {
        error: 'Adjunta al menos un archivo, un enlace válido o un comentario antes de entregar.'
      });
      return true;
    }

    let removedDiskFiles = [];
    const submitOutcome = withTransaction(db, () => {
      let subId;
      let pointsDelta = 0;

      if (existing) {
        subId = existing.id;
        const shouldAward = !isLate && existing.points_awarded === 0;
        const awarded = shouldAward ? CLASSROOM_SUBMISSION_POINTS : existing.points_awarded;
        pointsDelta = shouldAward ? CLASSROOM_SUBMISSION_POINTS : 0;

        db.prepare(
          `UPDATE submissions
           SET status = 'submitted', student_comment = ?, link_url = ?, is_late = ?,
               submitted_at = ?, points_awarded = ?, updated_at = ?
           WHERE id = ?`
        ).run(studentComment, urlCheck.value, isLate, nowLocal, awarded, nowIso, subId);

        if (shouldAward) {
          db.prepare('UPDATE users SET streak_points = streak_points + ? WHERE id = ?').run(
            CLASSROOM_SUBMISSION_POINTS,
            auth.user.id
          );
        }

        const keepSet = new Set(keepIds);
        const existingAtts = db
          .prepare("SELECT id, stored_name FROM classroom_attachments WHERE parent_type = 'submission' AND parent_id = ?")
          .all(subId);
        for (const ea of existingAtts) {
          if (!keepSet.has(ea.id)) {
            db.prepare('DELETE FROM classroom_attachments WHERE id = ?').run(ea.id);
            removedDiskFiles.push(ea.stored_name);
          }
        }
      } else {
        const awarded = isLate ? 0 : CLASSROOM_SUBMISSION_POINTS;
        pointsDelta = awarded;
        subId = Number(
          db
            .prepare(
              `INSERT INTO submissions (
                 assignment_id, student_id, status, student_comment, link_url,
                 is_late, submitted_at, points_awarded, updated_at
               ) VALUES (?, ?, 'submitted', ?, ?, ?, ?, ?, ?)`
            )
            .run(
              assignmentId,
              auth.user.id,
              studentComment,
              urlCheck.value,
              isLate,
              nowLocal,
              awarded,
              nowIso
            ).lastInsertRowid
        );
        if (awarded > 0) {
          db.prepare('UPDATE users SET streak_points = streak_points + ? WHERE id = ?').run(
            awarded,
            auth.user.id
          );
        }
      }

      bindStagedAttachments(db, auth.user.id, newAttIds, 'submission', subId);
      appendAuditLog(db, {
        userId: auth.user.id,
        action: 'CLASSROOM_SUBMISSION_SUBMITTED',
        severity: 'info',
        ipAddress: clientIp,
        details: { assignmentId, submissionId: subId, isLate: Boolean(isLate), attachments: newAttIds.length + validKeepCount }
      });

      const subRow = db.prepare('SELECT * FROM submissions WHERE id = ?').get(subId);
      const subAtts = getAttachmentsMap(db, 'submission', [subId]).get(subId) || [];
      const userRow = db.prepare('SELECT streak_points FROM users WHERE id = ?').get(auth.user.id);
      return {
        submission: formatSubmission(subRow, subAtts),
        pointsDelta,
        streakPoints: userRow?.streak_points || 0
      };
    });

    for (const sf of removedDiskFiles) removeDiskAttachmentSafe(db.uploadsDir, sf);

    sseHub.emitToUser(asg.teacher_id, 'classroom_update', {
      kind: 'submission_received',
      title: `Entrega recibida: ${asg.title}`,
      body: `${auth.user.name} entregó su trabajo en ${asg.subjectName}.`,
      assignmentId
    });

    sendJson(res, 200, submitOutcome);
    return true;
  }

  // ------------------------------------------------------------------
  // 5. Calificar y Devolver Entregas (Docente)
  // ------------------------------------------------------------------
  const gradeMatch = pathname.match(/^\/api\/classroom\/assignments\/(\d+)\/grade$/);
  if (method === 'POST' && gradeMatch) {
    if (!requireRole(auth, res, 'teacher')) return true;
    const assignmentId = Number(gradeMatch[1]);
    const asg = db
      .prepare(
        `SELECT a.*, s.name AS subjectName
         FROM assignments a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.id = ?`
      )
      .get(assignmentId);

    if (!asg) {
      sendJson(res, 404, { error: 'Actividad no encontrada.' });
      return true;
    }
    if (asg.teacher_id !== auth.user.id) {
      sendJson(res, 403, { error: 'Solo el docente titular puede calificar esta actividad.' });
      return true;
    }

    const body = await parseJsonBody(req);
    const studentId = Number(body.studentId);
    const action = body.action === 'return' ? 'return' : 'grade';
    const teacherFeedback = cleanControlChars(body.teacherFeedback || '', { multiline: true });

    if (!studentId) {
      sendJson(res, 400, { error: 'Selecciona al estudiante que deseas evaluar.' });
      return true;
    }
    if (teacherFeedback.length > 4000) {
      sendJson(res, 400, { error: 'La retroalimentación no puede exceder 4000 caracteres.' });
      return true;
    }

    const student = db
      .prepare("SELECT id, name, group_id FROM users WHERE id = ? AND role = 'student'")
      .get(studentId);
    if (!student) {
      sendJson(res, 404, { error: 'Estudiante no encontrado.' });
      return true;
    }
    if (student.group_id !== asg.group_id) {
      sendJson(res, 403, { error: 'El estudiante no pertenece al grupo de esta actividad.' });
      return true;
    }

    let score = null;
    if (body.score !== null && body.score !== undefined && body.score !== '') {
      const parsed = Number(body.score);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > asg.max_score) {
        sendJson(res, 400, {
          error: `La calificación debe ser un número entre 0 y ${asg.max_score}.`
        });
        return true;
      }
      score = Math.round(parsed * 100) / 100;
    } else if (action === 'grade') {
      sendJson(res, 400, {
        error: `Ingresa una calificación numérica válida (0 a ${asg.max_score}).`
      });
      return true;
    }

    const nowLocal = getLocalDateTimeString(tz);
    const nowIso = new Date().toISOString();
    const nextStatus = action === 'return' ? 'returned' : 'graded';

    const gradedSub = withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?')
        .get(assignmentId, studentId);

      let subId;
      if (existing) {
        subId = existing.id;
        db.prepare(
          `UPDATE submissions
           SET status = ?, score = ?, teacher_feedback = ?, graded_at = ?, graded_by = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextStatus, score, teacherFeedback, nowLocal, auth.user.id, nowIso, subId);
      } else {
        subId = Number(
          db
            .prepare(
              `INSERT INTO submissions (
                 assignment_id, student_id, status, score, teacher_feedback,
                 graded_at, graded_by, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(assignmentId, studentId, nextStatus, score, teacherFeedback, nowLocal, auth.user.id, nowIso)
            .lastInsertRowid
        );
      }

      appendAuditLog(db, {
        userId: auth.user.id,
        action: action === 'return' ? 'CLASSROOM_SUBMISSION_RETURNED' : 'CLASSROOM_SUBMISSION_GRADED',
        severity: 'info',
        ipAddress: clientIp,
        details: { assignmentId, studentId, score, status: nextStatus }
      });

      const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(subId);
      const subAtts = getAttachmentsMap(db, 'submission', [subId]).get(subId) || [];
      return formatSubmission(row, subAtts);
    });

    sseHub.emitToUser(studentId, 'classroom_update', {
      kind: action === 'return' ? 'submission_returned' : 'submission_graded',
      title:
        action === 'return'
          ? `Entrega devuelta para corrección: ${asg.title}`
          : `Calificación publicada: ${asg.title}`,
      body:
        score !== null
          ? `${asg.subjectName} · Calificación: ${score}/${asg.max_score}`
          : `${asg.subjectName} · Revisa los comentarios de tu docente`,
      assignmentId
    });

    sendJson(res, 200, { submission: gradedSub });
    return true;
  }

  // ------------------------------------------------------------------
  // 6. Comentarios Privados en Entregas
  // ------------------------------------------------------------------
  const subCommentMatch = pathname.match(/^\/api\/classroom\/assignments\/(\d+)\/comments$/);
  if (method === 'POST' && subCommentMatch) {
    if (!checkRate(res, `sub_cmt:${auth.user.id}`, 30, 60_000)) return true;
    const assignmentId = Number(subCommentMatch[1]);
    const asg = db
      .prepare('SELECT id, group_id, teacher_id, title FROM assignments WHERE id = ?')
      .get(assignmentId);
    if (!asg) {
      sendJson(res, 404, { error: 'Actividad no encontrada.' });
      return true;
    }

    const body = await parseJsonBody(req);
    const content = cleanControlChars(body.content, { multiline: true });
    if (!content || content.length > 2000) {
      sendJson(res, 400, { error: 'El comentario debe tener entre 1 y 2000 caracteres.' });
      return true;
    }

    let targetStudentId;
    if (auth.user.role === 'student') {
      if (auth.user.groupId !== asg.group_id) {
        sendJson(res, 403, { error: 'No perteneces al grupo de esta actividad.' });
        return true;
      }
      targetStudentId = auth.user.id;
    } else {
      if (asg.teacher_id !== auth.user.id) {
        sendJson(res, 403, { error: 'Solo el docente titular puede comentar en estas entregas.' });
        return true;
      }
      targetStudentId = Number(body.studentId);
      const st = db
        .prepare("SELECT id, group_id FROM users WHERE id = ? AND role = 'student'")
        .get(targetStudentId);
      if (!st || st.group_id !== asg.group_id) {
        sendJson(res, 400, { error: 'Estudiante inválido para esta actividad.' });
        return true;
      }
    }

    const nowIso = new Date().toISOString();
    const commentId = Number(
      db
        .prepare(
          `INSERT INTO submission_comments (assignment_id, student_id, author_id, content, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(assignmentId, targetStudentId, auth.user.id, content, nowIso).lastInsertRowid
    );

    const comment = db
      .prepare(
        `SELECT c.id, c.assignment_id AS assignmentId, c.student_id AS studentId,
                c.author_id AS authorId, u.name AS authorName, u.role AS authorRole,
                c.content, c.created_at AS createdAt
         FROM submission_comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.id = ?`
      )
      .get(commentId);

    const recipientId = auth.user.role === 'student' ? asg.teacher_id : targetStudentId;
    sseHub.emitToUser(recipientId, 'classroom_update', {
      kind: 'submission_comment',
      title: `Comentario en ${asg.title}`,
      body: `${auth.user.name}: ${content.slice(0, 80)}`,
      assignmentId,
      studentId: targetStudentId
    });

    sendJson(res, 201, { comment });
    return true;
  }

  // ------------------------------------------------------------------
  // 7. Libro de Calificaciones (/api/classroom/gradebook)
  // ------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/classroom/gradebook') {
    if (auth.user.role === 'student') {
      const rows = db
        .prepare(
          `SELECT a.id AS assignmentId, a.title, a.topic, a.due_at AS dueAt, a.max_score AS maxScore,
                  s.id AS subjectId, s.code AS subjectCode, s.name AS subjectName, s.color AS subjectColor,
                  sb.status, sb.score, sb.teacher_feedback AS teacherFeedback,
                  sb.submitted_at AS submittedAt, sb.graded_at AS gradedAt, sb.is_late AS isLate
           FROM assignments a
           JOIN subjects s ON s.id = a.subject_id
           LEFT JOIN submissions sb ON sb.assignment_id = a.id AND sb.student_id = ?
           WHERE a.group_id = ?
           ORDER BY s.name ASC, a.due_at ASC`
        )
        .all(auth.user.id, auth.user.groupId || -1);

      let earnedSum = 0;
      let maxSum = 0;
      let gradedCount = 0;
      let submittedCount = 0;
      let pendingCount = 0;

      const items = rows.map((r) => {
        const effStatus = !r.status || r.status === 'draft' ? 'pending' : r.status;
        if (effStatus === 'graded' && r.score !== null) {
          gradedCount += 1;
          earnedSum += Number(r.score);
          maxSum += Number(r.maxScore);
        } else if (effStatus === 'submitted') {
          submittedCount += 1;
        } else {
          pendingCount += 1;
        }
        return {
          ...r,
          status: effStatus,
          isLate: Boolean(r.isLate),
          percent:
            effStatus === 'graded' && r.score !== null && r.maxScore > 0
              ? Math.round((Number(r.score) / Number(r.maxScore)) * 1000) / 10
              : null
        };
      });

      sendJson(res, 200, {
        summary: {
          totalAssignments: items.length,
          gradedCount,
          submittedCount,
          pendingCount,
          averagePercent: maxSum > 0 ? Math.round((earnedSum / maxSum) * 1000) / 10 : null
        },
        items
      });
      return true;
    }

    // Libro de calificaciones Docente
    const groups = db
      .prepare(
        `SELECT DISTINCT g.id, g.name, g.program
         FROM groups g
         JOIN subjects s ON s.group_id = g.id
         WHERE s.teacher_id = ?
         ORDER BY g.id ASC`
      )
      .all(auth.user.id);

    const requestedGroupId = urlObj.searchParams.get('groupId');
    const selectedGroupId = requestedGroupId ? Number(requestedGroupId) : groups[0]?.id || null;

    if (requestedGroupId && !teacherTeachesGroup(db, auth.user.id, selectedGroupId)) {
      sendJson(res, 403, { error: 'No tienes acceso al libro de calificaciones de otro grupo.' });
      return true;
    }

    if (!selectedGroupId) {
      sendJson(res, 200, { groups, selectedGroupId: null, assignments: [], rows: [] });
      return true;
    }

    const assignments = db
      .prepare(
        `SELECT a.id, a.title, a.due_at AS dueAt, a.max_score AS maxScore,
                s.code AS subjectCode, s.name AS subjectName, s.color AS subjectColor
         FROM assignments a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.teacher_id = ? AND a.group_id = ?
         ORDER BY a.due_at ASC, a.id ASC`
      )
      .all(auth.user.id, selectedGroupId);

    const students = db
      .prepare("SELECT id, name, email FROM users WHERE role = 'student' AND group_id = ? ORDER BY name ASC")
      .all(selectedGroupId);

    const asgIds = assignments.map((a) => a.id);
    const subMap = new Map();
    if (asgIds.length > 0) {
      const ph = asgIds.map(() => '?').join(',');
      const subs = db
        .prepare(`SELECT * FROM submissions WHERE assignment_id IN (${ph})`)
        .all(...asgIds);
      for (const sb of subs) {
        subMap.set(`${sb.student_id}:${sb.assignment_id}`, sb);
      }
    }

    const rows = students.map((st) => {
      let earnedSum = 0;
      let maxSum = 0;
      let gradedCount = 0;
      let submittedCount = 0;

      const cells = assignments.map((asg) => {
        const sb = subMap.get(`${st.id}:${asg.id}`);
        const status = !sb || sb.status === 'draft' ? 'pending' : sb.status;
        if (status === 'graded' && sb.score !== null) {
          gradedCount += 1;
          earnedSum += Number(sb.score);
          maxSum += Number(asg.maxScore);
        } else if (status === 'submitted') {
          submittedCount += 1;
        }
        return {
          assignmentId: asg.id,
          status,
          score: sb ? sb.score : null,
          maxScore: asg.maxScore,
          isLate: sb ? Boolean(sb.is_late) : false,
          submittedAt: sb ? sb.submitted_at : null
        };
      });

      return {
        student: st,
        cells,
        gradedCount,
        submittedCount,
        averagePercent: maxSum > 0 ? Math.round((earnedSum / maxSum) * 1000) / 10 : null
      };
    });

    sendJson(res, 200, { groups, selectedGroupId, assignments, rows });
    return true;
  }

  return false;
}
