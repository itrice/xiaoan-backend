import { createHash, randomUUID } from "node:crypto";
import { safeSnapshotItem } from "./daily-detail.js";
import { localDateKey, normalizeTimeZone } from "./family-time.js";

const RECORD_STATUSES = new Set([
  "pending_verification",
  "completed"
]);
const ITEM_RESULTS = new Set(["correct", "incorrect", "unchecked"]);
const RECORD_ID_PATTERN = /^[A-Za-z0-9_.:-]{4,160}$/;

export class LearningSessionRecordError extends Error {
  constructor(message, {
    status = 400,
    code = "LEARNING_RECORD_ERROR"
  } = {}) {
    super(message);
    this.name = "LearningSessionRecordError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new LearningSessionRecordError(message, { status, code });
}

function parseJson(value, fallback = null) {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function itemTypeForTask(taskKind) {
  return taskKind === "dictation_new" ? "new" : "review";
}

function parseStatus(value) {
  if (value === undefined || value === null || value === "") return null;
  const status = String(value).trim();
  if (!RECORD_STATUSES.has(status)) {
    fail(
      400,
      "LEARNING_RECORD_STATUS_INVALID",
      "status 只能是 pending_verification 或 completed"
    );
  }
  return status;
}

function requireParentSession(context) {
  if (!context || !context.familyId) {
    fail(
      401,
      "PARENT_SESSION_REQUIRED",
      "需要有效的家庭会话"
    );
  }
  if (
    context.source !== "parent_session" ||
    !Number.isInteger(Number(context.userId)) ||
    Number(context.userId) <= 0
  ) {
    fail(
      403,
      "LEARNING_RECORD_FORBIDDEN",
      "当前身份不能访问学习场次记录"
    );
  }
}

function requireCurrentStudent(context) {
  const studentId = Number(context.studentId);
  if (!Number.isInteger(studentId) || studentId <= 0) {
    fail(404, "LEARNING_RECORD_NOT_FOUND", "当前没有选中的孩子");
  }
  return studentId;
}

function summaryForItems(items, status) {
  const summary = {
    total: items.length,
    judged: 0,
    correct: 0,
    incorrect: 0,
    unchecked: 0,
    pending: 0
  };
  for (const item of items) {
    const result = item.result;
    if (result === "correct") {
      summary.judged += 1;
      summary.correct += 1;
    } else if (result === "incorrect") {
      summary.judged += 1;
      summary.incorrect += 1;
    } else if (result === "unchecked") {
      summary.unchecked += 1;
    } else {
      summary.pending += 1;
    }
  }
  if (status === "pending_verification") summary.unchecked = 0;
  return summary;
}

function recordTitleFor(session) {
  if (session.subject === "english") return "英语听写";
  if (session.subject === "chinese") return "语文听写";
  return "学习";
}

export function verificationRequestHash(sessionId, items) {
  const normalized = items
    .map((item) => ({
      taskId: String(item.taskId || "").trim(),
      result: String(item.result || "").trim(),
      errorCategory:
        item.result === "incorrect"
          ? String(item.errorCategory || "").trim()
          : ""
    }))
    .sort((left, right) => left.taskId.localeCompare(right.taskId));
  return createHash("sha256")
    .update(
      JSON.stringify({
        version: 1,
        sessionId: String(sessionId || ""),
        items: normalized
      })
    )
    .digest("hex");
}

export function createLearningSessionRecordStore({
  repository,
  clock = () => new Date(),
  idFactory = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createLearningSessionRecordStore 需要 LearningRepository");
  }
  const db = repository.db;

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
  }

  function getRecordRow(sessionId, familyId, studentId = null) {
    const parameters = [String(sessionId || ""), Number(familyId)];
    let studentWhere = "";
    if (
      studentId !== undefined &&
      studentId !== null &&
      studentId !== ""
    ) {
      studentWhere = " AND student_id = ?";
      parameters.push(Number(studentId));
    }
    return db
      .prepare(
        `SELECT session_id, family_id, student_id, kind, subject, source,
                status, title, learning_date, time_zone, started_at,
                terminal_completed_at, completed_at, policy_version,
                created_at, updated_at
         FROM learning_session_records
         WHERE session_id = ? AND family_id = ?${studentWhere}`
      )
      .get(...parameters);
  }

  function getItemRows(sessionId, familyId, studentId) {
    return db
      .prepare(
        `SELECT i.*, sr.subject, sr.source AS record_source, st.snapshot_json
         FROM learning_session_record_items i
         JOIN learning_session_records sr
           ON sr.session_id = i.session_id
          AND sr.family_id = i.family_id
          AND sr.student_id = i.student_id
         LEFT JOIN learning_task_snapshots st
           ON st.task_id = i.snapshot_task_id
          AND st.family_id = i.family_id
          AND st.student_id = i.student_id
         WHERE i.session_id = ? AND i.family_id = ? AND i.student_id = ?
         ORDER BY i.position ASC, i.task_id ASC`
      )
      .all(sessionId, familyId, studentId);
  }

  function publicItem(row) {
    const safeItem =
      row.snapshot_status === "available" ? safeSnapshotItem(row) : null;
    return {
      taskId: row.task_id,
      position: Number(row.position) + 1,
      itemType: row.item_type,
      taskStage: row.task_source || row.task_kind || "unknown",
      taskKind: row.task_kind,
      snapshotStatus:
        row.snapshot_status === "available" && safeItem
          ? "available"
          : "unavailable",
      item: safeItem,
      result: row.result || null,
      verification: row.result === "unchecked" ? null : row.verification || null,
      answerMode:
        row.result === "unchecked"
          ? "unchecked"
          : row.answer_mode || null,
      errorCategory:
        row.result === "unchecked"
          ? null
          : row.error_category || null,
      assistance: row.assistance || "none",
      operatorRole:
        row.result === "unchecked"
          ? null
          : row.operator_role || null,
      hintUsed: Number(row.hint_level || 0) > 0,
      hintLevel: Number(row.hint_level || 0),
      answerRevealed: Number(row.answer_revealed) === 1,
      submittedAt: row.submitted_at || null
    };
  }

  function publicRecord(row, items, { includeItems = true } = {}) {
    return {
      sessionId: row.session_id,
      source: row.source,
      status: row.status,
      subject: row.subject,
      kind: row.kind,
      title: row.title || "",
      learningDate: row.learning_date,
      timeZone: row.time_zone,
      startedAt: row.started_at,
      terminalCompletedAt: row.terminal_completed_at || null,
      completedAt: row.completed_at || null,
      policyVersion: row.policy_version,
      summary: summaryForItems(items, row.status),
      ...(includeItems ? { items: items.map(publicItem) } : {})
    };
  }

  function authorizeStudent(familyId, studentId) {
    const student = repository.getStudent(studentId, { familyId });
    if (
      !student ||
      Number(student.familyId) !== Number(familyId) ||
      student.status !== "active"
    ) {
      fail(
        404,
        "LEARNING_RECORD_NOT_FOUND",
        "没有找到学习记录"
      );
    }
    return student;
  }

  function listAuthorized({ familyId, studentId, status }) {
    authorizeStudent(familyId, studentId);
    const parameters = [familyId, studentId];
    let statusWhere = "";
    if (status) {
      statusWhere = " AND status = ?";
      parameters.push(status);
    }
    const rows = db
      .prepare(
        `SELECT session_id, family_id, student_id, kind, subject, source,
                status, title, learning_date, time_zone, started_at,
                terminal_completed_at, completed_at, policy_version,
                created_at, updated_at
         FROM learning_session_records
         WHERE family_id = ? AND student_id = ? AND kind = 'dictation'
           ${statusWhere}
         ORDER BY COALESCE(terminal_completed_at, completed_at, started_at) DESC,
                  session_id DESC`
      )
      .all(...parameters);
    const itemCounts = db
      .prepare(
        `SELECT session_id,
                COUNT(*) AS total,
                SUM(CASE WHEN result = 'correct' THEN 1 ELSE 0 END) AS correct,
                SUM(CASE WHEN result = 'incorrect' THEN 1 ELSE 0 END) AS incorrect,
                SUM(CASE WHEN result = 'unchecked' THEN 1 ELSE 0 END) AS unchecked,
                SUM(CASE WHEN result IS NULL THEN 1 ELSE 0 END) AS pending
         FROM learning_session_record_items
         WHERE family_id = ? AND student_id = ?
         GROUP BY session_id`
      )
      .all(familyId, studentId);
    const summaryBySession = new Map(
      itemCounts.map((row) => [
        row.session_id,
        {
          total: Number(row.total || 0),
          judged:
            Number(row.correct || 0) + Number(row.incorrect || 0),
          correct: Number(row.correct || 0),
          incorrect: Number(row.incorrect || 0),
          unchecked: Number(row.unchecked || 0),
          pending: Number(row.pending || 0)
        }
      ])
    );
    const pendingCount = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM learning_session_records
         WHERE family_id = ? AND student_id = ? AND kind = 'dictation'
           AND status = 'pending_verification'`
      )
      .get(familyId, studentId);
    return {
      schemaVersion: 1,
      generatedAt: now().toISOString(),
      childId: String(studentId),
      pendingVerificationCount: Number(pendingCount?.count || 0),
      records: rows.map((row) => ({
        sessionId: row.session_id,
        source: row.source,
        status: row.status,
        subject: row.subject,
        kind: row.kind,
        title: row.title || "",
        learningDate: row.learning_date,
        timeZone: row.time_zone,
        startedAt: row.started_at,
        terminalCompletedAt: row.terminal_completed_at || null,
        completedAt: row.completed_at || null,
        policyVersion: row.policy_version,
        summary: summaryBySession.get(row.session_id) || {
          total: 0,
          judged: 0,
          correct: 0,
          incorrect: 0,
          unchecked: 0,
          pending: 0
        }
      }))
    };
  }

  function listForStudent(context, { status: statusValue } = {}) {
    requireParentSession(context);
    const studentId = requireCurrentStudent(context);
    return listAuthorized({
      familyId: Number(context.familyId),
      studentId,
      status: parseStatus(statusValue)
    });
  }

  function listForParent(context, {
    childId: childIdValue,
    status: statusValue
  } = {}) {
    requireParentSession(context);
    const studentId = Number(childIdValue);
    if (!Number.isInteger(studentId) || studentId <= 0) {
      fail(
        404,
        "LEARNING_RECORD_NOT_FOUND",
        "没有找到学习记录"
      );
    }
    return listAuthorized({
      familyId: Number(context.familyId),
      studentId,
      status: parseStatus(statusValue)
    });
  }

  function getAuthorized(context, sessionIdValue, {
    childId = null
  } = {}) {
    requireParentSession(context);
    const sessionId = String(sessionIdValue || "").trim();
    if (!RECORD_ID_PATTERN.test(sessionId)) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    const familyId = Number(context.familyId);
    const studentId =
      childId !== null && childId !== undefined && childId !== ""
        ? Number(childId)
        : requireCurrentStudent(context);
    authorizeStudent(familyId, studentId);
    const row = getRecordRow(sessionId, familyId, studentId);
    if (!row) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    const items = getItemRows(sessionId, familyId, studentId);
    return {
      schemaVersion: 1,
      generatedAt: now().toISOString(),
      childId: String(studentId),
      record: publicRecord(row, items)
    };
  }

  function getForStudent(context, { sessionId } = {}) {
    return getAuthorized(context, sessionId);
  }

  function getForParent(context, {
    sessionId,
    childId = null
  } = {}) {
    requireParentSession(context);
    const sessionIdText = String(sessionId || "").trim();
    if (!RECORD_ID_PATTERN.test(sessionIdText)) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    if (childId !== null && childId !== undefined && childId !== "") {
      return getAuthorized(context, sessionIdText, { childId });
    }
    const row = db
      .prepare(
        `SELECT r.*, s.status AS student_status
         FROM learning_session_records r
         JOIN students s ON s.id = r.student_id
         WHERE r.session_id = ? AND r.family_id = ?
           AND s.family_id = r.family_id AND s.status = 'active'`
      )
      .get(sessionIdText, Number(context.familyId));
    if (!row) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    const items = getItemRows(
      row.session_id,
      Number(row.family_id),
      Number(row.student_id)
    );
    return {
      schemaVersion: 1,
      generatedAt: now().toISOString(),
      childId: String(row.student_id),
      record: publicRecord(row, items)
    };
  }

  function nextCommittedSeq() {
    const submitted = db
      .prepare(
        `SELECT COALESCE(MAX(created_seq), 0) AS sequence
         FROM learning_submitted_records`
      )
      .get();
    const committed = db
      .prepare(
        `SELECT COALESCE(MAX(committed_seq), 0) AS sequence
         FROM learning_session_record_items`
      )
      .get();
    return Math.max(
      Number(submitted?.sequence || 0),
      Number(committed?.sequence || 0)
    ) + 1;
  }

  function createCompletedRecordFromSubmitted({
    session,
    source,
    current
  }) {
    const existing = getRecordRow(
      session.id,
      session.familyId,
      session.studentId
    );
    if (existing) {
      if (existing.source !== source) {
        fail(
          409,
          "LEARNING_RECORD_SOURCE_CONFLICT",
          "学习场次来源与记录不一致"
        );
      }
      return existing;
    }
    const submitted = db
      .prepare(
        `SELECT r.created_seq, r.record_id, r.task_id, r.snapshot_task_id,
                r.snapshot_status, r.learning_date, r.time_zone,
                r.task_kind, r.task_source, r.learning_phase,
                r.knowledge_point, r.content_type, r.content_id,
                r.result, r.answer_mode, r.verification, r.assistance,
                r.operator_role, r.operator_user_id, r.error_category,
                r.hint_level, r.answer_revealed, r.policy_version,
                r.submitted_at, r.created_at,
                t.position, e.track_key
         FROM learning_submitted_records r
         JOIN learning_tasks t
           ON t.id = r.task_id
          AND t.family_id = r.family_id
          AND t.student_id = r.student_id
         LEFT JOIN learning_evidence e ON e.id = r.evidence_id
         WHERE r.session_id = ? AND r.family_id = ? AND r.student_id = ?
         ORDER BY r.created_seq ASC`
      )
      .all(session.id, session.familyId, session.studentId);
    if (!submitted.length) return null;

    const timestamp = current.toISOString();
    const first = submitted[0];
    const completedAt = session.completedAt || timestamp;
    const terminalCompletedAt =
      source === "esp32_terminal" ? completedAt : null;
    db.prepare(
      `INSERT INTO learning_session_records (
         session_id, family_id, student_id, kind, subject, source, status,
         title, learning_date, time_zone, started_at, terminal_completed_at,
         completed_at, policy_version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      session.id,
      session.familyId,
      session.studentId,
      session.kind,
      session.subject,
      source,
      recordTitleFor(session),
      first.learning_date,
      first.time_zone,
      session.createdAt,
      terminalCompletedAt,
      completedAt,
      session.policyVersion,
      session.createdAt || timestamp,
      completedAt
    );

    const insertItem = db.prepare(
      `INSERT OR IGNORE INTO learning_session_record_items (
         item_id, family_id, student_id, session_id, task_id, position,
         item_type, task_kind, task_source, learning_phase, knowledge_point,
         content_type, content_id, snapshot_task_id, snapshot_status,
         track_key, policy_version, hint_level, answer_revealed, assistance,
         result, answer_mode, verification, operator_role, operator_user_id,
         error_category, submitted_record_id, submitted_at, committed_seq,
         created_at, updated_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         ?, ?, ?, ?, ?, ?, ?, ?, ?
       )`
    );
    for (const row of submitted) {
      insertItem.run(
        idFactory("lsri"),
        session.familyId,
        session.studentId,
        session.id,
        row.task_id,
        Number(row.position || 0),
        itemTypeForTask(row.task_kind),
        row.task_kind,
        row.task_source || taskSourceForTask(row.task_kind, row.learning_phase),
        row.learning_phase || "",
        row.knowledge_point || "",
        row.content_type,
        Number(row.content_id),
        row.snapshot_task_id || null,
        row.snapshot_status === "available" ? "available" : "unavailable",
        row.track_key || `legacy:${row.task_id}`,
        row.policy_version || session.policyVersion,
        Number(row.hint_level || 0),
        Number(row.answer_revealed) === 1 ? 1 : 0,
        row.assistance || "none",
        row.result,
        row.answer_mode || "",
        row.verification || null,
        row.operator_role || null,
        row.operator_user_id === null || row.operator_user_id === undefined
          ? null
          : Number(row.operator_user_id),
        row.error_category || "",
        row.record_id,
        row.submitted_at,
        Number(row.created_seq),
        row.created_at || timestamp,
        row.submitted_at || timestamp
      );
    }
    return getRecordRow(session.id, session.familyId, session.studentId);
  }

  function taskSourceForTask(taskKind, learningPhase = "") {
    if (taskKind === "dictation_new") return "new";
    if (taskKind === "dictation_review") return "review";
    if (taskKind === "dictation_repair") return "repair";
    if (taskKind === "dictation_retest") return "retest";
    if (taskKind === "math_repair") return "repair";
    if (taskKind === "math_transfer") return "transfer";
    if (taskKind === "math_retention") return "retention";
    if (taskKind === "math_independent") {
      return learningPhase === "diagnostic" ? "diagnostic" : "independent";
    }
    return learningPhase || taskKind || "unknown";
  }

  function trackKeyAtCompletion({ snapshot }) {
    const versionMatch = /^m1-vocab-(\d+)$/.exec(
      String(snapshot?.content_version || "")
    );
    if (versionMatch && Number(versionMatch[1]) > 0) {
      return `vocab:${snapshot.subject}:${Number(versionMatch[1])}`;
    }
    fail(
      409,
      "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
      "听写目标快照不完整，不能生成待核对场次"
    );
  }

  function createPendingVerification({
    session,
    tasks,
    current,
    timeZone,
    title
  }) {
    const existing = getRecordRow(
      session.id,
      session.familyId,
      session.studentId
    );
    if (existing) {
      if (existing.source !== "esp32_terminal") {
        fail(
          409,
          "LEARNING_RECORD_SOURCE_CONFLICT",
          "学习场次来源与记录不一致"
        );
      }
      return existing;
    }
    if (!Array.isArray(tasks) || tasks.length === 0) {
      fail(
        409,
        "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
        "当前听写场次没有可核对目标"
      );
    }
    const snapshotRows = db
      .prepare(
        `SELECT task_id, snapshot_status, snapshot_json, content_version,
                subject
         FROM learning_task_snapshots
         WHERE session_id = ? AND family_id = ? AND student_id = ?`
      )
      .all(session.id, session.familyId, session.studentId);
    const snapshotByTask = new Map(
      snapshotRows.map((row) => [row.task_id, row])
    );
    for (const task of tasks) {
      const snapshot = snapshotByTask.get(task.id);
      if (
        !snapshot ||
        snapshot.snapshot_status !== "available" ||
        !safeSnapshotItem({
          ...snapshot,
          subject: session.subject
        })
      ) {
        fail(
          409,
          "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
          "听写目标快照不完整，不能生成待核对场次"
        );
      }
    }
    const timestamp = current.toISOString();
    const safeTimeZone = normalizeTimeZone(timeZone);
    const learningDate = localDateKey(current, safeTimeZone);
    db.prepare(
      `INSERT INTO learning_session_records (
         session_id, family_id, student_id, kind, subject, source, status,
         title, learning_date, time_zone, started_at, terminal_completed_at,
         completed_at, policy_version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'esp32_terminal', 'pending_verification',
                 ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
    ).run(
      session.id,
      session.familyId,
      session.studentId,
      session.kind,
      session.subject,
      String(title || "").trim().slice(0, 200),
      learningDate,
      safeTimeZone,
      session.createdAt,
      timestamp,
      session.policyVersion,
      timestamp,
      timestamp
    );
    const insertItem = db.prepare(
      `INSERT INTO learning_session_record_items (
         item_id, family_id, student_id, session_id, task_id, position,
         item_type, task_kind, task_source, learning_phase, knowledge_point,
         content_type, content_id, snapshot_task_id, snapshot_status,
         track_key, policy_version, hint_level, answer_revealed, assistance,
         result, answer_mode, verification, operator_role, operator_user_id,
         error_category, submitted_record_id, submitted_at, committed_seq,
         created_at, updated_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         NULL, NULL, NULL, NULL, NULL, '', NULL, NULL, NULL, ?, ?
       )`
    );
    for (const task of tasks) {
      const snapshot = snapshotByTask.get(task.id);
      insertItem.run(
        idFactory("lsri"),
        session.familyId,
        session.studentId,
        session.id,
        task.id,
        task.position,
        itemTypeForTask(task.taskKind),
        task.taskKind,
        taskSourceForTask(task.taskKind, task.learningPhase),
        task.learningPhase || "",
        task.knowledgePoint || "",
        task.contentType,
        task.contentId,
        task.id,
        "available",
        trackKeyAtCompletion({ snapshot }),
        session.policyVersion,
        task.hintLevel,
        task.answerRevealed ? 1 : 0,
        task.assistance || "none",
        timestamp,
        timestamp
      );
    }
    return getRecordRow(session.id, session.familyId, session.studentId);
  }

  function createLegacyWebCompletedRecord({
    student,
    userId,
    reviews,
    current,
    timeZone,
    policyVersion
  }) {
    if (!Array.isArray(reviews) || reviews.length === 0) return null;
    const familyId = Number(student.familyId);
    const studentId = Number(student.id);
    const safeTimeZone = normalizeTimeZone(timeZone);
    const timestamp = current.toISOString();
    const learningDate = localDateKey(current, safeTimeZone);
    const contents = reviews.map((review) => {
      if (review.result !== "correct" && review.result !== "incorrect") {
        fail(
          400,
          "LEARNING_RECORD_RESULT_INVALID",
          "字词结果只能是 correct 或 incorrect"
        );
      }
      const content = db
        .prepare(
          `SELECT i.id, i.subject, i.term_id,
                  CASE WHEN i.subject = 'chinese'
                       THEN z.word ELSE e.term END AS term,
                  CASE WHEN i.subject = 'chinese'
                       THEN z.pinyin_primary ELSE e.phonetic END AS phonetic,
                  CASE WHEN i.subject = 'chinese'
                       THEN z.meaning ELSE e.meaning_zh END AS meaning
           FROM vocab_items i
           LEFT JOIN zh_terms z
             ON i.subject = 'chinese' AND z.id = i.term_id
           LEFT JOIN en_terms e
             ON i.subject = 'english' AND e.id = i.term_id
           WHERE i.id = ? AND i.student_id = ?`
        )
        .get(Number(review.itemId), studentId);
      if (!content) {
        fail(404, "VOCAB_ITEM_NOT_FOUND", "没有找到字词条目");
      }
      return { review, content };
    });
    const subject = contents[0].content.subject;
    if (
      !["chinese", "english"].includes(subject) ||
      contents.some(({ content }) => content.subject !== subject)
    ) {
      fail(
        400,
        "LEARNING_RECORD_SUBJECT_MIXED",
        "一次 Web 听写只能记录一个学科"
      );
    }
    const sessionId = idFactory("ses");
    const title = subject === "english" ? "英语听写" : "语文听写";
    db.prepare(
      `INSERT INTO learning_sessions (
         id, family_id, student_id, kind, subject, status,
         time_budget_seconds, current_task_id, policy_version, request_id,
         created_by_source, created_by_user_id, created_at, updated_at,
         expires_at, completed_at
       ) VALUES (?, ?, ?, 'dictation', ?, 'completed', 900, NULL, ?, NULL,
                 'parent_session', ?, ?, ?, ?, ?)`
    ).run(
      sessionId,
      familyId,
      studentId,
      subject,
      policyVersion,
      Number.isInteger(Number(userId)) && Number(userId) > 0
        ? Number(userId)
        : null,
      timestamp,
      timestamp,
      timestamp,
      timestamp
    );

    const insertTask = db.prepare(
      `INSERT INTO learning_tasks (
         id, session_id, family_id, student_id, position, task_kind,
         content_type, content_id, status, hint_level, answer_revealed,
         attempts_count, created_at, presented_at, completed_at
       ) VALUES (?, ?, ?, ?, ?, 'dictation_review', 'vocabulary', ?,
                 'completed', 0, 0, 1, ?, ?, ?)`
    );
    const insertSnapshot = db.prepare(
      `INSERT INTO learning_task_snapshots (
         task_id, family_id, student_id, session_id, subject, task_kind,
         content_type, content_id, learning_phase, knowledge_point,
         snapshot_status, snapshot_json, content_version, created_at
       ) VALUES (?, ?, ?, ?, ?, 'dictation_review', 'vocabulary', ?, '', '',
                 'available', ?, ?, ?)`
    );
    const prepared = contents.map(({ review, content }, position) => {
      const taskId = idFactory("task");
      const term = String(content.term || "").trim();
      const phonetic = String(content.phonetic || "").trim();
      const meaning = String(content.meaning || "").trim();
      const snapshot = {
        schemaVersion: 1,
        type: "dictation",
        display: term,
        clue: subject === "chinese" ? phonetic : meaning,
        phonetic,
        meaning,
        term,
        expectedAnswer: term,
        sourceLabel: null
      };
      insertTask.run(
        taskId,
        sessionId,
        familyId,
        studentId,
        position,
        Number(content.id),
        timestamp,
        timestamp,
        timestamp
      );
      insertSnapshot.run(
        taskId,
        familyId,
        studentId,
        sessionId,
        subject,
        Number(content.id),
        JSON.stringify(snapshot),
        `m1-vocab-${Number(content.term_id)}`,
        timestamp
      );
      return {
        taskId,
        contentId: Number(content.id),
        termId: Number(content.term_id),
        position,
        result: review.result
      };
    });

    db.prepare(
      `INSERT INTO learning_session_records (
         session_id, family_id, student_id, kind, subject, source, status,
         title, learning_date, time_zone, started_at, terminal_completed_at,
         completed_at, policy_version, created_at, updated_at
       ) VALUES (?, ?, ?, 'dictation', ?, 'web', 'completed', ?, ?, ?, ?,
                 NULL, ?, ?, ?, ?)`
    ).run(
      sessionId,
      familyId,
      studentId,
      subject,
      title,
      learningDate,
      safeTimeZone,
      timestamp,
      timestamp,
      policyVersion,
      timestamp,
      timestamp
    );

    const operatorRole =
      Number.isInteger(Number(userId)) && Number(userId) > 0
        ? "parent"
        : "legacy_unknown";
    const operatorUserId =
      operatorRole === "parent" ? Number(userId) : null;
    const insertItem = db.prepare(
      `INSERT INTO learning_session_record_items (
         item_id, family_id, student_id, session_id, task_id, position,
         item_type, task_kind, task_source, learning_phase, knowledge_point,
         content_type, content_id, snapshot_task_id, snapshot_status,
         track_key, policy_version, hint_level, answer_revealed, assistance,
         result, answer_mode, verification, operator_role, operator_user_id,
         error_category, submitted_record_id, submitted_at, committed_seq,
         created_at, updated_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, 'review', 'dictation_review', 'review', '', '',
         'vocabulary', ?, ?, 'available', ?, ?, 0, 0, 'none', ?,
         'manual_check', 'manual_check', ?, ?, ?, NULL, ?, ?, ?, ?
       )`
    );
    for (const item of prepared) {
      insertItem.run(
        idFactory("lsri"),
        familyId,
        studentId,
        sessionId,
        item.taskId,
        item.position,
        item.contentId,
        item.taskId,
        `vocab:${subject}:${item.termId}`,
        policyVersion,
        item.result,
        operatorRole,
        operatorUserId,
        item.result === "incorrect" ? "unknown" : "",
        timestamp,
        nextCommittedSeq(),
        timestamp,
        timestamp
      );
    }
    return getRecordRow(sessionId, familyId, studentId);
  }

  function completeRecord(sessionId, familyId, studentId, completedAt) {
    const updated = db.prepare(
      `UPDATE learning_session_records
       SET status = 'completed', completed_at = ?, updated_at = ?
       WHERE session_id = ? AND status = 'pending_verification'
         AND completed_at IS NULL
         AND family_id = ? AND student_id = ?`
    ).run(
      completedAt,
      completedAt,
      sessionId,
      Number(familyId),
      Number(studentId)
    );
    if (Number(updated.changes) !== 1) {
      fail(
        409,
        "LEARNING_RECORD_STATE_CONFLICT",
        "学习场次状态已经变化，不能再次完成"
      );
    }
    return getRecordRow(sessionId, familyId, studentId);
  }

  function finalizeItem({
    item,
    result,
    attemptMode,
    verification,
    operatorRole,
    operatorUserId,
    errorCategory,
    submittedRecordId,
    submittedAt,
    committedSeq
  }) {
    if (!ITEM_RESULTS.has(result)) {
      fail(
        400,
        "LEARNING_RECORD_RESULT_INVALID",
        "核对结果只能是 correct、incorrect 或 unchecked"
      );
    }
    const updated = db
      .prepare(
        `UPDATE learning_session_record_items
         SET result = ?, answer_mode = ?, verification = ?,
             operator_role = ?, operator_user_id = ?, error_category = ?,
             submitted_record_id = ?, submitted_at = ?, committed_seq = ?,
             updated_at = ?
         WHERE item_id = ? AND result IS NULL
           AND family_id = ? AND student_id = ? AND session_id = ?`
      )
      .run(
        result,
        attemptMode,
        result === "unchecked" ? null : verification,
        result === "unchecked" ? null : operatorRole,
        result === "unchecked" ? null : operatorUserId,
        result === "unchecked" ? "" : errorCategory || "",
        result === "unchecked" ? null : submittedRecordId || null,
        submittedAt,
        committedSeq,
        submittedAt,
        item.item_id,
        Number(item.family_id),
        Number(item.student_id),
        item.session_id
      );
    if (Number(updated.changes) !== 1) {
      fail(
        409,
        "LEARNING_RECORD_ITEM_CONFLICT",
        "核对项已经提交，不能再次修改"
      );
    }
  }

  function getAfterMutation(sessionId, familyId, studentId) {
    const row = getRecordRow(sessionId, familyId, studentId);
    const items = getItemRows(sessionId, familyId, studentId);
    return publicRecord(row, items);
  }

  function getVerificationReceipt(familyId, studentId, eventId) {
    const row = db
      .prepare(
        `SELECT family_id, student_id, event_id, session_id, request_hash,
                result_json, created_at
         FROM learning_session_verification_receipts
         WHERE family_id = ? AND student_id = ? AND event_id = ?`
      )
      .get(Number(familyId), Number(studentId), String(eventId || ""));
    if (!row) return null;
    return {
      familyId: Number(row.family_id),
      studentId: Number(row.student_id),
      eventId: row.event_id,
      sessionId: row.session_id,
      requestHash: row.request_hash,
      result: parseJson(row.result_json, null),
      createdAt: row.created_at
    };
  }

  function writeVerificationReceipt({
    familyId,
    studentId,
    eventId,
    sessionId,
    requestHash,
    result,
    createdAt
  }) {
    db.prepare(
      `INSERT INTO learning_session_verification_receipts (
         family_id, student_id, event_id, session_id, request_hash,
         result_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      Number(familyId),
      Number(studentId),
      String(eventId),
      String(sessionId),
      String(requestHash),
      JSON.stringify(result),
      createdAt
    );
  }

  return {
    getRecordRow,
    getItemRows,
    publicRecord,
    listForStudent,
    listForParent,
    getForStudent,
    getForParent,
    createCompletedRecordFromSubmitted,
    createLegacyWebCompletedRecord,
    nextCommittedSeq,
    createPendingVerification,
    completeRecord,
    finalizeItem,
    getAfterMutation,
    getVerificationReceipt,
    writeVerificationReceipt,
    parseStatus,
    RECORD_STATUSES,
    ITEM_RESULTS
  };
}
