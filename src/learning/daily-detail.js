import {
  createHmac,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import {
  DEFAULT_FAMILY_TIME_ZONE,
  isValidDateKey,
  localDateKey,
  normalizeTimeZone
} from "./family-time.js";

const SUBJECT_ORDER = Object.freeze(["english", "chinese", "math"]);
const SUBJECTS = new Set(SUBJECT_ORDER);
const SORT_VERSION = "submittedAt:asc:recordId:asc";
const CURSOR_TYPE = "xiaoan-daily-learning-cursor";
const CURSOR_PREFIX = "ddc1";
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const DEFAULT_CURSOR_TTL_MS = 15 * 60 * 1000;
const ALLOWED_ASSET_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp"
]);

export class DailyLearningDetailError extends Error {
  constructor(message, { status = 400, code = "LEARNING_DAILY_ERROR" } = {}) {
    super(message);
    this.name = "DailyLearningDetailError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new DailyLearningDetailError(message, { status, code });
}

function positiveInteger(value, label, { notFound = false } = {}) {
  const text = String(value ?? "").trim();
  if (!/^[1-9]\d*$/.test(text)) {
    if (notFound) {
      fail(
        404,
        "LEARNING_DAILY_CHILD_NOT_FOUND",
        "当前家庭中没有这个孩子"
      );
    }
    fail(400, "LEARNING_DAILY_INVALID_ID", `${label}无效`);
  }
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number <= 0) {
    fail(400, "LEARNING_DAILY_INVALID_ID", `${label}无效`);
  }
  return number;
}

function parseLimit(value) {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_LIMIT;
  }
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    fail(
      400,
      "LEARNING_DAILY_LIMIT_INVALID",
      "limit 必须是 1～100 的整数"
    );
  }
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    fail(
      400,
      "LEARNING_DAILY_LIMIT_INVALID",
      "limit 必须是 1～100 的整数"
    );
  }
  return limit;
}

function parseSubject(value) {
  if (value === undefined || value === null || value === "") return null;
  const subject = String(value).trim().toLowerCase();
  if (!SUBJECTS.has(subject)) {
    fail(
      400,
      "LEARNING_DAILY_SUBJECT_INVALID",
      "subject 只能是 english、chinese 或 math"
    );
  }
  return subject;
}

function parseJson(value, fallback) {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function safeText(value, maxLength = 5000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

export function safeSnapshotItem(row) {
  if (row.snapshot_status !== "available") return null;
  const snapshot = parseJson(row.snapshot_json, null);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }
  if (row.subject === "math" && snapshot.type === "math") {
    const blocks = (Array.isArray(snapshot.blocks) ? snapshot.blocks : [])
      .flatMap((block) => {
        if (!block || typeof block !== "object") return [];
        if (block.type === "text") {
          const text = safeText(block.text);
          return text ? [{ type: "text", text }] : [];
        }
        if (block.type === "formula") {
          const formula = safeText(block.formula || block.text, 1000);
          return formula ? [{ type: "formula", formula }] : [];
        }
        if (block.type === "choice") {
          const label = safeText(block.label, 40);
          const text = safeText(block.text);
          return text
            ? [{ type: "choice", ...(label ? { label } : {}), text }]
            : [];
        }
        return [];
      });
    const assets = (Array.isArray(snapshot.assets) ? snapshot.assets : [])
      .flatMap((asset) => {
        if (!asset || typeof asset !== "object") return [];
        const assetRef = safeText(asset.assetRef, 128);
        const mimeType = String(asset.mimeType || "").trim().toLowerCase();
        if (!assetRef || !ALLOWED_ASSET_MIME_TYPES.has(mimeType)) return [];
        return [
          {
            assetRef,
            mimeType,
            altText: safeText(asset.altText, 200)
          }
        ];
      });
    return {
      type: "math",
      blocks,
      knowledgePoint: safeText(
        snapshot.knowledgePoint || row.knowledge_point,
        200
      ),
      assets
    };
  }
  if (
    ["english", "chinese"].includes(row.subject) &&
    snapshot.type === "dictation"
  ) {
    const sourceLabel = safeText(snapshot.sourceLabel, 200);
    return {
      type: "dictation",
      display: safeText(snapshot.display, 300),
      clue: safeText(snapshot.clue, 1000),
      phonetic: safeText(snapshot.phonetic, 300),
      meaning: safeText(snapshot.meaning, 1000),
      term: safeText(snapshot.term, 300),
      ...(sourceLabel ? { sourceLabel } : {})
    };
  }
  return null;
}

function taskStageForRecord(row) {
  if (row.session_kind === "math") {
    return row.learning_phase || row.task_source || row.task_kind || "unknown";
  }
  return row.task_source || row.task_kind || "unknown";
}

function publicRecord(row, { includeCorrections = null } = {}) {
  const item = safeSnapshotItem(row);
  const correctionCount = Number(row.correction_count || 0);
  const capturedAnswer =
    row.answer_mode === "typed"
      ? String(row.submitted_answer || "")
      : null;
  const record = {
    recordId: row.record_id,
    item,
    snapshotStatus:
      row.snapshot_status === "available" && item ? "available" : "unavailable",
    subject: row.subject,
    learningDate: row.learning_date,
    taskStage: taskStageForRecord(row),
    taskSource: row.task_source || null,
    taskKind: row.task_kind || null,
    learningPhase: row.learning_phase || null,
    knowledgePoint: row.knowledge_point || null,
    result: row.result,
    verification:
      row.result === "unchecked" ? null : row.verification,
    answerMode:
      row.result === "unchecked"
        ? "unchecked"
        : row.answer_mode,
    capturedAnswer:
      answerModeCaptured(row.answer_mode) && capturedAnswer
        ? capturedAnswer
        : null,
    errorCategory: row.error_category || null,
    hintUsed: Number(row.hint_used) === 1,
    hintLevel: Number(row.hint_level || 0),
    answerRevealed: Number(row.answer_revealed) === 1,
    assistance: row.assistance || "none",
    operatorRole:
      row.result === "unchecked"
        ? null
        : row.operator_role || "unknown",
    submittedAt: row.submitted_at,
    timeZone: row.time_zone,
    correctionCount
  };
  if (includeCorrections) {
    record.corrections = includeCorrections;
  }
  return record;
}

function answerModeCaptured(answerMode) {
  return answerMode === "typed";
}

function sessionSourceFromRecords(records) {
  const sources = new Set(records.map((record) => record.row.task_source));
  if (sources.size === 1) return [...sources][0] || "unknown";
  return "mixed";
}

export function createDailyLearningDetailService({
  repository,
  clock = () => new Date(),
  idFactory = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`,
  cursorSecret =
    process.env.LEARNING_CURSOR_SECRET ||
    process.env.LEARNING_AGENT_SERVICE_TOKEN ||
    "",
  cursorTtlMs = DEFAULT_CURSOR_TTL_MS
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createDailyLearningDetailService 需要 LearningRepository");
  }
  const db = repository.db;
  const secret = String(cursorSecret || "");
  const safeTtl = Number.isInteger(Number(cursorTtlMs))
    ? Math.max(1000, Number(cursorTtlMs))
    : DEFAULT_CURSOR_TTL_MS;

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
  }

  function ensureConfigured() {
    if (!secret) {
      fail(
        503,
        "LEARNING_DAILY_DETAIL_UNAVAILABLE",
        "每日学习明细暂不可用"
      );
    }
  }

  function familyTimeZone(familyId) {
    return normalizeTimeZone(
      repository.getFamily(familyId)?.timezone ||
        DEFAULT_FAMILY_TIME_ZONE
    );
  }

  function audit(context, {
    action = "learning.daily_detail.viewed",
    childId = null,
    date = null,
    resultStatus = "ok"
  } = {}) {
    if (!context?.familyId) return;
    repository.insertAuditEvent({
      familyId: context.familyId,
      actorType: context.source === "parent_session" ? "parent" : "system",
      actorId:
        context.source === "parent_session" &&
        Number.isInteger(Number(context.userId)) &&
        Number(context.userId) > 0
          ? Number(context.userId)
          : null,
      action,
      targetType: "student",
      targetId:
        Number.isInteger(Number(childId)) && Number(childId) > 0
          ? Number(childId)
          : null,
      after: {
        ...(date ? { date } : {}),
        resultStatus
      },
      createdAt: now().toISOString()
    });
  }

  function auditCursorFailure(context, { childId, date, error }) {
    if (!(error instanceof DailyLearningDetailError)) return;
    const resultStatus = {
      LEARNING_DAILY_CURSOR_INVALID: "cursor_invalid",
      LEARNING_DAILY_CURSOR_EXPIRED: "cursor_expired",
      LEARNING_DAILY_CURSOR_SCOPE_MISMATCH: "cursor_scope_mismatch",
      LEARNING_DAILY_CURSOR_REVISION_STALE: "cursor_revision_stale"
    }[error.code];
    if (!resultStatus) return;
    audit(context, {
      childId,
      date,
      resultStatus
    });
  }

  function authorizeChild(context, childIdValue) {
    if (!context?.familyId) {
      fail(
        401,
        "PARENT_SESSION_REQUIRED",
        "需要有效的家长会话"
      );
    }
    if (
      context.source !== "parent_session" ||
      !Number.isInteger(Number(context.userId)) ||
      Number(context.userId) <= 0
    ) {
      audit(context, {
        action: "learning.daily_detail.denied",
        childId: childIdValue,
        resultStatus: "forbidden"
      });
      fail(
        403,
        "LEARNING_DAILY_DETAIL_FORBIDDEN",
        "当前账号不能查看每日学习明细"
      );
    }
    const childId = positiveInteger(childIdValue, "孩子编号", {
      notFound: true
    });
    const student = repository.getStudent(childId, {
      familyId: context.familyId
    });
    if (
      !student ||
      Number(student.familyId) !== Number(context.familyId) ||
      student.status !== "active"
    ) {
      audit(context, {
        childId,
        resultStatus: "not_found"
      });
      fail(
        404,
        "LEARNING_DAILY_CHILD_NOT_FOUND",
        "当前家庭中没有这个孩子"
      );
    }
    return student;
  }

  function cursorRevision(familyId, studentId) {
    const row = db
      .prepare(
        `SELECT revision
         FROM learning_cursor_revisions
         WHERE family_id = ? AND student_id = ?`
      )
      .get(familyId, studentId);
    return Number(row?.revision || 0);
  }

  function snapshotSequence(familyId, studentId) {
    const row = db
      .prepare(
        `SELECT COALESCE(MAX(visible_seq), 0) AS sequence
         FROM learning_daily_visible_records
         WHERE family_id = ? AND student_id = ?`
      )
      .get(familyId, studentId);
    return Number(row?.sequence || 0);
  }

  function signPayload(payloadPart) {
    return createHmac("sha256", secret)
      .update(`${CURSOR_PREFIX}.${payloadPart}`)
      .digest("base64url");
  }

  function encodeCursor(payload) {
    const payloadPart = Buffer.from(
      JSON.stringify(payload),
      "utf8"
    ).toString("base64url");
    return `${CURSOR_PREFIX}.${payloadPart}.${signPayload(payloadPart)}`;
  }

  function decodeCursor(token) {
    const raw = String(token || "").trim();
    if (!raw || raw.length > 4096) {
      fail(
        400,
        "LEARNING_DAILY_CURSOR_INVALID",
        "分页游标无效"
      );
    }
    const [prefix, payloadPart, signaturePart, ...rest] = raw.split(".");
    if (
      prefix !== CURSOR_PREFIX ||
      !payloadPart ||
      !signaturePart ||
      rest.length
    ) {
      fail(
        400,
        "LEARNING_DAILY_CURSOR_INVALID",
        "分页游标无效"
      );
    }
    const actual = Buffer.from(signaturePart, "base64url");
    const expected = Buffer.from(signPayload(payloadPart), "base64url");
    if (
      actual.length !== expected.length ||
      actual.length === 0 ||
      !timingSafeEqual(actual, expected)
    ) {
      fail(
        400,
        "LEARNING_DAILY_CURSOR_INVALID",
        "分页游标无效"
      );
    }
    const payload = parseJson(
      Buffer.from(payloadPart, "base64url").toString("utf8"),
      null
    );
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      payload.type !== CURSOR_TYPE ||
      payload.sortVersion !== SORT_VERSION ||
      typeof payload.date !== "string" ||
      typeof payload.submittedAt !== "string" ||
      typeof payload.recordId !== "string" ||
      !Number.isInteger(Number(payload.expiresAt)) ||
      !Number.isInteger(Number(payload.snapshotSeq))
    ) {
      fail(
        400,
        "LEARNING_DAILY_CURSOR_INVALID",
        "分页游标无效"
      );
    }
    if (now().getTime() > Number(payload.expiresAt)) {
      fail(
        410,
        "LEARNING_DAILY_CURSOR_EXPIRED",
        "分页游标已过期，请重新加载该日期"
      );
    }
    return payload;
  }

  function assertCursorScope(
    cursor,
    { familyId, studentId, date, subject }
  ) {
    if (
      Number(cursor.familyId) !== familyId ||
      Number(cursor.studentId) !== studentId ||
      cursor.date !== date ||
      (cursor.subject || null) !== (subject || null) ||
      cursor.sortVersion !== SORT_VERSION
    ) {
      fail(
        409,
        "LEARNING_DAILY_CURSOR_SCOPE_MISMATCH",
        "分页游标不能用于其他家庭、孩子、日期或学科"
      );
    }
    if (Number(cursor.revision) !== cursorRevision(familyId, studentId)) {
      fail(
        410,
        "LEARNING_DAILY_CURSOR_REVISION_STALE",
        "学习记录已发生变化，请重新加载该日期"
      );
    }
  }

  function summaryForDate({
    familyId,
    studentId,
    date,
    snapshotAt,
    snapshotSequenceValue
  }) {
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS record_count,
                COUNT(DISTINCT session_id) AS session_count
         FROM learning_daily_visible_records
         WHERE family_id = ? AND student_id = ? AND learning_date = ?
           AND submitted_at <= ? AND visible_seq <= ?`
      )
      .get(
        familyId,
        studentId,
        date,
        snapshotAt,
        snapshotSequenceValue
      );
    const subjectRows = db
      .prepare(
        `SELECT subject,
                COUNT(*) AS record_count,
                SUM(CASE WHEN result = 'correct' THEN 1 ELSE 0 END) AS correct,
                SUM(CASE WHEN result = 'incorrect' THEN 1 ELSE 0 END) AS incorrect,
                SUM(CASE WHEN result = 'unchecked' THEN 1 ELSE 0 END) AS unchecked
         FROM learning_daily_visible_records
         WHERE family_id = ? AND student_id = ? AND learning_date = ?
           AND submitted_at <= ? AND visible_seq <= ?
         GROUP BY subject`
      )
      .all(
        familyId,
        studentId,
        date,
        snapshotAt,
        snapshotSequenceValue
      );
    const bySubject = new Map(
      subjectRows.map((row) => [row.subject, row])
    );
    return {
      sessionCount: Number(totals?.session_count || 0),
      recordCount: Number(totals?.record_count || 0),
      subjects: SUBJECT_ORDER.filter((subject) => bySubject.has(subject)).map(
        (subject) => {
          const row = bySubject.get(subject);
          return {
            subject,
            correct: Number(row.correct || 0),
            incorrect: Number(row.incorrect || 0),
            unchecked: Number(row.unchecked || 0)
          };
        }
      )
    };
  }

  function recordSelectSql() {
    return `SELECT r.*, st.snapshot_json,
                   (
                     SELECT COUNT(*)
                     FROM learning_submitted_record_corrections c
                     WHERE c.record_id = r.record_id
                       AND c.family_id = r.family_id
                       AND c.student_id = r.student_id
                   ) AS correction_count
            FROM learning_daily_visible_records r
            LEFT JOIN learning_task_snapshots st
              ON st.task_id = r.snapshot_task_id
             AND st.family_id = r.family_id
             AND st.student_id = r.student_id`;
  }

  function sessionMetadataForRows({
    familyId,
    studentId,
    rows,
    snapshotAt,
    snapshotSequenceValue
  }) {
    const sessionIds = [...new Set(rows.map((row) => row.session_id))];
    if (!sessionIds.length) return new Map();
    const placeholders = sessionIds.map(() => "?").join(",");
    const metadataRows = db
      .prepare(
        `SELECT session_id, task_source, session_title, submitted_at,
                session_source
         FROM learning_daily_visible_records
         WHERE family_id = ? AND student_id = ?
           AND submitted_at <= ? AND visible_seq <= ?
           AND session_id IN (${placeholders})
         ORDER BY session_id ASC, submitted_at ASC, record_id ASC`
      )
      .all(
        familyId,
        studentId,
        snapshotAt,
        snapshotSequenceValue,
        ...sessionIds
      );
    const metadata = new Map();
    for (const row of metadataRows) {
      const existing = metadata.get(row.session_id);
      if (!existing) {
        metadata.set(row.session_id, {
          sessionSources: new Set(
            row.session_source ? [row.session_source] : []
          ),
          stages: new Set([row.task_source || "unknown"]),
          title: row.session_title || "",
          firstSubmittedAt: row.submitted_at,
          lastSubmittedAt: row.submitted_at
        });
        continue;
      }
      if (row.session_source) existing.sessionSources.add(row.session_source);
      existing.stages.add(row.task_source || "unknown");
      existing.lastSubmittedAt = row.submitted_at;
      if (!existing.title && row.session_title) {
        existing.title = row.session_title;
      }
    }
    return new Map(
      [...metadata.entries()].map(([sessionId, row]) => [
        sessionId,
        {
          source:
            row.sessionSources.size === 1
              ? [...row.sessionSources][0]
              : row.stages.size === 1
                ? [...row.stages][0]
                : "mixed",
          title: row.title,
          firstSubmittedAt: row.firstSubmittedAt,
          lastSubmittedAt: row.lastSubmittedAt
        }
      ])
    );
  }

  function buildSections(rows, {
    familyId,
    studentId,
    snapshotAt,
    snapshotSequenceValue
  }) {
    const sessionMetadata = sessionMetadataForRows({
      familyId,
      studentId,
      rows,
      snapshotAt,
      snapshotSequenceValue
    });
    const sections = new Map();
    for (const row of rows) {
      const record = publicRecord(row);
      const metadata = sessionMetadata.get(row.session_id);
      let subjectSection = sections.get(row.subject);
      if (!subjectSection) {
        subjectSection = {
          subject: row.subject,
          sessions: new Map()
        };
        sections.set(row.subject, subjectSection);
      }
      let session = subjectSection.sessions.get(row.session_id);
      if (!session) {
        const completedAt =
          row.session_completed_at &&
          row.session_completed_at <= snapshotAt
            ? row.session_completed_at
            : null;
        session = {
          sessionId: row.session_id,
          kind: row.session_kind,
          source: metadata?.source || "unknown",
          title: metadata?.title || row.session_title || "",
          completedAt,
          firstSubmittedAt: metadata?.firstSubmittedAt || row.submitted_at,
          lastSubmittedAt: metadata?.lastSubmittedAt || row.submitted_at,
          records: [],
          rawRows: []
        };
        subjectSection.sessions.set(row.session_id, session);
      }
      session.records.push(record);
      session.rawRows.push({ row, record });
    }
    return [...sections.entries()]
      .map(([subject, section]) => ({
        subject,
        sessions: [...section.sessions.values()].map((session) => ({
          sessionId: session.sessionId,
          kind: session.kind,
          source:
            session.source ||
            sessionSourceFromRecords(session.rawRows),
          title: session.title,
          completedAt: session.completedAt,
          firstSubmittedAt: session.firstSubmittedAt,
          lastSubmittedAt: session.lastSubmittedAt,
          records: session.records
        }))
      }))
      .sort(
        (left, right) =>
          SUBJECT_ORDER.indexOf(left.subject) -
          SUBJECT_ORDER.indexOf(right.subject)
      );
  }

  function list(context, {
    childId: childIdValue,
    date: dateValue,
    subject: subjectValue,
    cursor: cursorValue,
    limit: limitValue
  } = {}) {
    ensureConfigured();
    const student = authorizeChild(context, childIdValue);
    const familyId = Number(context.familyId);
    const studentId = student.id;
    const current = now();
    const timeZone = familyTimeZone(familyId);
    const today = localDateKey(current, timeZone);
    const subject = parseSubject(subjectValue);
    const limit = parseLimit(limitValue);
    const date =
      dateValue === undefined || dateValue === null || dateValue === ""
        ? today
        : String(dateValue).trim();
    if (!isValidDateKey(date)) {
      audit(context, {
        childId: student.id,
        resultStatus: "invalid_date"
      });
      fail(
        400,
        "LEARNING_DAILY_DATE_INVALID",
        "date 必须是有效的 YYYY-MM-DD"
      );
    }
    if (date > today) {
      audit(context, {
        childId: student.id,
        date,
        resultStatus: "future_date"
      });
      fail(
        400,
        "LEARNING_DAILY_DATE_FUTURE",
        "不能查询未来日期"
      );
    }

    let cursor = null;
    try {
      cursor =
        cursorValue === undefined || cursorValue === null || cursorValue === ""
          ? null
          : decodeCursor(cursorValue);
      if (cursor) {
        assertCursorScope(cursor, {
          familyId,
          studentId,
          date,
          subject
        });
      }
    } catch (error) {
      auditCursorFailure(context, {
        childId: student.id,
        date,
        error
      });
      throw error;
    }

    const snapshotAt = cursor?.snapshotAt || current.toISOString();
    const snapshotSeq = cursor
      ? Number(cursor.snapshotSeq)
      : snapshotSequence(familyId, studentId);
    const revision = cursorRevision(familyId, studentId);
    const parameters = [
      familyId,
      studentId,
      date,
      snapshotAt,
      snapshotSeq
    ];
    let extraWhere = "";
    if (subject) {
      extraWhere += " AND r.subject = ?";
      parameters.push(subject);
    }
    if (cursor) {
      extraWhere +=
        " AND (r.submitted_at > ? OR (r.submitted_at = ? AND r.record_id > ?))";
      parameters.push(
        cursor.submittedAt,
        cursor.submittedAt,
        cursor.recordId
      );
    }
    parameters.push(limit + 1);
    const rows = db
      .prepare(
        `${recordSelectSql()}
         WHERE r.family_id = ? AND r.student_id = ?
           AND r.learning_date = ?
           AND r.submitted_at <= ? AND r.visible_seq <= ?
           ${extraWhere}
         ORDER BY r.submitted_at ASC, r.record_id ASC
         LIMIT ?`
      )
      .all(...parameters);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1] || null;
    const nextCursor =
      hasMore && last
        ? encodeCursor({
            type: CURSOR_TYPE,
            v: 1,
            familyId,
            studentId,
            date,
            subject,
            sortVersion: SORT_VERSION,
            revision,
            snapshotAt,
            snapshotSeq,
            submittedAt: last.submitted_at,
            recordId: last.record_id,
            expiresAt: current.getTime() + safeTtl
          })
        : null;
    const response = {
      schemaVersion: 1,
      childId: String(studentId),
      date,
      timeZone,
      generatedAt: current.toISOString(),
      summary: summaryForDate({
        familyId,
        studentId,
        date,
        snapshotAt,
        snapshotSequenceValue: snapshotSeq
      }),
      sections: buildSections(pageRows, {
        familyId,
        studentId,
        snapshotAt,
        snapshotSequenceValue: snapshotSeq
      }),
      page: {
        limit,
        nextCursor,
        hasMore
      }
    };
    audit(context, {
      childId: student.id,
      date,
      resultStatus: "ok"
    });
    return response;
  }

  function getRecord(context, {
    childId: childIdValue,
    recordId: recordIdValue
  } = {}) {
    ensureConfigured();
    const student = authorizeChild(context, childIdValue);
    const recordId = String(recordIdValue || "").trim();
    if (!/^[A-Za-z0-9_.:-]{4,160}$/.test(recordId)) {
      audit(context, {
        childId: student.id,
        resultStatus: "record_not_found"
      });
      fail(
        404,
        "LEARNING_DAILY_RECORD_NOT_FOUND",
        "没有找到这条学习记录"
      );
    }
    const row = db
      .prepare(
        `${recordSelectSql()}
         WHERE r.family_id = ? AND r.student_id = ? AND r.record_id = ?`
      )
      .get(
        Number(context.familyId),
        student.id,
        recordId
      );
    if (!row) {
      audit(context, {
        childId: student.id,
        resultStatus: "record_not_found"
      });
      fail(
        404,
        "LEARNING_DAILY_RECORD_NOT_FOUND",
        "没有找到这条学习记录"
      );
    }
    const corrections = db
      .prepare(
        `SELECT correction_id, corrected_result, reason, actor_type,
                actor_id, created_at
         FROM learning_submitted_record_corrections
         WHERE record_id = ? AND family_id = ? AND student_id = ?
         ORDER BY created_at ASC, correction_id ASC`
      )
      .all(recordId, Number(context.familyId), student.id)
      .map((correction) => ({
        correctionId: correction.correction_id,
        correctedResult: correction.corrected_result,
        reason: correction.reason,
        actorType: correction.actor_type,
        actorId:
          correction.actor_id === null ? null : Number(correction.actor_id),
        createdAt: correction.created_at
      }));
    audit(context, {
      childId: student.id,
      date: row.learning_date,
      resultStatus: "ok"
    });
    return {
      schemaVersion: 1,
      childId: String(student.id),
      generatedAt: now().toISOString(),
      record: publicRecord(row, { includeCorrections: corrections })
    };
  }

  function getAsset(context, {
    childId: childIdValue,
    assetRef: assetRefValue
  } = {}) {
    ensureConfigured();
    const student = authorizeChild(context, childIdValue);
    const assetRef = String(assetRefValue || "").trim();
    if (!/^[A-Za-z0-9_.:-]{4,160}$/.test(assetRef)) {
      audit(context, {
        childId: student.id,
        resultStatus: "asset_not_found"
      });
      fail(
        404,
        "LEARNING_DAILY_ASSET_NOT_FOUND",
        "没有找到这个学习附件"
      );
    }
    const row = db
      .prepare(
        `SELECT sa.storage_key, sa.mime_type, sa.alt_text
         FROM learning_snapshot_assets sa
         JOIN learning_task_snapshots st
           ON st.task_id = sa.snapshot_task_id
          AND st.family_id = sa.family_id
          AND st.student_id = sa.student_id
         WHERE sa.asset_ref = ? AND sa.family_id = ? AND sa.student_id = ?
           AND EXISTS (
             SELECT 1
             FROM learning_submitted_records r
             WHERE r.snapshot_task_id = sa.snapshot_task_id
               AND r.family_id = sa.family_id
               AND r.student_id = sa.student_id
           )`
      )
      .get(
        assetRef,
        Number(context.familyId),
        student.id
      );
    if (!row) {
      audit(context, {
        childId: student.id,
        resultStatus: "asset_not_found"
      });
      fail(
        404,
        "LEARNING_DAILY_ASSET_NOT_FOUND",
        "没有找到这个学习附件"
      );
    }
    const mimeType = String(row.mime_type || "").toLowerCase();
    const bytes = ALLOWED_ASSET_MIME_TYPES.has(mimeType)
      ? repository.readAttachmentFile(row.storage_key)
      : null;
    if (!bytes) {
      audit(context, {
        childId: student.id,
        resultStatus: "asset_unavailable"
      });
      fail(
        404,
        "LEARNING_DAILY_ASSET_NOT_FOUND",
        "没有找到这个学习附件"
      );
    }
    audit(context, {
      childId: student.id,
      resultStatus: "ok"
    });
    return {
      bytes,
      mimeType,
      altText: String(row.alt_text || "")
    };
  }

  function appendSystemCorrection(input = {}) {
    const familyId = positiveInteger(input.familyId, "家庭编号");
    const studentId = positiveInteger(input.studentId, "孩子编号");
    const recordId = String(input.recordId || "").trim();
    if (!/^[A-Za-z0-9_.:-]{4,160}$/.test(recordId)) {
      fail(
        404,
        "LEARNING_DAILY_RECORD_NOT_FOUND",
        "没有找到这条学习记录"
      );
    }
    const student = repository.getStudent(studentId, { familyId });
    if (!student || Number(student.familyId) !== familyId) {
      fail(
        404,
        "LEARNING_DAILY_RECORD_NOT_FOUND",
        "没有找到这条学习记录"
      );
    }
    const record = db
      .prepare(
        `SELECT record_id
         FROM learning_submitted_records
         WHERE record_id = ? AND family_id = ? AND student_id = ?`
      )
      .get(recordId, familyId, studentId);
    if (!record) {
      fail(
        404,
        "LEARNING_DAILY_RECORD_NOT_FOUND",
        "没有找到这条学习记录"
      );
    }
    const correctedResult = String(input.correctedResult || "").trim();
    if (
      correctedResult !== "correct" &&
      correctedResult !== "incorrect"
    ) {
      fail(
        400,
        "LEARNING_DAILY_CORRECTION_INVALID",
        "更正结果只能是 correct 或 incorrect"
      );
    }
    const reason = safeText(input.reason, 1000);
    if (!reason) {
      fail(
        400,
        "LEARNING_DAILY_CORRECTION_REASON_REQUIRED",
        "系统更正必须填写原因"
      );
    }
    const actorType = safeText(input.actorType || "system", 64);
    if (!/^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/.test(actorType)) {
      fail(
        400,
        "LEARNING_DAILY_CORRECTION_ACTOR_INVALID",
        "更正操作者类型无效"
      );
    }
    if (["parent", "guardian", "student"].includes(actorType.toLowerCase())) {
      fail(
        403,
        "LEARNING_DAILY_CORRECTION_FORBIDDEN",
        "家长和学生端不能重新评定已提交的学习记录"
      );
    }
    const actorId =
      input.actorId === undefined ||
      input.actorId === null ||
      input.actorId === ""
        ? null
        : positiveInteger(input.actorId, "更正操作者编号");
    const correctionId = idFactory("lcorr");
    const createdAt = now().toISOString();
    const revisionTimestamp = createdAt;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO learning_submitted_record_corrections (
           correction_id, record_id, family_id, student_id,
           corrected_result, reason, actor_type, actor_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        correctionId,
        recordId,
        familyId,
        studentId,
        correctedResult,
        reason,
        actorType,
        actorId,
        createdAt
      );
      db.prepare(
        `INSERT INTO learning_cursor_revisions (
           family_id, student_id, revision, updated_at
         ) VALUES (?, ?, 1, ?)
         ON CONFLICT(family_id, student_id) DO UPDATE SET
           revision = revision + 1,
           updated_at = excluded.updated_at`
      ).run(familyId, studentId, revisionTimestamp);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return {
      correctionId,
      recordId,
      correctedResult,
      reason,
      actorType,
      actorId,
      createdAt
    };
  }

  return {
    list,
    getRecord,
    getAsset,
    appendSystemCorrection
  };
}
