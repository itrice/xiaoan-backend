import { createHash, randomUUID } from "node:crypto";
import {
  QUESTION_IS_MISTAKE_SQL,
  getCurrentTenantContext,
  runWithTenantContext
} from "../database.js";
import { createTenantContext } from "../security/tenant-context.js";
import { answersMatch } from "../agent.js";
import {
  localDateKey,
  localDayBounds,
  normalizeTimeZone
} from "./family-time.js";
import {
  loadChineseOccurrenceRows,
  planChineseDictationRows
} from "../vocab/chinese-dictation.js";
import { createVocabStore } from "../vocab/store.js";
import {
  DICTATION_ANSWER_LAYOUT,
  dictationAnswerFits
} from "../eink/dictation-layout.js";
import {
  LEGACY_LEARNING_POLICY_VERSION,
  LEARNING_POLICY_VERSION,
  addDaysIso,
  deriveDictationEvidence,
  deriveMathAttemptEvidence,
  dictationAnswersMatch,
  evaluateMasteryTransition,
  normalizeAssistance,
  normalizeErrorCategory
} from "./policy.js";
import {
  createLearningSessionRecordStore,
  verificationRequestHash
} from "./session-records.js";

const SESSION_KINDS = new Set(["math", "dictation"]);
const SESSION_STATUSES = new Set([
  "active",
  "paused",
  "completed",
  "expired",
  "abandoned"
]);
const WRITE_SOURCES = new Set(["parent_session", "internal_service"]);
const EVENT_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const RECORD_REF_PATTERN = /^[A-Za-z0-9_.:-]{4,160}$/;
const MATH_STAGE_RANK = new Map([
  ["NOT_STARTED", 0],
  ["GUIDED", 1],
  ["INDEPENDENT", 2],
  ["TRANSFER", 3],
  ["RETAINED", 4]
]);
const MATH_PHASES = new Set([
  "diagnostic",
  "repair",
  "independent",
  "transfer",
  "retention"
]);
const MATH_FINAL_PHASES = new Set(["transfer", "retention"]);
const LEARNING_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp"
]);
const MATH_CALCULATION_LAYOUTS = new Set([
  "horizontal",
  "vertical",
  "stepwise"
]);

function mathPartLayout(partLayout, fallback = null) {
  const own = String(partLayout || "").trim();
  if (MATH_CALCULATION_LAYOUTS.has(own)) return own;
  const inherited = String(fallback || "").trim();
  return MATH_CALCULATION_LAYOUTS.has(inherited) ? inherited : null;
}

function mathPartLayoutText(layout) {
  if (layout === "horizontal") return "横式";
  if (layout === "vertical") return "竖式";
  if (layout === "stepwise") return "脱式";
  return "";
}
const ASSET_REF_PATTERN = /^[A-Za-z0-9_.:-]{4,160}$/;

export class LearningCoreError extends Error {
  constructor(message, { status = 400, code = "LEARNING_CORE_ERROR" } = {}) {
    super(message);
    this.name = "LearningCoreError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new LearningCoreError(message, { status, code });
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    fail(400, "LEARNING_INVALID_ID", `${label}无效`);
  }
  return number;
}

function requireEventId(value) {
  const eventId = String(value || "").trim();
  if (!EVENT_ID_PATTERN.test(eventId)) {
    fail(400, "LEARNING_EVENT_ID_INVALID", "eventId 必须是 8～128 位稳定标识");
  }
  return eventId;
}

function optionalRequestId(value) {
  if (value === undefined || value === null || value === "") return null;
  const requestId = String(value).trim();
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    fail(
      400,
      "LEARNING_REQUEST_ID_INVALID",
      "requestId 必须是 1～128 位稳定标识"
    );
  }
  return requestId;
}

function parseIsoTime(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    fail(400, "LEARNING_TIME_INVALID", `${label}必须是有效时间`);
  }
  return date.toISOString();
}

function parseKindAndSubject(kindValue, subjectValue) {
  const kind = String(kindValue || "").trim();
  const subject = String(subjectValue || "").trim();
  if (!SESSION_KINDS.has(kind)) {
    fail(400, "LEARNING_KIND_INVALID", "kind 只能是 math 或 dictation");
  }
  if (
    (kind === "math" && subject !== "math") ||
    (kind === "dictation" &&
      subject !== "chinese" &&
      subject !== "english")
  ) {
    fail(
      400,
      "LEARNING_SUBJECT_INVALID",
      kind === "math"
        ? "数学会话 subject 必须为 math"
        : "听写会话 subject 只能是 chinese 或 english"
    );
  }
  return { kind, subject };
}

function parseTimeBudget(value) {
  if (value === undefined || value === null) return 900;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 300 || seconds > 1800) {
    fail(400, "LEARNING_TIME_BUDGET_INVALID", "timeBudgetSeconds 必须是 300～1800 秒");
  }
  return seconds;
}

function parseJson(text, fallback = null) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function publicId(prefix = "lrn") {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

function trackKeyForMath(mistake) {
  return `knowledge:${String(mistake.knowledgePoint || "未分类").trim()}`;
}

function trackKeyForVocab(subject, termId) {
  return `vocab:${subject}:${termId}`;
}

function taskCategory(taskKind) {
  if (taskKind.startsWith("math_")) {
    return {
      contentKind: "math",
      repairKind: "math_repair"
    };
  }
  return {
    contentKind: "dictation",
    repairKind: "dictation_repair"
  };
}

function taskSourceForTaskKind(taskKind, learningPhase = "") {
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

function sessionTitleFor(session) {
  if (session.subject === "math") return "数学";
  const subjectLabel = session.subject === "english" ? "英语" : "语文";
  const plan = session.focus?.dictationPlan;
  const planned = plan?.planned || {};
  const total = Number(planned.total || 0);
  const reviewCount =
    Number(planned.dueReview || 0) + Number(planned.recentErrors || 0);
  if (total > 0 && reviewCount > 0 && Number(planned.newWords || 0) > 0) {
    return `${subjectLabel}听写`;
  }
  if (total > 0 && reviewCount > 0) return `${subjectLabel}复习`;
  if (total > 0 && Number(planned.newWords || 0) > 0) {
    return `${subjectLabel}新词`;
  }
  return `${subjectLabel}听写`;
}

function publicConfidence(evidence) {
  if (evidence.verification === "manual_check") return "manual_check";
  return evidence.confidence;
}

function feedbackForEvidence({
  kind,
  nextStage,
  correct,
  confidence,
  verification,
  independentEvidence,
  intervalDays
}) {
  if (!correct) {
    return `这次还没有独立完成，已安排 ${intervalDays} 天后重测。先完成一次订正。`;
  }
  if (verification === "manual_check") {
    return `已记录本次人工核对，已安排 ${intervalDays} 天后再次复习；人工核对不会被当作系统独立验证。`;
  }
  if (!independentEvidence) {
    return `已记录本次结果；由于使用了提示、答案或协助，已安排 ${intervalDays} 天后再次独立检验。`;
  }
  if (confidence !== "verified") {
    return `已记录本次结果，需要在 ${intervalDays} 天后再次独立验证。`;
  }
  if (nextStage === "RETAINED") {
    return `这次延迟保持成功，已安排 ${intervalDays} 天后再次回顾。`;
  }
  if (nextStage === "TRANSFER") {
    return `这次在新任务中独立完成，已安排 ${intervalDays} 天后保持复习。`;
  }
  return kind === "dictation"
    ? `这次听写独立正确，已安排 ${intervalDays} 天后再次听写。`
    : `这次独立完成，已安排 ${intervalDays} 天后再次检验。`;
}

export function createLearningService({
  repository,
  vocabStore: providedVocabStore = null,
  clock = () => new Date(),
  idFactory = publicId
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createLearningService 需要 LearningRepository");
  }
  const db = repository.db;
  const vocabStore = providedVocabStore || createVocabStore(db);
  const recordStore = createLearningSessionRecordStore({
    repository,
    clock,
    idFactory
  });

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
  }

  function withImmediateTransaction(callback) {
    if (db.isTransaction) return callback();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function bumpLearningCursorRevision(familyId, studentId, updatedAt) {
    db.prepare(
      `INSERT INTO learning_cursor_revisions (
         family_id, student_id, revision, updated_at
       ) VALUES (?, ?, 1, ?)
       ON CONFLICT(family_id, student_id) DO UPDATE SET
         revision = revision + 1,
         updated_at = excluded.updated_at`
    ).run(Number(familyId), Number(studentId), updatedAt);
  }

  function familyTimeZone(familyId) {
    return normalizeTimeZone(repository.getFamily(familyId)?.timezone);
  }

  function withContext(context, callback) {
    const effective = context || getCurrentTenantContext();
    if (!effective?.familyId) {
      fail(401, "TENANT_CONTEXT_REQUIRED", "缺少学习会话所需的家庭上下文");
    }
    return runWithTenantContext(effective, callback);
  }

  function requireActor(context, requestedStudentId = null) {
    if (!WRITE_SOURCES.has(context.source)) {
      fail(
        403,
        "LEARNING_SESSION_ACTOR_FORBIDDEN",
        "学习会话只能由家长会话或受鉴权 Agent 服务访问"
      );
    }
    const studentId =
      context.source === "internal_service"
        ? positiveInteger(context.studentId, "Agent 绑定的孩子编号")
        : positiveInteger(context.studentId, "当前孩子编号");
    if (
      context.source === "internal_service" &&
      requestedStudentId !== undefined &&
      requestedStudentId !== null &&
      positiveInteger(requestedStudentId, "请求孩子编号") !== studentId
    ) {
      fail(
        403,
        "LEARNING_CHILD_SCOPE_MISMATCH",
        "请求中的孩子与 Agent 设备绑定范围不一致"
      );
    }
    const student = repository.getStudent(studentId, context);
    if (!student || student.familyId !== Number(context.familyId)) {
      fail(404, "STUDENT_NOT_FOUND", "当前家庭中没有这个孩子");
    }
    return student;
  }

  function resolveInternalContext({
    familyId,
    studentId,
    devicePublicId
  } = {}) {
    const normalizedFamilyId = positiveInteger(familyId, "家庭编号");
    const normalizedStudentId = positiveInteger(studentId, "孩子编号");
    const normalizedDeviceId = String(devicePublicId || "").trim();
    if (!/^[A-Za-z0-9_.:-]{4,128}$/.test(normalizedDeviceId)) {
      fail(400, "LEARNING_DEVICE_REQUIRED", "内部学习请求缺少有效设备标识");
    }
    const device = db
      .prepare(
        `SELECT id, family_id, bound_student_id, status
         FROM devices
         WHERE public_id = ? AND family_id = ? AND bound_student_id = ?
           AND status = 'active'`
      )
      .get(normalizedDeviceId, normalizedFamilyId, normalizedStudentId);
    if (!device) {
      fail(
        403,
        "LEARNING_DEVICE_BINDING_INVALID",
        "设备、家庭与孩子绑定关系无效或已撤销"
      );
    }
    return createTenantContext({
      familyId: Number(device.family_id),
      studentId: Number(device.bound_student_id),
      deviceId: Number(device.id),
      role: "service",
      source: "internal_service",
      capabilities: ["learning:read", "learning:write"]
    });
  }

  function getSessionRow(sessionId, context) {
    const row = db
      .prepare(
        `SELECT id, family_id, student_id, kind, subject, status,
                time_budget_seconds, current_task_id, policy_version,
                focus_json, created_by_source, created_by_user_id, created_at,
                updated_at, expires_at, completed_at
         FROM learning_sessions
         WHERE id = ? AND family_id = ?`
      )
      .get(String(sessionId || ""), Number(context.familyId));
    if (!row) {
      fail(404, "LEARNING_SESSION_NOT_FOUND", "没有找到这个学习会话");
    }
    const expectedStudentId =
      context.source === "internal_service"
        ? Number(context.studentId)
        : Number(context.studentId);
    if (
      Number.isInteger(expectedStudentId) &&
      expectedStudentId > 0 &&
      Number(row.student_id) !== expectedStudentId
    ) {
      fail(404, "LEARNING_SESSION_NOT_FOUND", "没有找到这个学习会话");
    }
    return {
      id: row.id,
      familyId: Number(row.family_id),
      studentId: Number(row.student_id),
      kind: row.kind,
      subject: row.subject,
      status: row.status,
      timeBudgetSeconds: Number(row.time_budget_seconds),
      currentTaskId: row.current_task_id,
      policyVersion: row.policy_version,
      focus: parseJson(row.focus_json, {}),
      createdBySource: row.created_by_source,
      createdByUserId:
        row.created_by_user_id === null ? null : Number(row.created_by_user_id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
      completedAt: row.completed_at
    };
  }

  function getTaskRow(taskId) {
    if (!taskId) return null;
    const row = db
      .prepare(
        `SELECT id, session_id, family_id, student_id, position, task_kind,
                content_type, content_id, status, hint_level, answer_revealed,
                attempts_count, learning_phase, knowledge_point, created_at,
                presented_at, completed_at
         FROM learning_tasks WHERE id = ?`
      )
      .get(taskId);
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      familyId: Number(row.family_id),
      studentId: Number(row.student_id),
      position: Number(row.position),
      taskKind: row.task_kind,
      contentType: row.content_type,
      contentId: Number(row.content_id),
      status: row.status,
      hintLevel: Number(row.hint_level),
      answerRevealed: Number(row.answer_revealed) === 1,
      attemptsCount: Number(row.attempts_count),
      learningPhase: row.learning_phase || "practice",
      knowledgePoint: row.knowledge_point || "",
      createdAt: row.created_at,
      presentedAt: row.presented_at,
      completedAt: row.completed_at
    };
  }

  function loadMistakeContent(studentId, contentId) {
    const row = db
      .prepare(
        `SELECT m.id, m.student_id, m.subject, m.question, m.correct_answer,
                m.analysis, m.knowledge_point, m.error_type, m.hint,
                m.method_steps, m.common_errors, m.diagnosis, m.revision
                , m.question_type, m.calculation_layout
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         WHERE m.id = ? AND m.student_id = ? AND s.family_id = ?
           AND m.subject = 'math'`
      )
      .get(contentId, studentId, Number(getCurrentTenantContext().familyId));
    if (!row) {
      fail(404, "LEARNING_CONTENT_NOT_FOUND", "学习任务对应的数学题不存在");
    }
    const parts = db
      .prepare(
        `SELECT part_no, label, prompt, calculation_layout
         FROM mistake_parts
         WHERE mistake_id = ? AND active = 1
         ORDER BY part_no, id`
      )
      .all(contentId)
      .map((part) => ({
        partNo: Number(part.part_no),
        label: String(part.label || "").trim(),
        prompt: String(part.prompt || "").trim(),
        calculationLayout: mathPartLayout(
          part.calculation_layout,
          row.calculation_layout
        )
      }))
      .filter((part) => part.label || part.prompt);
    return {
      id: Number(row.id),
      studentId: Number(row.student_id),
      subject: row.subject,
      question: row.question,
      correctAnswer: row.correct_answer,
      analysis: row.analysis,
      knowledgePoint: row.knowledge_point,
      errorType: row.error_type,
      hint: row.hint,
      methodSteps: parseJson(row.method_steps, []),
      commonErrors: parseJson(row.common_errors, []),
      diagnosis: row.diagnosis,
      revision: Number(row.revision || 1),
      questionType: row.question_type || "general",
      calculationLayout: MATH_CALCULATION_LAYOUTS.has(
        String(row.calculation_layout || "")
      )
        ? row.calculation_layout
        : null,
      parts
    };
  }

  function loadVocabularyContent(studentId, subject, contentId) {
    const familyId = Number(getCurrentTenantContext().familyId);
    const commonSelect =
      subject === "chinese"
        ? `t.id AS term_id, t.word AS term, t.pinyin_primary AS phonetic,
                  t.kind AS kind, t.meaning AS meaning, '' AS example,
                  '' AS example_translation`
        : `t.id AS term_id, t.term AS term, t.phonetic AS phonetic,
                  NULL AS kind, t.meaning_zh AS meaning, t.example_en AS example,
                  t.example_zh AS example_translation`;
    const termTable = subject === "chinese" ? "zh_terms" : "en_terms";
    const row = db
      .prepare(
        `SELECT i.id, i.student_id, i.subject, i.term_id, i.last_reviewed_at,
                i.due_at, ${commonSelect}
         FROM vocab_items i
         JOIN students s ON s.id = i.student_id
         JOIN ${termTable} t ON t.id = i.term_id
         WHERE i.id = ? AND i.student_id = ? AND s.family_id = ?
           AND i.subject = ?`
      )
      .get(contentId, studentId, familyId, subject);
    if (!row) {
      fail(404, "LEARNING_CONTENT_NOT_FOUND", "学习任务对应的词条不存在");
    }
    return {
      id: Number(row.id),
      studentId: Number(row.student_id),
      subject: row.subject,
      termId: Number(row.term_id),
      term: row.term,
      kind: row.kind || null,
      phonetic: row.phonetic || "",
      meaning: row.meaning || "",
      example: row.example || "",
      exampleTranslation: row.example_translation || "",
      dueAt: row.due_at,
      lastReviewedAt: row.last_reviewed_at
    };
  }

  function insertTask({
    sessionId,
    familyId,
    studentId,
    position,
    taskKind,
    contentType,
    contentId,
    learningPhase = "practice",
    knowledgePoint = "",
    createdAt
  }) {
    const taskId = idFactory("task");
    db.prepare(
      `INSERT INTO learning_tasks (
        id, session_id, family_id, student_id, position, task_kind,
        content_type, content_id, status, learning_phase, knowledge_point,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).run(
      taskId,
      sessionId,
      familyId,
      studentId,
      position,
      taskKind,
      contentType,
      contentId,
      learningPhase,
      knowledgePoint,
      createdAt
    );
    return taskId;
  }

  function insertAudioGrant({
    sessionId,
    taskId,
    familyId,
    studentId,
    subject,
    term,
    displayTerm = term,
    phonetic = "",
    nowDate
  }) {
    const audioId = idFactory("aud");
    db.prepare(
      `INSERT INTO learning_audio_grants (
        audio_id, family_id, student_id, session_id, task_id, subject,
        term, display_term, phonetic, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      audioId,
      familyId,
      studentId,
      sessionId,
      taskId,
      subject,
      term,
      displayTerm,
      phonetic,
      nowDate.toISOString(),
      addDaysIso(nowDate, 1)
    );
    return audioId;
  }

  function chineseDictationPlanForStudent(student) {
    const settings = db
      .prepare(
        "SELECT chinese_textbook_id FROM vocab_settings WHERE student_id = ?"
      )
      .get(student.id);
    let textbookId = null;
    if (settings?.chinese_textbook_id) {
      textbookId =
        db
          .prepare(
            "SELECT id FROM textbooks WHERE id = ? AND subject = 'chinese'"
          )
          .get(settings.chinese_textbook_id)?.id || null;
    }
    if (!textbookId) {
      textbookId =
        db
          .prepare(
            `SELECT t.id
             FROM textbooks t
             WHERE t.subject = 'chinese'
               AND EXISTS (
                 SELECT 1 FROM zh_occurrences o WHERE o.textbook_id = t.id
               )
             ORDER BY t.grade, t.semester, t.id
             LIMIT 1`
          )
          .get()?.id || null;
    }
    if (!textbookId) {
      return {
        textbookId: null,
        rows: [],
        planned: [],
        classifications: [],
        byOccurrenceId: new Map(),
        firstByTermId: new Map()
      };
    }
    const rows = loadChineseOccurrenceRows(db, textbookId);
    return {
      textbookId,
      rows,
      ...planChineseDictationRows(rows)
    };
  }

  function resolveDictationCandidates(student, subject, rows) {
    const defaultCandidate = (row) => ({
      ...row,
      audioTerm: row.content_term,
      displayTerm: row.content_term,
      dictationPhonetic:
        subject === "chinese" ? row.zh_pinyin || "" : row.en_phonetic || ""
    });
    if (subject !== "chinese") {
      return rows.map(defaultCandidate);
    }
    const plan = chineseDictationPlanForStudent(student);
    return rows.flatMap((row) => {
      const sourceOccurrenceId = Number(row.source_occurrence_id || 0);
      const classification =
        (sourceOccurrenceId &&
          plan.byOccurrenceId.get(sourceOccurrenceId)) ||
        plan.firstByTermId.get(Number(row.term_id));
      if (!classification) return [defaultCandidate(row)];
      if (classification.dictationSkipped) return [];
      return [
        {
          ...row,
          audioTerm: classification.dictationWord,
          displayTerm: classification.dictationDisplay,
          dictationPhonetic: classification.dictationPinyin
        }
      ];
    });
  }

  function dictationCandidateForItem(item, taskKind) {
    return {
      itemId: Number(item.id),
      termId: Number(item.termId),
      taskKind,
      audioTerm:
        item.dictationWord ||
        item.occurrenceDictationWord ||
        item.term ||
        "",
      displayTerm:
        item.dictationDisplay ||
        item.occurrenceDictationWord ||
        item.term ||
        "",
      phonetic:
        item.dictationPinyin ||
        item.occurrenceDictationPinyin ||
        item.phonetic ||
        item.pinyin ||
        ""
    };
  }

  function createDictationTasks({
    sessionId,
    student,
    subject,
    timeBudgetSeconds,
    nowDate
  }) {
    const timeZone = familyTimeZone(student.familyId);
    const todayKey = localDateKey(nowDate, timeZone);
    const currentIso = nowDate.toISOString();
    const settings = vocabStore.getSettings(student.id);
    const dailyLimit = Math.max(
      1,
      Math.min(100, Number(settings.dailyLimit) || 25)
    );
    const sessionLimit = Math.min(
      dailyLimit,
      DICTATION_ANSWER_LAYOUT.maxItems
    );
    const dayBounds = localDayBounds(todayKey, timeZone);
    const dailyCountedIds = new Set(
      db
        .prepare(
          `SELECT DISTINCT content_id
           FROM learning_evidence
           WHERE family_id = ? AND student_id = ? AND subject = ?
             AND content_type = 'vocabulary'
             AND received_at >= ? AND received_at < ?`
        )
        .all(
          student.familyId,
          student.id,
          subject,
          dayBounds.from,
          dayBounds.to
        )
        .map((row) => Number(row.content_id))
    );
    const dailyUsedBefore = dailyCountedIds.size;
    const dailyRemainingBefore = Math.max(0, dailyLimit - dailyUsedBefore);
    const textbookSelection = vocabStore.listTextbooks({
      studentId: student.id,
      subject
    });
    const textbookId = textbookSelection.currentTextbookId || null;
    const textbook =
      textbookSelection.textbooks.find((item) => item.id === textbookId) ||
      null;
    const scopedItems = vocabStore.listDictationItems({
      studentId: student.id,
      subject,
      textbookId
    }).filter((item) =>
      dictationAnswerFits(
        dictationCandidateForItem(item, "dictation_new").audioTerm
      )
    );

    const reviewRows = db
      .prepare(
        `SELECT content_id, due_at, status
         FROM learning_review_items
         WHERE family_id = ? AND student_id = ? AND subject = ?
           AND content_type = 'vocabulary'`
      )
      .all(student.familyId, student.id, subject);
    const reviewByContentId = new Map(
      reviewRows.map((row) => [
        Number(row.content_id),
        {
          dueAt: row.due_at,
          status: row.status
        }
      ])
    );
    const activeTracks = activeReviewTrackKeys(
      student.familyId,
      student.id,
      subject
    );
    const latestEvidenceRows = db
      .prepare(
        `SELECT content_id, correct, received_at
         FROM learning_evidence
         WHERE id IN (
           SELECT MAX(id)
           FROM learning_evidence
           WHERE family_id = ? AND student_id = ? AND subject = ?
             AND content_type = 'vocabulary'
           GROUP BY content_id
         )`
      )
      .all(student.familyId, student.id, subject);
    const latestEvidenceByContentId = new Map(
      latestEvidenceRows.map((row) => [
        Number(row.content_id),
        {
          correct: Boolean(row.correct),
          receivedAt: row.received_at
        }
      ])
    );
    const wrongCountByContentId = new Map(
      db
        .prepare(
          `SELECT content_id,
                  SUM(CASE WHEN correct = 0 THEN 1 ELSE 0 END) AS wrong_count
           FROM learning_evidence
           WHERE family_id = ? AND student_id = ? AND subject = ?
             AND content_type = 'vocabulary'
           GROUP BY content_id`
        )
        .all(student.familyId, student.id, subject)
        .map((row) => [Number(row.content_id), Number(row.wrong_count || 0)])
    );
    const oldLearnedIds = new Set(
      db
        .prepare(
          `SELECT DISTINCT i.id
           FROM vocab_review_events e
           JOIN vocab_items i ON i.id = e.item_id
           WHERE i.student_id = ? AND i.subject = ?`
        )
        .all(student.id, subject)
        .map((row) => Number(row.id))
    );
    for (const item of scopedItems) {
      if (item.lastReviewedAt) oldLearnedIds.add(Number(item.id));
    }

    const dueCandidates = scopedItems.flatMap((item) => {
      if (!item.id) return [];
      const trackKey = trackKeyForVocab(subject, Number(item.termId));
      if (activeTracks.has(trackKey)) return [];
      const review = reviewByContentId.get(Number(item.id));
      let dueAt = null;
      if (review) {
        if (
          ["active", "scheduled"].includes(review.status) &&
          review.dueAt &&
          review.dueAt <= currentIso
        ) {
          dueAt = review.dueAt;
        }
      } else if (
        item.status === "active" &&
        oldLearnedIds.has(Number(item.id)) &&
        item.dueAt &&
        item.dueAt <= todayKey
      ) {
        dueAt = item.dueAt;
      }
      if (!dueAt) return [];
      return [
        {
          ...dictationCandidateForItem(
            item,
            review ? "dictation_retest" : "dictation_review"
          ),
          trackKey,
          reviewInstance: true,
          dueAt,
          wrongCount: wrongCountByContentId.get(Number(item.id)) || 0
        }
      ];
    }).sort((left, right) => {
      const leftWrong = left.wrongCount > 0 ? 0 : 1;
      const rightWrong = right.wrongCount > 0 ? 0 : 1;
      if (leftWrong !== rightWrong) return leftWrong - rightWrong;
      if (left.wrongCount !== right.wrongCount) {
        return right.wrongCount - left.wrongCount;
      }
      const leftTime = Date.parse(left.dueAt);
      const rightTime = Date.parse(right.dueAt);
      const safeLeft = Number.isNaN(leftTime) ? Number.MAX_SAFE_INTEGER : leftTime;
      const safeRight = Number.isNaN(rightTime)
        ? Number.MAX_SAFE_INTEGER
        : rightTime;
      return safeLeft - safeRight || left.itemId - right.itemId;
    });

    const recentErrorCandidates = scopedItems
      .flatMap((item) => {
        if (!item.id) return [];
        const trackKey = trackKeyForVocab(subject, Number(item.termId));
        if (activeTracks.has(trackKey)) return [];
        const latest = latestEvidenceByContentId.get(Number(item.id));
        if (!latest || latest.correct) return [];
        return [
          {
            ...dictationCandidateForItem(item, "dictation_repair"),
            trackKey,
            receivedAt: latest.receivedAt
          }
        ];
      })
      .sort((left, right) => {
        const leftTime = Date.parse(left.receivedAt) || 0;
        const rightTime = Date.parse(right.receivedAt) || 0;
        return rightTime - leftTime || left.itemId - right.itemId;
      });

    const trainingPlan = textbookId
      ? vocabStore.getTrainingPlan({
          studentId: student.id,
          subject,
          textbookId,
          todayKey
        })
      : null;
    const hasTrainingPlan = Boolean(trainingPlan?.durationDays);
    const newWordCandidates = [];
    let newWordQuota = 0;
    const eligibleNewItems = scopedItems.filter((item) => {
      if (
        item.status !== "active" ||
        oldLearnedIds.has(Number(item.id)) ||
        latestEvidenceByContentId.has(Number(item.id)) ||
        dailyCountedIds.has(Number(item.id)) ||
        activeTracks.has(trackKeyForVocab(subject, Number(item.termId)))
      ) {
        return false;
      }
      return true;
    });

    if (hasTrainingPlan) {
      newWordQuota = Math.max(
        0,
        Math.min(dailyLimit, Number(trainingPlan.todayNewCount) || 0)
      );
      for (const item of eligibleNewItems) {
        if (newWordCandidates.length >= newWordQuota) break;
        newWordCandidates.push({
          ...dictationCandidateForItem(item, "dictation_new"),
          itemId: item.itemId ? Number(item.itemId) : null,
          sourceOccurrenceId: item.sourceOccurrenceId
            ? Number(item.sourceOccurrenceId)
            : null
        });
      }
    } else {
      newWordQuota = dailyLimit;
      for (const item of eligibleNewItems) {
        newWordCandidates.push({
          ...dictationCandidateForItem(item, "dictation_new"),
          itemId: null,
          sourceOccurrenceId: item.sourceOccurrenceId
            ? Number(item.sourceOccurrenceId)
            : null
        });
      }
    }

    const newWordOffer = Math.min(
      sessionLimit,
      newWordQuota,
      newWordCandidates.length
    );
    const selected = [];
    const selectedItemIds = new Set();
    const selectedTermIds = new Set();
    let dailyRemaining = dailyRemainingBefore;
    const planned = {
      dueReview: 0,
      recentErrors: 0,
      newWords: 0
    };

    function addCandidate(candidate, group) {
      if (selected.length >= sessionLimit) return false;
      if (
        candidate.itemId !== null &&
        selectedItemIds.has(Number(candidate.itemId))
      ) {
        return false;
      }
      if (selectedTermIds.has(Number(candidate.termId))) return false;
      const alreadyCountedToday =
        candidate.itemId !== null &&
        dailyCountedIds.has(Number(candidate.itemId));
      if (!alreadyCountedToday && dailyRemaining <= 0) return false;
      selected.push({ ...candidate, group });
      if (candidate.itemId !== null) {
        selectedItemIds.add(Number(candidate.itemId));
      }
      selectedTermIds.add(Number(candidate.termId));
      if (!alreadyCountedToday) {
        dailyRemaining = Math.max(0, dailyRemaining - 1);
        dailyCountedIds.add(Number(candidate.itemId));
      }
      planned[group] += 1;
      return true;
    }

    for (const candidate of dueCandidates) {
      addCandidate(candidate, "dueReview");
    }
    for (const candidate of recentErrorCandidates) {
      addCandidate(candidate, "recentErrors");
    }
    let plannedNewWords = 0;
    for (const candidate of newWordCandidates) {
      if (plannedNewWords >= newWordOffer) break;
      if (
        selected.length >= sessionLimit ||
        selectedTermIds.has(Number(candidate.termId))
      ) {
        continue;
      }
      if (
        (candidate.itemId === null || !dailyCountedIds.has(Number(candidate.itemId))) &&
        dailyRemaining <= 0
      ) {
        continue;
      }
      let resolved = candidate;
      if (resolved.itemId === null) {
        resolved = {
          ...resolved,
          itemId: Number(
            vocabStore.createItem({
              studentId: student.id,
              subject,
              termId: Number(resolved.termId),
              sourceOccurrenceId: resolved.sourceOccurrenceId,
              now: nowDate
            }).item.id
          )
        };
      }
      if (addCandidate(resolved, "newWords")) {
        plannedNewWords += 1;
      }
    }

    const taskIds = selected.map((candidate, position) => {
      const taskId = insertTask({
        sessionId,
        familyId: student.familyId,
        studentId: student.id,
        position,
        taskKind: candidate.taskKind,
        contentType: "vocabulary",
        contentId: candidate.itemId,
        createdAt: currentIso
      });
      insertAudioGrant({
        sessionId,
        taskId,
        familyId: student.familyId,
        studentId: student.id,
        subject,
        term: candidate.audioTerm,
        displayTerm: candidate.displayTerm,
        phonetic: candidate.phonetic,
        nowDate
      });
      captureDictationTaskSnapshot({
        taskId,
        sessionId,
        familyId: student.familyId,
        studentId: student.id,
        subject,
        contentId: candidate.itemId,
        taskKind: candidate.taskKind,
        textbookName: textbook?.name || null,
        createdAt: currentIso
      });
      if (candidate.reviewInstance) {
        createReviewInstance({
          familyId: student.familyId,
          studentId: student.id,
          subject,
          trackKey: candidate.trackKey,
          contentType: "vocabulary",
          contentId: candidate.itemId,
          sessionId,
          taskId,
          dueAt: candidate.dueAt,
          createdAt: currentIso
        });
      }
      return taskId;
    });

    const available = {
      dueReview: 0,
      recentErrors: 0,
      newWords: 0
    };
    const availableTermIds = new Set();
    for (const [group, candidates] of [
      ["dueReview", dueCandidates],
      ["recentErrors", recentErrorCandidates],
      ["newWords", newWordCandidates]
    ]) {
      for (const candidate of candidates) {
        const termId = Number(candidate.termId);
        if (availableTermIds.has(termId)) continue;
        availableTermIds.add(termId);
        available[group] += 1;
      }
    }
    const dictationPlan = {
      date: todayKey,
      textbookId,
      textbookName: textbook?.name || null,
      limits: {
        count: sessionLimit,
        dailyLimit,
        dailyUsedBefore,
        dailyRemainingBefore,
        dailyRemainingAfter: dailyRemaining,
        timeBudgetSeconds
      },
      available,
      planned: {
        ...planned,
        total: selected.length
      },
      deferred: {
        dueReview: Math.max(0, available.dueReview - planned.dueReview),
        recentErrors: Math.max(
          0,
          available.recentErrors - planned.recentErrors
        ),
        newWords: Math.max(0, available.newWords - planned.newWords)
      }
    };
    return { taskIds, dictationPlan };
  }

  function mathTrackKey(knowledgePoint) {
    return `knowledge:${String(knowledgePoint || "未分类").trim()}`;
  }

  function loadMathGroups(student) {
    const rows = db
      .prepare(
        `SELECT m.id, m.knowledge_point, m.status AS question_status,
                m.due_at AS question_due_at, m.created_at,
                COALESCE(lm.stage, 'NOT_STARTED') AS stage,
                lm.next_review_at, lm.updated_at AS mastery_updated_at,
                lr.content_id AS review_content_id,
                lr.due_at AS review_due_at, lr.status AS review_status
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         LEFT JOIN learning_mastery lm
           ON lm.family_id = s.family_id
          AND lm.student_id = m.student_id
          AND lm.subject = 'math'
          AND lm.track_key = 'knowledge:' || TRIM(m.knowledge_point)
         LEFT JOIN learning_review_items lr
           ON lr.family_id = lm.family_id
          AND lr.student_id = lm.student_id
          AND lr.subject = lm.subject
          AND lr.track_key = lm.track_key
          AND lr.status IN ('active', 'scheduled')
         WHERE m.student_id = ? AND s.family_id = ? AND m.subject = 'math'
         ORDER BY m.id`
      )
      .all(student.id, student.familyId);
    const prerequisitesByPoint = new Map(
      db
        .prepare(
          "SELECT name, prerequisites_json FROM knowledge_points WHERE name != ''"
        )
        .all()
        .map((row) => [row.name, parseJson(row.prerequisites_json, [])])
    );
    const groups = new Map();
    for (const row of rows) {
      const knowledgePoint = String(row.knowledge_point || "未分类").trim();
      const existing = groups.get(knowledgePoint);
      if (existing) {
        existing.contentIds.push(Number(row.id));
        if (
          row.review_due_at &&
          (!existing.reviewDueAt || row.review_due_at < existing.reviewDueAt)
        ) {
          existing.reviewDueAt = row.review_due_at;
          existing.reviewContentId = Number(row.review_content_id || row.id);
          existing.reviewStatus = row.review_status;
        }
        if (
          MATH_STAGE_RANK.get(row.stage) >
          MATH_STAGE_RANK.get(existing.stage)
        ) {
          existing.stage = row.stage;
        }
        continue;
      }
      groups.set(knowledgePoint, {
        knowledgePoint,
        stage: row.stage,
        contentIds: [Number(row.id)],
        createdAt: row.created_at,
        questionDueAt: row.question_due_at,
        reviewDueAt: row.review_due_at || null,
        reviewContentId: row.review_content_id
          ? Number(row.review_content_id)
          : null,
        reviewStatus: row.review_status || null,
        nextReviewAt: row.next_review_at || null,
        lastUpdatedAt: row.mastery_updated_at || row.created_at,
        prerequisites: prerequisitesByPoint.get(knowledgePoint) || []
      });
    }
    return [...groups.values()].map((group) => ({
      ...group,
      upstreamCount: [...groups.values()].filter(
        (other) =>
          other.knowledgePoint !== group.knowledgePoint &&
          other.prerequisites.includes(group.knowledgePoint)
      ).length
    }));
  }

  function selectMinimalMathGap(
    student,
    current = now(),
    { excludeTrackKeys = new Set() } = {}
  ) {
    const currentIso = current.toISOString();
    const groups = loadMathGroups(student)
      .filter(
        (group) => !excludeTrackKeys.has(mathTrackKey(group.knowledgePoint))
      )
      .sort((left, right) => {
      const leftDue =
        left.reviewDueAt && left.reviewDueAt <= currentIso ? 0 : 1;
      const rightDue =
        right.reviewDueAt && right.reviewDueAt <= currentIso ? 0 : 1;
      if (leftDue !== rightDue) return leftDue - rightDue;
      const stageDifference =
        MATH_STAGE_RANK.get(left.stage) -
        MATH_STAGE_RANK.get(right.stage);
      if (stageDifference !== 0) return stageDifference;
      if (left.upstreamCount !== right.upstreamCount) {
        return right.upstreamCount - left.upstreamCount;
      }
      const leftReview = left.nextReviewAt || "9999-12-31";
      const rightReview = right.nextReviewAt || "9999-12-31";
      if (leftReview !== rightReview) return leftReview.localeCompare(rightReview);
      return left.contentIds[0] - right.contentIds[0];
      });
    const selected = groups[0];
    if (!selected) return null;
    const overdue = Boolean(
      selected.reviewDueAt && selected.reviewDueAt <= currentIso
    );
    return {
      ...selected,
      reason: overdue
        ? `“${selected.knowledgePoint}”的复习已到期，先用一道题确认是否真正掌握。`
        : selected.upstreamCount > 0
          ? `“${selected.knowledgePoint}”是后续知识的前置点，先补这个最小缺口。`
          : selected.stage === "NOT_STARTED"
            ? `“${selected.knowledgePoint}”还没有可靠作答证据，先做一次诊断。`
            : `“${selected.knowledgePoint}”当前处于 ${selected.stage}，用诊断题确认最容易补上的下一步。`
    };
  }

  function selectMathContent(
    student,
    knowledgePoint,
    { excludeIds = [], allowReuse = true } = {}
  ) {
    const excluded = new Set(excludeIds.map((id) => Number(id)));
    const rows = db
      .prepare(
        `SELECT m.id
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         WHERE m.student_id = ? AND s.family_id = ? AND m.subject = 'math'
           AND TRIM(m.knowledge_point) = ?
         ORDER BY
           CASE m.status
             WHEN 'relearning' THEN 0
             WHEN 'new' THEN 1
             WHEN 'practicing' THEN 2
             ELSE 3
           END,
           COALESCE(m.due_at, '9999-12-31'),
           m.id`
      )
      .all(student.id, student.familyId, String(knowledgePoint).trim());
    const unused = rows.find((row) => !excluded.has(Number(row.id)));
    if (unused) return Number(unused.id);
    return allowReuse && rows.length ? Number(rows[0].id) : null;
  }

  function usedMathContentIds(sessionId) {
    return db
      .prepare(
        `SELECT content_id FROM learning_tasks
         WHERE session_id = ? AND content_type = 'mistake'`
      )
      .all(sessionId)
      .map((row) => Number(row.content_id));
  }

  function insertMathTask({
    sessionId,
    student,
    position,
    phase,
    knowledgePoint,
    contentId,
    createdAt,
    reviewInstance = null
  }) {
    const taskKind = {
      diagnostic: "math_independent",
      repair: "math_repair",
      independent: "math_independent",
      transfer: "math_transfer",
      retention: "math_retention"
    }[phase];
    if (!MATH_PHASES.has(phase) || !taskKind) {
      throw new TypeError("数学学习阶段无效");
    }
    const taskId = insertTask({
      sessionId,
      familyId: student.familyId,
      studentId: student.id,
      position,
      taskKind,
      contentType: "mistake",
      contentId,
      learningPhase: phase,
      knowledgePoint,
      createdAt
    });
    captureMathTaskSnapshot({
      taskId,
      sessionId,
      student,
      contentId,
      taskKind,
      learningPhase: phase,
      knowledgePoint,
      createdAt
    });
    if (reviewInstance) {
      createReviewInstance({
        familyId: student.familyId,
        studentId: student.id,
        subject: "math",
        trackKey: mathTrackKey(knowledgePoint),
        contentType: "mistake",
        contentId,
        sessionId,
        taskId,
        dueAt: reviewInstance.dueAt,
        createdAt
      });
    }
    return taskId;
  }

  function createMathTask({ sessionId, student, nowDate }) {
    const groups = loadMathGroups(student);
    const nowIsoValue = nowDate.toISOString();
    const activeTracks = activeReviewTrackKeys(
      student.familyId,
      student.id,
      "math"
    );
    const dueReview = groups
      .filter(
        (group) =>
          group.reviewDueAt &&
          group.reviewDueAt <= nowIsoValue &&
          ["TRANSFER", "RETAINED"].includes(group.stage) &&
          !activeTracks.has(mathTrackKey(group.knowledgePoint))
      )
      .sort((left, right) => left.reviewDueAt.localeCompare(right.reviewDueAt))[0];
    if (dueReview) {
      const contentId =
        dueReview.reviewContentId ||
        selectMathContent(student, dueReview.knowledgePoint);
      if (contentId) {
        const taskId = insertMathTask({
          sessionId,
          student,
          position: 0,
          phase: "retention",
          knowledgePoint: dueReview.knowledgePoint,
          contentId,
          createdAt: nowIsoValue,
          reviewInstance: { dueAt: dueReview.reviewDueAt }
        });
        return {
          taskIds: [taskId],
          focus: {
            targetKnowledgePoint: dueReview.knowledgePoint,
            selectedGap: dueReview.knowledgePoint,
            reason: `“${dueReview.knowledgePoint}”已到延迟复习时间，先独立保持一次。`,
            initialPhase: "retention",
            repairCycles: 0,
            variantRequested: false
          }
        };
      }
    }
    const gap = selectMinimalMathGap(student, nowDate, {
      excludeTrackKeys: activeTracks
    });
    if (!gap) return { taskIds: [], focus: {} };
    const contentId = selectMathContent(student, gap.knowledgePoint);
    if (!contentId) return { taskIds: [], focus: {} };
    const taskId = insertMathTask({
      sessionId,
      student,
      position: 0,
      phase: "diagnostic",
      knowledgePoint: gap.knowledgePoint,
      contentId,
      createdAt: nowIsoValue
    });
    return {
      taskIds: [taskId],
      focus: {
        targetKnowledgePoint: gap.knowledgePoint,
        selectedGap: gap.knowledgePoint,
        reason: gap.reason,
        prerequisites: gap.prerequisites,
        initialPhase: "diagnostic",
        repairCycles: 0,
        variantRequested: false
      }
    };
  }

  function createTerminalMathReviewTask({ sessionId, student, nowDate }) {
    const currentIso = nowDate.toISOString();
    const activeTracks = activeReviewTrackKeys(
      student.familyId,
      student.id,
      "math"
    );
    const dueReviews = db
      .prepare(
        `SELECT lr.id, lr.track_key, lr.due_at,
                m.id AS question_id, m.knowledge_point
         FROM learning_review_items lr
         JOIN students s
           ON s.id = lr.student_id AND s.family_id = lr.family_id
         JOIN mistakes m
           ON m.id = lr.content_id AND m.student_id = lr.student_id
          AND m.subject = 'math'
         WHERE lr.family_id = ? AND lr.student_id = ?
           AND lr.subject = 'math'
           AND lr.content_type = 'mistake'
           AND lr.status IN ('active', 'scheduled')
           AND lr.due_at <= ?
           AND ${QUESTION_IS_MISTAKE_SQL}
         ORDER BY lr.due_at ASC, lr.id ASC`
      )
      .all(student.familyId, student.id, currentIso);
    const dueReview = dueReviews.find((row) => {
      const normalizedKnowledgePoint =
        String(row.knowledge_point || "").trim() || "未分类";
      return (
        row.track_key === mathTrackKey(normalizedKnowledgePoint) &&
        !activeTracks.has(row.track_key)
      );
    });
    if (!dueReview) return { taskIds: [], focus: {} };

    const knowledgePoint =
      String(dueReview.knowledge_point || "").trim() || "未分类";
    const taskId = insertMathTask({
      sessionId,
      student,
      position: 0,
      phase: "retention",
      knowledgePoint,
      contentId: Number(dueReview.question_id),
      createdAt: currentIso,
      reviewInstance: { dueAt: dueReview.due_at }
    });
    return {
      taskIds: [taskId],
      focus: {
        targetKnowledgePoint: knowledgePoint,
        selectedGap: knowledgePoint,
        reason: `“${knowledgePoint}”已到复习时间，先独立重做这道错题。`,
        initialPhase: "retention",
        repairCycles: 0,
        variantRequested: false
      }
    };
  }

  function getActiveAudioGrant(taskId) {
    const current = now().toISOString();
    const row = db
      .prepare(
        `SELECT audio_id, subject, term, display_term, phonetic, expires_at
         FROM learning_audio_grants
         WHERE task_id = ? AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(taskId, current);
    if (!row) return null;
    return {
      audioId: row.audio_id,
      subject: row.subject,
      term: row.term,
      displayTerm: row.display_term || row.term,
      phonetic: row.phonetic || "",
      expiresAt: row.expires_at
    };
  }

  function hasTaskSnapshot(taskId) {
    return Boolean(
      db
        .prepare("SELECT 1 AS found FROM learning_task_snapshots WHERE task_id = ?")
        .get(taskId)
    );
  }

  function saveTaskSnapshot({
    taskId,
    familyId,
    studentId,
    sessionId,
    subject,
    taskKind,
    contentType,
    contentId,
    learningPhase,
    knowledgePoint,
    snapshotJson,
    contentVersion,
    createdAt
  }) {
    if (hasTaskSnapshot(taskId)) return;
    db.prepare(
      `INSERT INTO learning_task_snapshots (
        task_id, family_id, student_id, session_id, subject, task_kind,
        content_type, content_id, learning_phase, knowledge_point,
        snapshot_status, snapshot_json, content_version, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, ?)`
    ).run(
      taskId,
      familyId,
      studentId,
      sessionId,
      subject,
      taskKind,
      contentType,
      contentId,
      learningPhase || "",
      knowledgePoint || "",
      JSON.stringify(snapshotJson || {}),
      contentVersion || "",
      createdAt
    );
  }

  function captureMathTaskSnapshot({
    taskId,
    sessionId,
    student,
    contentId,
    taskKind,
    learningPhase,
    knowledgePoint,
    createdAt
  }) {
    if (hasTaskSnapshot(taskId)) return;
    const content = loadMistakeContent(student.id, contentId);
    const attachmentRows = db
      .prepare(
        `SELECT COALESCE(c.storage_key, a.storage_key) AS storage_key,
                a.kind,
                COALESCE(c.mime_type, a.mime_type) AS mime_type
         FROM attachments a
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         JOIN mistakes m ON m.id = a.mistake_id
         JOIN students s ON s.id = m.student_id
         WHERE a.mistake_id = ? AND m.student_id = ? AND s.family_id = ?
           AND a.kind IN ('question', 'part')
           AND a.asset_role = 'content'
         ORDER BY a.id`
      )
      .all(contentId, student.id, student.familyId);
    const assets = [];
    for (const [index, row] of attachmentRows.entries()) {
      const storageKey = String(row.storage_key || "");
      const mimeType = String(row.mime_type || "").toLowerCase();
      if (
        !/^[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(storageKey) ||
        !["image/jpeg", "image/png", "image/webp"].includes(mimeType)
      ) {
        continue;
      }
      const assetRef = idFactory("asset");
      const altText = `原题图片 ${index + 1}`;
      assets.push({
        assetRef,
        storageKey,
        mimeType,
        altText,
        sortOrder: index + 1
      });
    }
    const question = String(content.question || "").trim();
    const calculationLayout =
      content.questionType === "calculation"
        ? mathPartLayout(null, content.calculationLayout)
        : null;
    const parts = content.parts.map((part) => ({
      partNo: Number(part.partNo),
      label: String(part.label || "").trim(),
      prompt: String(part.prompt || "").trim(),
      calculationLayout: mathPartLayout(
        part.calculationLayout,
        calculationLayout
      )
    }));
    const blocks = question ? [{ type: "text", text: question }] : [];
    for (const part of parts) {
      const label = part.label || `（${part.partNo}）`;
      const layoutText = mathPartLayoutText(part.calculationLayout);
      const text = [
        label,
        layoutText ? `【${layoutText}】` : "",
        part.prompt
      ]
        .filter(Boolean)
        .join(" ")
        .trim();
      if (text) blocks.push({ type: "text", text });
    }
    saveTaskSnapshot({
      taskId,
      familyId: student.familyId,
      studentId: student.id,
      sessionId,
      subject: "math",
      taskKind,
      contentType: "mistake",
      contentId,
      learningPhase,
      knowledgePoint: knowledgePoint || content.knowledgePoint || "",
      snapshotJson: {
        schemaVersion: 2,
        type: "math",
        questionType: content.questionType,
        calculationLayout,
        question,
        parts,
        blocks,
        knowledgePoint: knowledgePoint || content.knowledgePoint || "",
        assets: assets.map(({ assetRef, mimeType, altText }) => ({
          assetRef,
          mimeType,
          altText
        }))
      },
      contentVersion: `m1-mistake-r${content.revision || 1}-p${parts.length}-l${parts
        .map((part) => part.calculationLayout?.slice(0, 1) || "n")
        .join("")}-a${assets.length}-s2`,
      createdAt
    });
    const insertAsset = db.prepare(
      `INSERT INTO learning_snapshot_assets (
        asset_ref, family_id, student_id, snapshot_task_id, storage_key,
        mime_type, alt_text, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const asset of assets) {
      insertAsset.run(
        asset.assetRef,
        student.familyId,
        student.id,
        taskId,
        asset.storageKey,
        asset.mimeType,
        asset.altText,
        asset.sortOrder,
        createdAt
      );
    }
  }

  function captureDictationTaskSnapshot({
    taskId,
    sessionId,
    familyId,
    studentId,
    subject,
    contentId,
    taskKind,
    learningPhase = "",
    textbookName = null,
    createdAt
  }) {
    if (hasTaskSnapshot(taskId)) return;
    const content = loadVocabularyContent(studentId, subject, contentId);
    const audio = getActiveAudioGrant(taskId);
    const phonetic = String(audio?.phonetic || content.phonetic || "").trim();
    const clue = String(
      subject === "chinese" ? phonetic : content.meaning || ""
    ).trim();
    saveTaskSnapshot({
      taskId,
      familyId,
      studentId,
      sessionId,
      subject,
      taskKind,
      contentType: "vocabulary",
      contentId,
      learningPhase,
      knowledgePoint: "",
      snapshotJson: {
        schemaVersion: 1,
        type: "dictation",
        display: String(audio?.displayTerm || content.term || "").trim(),
        clue,
        phonetic,
        meaning: String(content.meaning || "").trim(),
        term: String(content.term || "").trim(),
        expectedAnswer: String(audio?.term || content.term || "").trim(),
        sourceLabel: textbookName ? String(textbookName) : null
      },
      contentVersion: `m1-vocab-${content.termId}`,
      createdAt
    });
  }

  function releaseStaleReviewInstances() {
    const currentIso = now().toISOString();
    const stale = db
      .prepare(
        `SELECT lri.id
         FROM learning_review_instances lri
         LEFT JOIN learning_tasks t ON t.id = lri.task_id
         LEFT JOIN learning_sessions s ON s.id = lri.session_id
         WHERE lri.status = 'active'
           AND NOT EXISTS (
             SELECT 1
             FROM learning_session_record_items i
             JOIN learning_session_records sr
               ON sr.session_id = i.session_id
              AND sr.family_id = i.family_id
              AND sr.student_id = i.student_id
             WHERE i.task_id = lri.task_id
               AND i.family_id = lri.family_id
               AND i.student_id = lri.student_id
               AND sr.status = 'pending_verification'
           )
           AND NOT EXISTS (
             SELECT 1
             FROM learning_session_record_items i
             JOIN learning_session_records sr
               ON sr.session_id = i.session_id
              AND sr.family_id = i.family_id
              AND sr.student_id = i.student_id
             WHERE i.task_id = lri.task_id
               AND i.family_id = lri.family_id
               AND i.student_id = lri.student_id
               AND i.result = 'unchecked'
               AND sr.status = 'completed'
           )
           AND (
             t.id IS NULL OR
             s.id IS NULL OR
             t.status NOT IN ('pending', 'presented') OR
             s.status NOT IN ('active', 'paused') OR
             s.expires_at <= ?
           )`
      )
      .all(currentIso);
    if (!stale.length) return;
    withImmediateTransaction(() => {
      const cancel = db.prepare(
        `UPDATE learning_review_instances
         SET status = 'cancelled'
         WHERE id = ? AND status = 'active'`
      );
      for (const row of stale) cancel.run(row.id);
    });
  }

  function activeReviewTrackKeys(familyId, studentId, subject) {
    releaseStaleReviewInstances();
    const activeInstanceTracks = db
      .prepare(
        `SELECT lri.track_key
         FROM learning_review_instances lri
         WHERE lri.family_id = ? AND lri.student_id = ? AND lri.subject = ?
           AND lri.status = 'active'
           AND NOT EXISTS (
             SELECT 1
             FROM learning_session_record_items i
             JOIN learning_session_records sr
               ON sr.session_id = i.session_id
              AND sr.family_id = i.family_id
              AND sr.student_id = i.student_id
             WHERE i.task_id = lri.task_id
               AND i.family_id = lri.family_id
               AND i.student_id = lri.student_id
               AND i.result = 'unchecked'
               AND sr.status = 'completed'
           )`
      )
      .all(familyId, studentId, subject)
      .map((row) => row.track_key);
    const activeTaskRows = db
      .prepare(
        `SELECT t.content_type, t.content_id, t.knowledge_point,
                vi.term_id
         FROM learning_tasks t
         JOIN learning_sessions s ON s.id = t.session_id
         LEFT JOIN vocab_items vi
           ON vi.id = t.content_id
          AND vi.student_id = t.student_id
         WHERE t.family_id = ? AND t.student_id = ?
           AND s.subject = ?
           AND t.status IN ('pending', 'presented')
           AND s.status IN ('active', 'paused')
           AND s.expires_at > ?`
      )
      .all(familyId, studentId, subject, now().toISOString())
      .flatMap((row) => {
        if (row.content_type === "vocabulary" && row.term_id) {
          return [trackKeyForVocab(subject, Number(row.term_id))];
        }
        if (row.content_type === "mistake") {
          return [
            trackKeyForMath({
              knowledgePoint: row.knowledge_point || "未分类"
            })
          ];
        }
        return [];
      });
    return new Set([...activeInstanceTracks, ...activeTaskRows]);
  }

  function createReviewInstance({
    familyId,
    studentId,
    subject,
    trackKey,
    contentType,
    contentId,
    sessionId,
    taskId,
    dueAt,
    createdAt
  }) {
    const id = idFactory("lri");
    const existing = db
      .prepare(
        `SELECT id, session_id, task_id
         FROM learning_review_instances
         WHERE family_id = ? AND student_id = ? AND subject = ?
           AND track_key = ? AND status = 'active'`
      )
      .get(familyId, studentId, subject, trackKey);
    if (existing) {
      const releasedUnchecked = db
        .prepare(
          `SELECT 1 AS released
           FROM learning_session_record_items i
           JOIN learning_session_records sr
             ON sr.session_id = i.session_id
            AND sr.family_id = i.family_id
            AND sr.student_id = i.student_id
           WHERE i.task_id = ?
             AND i.family_id = ?
             AND i.student_id = ?
             AND i.result = 'unchecked'
             AND sr.status = 'completed'`
        )
        .get(existing.task_id, familyId, studentId);
      if (!releasedUnchecked) {
        fail(
          409,
          "LEARNING_REVIEW_ALREADY_ACTIVE",
          "该复习项已经在另一个学习任务中"
        );
      }
      db.prepare(
        `UPDATE learning_review_instances
         SET session_id = ?, task_id = ?, content_type = ?, content_id = ?
         WHERE id = ? AND status = 'active'`
      ).run(sessionId, taskId, contentType, contentId, existing.id);
      return existing.id;
    }
    try {
      db.prepare(
        `INSERT INTO learning_review_instances (
          id, family_id, student_id, subject, track_key, content_type,
          content_id, session_id, task_id, due_at, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(
        id,
        familyId,
        studentId,
        subject,
        trackKey,
        contentType,
        contentId,
        sessionId,
        taskId,
        dueAt,
        createdAt
      );
    } catch (error) {
      if (String(error.message || "").includes("learning_review_instances")) {
        fail(
          409,
          "LEARNING_REVIEW_ALREADY_ACTIVE",
          "该复习项已经在另一个学习任务中"
        );
      }
      throw error;
    }
    return id;
  }

  function consumeReviewInstance({
    session,
    task,
    eventId,
    nextDueAt,
    receivedAt
  }) {
    const row = db
      .prepare(
        `SELECT id, session_id, family_id, student_id, status,
                due_at
         FROM learning_review_instances
         WHERE task_id = ? AND family_id = ? AND student_id = ?`
      )
      .get(task.id, session.familyId, session.studentId);
    if (!row) return null;
    if (
      row.session_id !== session.id ||
      Number(row.family_id) !== session.familyId ||
      Number(row.student_id) !== session.studentId
    ) {
      fail(
        409,
        "LEARNING_REVIEW_INSTANCE_CONFLICT",
        "复习实例与当前学习任务不一致"
      );
    }
    if (row.status === "consumed") return row.id;
    if (row.status === "cancelled") return null;
    const updated = db
      .prepare(
        `UPDATE learning_review_instances
         SET status = 'consumed', consumed_at = ?, consumed_event_id = ?,
             next_due_at = ?
         WHERE id = ? AND status = 'active'`
      )
      .run(receivedAt, eventId, nextDueAt, row.id);
    if (Number(updated.changes) !== 1) {
      fail(
        409,
        "LEARNING_REVIEW_INSTANCE_CONFLICT",
        "当前到期实例已完成，不能重复消耗"
      );
    }
    return row.id;
  }

  function cancelReviewInstanceForTask(taskId) {
    db.prepare(
      `UPDATE learning_review_instances
       SET status = 'cancelled'
       WHERE task_id = ? AND status = 'active'
         AND NOT EXISTS (
           SELECT 1
           FROM learning_session_record_items i
           JOIN learning_session_records sr
             ON sr.session_id = i.session_id
            AND sr.family_id = i.family_id
            AND sr.student_id = i.student_id
           WHERE i.task_id = learning_review_instances.task_id
             AND i.family_id = learning_review_instances.family_id
             AND i.student_id = learning_review_instances.student_id
             AND (
               sr.status = 'pending_verification' OR
               (sr.status = 'completed' AND i.result = 'unchecked')
             )
         )`
    ).run(taskId);
  }

  function cancelReviewInstancesForSession(sessionId) {
    db.prepare(
      `UPDATE learning_review_instances
       SET status = 'cancelled'
       WHERE session_id = ? AND status = 'active'
         AND NOT EXISTS (
           SELECT 1
           FROM learning_session_record_items i
           JOIN learning_session_records sr
             ON sr.session_id = i.session_id
            AND sr.family_id = i.family_id
            AND sr.student_id = i.student_id
           WHERE i.task_id = learning_review_instances.task_id
             AND i.family_id = learning_review_instances.family_id
             AND i.student_id = learning_review_instances.student_id
             AND (
               sr.status = 'pending_verification' OR
               (sr.status = 'completed' AND i.result = 'unchecked')
             )
         )`
    ).run(sessionId);
  }

  function hintForMath(content, level) {
    if (level <= 0) return "";
    if (level === 1) return content.hint || "先重新读题，标出已知条件和要求。";
    const steps = Array.isArray(content.methodSteps)
      ? content.methodSteps
      : [];
    if (level === 2) {
      return steps[0]
        ? `第一步：${steps[0]}`
        : "先判断这道题属于哪个知识点，再列出第一步。";
    }
    if (level === 3) {
      return steps.slice(0, 2).join(" → ") || content.diagnosis;
    }
    if (level === 4 && steps.length) {
      return `按步骤检查：${steps.join(" → ")}。仍要先独立写出计算过程。`;
    }
    return "按步骤逐项核对；完整解析会在作答或明确查看答案后展示。";
  }

  function listTaskAssets(taskId, familyId, studentId) {
    return db
      .prepare(
        `SELECT asset_ref, mime_type, alt_text
         FROM learning_snapshot_assets
         WHERE snapshot_task_id = ? AND family_id = ? AND student_id = ?
         ORDER BY sort_order, asset_ref`
      )
      .all(taskId, familyId, studentId)
      .map((row) => ({
        assetRef: String(row.asset_ref || ""),
        mimeType: String(row.mime_type || "").toLowerCase(),
        altText: String(row.alt_text || "")
      }))
      .filter(
        (asset) =>
          ASSET_REF_PATTERN.test(asset.assetRef) &&
          LEARNING_IMAGE_MIME_TYPES.has(asset.mimeType)
      );
  }

  function loadTaskSnapshot(taskId, familyId, studentId) {
    const row = db
      .prepare(
        `SELECT snapshot_status, snapshot_json
         FROM learning_task_snapshots
         WHERE task_id = ? AND family_id = ? AND student_id = ?`
      )
      .get(taskId, familyId, studentId);
    if (!row || row.snapshot_status !== "available") return null;
    const snapshot = parseJson(row.snapshot_json, null);
    if (
      !snapshot ||
      typeof snapshot !== "object" ||
      Array.isArray(snapshot) ||
      snapshot.type !== "math"
    ) {
      return null;
    }
    return snapshot;
  }

  function snapshotMathPresentation(snapshot, content) {
    if (!snapshot) {
      return {
        question: String(content.question || "").trim(),
        parts: content.parts
      };
    }
    const hasQuestion = Object.hasOwn(snapshot, "question");
    const firstTextBlock = Array.isArray(snapshot.blocks)
      ? snapshot.blocks.find(
          (block) =>
            block &&
            block.type === "text" &&
            String(block.text || "").trim()
        )
      : null;
    const question = hasQuestion
      ? String(snapshot.question || "").trim()
      : String(firstTextBlock?.text || content.question || "").trim();
    const snapshotLayout = mathPartLayout(
      null,
      snapshot.calculationLayout
    );
    const parts = Object.hasOwn(snapshot, "parts")
      ? (Array.isArray(snapshot.parts) ? snapshot.parts : [])
          .filter(
            (part) =>
              part &&
              typeof part === "object" &&
              (String(part.label || "").trim() ||
                String(part.prompt || "").trim())
          )
          .map((part, index) => ({
            partNo:
              Number.isSafeInteger(Number(part.partNo)) &&
              Number(part.partNo) > 0
              ? Number(part.partNo)
              : index + 1,
            label: String(part.label || "").trim(),
            prompt: String(part.prompt || "").trim(),
            calculationLayout: mathPartLayout(
              part.calculationLayout,
              snapshotLayout
            )
          }))
      : content.parts;
    return { question, parts };
  }

  function buildTaskPresentation(session, task) {
    const showAnswer =
      task.answerRevealed || task.status === "completed" || session.status === "completed";
    if (task.contentType === "mistake") {
      const content = loadMistakeContent(session.studentId, task.contentId);
      const snapshot = loadTaskSnapshot(
        task.id,
        session.familyId,
        session.studentId
      );
      const display = snapshotMathPresentation(snapshot, content);
      const assets = listTaskAssets(
        task.id,
        session.familyId,
        session.studentId
      );
      return {
        id: task.id,
        position: task.position + 1,
        taskKind: task.taskKind,
        phase: task.learningPhase,
        knowledgePoint: task.knowledgePoint || content.knowledgePoint,
        contentType: "mistake",
        status: task.status,
        hintLevel: task.hintLevel,
        answerRevealed: task.answerRevealed,
        presentation: {
          subject: "math",
          question: display.question,
          knowledgePoint: content.knowledgePoint,
          hint: hintForMath(content, task.hintLevel),
          ...(display.parts.length ? { parts: display.parts } : {}),
          ...(assets.length ? { assets } : {}),
          ...(showAnswer
            ? {
                answer: content.correctAnswer,
                analysis: content.analysis,
                methodSteps: content.methodSteps
              }
            : {})
        }
      };
    }

    const content = loadVocabularyContent(
      session.studentId,
      session.subject,
      task.contentId
    );
    const audio = getActiveAudioGrant(task.id);
    const dictationPhonetic = audio?.phonetic || content.phonetic;
    const dictationWord = audio?.term || content.term;
    const displayAnswer = audio?.displayTerm || content.term;
    const dictationCueText = String(
      session.subject === "chinese" ? dictationPhonetic : content.meaning
    ).trim();
    const hint =
      task.hintLevel <= 0
        ? ""
        : task.hintLevel === 1
          ? session.subject === "english"
            ? `释义提示：${content.meaning}`
            : `拼音提示：${dictationPhonetic}`
          : session.subject === "english"
            ? `词性与首字母：${content.meaning}`
            : `语境提示：${content.meaning}`;
    return {
      id: task.id,
      position: task.position + 1,
      taskKind: task.taskKind,
      phase: task.learningPhase,
      knowledgePoint: task.knowledgePoint || "",
      contentType: "vocabulary",
      status: task.status,
      hintLevel: task.hintLevel,
      answerRevealed: task.answerRevealed,
      presentation: {
        subject: session.subject,
        mode:
          session.subject === "english"
            ? "listen_to_spell"
            : "listen_to_write",
        audioId: audio?.audioId || null,
        audioExpiresAt: audio?.expiresAt || null,
        ...(dictationCueText
          ? {
              dictationCue: {
                type: session.subject === "chinese" ? "pinyin" : "meaning",
                text: dictationCueText
              }
            }
          : {}),
        hint,
        ...(showAnswer
          ? {
              answer: displayAnswer,
              targetTerm: content.term,
              dictationWord,
              phonetic: dictationPhonetic,
              meaning: content.meaning,
              example: content.example,
              exampleTranslation: content.exampleTranslation
            }
          : {})
      }
    };
  }

  function countSessionTasks(sessionId) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
         FROM learning_tasks WHERE session_id = ?`
      )
      .get(sessionId);
    return {
      total: Number(row.total || 0),
      completed: Number(row.completed || 0)
    };
  }

  function nextPendingTask(sessionId, currentTaskId) {
    const currentTask = getTaskRow(currentTaskId);
    if (!currentTask) return null;
    return (
      db
        .prepare(
          `SELECT id, position FROM learning_tasks
           WHERE session_id = ? AND status = 'pending' AND position > ?
           ORDER BY position ASC LIMIT 1`
        )
        .get(sessionId, currentTask.position) || null
    );
  }

  function mathFlowForSession(session) {
    if (session.kind !== "math") return null;
    const rows = db
      .prepare(
        `SELECT id, position, task_kind, learning_phase, knowledge_point,
                status, completed_at
         FROM learning_tasks
         WHERE session_id = ?
         ORDER BY position, id`
      )
      .all(session.id);
    const focus = session.focus && typeof session.focus === "object"
      ? session.focus
      : {};
    const active = rows.find(
      (row) => row.status === "pending" || row.status === "presented"
    );
    const last = rows[rows.length - 1];
    const knowledgePoint =
      active?.knowledge_point ||
      last?.knowledge_point ||
      focus.selectedGap ||
      focus.targetKnowledgePoint ||
      "";
    let reviewPlan = null;
    if (knowledgePoint) {
      const review = db
        .prepare(
          `SELECT lm.stage, lm.next_review_at, lm.consecutive_trusted_correct,
                  lr.due_at, lr.interval_days, lr.status
           FROM learning_mastery lm
           LEFT JOIN learning_review_items lr
             ON lr.family_id = lm.family_id
            AND lr.student_id = lm.student_id
            AND lr.subject = lm.subject
            AND lr.track_key = lm.track_key
           WHERE lm.family_id = ? AND lm.student_id = ?
             AND lm.subject = 'math' AND lm.track_key = ?`
        )
        .get(
          session.familyId,
          session.studentId,
          mathTrackKey(knowledgePoint)
        );
      if (review) {
        reviewPlan = {
          knowledgePoint,
          stage: review.stage,
          nextReviewAt: review.next_review_at || review.due_at || null,
          dueAt: review.due_at || review.next_review_at || null,
          intervalDays: review.interval_days
            ? Number(review.interval_days)
            : null,
          status: review.status || "scheduled"
        };
      }
    }
    return {
      phase: active?.learning_phase || last?.learning_phase || "diagnostic",
      focus: {
        targetKnowledgePoint: focus.targetKnowledgePoint || knowledgePoint,
        selectedGap: focus.selectedGap || knowledgePoint,
        reason: focus.reason || "",
        variantRequested: focus.variantRequested === true,
        repairCycles: Number(focus.repairCycles || 0)
      },
      steps: rows.map((row) => ({
        id: row.id,
        position: Number(row.position) + 1,
        phase: row.learning_phase,
        taskKind: row.task_kind,
        knowledgePoint: row.knowledge_point,
        status: row.status
      })),
      reviewPlan
    };
  }

  function previousTask(sessionId, currentTaskId) {
    const currentTask = getTaskRow(currentTaskId);
    if (!currentTask) return null;
    return (
      db
        .prepare(
          `SELECT id, position FROM learning_tasks
           WHERE session_id = ? AND position < ?
           ORDER BY position DESC LIMIT 1`
        )
        .get(sessionId, currentTask.position) || null
    );
  }

  function dictationCompletionForSession(session) {
    if (session.kind !== "dictation" || session.status !== "completed") {
      return null;
    }
    const tasks = db
      .prepare(
        `SELECT t.id, t.content_type, t.content_id,
                (SELECT ag.term
                 FROM learning_audio_grants ag
                 WHERE ag.task_id = t.id
                 ORDER BY ag.created_at DESC, ag.rowid DESC
                 LIMIT 1) AS audio_term
         FROM learning_tasks t
         WHERE t.session_id = ? AND t.family_id = ? AND t.student_id = ?
         ORDER BY t.position, t.id`
      )
      .all(session.id, session.familyId, session.studentId);
    const seen = new Set();
    const answers = [];
    for (const task of tasks) {
      if (task.content_type !== "vocabulary") continue;
      let answer = String(task.audio_term || "").trim();
      if (!answer) {
        answer = String(
          loadVocabularyContent(
            session.studentId,
            session.subject,
            Number(task.content_id)
          ).term || ""
        ).trim();
      }
      if (!answer || seen.has(answer)) continue;
      seen.add(answer);
      answers.push(answer);
    }
    return answers.length ? { answers } : null;
  }

  function roundSeconds(value) {
    return Math.max(0, Math.round(Number(value || 0) * 1000) / 1000);
  }

  function dictationElapsedSeconds(session, current) {
    if (session.kind !== "dictation") return 0;
    const timing =
      session.focus?.dictationTiming &&
      typeof session.focus.dictationTiming === "object"
        ? session.focus.dictationTiming
        : {};
    let elapsed = Math.max(0, Number(timing.elapsedActiveSeconds) || 0);
    if (session.status === "active") {
      const activeSince = Date.parse(
        timing.activeSince || session.createdAt || ""
      );
      if (Number.isFinite(activeSince) && current.getTime() > activeSince) {
        elapsed += (current.getTime() - activeSince) / 1000;
      }
    }
    return roundSeconds(elapsed);
  }

  function dictationTimeBudget(session) {
    const planned = Number(
      session.focus?.dictationPlan?.limits?.timeBudgetSeconds
    );
    return Number.isFinite(planned) && planned > 0
      ? planned
      : Number(session.timeBudgetSeconds || 0);
  }

  function dictationTimingView(session, current = null) {
    if (session.kind !== "dictation") return null;
    const evaluatedAt = current ? new Date(current) : now();
    const elapsedActiveSeconds = dictationElapsedSeconds(session, evaluatedAt);
    const budgetSeconds = dictationTimeBudget(session);
    return {
      elapsedActiveSeconds,
      remainingSeconds: Math.max(
        0,
        roundSeconds(budgetSeconds - elapsedActiveSeconds)
      ),
      completedReason:
        session.focus?.dictationCompletionReason || null
    };
  }

  function dictationPlanView(session, current = null) {
    const plan = session.focus?.dictationPlan;
    if (!plan || typeof plan !== "object") return null;
    return {
      ...plan,
      timing: dictationTimingView(session, current)
    };
  }

  function persistDictationTiming(session, timing, updatedAt) {
    if (session.kind !== "dictation") return session;
    const nextFocus = {
      ...(session.focus && typeof session.focus === "object"
        ? session.focus
        : {}),
      dictationTiming: timing
    };
    db.prepare(
      `UPDATE learning_sessions
       SET focus_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(nextFocus), updatedAt, session.id);
    return {
      ...session,
      focus: nextFocus,
      updatedAt
    };
  }

  function recordSourceForSession(session) {
    return session.createdBySource === "internal_service"
      ? "esp32_terminal"
      : "web";
  }

  function recordTasksForSession(session, { onlyPresented = false } = {}) {
    const presentedClause = onlyPresented
      ? ` AND position <= (
            SELECT COALESCE(MAX(position), -1)
            FROM learning_tasks
            WHERE session_id = ? AND family_id = ? AND student_id = ?
              AND (presented_at IS NOT NULL OR status = 'completed')
          )`
      : "";
    const parameters = [session.id, session.familyId, session.studentId];
    if (onlyPresented) {
      parameters.push(session.id, session.familyId, session.studentId);
    }
    return db
      .prepare(
        `SELECT id, position, task_kind, content_type, content_id,
                learning_phase, knowledge_point, hint_level,
                answer_revealed, status, presented_at, completed_at
         FROM learning_tasks
         WHERE session_id = ? AND family_id = ? AND student_id = ?
           ${presentedClause}
         ORDER BY position ASC, id ASC`
      )
      .all(...parameters)
      .map((row) => ({
        id: row.id,
        position: Number(row.position),
        taskKind: row.task_kind,
        contentType: row.content_type,
        contentId: Number(row.content_id),
        learningPhase: row.learning_phase || "",
        knowledgePoint: row.knowledge_point || "",
        hintLevel: Number(row.hint_level || 0),
        answerRevealed: Number(row.answer_revealed) === 1,
        assistance:
          Number(row.answer_revealed) === 1
            ? "answer"
            : Number(row.hint_level || 0) > 0
              ? "prompt"
              : "none",
        status: row.status,
        presentedAt: row.presented_at || null,
        completedAt: row.completed_at || null
      }));
  }

  function closeDictationRecordIfNeeded(
    session,
    current,
    {
      allowInternalPending = false,
      onlyPresentedForPending = false
    } = {}
  ) {
    if (session.kind !== "dictation" || session.status !== "completed") {
      return null;
    }
    const source = recordSourceForSession(session);
    const submitted = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM learning_submitted_records
         WHERE session_id = ? AND family_id = ? AND student_id = ?`
      )
      .get(session.id, session.familyId, session.studentId);
    if (Number(submitted?.count || 0) > 0) {
      return recordStore.createCompletedRecordFromSubmitted({
        session,
        source,
        current
      });
    }
    if (source !== "esp32_terminal" || !allowInternalPending) return null;
    const tasks = recordTasksForSession(session, {
      onlyPresented: onlyPresentedForPending
    });
    if (!tasks.length) return null;
    return recordStore.createPendingVerification({
      session,
      tasks,
      current,
      timeZone: familyTimeZone(session.familyId),
      title: session.subject === "english" ? "英语听写" : "语文听写"
    });
  }

  function finishDictationAtLimit(session, timing, completedAt) {
    db.prepare(
      `UPDATE learning_tasks
       SET status = 'skipped', completed_at = ?
       WHERE session_id = ? AND status IN ('pending', 'presented')`
    ).run(completedAt, session.id);
    const nextFocus = {
      ...(session.focus && typeof session.focus === "object"
        ? session.focus
        : {}),
      dictationTiming: {
        ...timing,
        activeSince: null
      },
      dictationCompletionReason: "time_limit",
      dictationCompletedAt: completedAt
    };
    db.prepare(
      `UPDATE learning_sessions
       SET current_task_id = NULL, status = 'completed', focus_json = ?,
           completed_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(nextFocus),
      completedAt,
      completedAt,
      session.id
    );
    const updated = {
      ...session,
      currentTaskId: null,
      status: "completed",
      focus: nextFocus,
      completedAt,
      updatedAt: completedAt
    };
    closeDictationRecordIfNeeded(updated, new Date(completedAt), {
      allowInternalPending: true,
      onlyPresentedForPending: true
    });
    cancelReviewInstancesForSession(session.id);
    return updated;
  }

  function settleDictationTimeLimit(session, current) {
    if (session.kind !== "dictation" || session.status !== "active") {
      return session;
    }
    const elapsedActiveSeconds = dictationElapsedSeconds(session, current);
    if (elapsedActiveSeconds < dictationTimeBudget(session)) {
      return session;
    }
    return withImmediateTransaction(() =>
      finishDictationAtLimit(
        session,
        {
          elapsedActiveSeconds,
          activeSince: null
        },
        current.toISOString()
      )
    );
  }

  function buildSessionView(session) {
    const progress = countSessionTasks(session.id);
    const task = getTaskRow(session.currentTaskId);
    const mathFlow = mathFlowForSession(session);
    const dictationResult = dictationCompletionForSession(session);
    const dictationPlan = dictationPlanView(session);
    const dictationCompletionReason =
      session.kind === "dictation"
        ? session.focus?.dictationCompletionReason || null
        : null;
    if (!task) {
      return {
        session: {
          id: session.id,
          kind: session.kind,
          subject: session.subject,
          status: session.status,
          policyVersion: session.policyVersion,
          timeBudgetSeconds: session.timeBudgetSeconds,
          expiresAt: session.expiresAt,
          createdAt: session.createdAt,
          ...(dictationCompletionReason
            ? { completionReason: dictationCompletionReason }
            : {})
        },
        progress,
        task: null,
        ...(mathFlow ? { mathFlow } : {}),
        ...(dictationPlan ? { dictationPlan } : {}),
        ...(dictationResult ? { dictationResult } : {}),
        isLastTask: false,
        allowedActions: [],
        completed: session.status === "completed"
      };
    }
    const hasNextDictationTask =
      session.kind === "dictation" &&
      Boolean(nextPendingTask(session.id, session.currentTaskId));
    const hasPreviousDictationTask =
      session.kind === "dictation" &&
      Boolean(previousTask(session.id, session.currentTaskId));
    const isLastTask =
      session.kind === "dictation"
        ? !hasNextDictationTask
        : session.kind === "math" &&
          MATH_FINAL_PHASES.has(task.learningPhase);
    const allowedActions =
      session.status === "paused"
        ? ["resume", "end_session"]
        : session.status === "active"
          ? [
              "request_hint",
              "reveal_answer",
              "submit_answer",
              "pause",
              "end_session",
              ...(hasPreviousDictationTask ? ["previous_item"] : []),
              ...(hasNextDictationTask ? ["next_item"] : []),
              ...(session.kind === "dictation" ? ["complete_session"] : [])
            ]
          : [];
    return {
      session: {
        id: session.id,
        kind: session.kind,
        subject: session.subject,
        status: session.status,
        policyVersion: session.policyVersion,
        timeBudgetSeconds: session.timeBudgetSeconds,
        expiresAt: session.expiresAt,
        createdAt: session.createdAt,
        ...(dictationCompletionReason
          ? { completionReason: dictationCompletionReason }
          : {})
      },
      progress,
      task: buildTaskPresentation(session, task),
      ...(mathFlow ? { mathFlow } : {}),
      ...(dictationPlan ? { dictationPlan } : {}),
      isLastTask,
      allowedActions,
      completed: session.status === "completed"
    };
  }

  function presentCurrentTask(session, current) {
    if (!session.currentTaskId || session.status !== "active") return;
    const task = getTaskRow(session.currentTaskId);
    if (!task || task.status !== "pending") return;
    db.prepare(
      `UPDATE learning_tasks
       SET status = 'presented', presented_at = ?
       WHERE id = ? AND status = 'pending'`
    ).run(current.toISOString(), task.id);
  }

  function expireIfNeeded(session, current) {
    if (session.status !== "active" && session.status !== "paused") {
      return session;
    }
    if (Date.parse(session.expiresAt) > current.getTime()) return session;
    return withImmediateTransaction(() => {
      cancelReviewInstancesForSession(session.id);
      db.prepare(
        `UPDATE learning_sessions SET status = 'expired', updated_at = ?
         WHERE id = ?`
      ).run(current.toISOString(), session.id);
      return { ...session, status: "expired", updatedAt: current.toISOString() };
    });
  }

  function createSession(context, input = {}) {
    return withContext(context, () => {
      const { kind, subject } = parseKindAndSubject(input.kind, input.subject);
      const actor = requireActor(context, input.studentId);
      const timeBudgetSeconds = parseTimeBudget(input.timeBudgetSeconds);
      const requestId = optionalRequestId(input.requestId);
      const current = now();
      const sessionContext = { ...context, studentId: actor.id };
      const findByRequestId = () => {
        if (!requestId) return null;
        const row = db
          .prepare(
            `SELECT id, kind, subject
             FROM learning_sessions
             WHERE family_id = ? AND student_id = ? AND request_id = ?`
          )
          .get(actor.familyId, actor.id, requestId);
        if (!row) return null;
        if (row.kind !== kind || row.subject !== subject) {
          fail(
            409,
            "LEARNING_REQUEST_ID_CONFLICT",
            "requestId 已用于其他类型的学习会话"
          );
        }
        const existing = expireIfNeeded(
          settleDictationTimeLimit(
            getSessionRow(row.id, sessionContext),
            current
          ),
          current
        );
        presentCurrentTask(existing, current);
        return buildSessionView(existing);
      };

      const existing = findByRequestId();
      if (existing) return existing;

      const sessionId = idFactory("ses");
      const createdAt = current.toISOString();
      const expiresAt = addDaysIso(current, 1);
      let taskIds = [];
      let mathFocus = null;
      let dictationPlan = null;

      db.exec("BEGIN IMMEDIATE");
      try {
        const racedExisting = findByRequestId();
        if (racedExisting) {
          db.exec("COMMIT");
          return racedExisting;
        }
        db.prepare(
          `INSERT INTO learning_sessions (
            id, family_id, student_id, kind, subject, status,
            time_budget_seconds, current_task_id, policy_version, request_id,
            created_by_source, created_by_user_id, created_at, updated_at,
            expires_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          sessionId,
          actor.familyId,
          actor.id,
          kind,
          subject,
          timeBudgetSeconds,
          LEARNING_POLICY_VERSION,
          requestId,
          context.source,
          context.userId ?? null,
          createdAt,
          createdAt,
          expiresAt
        );

        if (kind === "dictation") {
          const createdDictation = createDictationTasks({
            sessionId,
            student: actor,
            subject,
            timeBudgetSeconds,
            nowDate: current
          });
          taskIds = createdDictation.taskIds;
          dictationPlan = createdDictation.dictationPlan;
        } else if (context.source === "internal_service") {
          const createdMath = createTerminalMathReviewTask({
            sessionId,
            student: actor,
            nowDate: current
          });
          taskIds = createdMath.taskIds;
          mathFocus = createdMath.focus;
        } else {
          const createdMath = createMathTask({
            sessionId,
            student: actor,
            nowDate: current
          });
          taskIds = createdMath.taskIds;
          mathFocus = createdMath.focus;
        }
        if (!taskIds.length) {
          if (kind === "math" && context.source === "internal_service") {
            fail(
              409,
              "LEARNING_NO_DUE_MATH_REVIEW",
              "今天没有需要复习的数学错题"
            );
          }
          if (
            kind === "dictation" &&
            dictationPlan?.limits?.dailyRemainingBefore === 0
          ) {
            fail(
              409,
              "LEARNING_DICTATION_DAILY_LIMIT_REACHED",
              "今天的听写数量已经达到上限，明天再继续"
            );
          }
          fail(
            409,
            "LEARNING_NO_CONTENT",
            kind === "dictation"
              ? "当前没有可听写的词条"
              : "当前没有可学习的数学题"
          );
        }
        db.prepare(
          `UPDATE learning_sessions
           SET current_task_id = ?, focus_json = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          taskIds[0],
          JSON.stringify(
            kind === "dictation"
              ? {
                  dictationPlan,
                  dictationTiming: {
                    elapsedActiveSeconds: 0,
                    activeSince: createdAt
                  }
                }
              : mathFocus || {}
          ),
          createdAt,
          sessionId
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      const session = getSessionRow(sessionId, sessionContext);
      presentCurrentTask(session, current);
      return buildSessionView(session);
    });
  }

  function getSession(context, sessionId, requestedStudentId = null) {
    return withContext(context, () => {
      const actor = requireActor(context, requestedStudentId);
      const sessionContext = { ...context, studentId: actor.id };
      const current = now();
      let session = expireIfNeeded(
        settleDictationTimeLimit(
          getSessionRow(sessionId, sessionContext),
          current
        ),
        current
      );
      presentCurrentTask(session, current);
      return buildSessionView(session);
    });
  }

  function getTaskAsset(context, sessionId, taskId, assetRefValue) {
    return withContext(context, () => {
      const actor = requireActor(context);
      const session = getSessionRow(sessionId, {
        ...context,
        studentId: actor.id
      });
      const normalizedTaskId = String(taskId || "").trim();
      const assetRef = String(assetRefValue || "").trim();
      if (!normalizedTaskId || !ASSET_REF_PATTERN.test(assetRef)) {
        fail(404, "LEARNING_ASSET_NOT_FOUND", "没有找到这个学习附件");
      }
      const asset = db
        .prepare(
          `SELECT sa.storage_key, sa.mime_type
           FROM learning_snapshot_assets sa
           JOIN learning_tasks t
             ON t.id = sa.snapshot_task_id
            AND t.family_id = sa.family_id
            AND t.student_id = sa.student_id
           JOIN learning_task_snapshots st
             ON st.task_id = sa.snapshot_task_id
            AND st.family_id = sa.family_id
            AND st.student_id = sa.student_id
           WHERE sa.asset_ref = ?
             AND sa.snapshot_task_id = ?
             AND t.session_id = ?
             AND sa.family_id = ?
             AND sa.student_id = ?`
        )
        .get(
          assetRef,
          normalizedTaskId,
          session.id,
          session.familyId,
          session.studentId
        );
      const mimeType = String(asset?.mime_type || "").toLowerCase();
      const bytes =
        asset && LEARNING_IMAGE_MIME_TYPES.has(mimeType)
          ? repository.readAttachmentFile(asset.storage_key)
          : null;
      if (!bytes) {
        fail(404, "LEARNING_ASSET_NOT_FOUND", "没有找到这个学习附件");
      }
      return {
        bytes,
        mimeType
      };
    });
  }

  function getReceipt(session, eventId) {
    const row = db
      .prepare(
        `SELECT event_id, session_id, task_id, family_id, student_id,
                event_kind, result_json, created_at
         FROM learning_event_receipts
         WHERE family_id = ? AND student_id = ? AND event_id = ?`
      )
      .get(session.familyId, session.studentId, eventId);
    if (!row) return null;
    return {
      eventId: row.event_id,
      sessionId: row.session_id,
      taskId: row.task_id,
      familyId: Number(row.family_id),
      studentId: Number(row.student_id),
      eventKind: row.event_kind,
      result: parseJson(row.result_json, null),
      createdAt: row.created_at
    };
  }

  function assertReceiptOwnership(receipt, session) {
    if (
      !receipt ||
      receipt.sessionId !== session.id ||
      receipt.familyId !== session.familyId ||
      receipt.studentId !== session.studentId
    ) {
      fail(
        409,
        "LEARNING_EVENT_ID_CONFLICT",
        "eventId 已被其他学习请求使用"
      );
    }
  }

  function writeReceipt({
    eventId,
    session,
    taskId = null,
    eventKind,
    result,
    createdAt
  }) {
    db.prepare(
      `INSERT INTO learning_event_receipts (
        event_id, session_id, task_id, family_id, student_id, event_kind,
        result_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      eventId,
      session.id,
      taskId,
      session.familyId,
      session.studentId,
      eventKind,
      JSON.stringify(result),
      createdAt
    );
  }

  function getMasteryRow(session, trackKey) {
    const row = db
      .prepare(
        `SELECT id, stage, consecutive_trusted_correct, review_count,
                next_review_at
         FROM learning_mastery
         WHERE family_id = ? AND student_id = ? AND subject = ? AND track_key = ?`
      )
      .get(
        session.familyId,
        session.studentId,
        session.subject,
        trackKey
      );
    if (!row) {
      return {
        id: null,
        stage: "NOT_STARTED",
        consecutiveTrustedCorrect: 0,
        reviewCount: 0,
        nextReviewAt: null
      };
    }
    return {
      id: Number(row.id),
      stage: row.stage,
      consecutiveTrustedCorrect: Number(row.consecutive_trusted_correct),
      reviewCount: Number(row.review_count),
      nextReviewAt: row.next_review_at
    };
  }

  function saveMastery({
    session,
    trackKey,
    contentType,
    contentId,
    previous,
    transition,
    evidenceId,
    correct,
    receivedAt,
    policyVersion = LEARNING_POLICY_VERSION
  }) {
    const trustedCorrect =
      correct && transition.highConfidenceEvidence
        ? previous.consecutiveTrustedCorrect + 1
        : 0;
    const reviewCount =
      transition.highConfidenceEvidence
        ? previous.reviewCount + 1
        : previous.reviewCount;
    if (previous.id) {
      db.prepare(
        `UPDATE learning_mastery
         SET content_id = ?, stage = ?, consecutive_trusted_correct = ?,
             review_count = ?, last_evidence_id = ?,
             last_correct_at = CASE WHEN ? THEN ? ELSE last_correct_at END,
             next_review_at = ?, policy_version = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        contentId,
        transition.nextStage,
        trustedCorrect,
        reviewCount,
        evidenceId,
        correct ? 1 : 0,
        receivedAt,
        transition.nextReviewAt,
        policyVersion,
        receivedAt,
        previous.id
      );
    } else {
      db.prepare(
        `INSERT INTO learning_mastery (
          family_id, student_id, subject, track_key, content_type, content_id,
          stage, consecutive_trusted_correct, review_count, last_evidence_id,
          last_correct_at, next_review_at, policy_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        session.familyId,
        session.studentId,
        session.subject,
        trackKey,
        contentType,
        contentId,
        transition.nextStage,
        trustedCorrect,
        reviewCount,
        evidenceId,
        correct ? receivedAt : null,
        transition.nextReviewAt,
        policyVersion,
        receivedAt,
        receivedAt
      );
    }
  }

  function saveReviewItem({
    session,
    trackKey,
    contentType,
    contentId,
    previous,
    transition,
    receivedAt,
    policyVersion = LEARNING_POLICY_VERSION
  }) {
    const reviewCount = previous.reviewCount + 1;
    const existing = db
      .prepare(
        `SELECT id FROM learning_review_items
         WHERE family_id = ? AND student_id = ? AND subject = ? AND track_key = ?`
      )
      .get(
        session.familyId,
        session.studentId,
        session.subject,
        trackKey
      );
    if (existing) {
      db.prepare(
        `UPDATE learning_review_items
         SET content_id = ?, due_at = ?, interval_days = ?,
             review_count = ?, status = 'scheduled', policy_version = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        contentId,
        transition.nextReviewAt,
        transition.intervalDays,
        reviewCount,
        policyVersion,
        receivedAt,
        existing.id
      );
      return;
    }
    db.prepare(
      `INSERT INTO learning_review_items (
        family_id, student_id, subject, track_key, content_type, content_id,
        due_at, interval_days, review_count, status, policy_version,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`
    ).run(
      session.familyId,
      session.studentId,
      session.subject,
      trackKey,
      contentType,
      contentId,
      transition.nextReviewAt,
      transition.intervalDays,
      reviewCount,
      policyVersion,
      receivedAt,
      receivedAt
    );
  }

  function saveSubmittedRecord({
    session,
    task,
    evidenceId,
    eventId,
    evidence,
    transition,
    answerMode,
    capturedAnswer,
    assistance,
    operatorRole,
    operatorUserId,
    learningDate,
    timeZone,
    occurredAt,
    receivedAt,
    errorCategory,
    policyVersion,
    createdSeq = null,
    sessionTitle = null
  }) {
    const snapshot = db
      .prepare(
        `SELECT snapshot_status
         FROM learning_task_snapshots
         WHERE task_id = ? AND family_id = ? AND student_id = ?`
      )
      .get(task.id, session.familyId, session.studentId);
    const snapshotAvailable =
      snapshot?.snapshot_status === "available";
    const recordId = idFactory("lrec");
    db.prepare(
      `INSERT INTO learning_submitted_records (
        created_seq, record_id, family_id, student_id, session_id, task_id,
        evidence_id,
        snapshot_task_id, source_event_id, learning_date, time_zone,
        submitted_at, occurred_at, received_at, subject, session_kind,
        session_title, task_kind, task_source, learning_phase,
        knowledge_point, content_type, content_id, submitted_answer, result,
        correct, verification, answer_mode, confidence, assistance,
        operator_role, operator_user_id, hint_level, hint_used,
        answer_revealed, independent, error_category, previous_stage,
        next_stage, interval_days, policy_version, snapshot_status, created_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )`
    ).run(
      createdSeq === null || createdSeq === undefined
        ? null
        : Number(createdSeq),
      recordId,
      session.familyId,
      session.studentId,
      session.id,
      task.id,
      evidenceId,
      snapshotAvailable ? task.id : null,
      eventId,
      learningDate,
      timeZone,
      receivedAt,
      occurredAt,
      receivedAt,
      session.subject,
      session.kind,
      sessionTitle || sessionTitleFor(session),
      task.taskKind,
      taskSourceForTaskKind(task.taskKind, task.learningPhase),
      task.learningPhase || "",
      task.knowledgePoint || "",
      task.contentType,
      task.contentId,
      capturedAnswer,
      evidence.correct ? "correct" : "incorrect",
      evidence.correct ? 1 : 0,
      evidence.verification || "unknown",
      answerMode,
      evidence.confidence || "none",
      assistance,
      operatorRole,
      operatorUserId,
      task.hintLevel,
      task.hintLevel > 0 ? 1 : 0,
      task.answerRevealed ? 1 : 0,
      evidence.independent ? 1 : 0,
      errorCategory,
      transition.previousStage,
      transition.nextStage,
      transition.intervalDays,
      policyVersion,
      snapshotAvailable ? "available" : "unavailable",
      receivedAt
    );
    const saved = db
      .prepare(
        `SELECT created_seq
         FROM learning_submitted_records
         WHERE record_id = ?`
      )
      .get(recordId);
    return {
      recordId,
      createdSeq: Number(saved?.created_seq || createdSeq || 0)
    };
  }

  function updateSessionFocus(session, patch) {
    const nextFocus = {
      ...(session.focus && typeof session.focus === "object"
        ? session.focus
        : {}),
      ...patch
    };
    db.prepare(
      "UPDATE learning_sessions SET focus_json = ?, updated_at = ? WHERE id = ?"
    ).run(JSON.stringify(nextFocus), now().toISOString(), session.id);
    session.focus = nextFocus;
    return nextFocus;
  }

  function appendMathTask({
    session,
    phase,
    knowledgePoint,
    contentId,
    receivedAt,
    focusPatch = {}
  }) {
    if (!contentId) return null;
    const lastPosition = db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS position FROM learning_tasks WHERE session_id = ?"
      )
      .get(session.id);
    const position = Number(lastPosition.position) + 1;
    const student = repository.getStudent(session.studentId, {
      familyId: session.familyId
    });
    if (!student) return null;
    const taskId = insertMathTask({
      sessionId: session.id,
      student,
      position,
      phase,
      knowledgePoint,
      contentId,
      createdAt: receivedAt
    });
    updateSessionFocus(session, focusPatch);
    return taskId;
  }

  function appendNextMathTask({
    session,
    task,
    correct,
    independent,
    confidence,
    receivedAt
  }) {
    const verifiedIndependent =
      correct === true &&
      independent === true &&
      confidence === "verified";
    const phase = task.learningPhase || "diagnostic";
    const student = repository.getStudent(session.studentId, {
      familyId: session.familyId
    });
    if (!student) return null;
    const knowledgePoint =
      task.knowledgePoint ||
      session.focus?.selectedGap ||
      session.focus?.targetKnowledgePoint ||
      "未分类";
    const usedIds = usedMathContentIds(session.id);
    const latestTask = getTaskRow(task.id) || task;

    if (phase === "retention" || phase === "transfer") {
      return null;
    }

    if (phase === "diagnostic") {
      if (verifiedIndependent) {
        return appendMathTask({
          session,
          phase: "independent",
          knowledgePoint,
          contentId: latestTask.contentId,
          receivedAt
        });
      }
      const gap = selectMinimalMathGap(student, new Date(receivedAt), {
        excludeTrackKeys: activeReviewTrackKeys(
          student.familyId,
          student.id,
          "math"
        )
      });
      const selectedGap = gap?.knowledgePoint || knowledgePoint;
      const contentId =
        selectedGap === knowledgePoint
          ? latestTask.contentId
          : selectMathContent(student, selectedGap, {
              excludeIds: usedIds,
              allowReuse: true
            });
      return appendMathTask({
        session,
        phase: "repair",
        knowledgePoint: selectedGap,
        contentId,
        receivedAt,
        focusPatch: {
          selectedGap,
          reason:
            gap?.reason ||
            session.focus?.reason ||
            `先修补“${selectedGap}”这一步。`
        }
      });
    }

    if (phase === "repair") {
      return appendMathTask({
        session,
        phase: "independent",
        knowledgePoint,
        contentId: latestTask.contentId,
        receivedAt
      });
    }

    if (phase !== "independent") return null;

    if (!verifiedIndependent) {
      const repairCycles = Number(session.focus?.repairCycles || 0);
      if (repairCycles >= 1) return null;
      return appendMathTask({
        session,
        phase: "repair",
        knowledgePoint,
        contentId: selectMathContent(student, knowledgePoint, {
          excludeIds: [],
          allowReuse: true
        }),
        receivedAt,
        focusPatch: { repairCycles: repairCycles + 1 }
      });
    }

    const variantContentId = selectMathContent(student, knowledgePoint, {
      excludeIds: usedIds,
      allowReuse: false
    });
    if (!variantContentId) {
      updateSessionFocus(session, {
        variantRequested: true,
        variantUnavailable: true,
        variantUnavailableReason: `“${knowledgePoint}”当前只有一道题，再录入一道同知识点题后即可安排真实变式。`
      });
      return null;
    }
    return appendMathTask({
      session,
      phase: "transfer",
      knowledgePoint,
      contentId: variantContentId,
      receivedAt,
      focusPatch: { variantRequested: true, variantUnavailable: false }
    });
  }

  function appendRepairIfNeeded({
    session,
    task,
    correct,
    independent,
    confidence,
    receivedAt,
    policyVersion = LEARNING_POLICY_VERSION
  }) {
    if (session.kind === "math") {
      return appendNextMathTask({
        session,
        task,
        correct,
        independent,
        confidence,
        receivedAt
      });
    }
    if (
      policyVersion === LEGACY_LEARNING_POLICY_VERSION
        ? correct && confidence === "verified" && independent
        : correct
    ) {
      return;
    }
    const category = taskCategory(task.taskKind);
    const existing = db
      .prepare(
        `SELECT id FROM learning_tasks
         WHERE session_id = ? AND content_type = ? AND content_id = ?
           AND task_kind = ?
         LIMIT 1`
      )
      .get(
        session.id,
        task.contentType,
        task.contentId,
        category.repairKind
      );
    if (existing) return;
    const followingTasks = db
      .prepare(
        `SELECT id
         FROM learning_tasks
         WHERE session_id = ? AND position > ?
         ORDER BY position DESC`
      )
      .all(session.id, task.position);
    for (const following of followingTasks) {
      db.prepare(
        "UPDATE learning_tasks SET position = position + 1 WHERE id = ?"
      ).run(following.id);
    }
    const repairTaskId = insertTask({
      sessionId: session.id,
      familyId: session.familyId,
      studentId: session.studentId,
      position: task.position + 1,
      taskKind: category.repairKind,
      contentType: task.contentType,
      contentId: task.contentId,
      createdAt: receivedAt
    });
    if (task.contentType === "vocabulary") {
      const sourceAudio = getActiveAudioGrant(task.id);
      const content = loadVocabularyContent(
        session.studentId,
        session.subject,
        task.contentId
      );
      insertAudioGrant({
        sessionId: session.id,
        taskId: repairTaskId,
        familyId: session.familyId,
        studentId: session.studentId,
        subject: session.subject,
        term: sourceAudio?.term || content.term,
        displayTerm: sourceAudio?.displayTerm || content.term,
        phonetic: sourceAudio?.phonetic || content.phonetic,
        nowDate: new Date(receivedAt)
      });
      const sourceSnapshot = db
        .prepare(
          `SELECT snapshot_json, content_version
           FROM learning_task_snapshots
           WHERE task_id = ? AND snapshot_status = 'available'`
        )
        .get(task.id);
      if (sourceSnapshot) {
        saveTaskSnapshot({
          taskId: repairTaskId,
          familyId: session.familyId,
          studentId: session.studentId,
          sessionId: session.id,
          subject: session.subject,
          taskKind: category.repairKind,
          contentType: "vocabulary",
          contentId: task.contentId,
          snapshotJson: parseJson(sourceSnapshot.snapshot_json, {}),
          contentVersion: sourceSnapshot.content_version || "",
          createdAt: receivedAt
        });
      } else {
        captureDictationTaskSnapshot({
          taskId: repairTaskId,
          sessionId: session.id,
          familyId: session.familyId,
          studentId: session.studentId,
          subject: session.subject,
          contentId: task.contentId,
          taskKind: category.repairKind,
          createdAt: receivedAt
        });
      }
    }
  }

  function appendEvent(context, sessionId, input = {}) {
    return withContext(context, () => {
      const actor = requireActor(context, input.studentId);
      const sessionContext = { ...context, studentId: actor.id };
      const eventId = requireEventId(input.eventId);
      const eventKind = String(input.kind || "").trim();
      let session = getSessionRow(sessionId, sessionContext);
      if (session.createdBySource !== context.source) {
        fail(
          403,
          "LEARNING_SESSION_SOURCE_FORBIDDEN",
          "当前入口不能操作其他来源的学习场次"
        );
      }
      const existingReceipt = getReceipt(session, eventId);
      if (existingReceipt) {
        assertReceiptOwnership(existingReceipt, session);
        return existingReceipt.result;
      }
      const current = now();
      session = expireIfNeeded(session, current);
      const receivedAt = current.toISOString();
      const elapsedAtEvent =
        session.kind === "dictation"
          ? dictationElapsedSeconds(session, current)
          : 0;
      const activeTiming = {
        elapsedActiveSeconds: elapsedAtEvent,
        activeSince: receivedAt
      };
      const stoppedTiming = {
        elapsedActiveSeconds: elapsedAtEvent,
        activeSince: null
      };
      const timeLimitReached =
        session.kind === "dictation" &&
        session.status === "active" &&
        elapsedAtEvent >= dictationTimeBudget(session);
      if (session.status === "completed") {
        fail(409, "LEARNING_SESSION_COMPLETED", "这个学习会话已经完成");
      }
      if (session.status === "expired" || session.status === "abandoned") {
        fail(409, "LEARNING_SESSION_CLOSED", "这个学习会话已经结束");
      }

      db.exec("BEGIN IMMEDIATE");
      try {
        const duplicate = getReceipt(session, eventId);
        if (duplicate) {
          assertReceiptOwnership(duplicate, session);
          db.exec("COMMIT");
          return duplicate.result;
        }

        if (eventKind === "pause" || eventKind === "resume") {
          if (timeLimitReached) {
            const limited = finishDictationAtLimit(
              session,
              stoppedTiming,
              receivedAt
            );
            const result = buildSessionView(limited);
            writeReceipt({
              eventId,
              session,
              eventKind,
              result,
              createdAt: receivedAt
            });
            db.exec("COMMIT");
            return result;
          }
          const timing =
            eventKind === "pause"
              ? stoppedTiming
              : {
                  elapsedActiveSeconds: elapsedAtEvent,
                  activeSince: receivedAt
                };
          if (session.kind === "dictation") {
            session = persistDictationTiming(
              session,
              timing,
              receivedAt
            );
          }
          const nextStatus = eventKind === "pause" ? "paused" : "active";
          db.prepare(
            "UPDATE learning_sessions SET status = ?, updated_at = ? WHERE id = ?"
          ).run(nextStatus, receivedAt, session.id);
          const updated = { ...session, status: nextStatus };
          const result = buildSessionView(updated);
          writeReceipt({
            eventId,
            session,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "end_session") {
          if (session.kind === "dictation") {
            session = persistDictationTiming(
              session,
              stoppedTiming,
              receivedAt
            );
          }
          db.prepare(
            `UPDATE learning_sessions
             SET status = 'abandoned', updated_at = ?
             WHERE id = ?`
          ).run(receivedAt, session.id);
          cancelReviewInstancesForSession(session.id);
          const result = buildSessionView({ ...session, status: "abandoned" });
          writeReceipt({
            eventId,
            session,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "complete_session") {
          if (session.kind === "dictation") {
            session = persistDictationTiming(
              session,
              stoppedTiming,
              receivedAt
            );
          }
          db.prepare(
            `UPDATE learning_tasks
             SET status = 'skipped', completed_at = ?
             WHERE session_id = ? AND status IN ('pending', 'presented')`
          ).run(receivedAt, session.id);
          db.prepare(
            `UPDATE learning_sessions
             SET current_task_id = NULL, status = 'completed',
                 completed_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(receivedAt, receivedAt, session.id);
          const updatedSession = {
            ...session,
            currentTaskId: null,
            status: "completed",
            completedAt: receivedAt,
            updatedAt: receivedAt
          };
          closeDictationRecordIfNeeded(updatedSession, current, {
            allowInternalPending: true,
            onlyPresentedForPending: true
          });
          cancelReviewInstancesForSession(session.id);
          const result = buildSessionView(updatedSession);
          writeReceipt({
            eventId,
            session,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        const supportedEventKinds = new Set([
          "submit_answer",
          "next_item",
          "previous_item",
          "request_slow_audio",
          "request_audio_replay",
          "request_hint",
          "reveal_answer"
        ]);
        if (!supportedEventKinds.has(eventKind)) {
          fail(400, "LEARNING_EVENT_KIND_INVALID", "不支持的学习事件类型");
        }
        if (eventKind === "request_slow_audio") {
          fail(
            422,
            "LEARNING_AUDIO_RATE_UNSUPPORTED",
            "本轮不提供慢速听写音频，请使用正常播放"
          );
        }

        if (
          timeLimitReached &&
          eventKind !== "submit_answer"
        ) {
          const limited = finishDictationAtLimit(
            session,
            stoppedTiming,
            receivedAt
          );
          const result = buildSessionView(limited);
          writeReceipt({
            eventId,
            session,
            taskId: session.currentTaskId,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (session.status === "paused") {
          fail(409, "LEARNING_SESSION_PAUSED", "请先恢复学习会话");
        }
        if (session.kind === "dictation" && session.status === "active") {
          session = persistDictationTiming(
            session,
            activeTiming,
            receivedAt
          );
        }
        const task = getTaskRow(session.currentTaskId);
        if (!task || task.sessionId !== session.id) {
          fail(409, "LEARNING_TASK_NOT_AVAILABLE", "当前没有可继续的学习任务");
        }

        if (eventKind === "next_item") {
          if (session.kind !== "dictation") {
            fail(422, "LEARNING_NEXT_ITEM_UNSUPPORTED", "只有听写会话支持“下一个”");
          }
          const nextTask = nextPendingTask(session.id, task.id);
          if (!nextTask) {
            db.prepare(
              `UPDATE learning_tasks
               SET status = 'skipped', completed_at = ?
               WHERE session_id = ? AND status IN ('pending', 'presented')`
            ).run(receivedAt, session.id);
            db.prepare(
              `UPDATE learning_sessions
               SET current_task_id = NULL, status = 'completed',
                   completed_at = ?, updated_at = ?
               WHERE id = ?`
            ).run(receivedAt, receivedAt, session.id);
            const updatedSession = {
              ...session,
              currentTaskId: null,
              status: "completed",
              completedAt: receivedAt,
              updatedAt: receivedAt
            };
            closeDictationRecordIfNeeded(updatedSession, current, {
              allowInternalPending: true,
              onlyPresentedForPending: true
            });
            cancelReviewInstancesForSession(session.id);
            const result = buildSessionView(updatedSession);
            writeReceipt({
              eventId,
              session,
              taskId: task.id,
              eventKind,
              result,
              createdAt: receivedAt
            });
            db.exec("COMMIT");
            return result;
          }
          db.prepare(
            `UPDATE learning_tasks
             SET status = 'skipped', completed_at = ?
             WHERE id = ? AND status IN ('pending', 'presented')`
          ).run(receivedAt, task.id);
          db.prepare(
            `UPDATE learning_tasks
             SET status = 'presented', presented_at = COALESCE(presented_at, ?)
             WHERE id = ? AND status = 'pending'`
          ).run(receivedAt, nextTask.id);
          db.prepare(
            `UPDATE learning_sessions SET current_task_id = ?, updated_at = ?
             WHERE id = ?`
          ).run(nextTask.id, receivedAt, session.id);
          const result = buildSessionView({
            ...session,
            currentTaskId: nextTask.id,
            updatedAt: receivedAt
          });
          writeReceipt({
            eventId,
            session,
            taskId: task.id,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "previous_item") {
          if (session.kind !== "dictation") {
            fail(422, "LEARNING_PREVIOUS_ITEM_UNSUPPORTED", "只有听写会话支持“上一个”");
          }
          const previous = previousTask(session.id, task.id);
          if (!previous) {
            fail(409, "LEARNING_NO_PREVIOUS_ITEM", "当前已经是第一项");
          }
          // Re-open the current item so “下一个” can move forward again, and
          // present the preceding task for replay/review. Mastery evidence is
          // stored separately and is not changed by navigation.
          db.prepare(
            `UPDATE learning_tasks
             SET status = 'pending', completed_at = NULL
             WHERE id = ? AND session_id = ?`
          ).run(task.id, session.id);
          db.prepare(
            `UPDATE learning_tasks
             SET status = 'presented',
                 presented_at = COALESCE(presented_at, ?),
                 completed_at = NULL
             WHERE id = ? AND session_id = ?`
          ).run(receivedAt, previous.id, session.id);
          db.prepare(
            "UPDATE learning_sessions SET current_task_id = ?, updated_at = ? WHERE id = ?"
          ).run(previous.id, receivedAt, session.id);
          const result = buildSessionView({
            ...session,
            currentTaskId: previous.id,
            updatedAt: receivedAt
          });
          writeReceipt({
            eventId,
            session,
            taskId: task.id,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "request_audio_replay") {
          const result = buildSessionView(session);
          if (result.task?.presentation) {
            result.task.presentation.rate = "normal";
          }
          writeReceipt({
            eventId,
            session,
            taskId: task.id,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "request_hint") {
          const nextLevel = Math.min(5, task.hintLevel + 1);
          db.prepare(
            `UPDATE learning_tasks
             SET hint_level = ?, status = 'presented',
                 presented_at = COALESCE(presented_at, ?)
             WHERE id = ?`
          ).run(nextLevel, receivedAt, task.id);
          const result = buildSessionView({
            ...session,
            currentTaskId: task.id
          });
          writeReceipt({
            eventId,
            session,
            taskId: task.id,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind === "reveal_answer") {
          db.prepare(
            `UPDATE learning_tasks
             SET answer_revealed = 1, status = 'presented',
                 presented_at = COALESCE(presented_at, ?)
             WHERE id = ?`
          ).run(receivedAt, task.id);
          const updatedTask = { ...task, answerRevealed: true };
          const result = {
            ...buildSessionView({
              ...session,
              currentTaskId: task.id
            }),
            task: buildTaskPresentation(session, updatedTask)
          };
          writeReceipt({
            eventId,
            session,
            taskId: task.id,
            eventKind,
            result,
            createdAt: receivedAt
          });
          db.exec("COMMIT");
          return result;
        }

        if (eventKind !== "submit_answer") {
          fail(400, "LEARNING_EVENT_KIND_INVALID", "不支持的学习事件类型");
        }
        if (task.attemptsCount > 0 || task.status === "completed") {
          fail(
            409,
            "LEARNING_TASK_ALREADY_COMPLETED",
            "这个学习任务已经提交过，不能再次提交"
          );
        }

        const payload = input.payload && typeof input.payload === "object"
          ? input.payload
          : {};
        const policyVersion =
          session.policyVersion === LEGACY_LEARNING_POLICY_VERSION
            ? LEGACY_LEARNING_POLICY_VERSION
            : session.policyVersion === LEARNING_POLICY_VERSION
              ? LEARNING_POLICY_VERSION
              : null;
        if (!policyVersion) {
          fail(
            409,
            "LEARNING_POLICY_UNSUPPORTED",
            "当前学习会话使用了不受支持的策略版本"
          );
        }
        const answerMode = String(payload.answerMode || "typed").trim();
        const submittedAnswer = String(payload.answer || "").trim();
        const selfReportedResult =
          payload.result === "correct" || payload.result === "incorrect"
            ? payload.result
            : null;
        const allowedAnswerModes =
          policyVersion === LEGACY_LEARNING_POLICY_VERSION
            ? ["typed", "paper_self_check", "trusted_review"]
            : ["typed", "manual_check"];
        if (!allowedAnswerModes.includes(answerMode)) {
          fail(
            400,
            policyVersion === LEGACY_LEARNING_POLICY_VERSION
              ? "LEARNING_ANSWER_MODE_INVALID"
              : "LEARNING_ANSWER_MODE_RETIRED",
            policyVersion === LEGACY_LEARNING_POLICY_VERSION
              ? "answerMode 只能是 typed、paper_self_check 或 trusted_review"
              : "新策略统一使用 typed 或 manual_check，不再支持 trusted_review 或 paper_self_check"
          );
        }
        if (session.kind === "math" && answerMode !== "typed") {
          fail(
            400,
            "LEARNING_ANSWER_MODE_INVALID",
            "数学任务必须提交 typed 答案"
          );
        }
        if (answerMode === "typed" && !submittedAnswer) {
          fail(400, "LEARNING_ANSWER_REQUIRED", "请填写本次答案");
        }
        if (
          ["manual_check", "paper_self_check", "trusted_review"].includes(
            answerMode
          ) &&
          !selfReportedResult
        ) {
          fail(
            400,
            "LEARNING_RESULT_REQUIRED",
            "人工核对必须明确提交 correct 或 incorrect"
          );
        }
        if (
          policyVersion === LEGACY_LEARNING_POLICY_VERSION &&
          answerMode === "trusted_review" &&
          context.source !== "parent_session"
        ) {
          fail(403, "LEARNING_REVIEW_FORBIDDEN", "当前身份不能复核听写结果");
        }
        const assistance =
          policyVersion === LEGACY_LEARNING_POLICY_VERSION
            ? "none"
            : normalizeAssistance(payload.assistance);

        const content =
          task.contentType === "mistake"
            ? loadMistakeContent(session.studentId, task.contentId)
            : loadVocabularyContent(
                session.studentId,
                session.subject,
                task.contentId
              );
        const expectedDictationAnswer =
          task.contentType === "vocabulary"
            ? getActiveAudioGrant(task.id)?.term || content.term
            : content.correctAnswer;
        const evidence =
          session.kind === "math"
            ? deriveMathAttemptEvidence({
                submittedAnswer,
                expectedAnswer: content.correctAnswer,
                hintLevel: task.hintLevel,
                answerRevealed: task.answerRevealed,
                assistance,
                matches: answersMatch
              })
            : deriveDictationEvidence({
                subject: session.subject,
                answerMode,
                submittedAnswer,
                selfReportedResult,
                expectedAnswer: expectedDictationAnswer,
                hintLevel: task.hintLevel,
                answerRevealed: task.answerRevealed,
                assistance,
                matches: dictationAnswersMatch,
                policyVersion
              });
        const trackKey =
          task.contentType === "mistake"
            ? trackKeyForMath(content)
            : trackKeyForVocab(session.subject, content.termId);
        const previous = getMasteryRow(session, trackKey);
        const isTransfer = task.taskKind === "math_transfer";
        const isRetention =
          task.taskKind === "math_retention" ||
          task.taskKind === "dictation_retest";
        const timeZone = familyTimeZone(session.familyId);
        const occurredAt =
          parseIsoTime(payload.occurredAt, "occurredAt") || receivedAt;
        const transition = evaluateMasteryTransition({
          kind: session.kind,
          subject: session.subject,
          previousStage: previous.stage,
          correct: evidence.correct,
          independent: evidence.independent,
          confidence: evidence.confidence,
          verification: evidence.verification,
          assistance,
          isTransfer,
          isRetention,
          occurredAt: current,
          timeZone,
          policyVersion
        });
        const source =
          context.source === "internal_service"
            ? String(payload.source || "agent")
            : "web";
        if (!["web", "agent", "device"].includes(source)) {
          fail(400, "LEARNING_SOURCE_INVALID", "source 只能是 web、agent 或 device");
        }
        const operatorRole =
          context.source === "parent_session"
            ? "parent"
            : context.source === "internal_service"
              ? "student"
              : "legacy_unknown";
        const operatorUserId =
          operatorRole === "parent" &&
          Number.isInteger(Number(context.userId)) &&
          Number(context.userId) > 0
            ? Number(context.userId)
            : null;
        const capturedAnswer =
          answerMode === "typed" ? submittedAnswer : "";
        const errorCategory = evidence.correct
          ? ""
          : normalizeErrorCategory(payload.errorCategory, session.subject);
        const learningDate = localDateKey(current, timeZone);

        const evidenceInsert = db.prepare(
          `INSERT INTO learning_evidence (
            event_id, session_id, task_id, family_id, student_id, subject,
            track_key, content_type, content_id, evidence_kind,
            submitted_answer, answer_mode, source, correct, independent,
            confidence, hint_level, answer_revealed, is_transfer, is_retention,
            error_category, previous_stage, next_stage, interval_days,
            policy_version, occurred_at, received_at, verification, assistance,
            operator_role, operator_user_id
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?
          )`
        ).run(
          eventId,
          session.id,
          task.id,
          session.familyId,
          session.studentId,
          session.subject,
          trackKey,
          task.contentType,
          task.contentId,
          evidence.evidenceKind,
          capturedAnswer,
          answerMode,
          source,
          evidence.correct ? 1 : 0,
          evidence.independent ? 1 : 0,
          evidence.confidence,
          task.hintLevel,
          task.answerRevealed ? 1 : 0,
          isTransfer ? 1 : 0,
          isRetention ? 1 : 0,
          errorCategory,
          transition.previousStage,
          transition.nextStage,
          transition.intervalDays,
          policyVersion,
          occurredAt,
          receivedAt,
          evidence.verification || "unknown",
          assistance,
          operatorRole,
          operatorUserId
        );
        const evidenceId = Number(evidenceInsert.lastInsertRowid);
        saveMastery({
          session,
          trackKey,
          contentType: task.contentType,
          contentId: task.contentId,
          previous,
          transition,
          evidenceId,
          correct: evidence.correct,
          receivedAt,
          policyVersion
        });
        consumeReviewInstance({
          session,
          task,
          eventId,
          nextDueAt: transition.nextReviewAt,
          receivedAt
        });
        saveReviewItem({
          session,
          trackKey,
          contentType: task.contentType,
          contentId: task.contentId,
          previous,
          transition,
          receivedAt,
          policyVersion
        });
        const submittedSequence = recordStore.nextCommittedSeq();
        saveSubmittedRecord({
          session,
          task,
          evidenceId,
          eventId,
          evidence,
          transition,
          answerMode,
          capturedAnswer,
          assistance,
          operatorRole,
          operatorUserId,
          learningDate,
          timeZone,
          occurredAt,
          receivedAt,
          errorCategory,
          policyVersion,
          createdSeq: submittedSequence
        });
        db.prepare(
          `UPDATE learning_tasks
           SET status = 'completed', attempts_count = attempts_count + 1,
               completed_at = ?
           WHERE id = ?`
        ).run(receivedAt, task.id);
        let updatedSession;
        if (timeLimitReached) {
          updatedSession = finishDictationAtLimit(
            session,
            stoppedTiming,
            receivedAt
          );
        } else {
          appendRepairIfNeeded({
            session,
            task,
            correct: evidence.correct,
            independent: evidence.independent,
            confidence: evidence.confidence,
            receivedAt,
            policyVersion
          });
          const nextTask = db
            .prepare(
              `SELECT id FROM learning_tasks
               WHERE session_id = ? AND status IN ('pending', 'presented')
               ORDER BY position LIMIT 1`
            )
            .get(session.id);
          if (nextTask) {
            db.prepare(
              `UPDATE learning_sessions
               SET current_task_id = ?, updated_at = ?
               WHERE id = ?`
            ).run(nextTask.id, receivedAt, session.id);
          } else {
            db.prepare(
              `UPDATE learning_sessions
               SET current_task_id = NULL, status = 'completed',
                   updated_at = ?, completed_at = ?
               WHERE id = ?`
            ).run(receivedAt, receivedAt, session.id);
          }

          updatedSession = nextTask
            ? {
                ...session,
                currentTaskId: nextTask.id,
                status: "active",
                updatedAt: receivedAt
              }
            : {
                ...session,
                currentTaskId: null,
                status: "completed",
                updatedAt: receivedAt,
                completedAt: receivedAt
              };
          if (nextTask) {
            presentCurrentTask(updatedSession, current);
          }
        }
        closeDictationRecordIfNeeded(updatedSession, current);
        const result = {
          ...buildSessionView(updatedSession),
          result: {
            correct: evidence.correct,
            independent: transition.independentEvidence,
            confidence: publicConfidence(evidence),
            verification: evidence.verification,
            assistance,
            previousStage: transition.previousStage,
            nextStage: transition.nextStage,
            masteryReached: transition.masteryReached,
            intervalDays: transition.intervalDays,
            nextReviewAt: transition.nextReviewAt,
            nextDueAt: transition.nextReviewAt,
            policyVersion: transition.policyVersion,
            feedback: feedbackForEvidence({
              kind: session.kind,
              nextStage: transition.nextStage,
              correct: evidence.correct,
              confidence: evidence.confidence,
              verification: evidence.verification,
              independentEvidence: transition.independentEvidence,
              intervalDays: transition.intervalDays
            })
          }
        };
        writeReceipt({
          eventId,
          session,
          taskId: task.id,
          eventKind,
          result,
          createdAt: receivedAt
        });
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function requireRecordVerifier(context) {
    if (
      !context ||
      context.source !== "parent_session" ||
      !Number.isInteger(Number(context.userId)) ||
      Number(context.userId) <= 0
    ) {
      fail(
        403,
        "LEARNING_RECORD_FORBIDDEN",
        "当前身份不能核对学习记录"
      );
    }
    const familyId = Number(context.familyId);
    const studentId = Number(context.studentId);
    if (
      !Number.isInteger(studentId) ||
      studentId <= 0
    ) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    const student = repository.getStudent(studentId, { familyId });
    if (
      !student ||
      Number(student.familyId) !== familyId ||
      student.status !== "active"
    ) {
      fail(404, "LEARNING_RECORD_NOT_FOUND", "没有找到学习记录");
    }
    return {
      familyId,
      studentId,
      operatorRole: "parent",
      operatorUserId: Number(context.userId)
    };
  }

  function normalizeVerificationRequest(input, subject) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail(
        400,
        "LEARNING_RECORD_REQUEST_INVALID",
        "核对请求必须是 JSON 对象"
      );
    }
    const topLevelFields = new Set(["eventId", "items"]);
    if (Object.keys(input).some((key) => !topLevelFields.has(key))) {
      fail(
        400,
        "LEARNING_RECORD_REQUEST_INVALID",
        "核对请求包含不允许的字段"
      );
    }
    const eventId = requireEventId(input.eventId);
    if (!Array.isArray(input.items) || input.items.length === 0) {
      fail(
        400,
        "LEARNING_RECORD_ITEMS_INVALID",
        "核对必须完整提交本场全部目标词"
      );
    }
    const taskIds = new Set();
    const items = [];
    for (const raw of input.items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        fail(
          400,
          "LEARNING_RECORD_ITEM_INVALID",
          "核对项格式无效"
        );
      }
      const taskId = String(raw.taskId ?? "").trim();
      if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(taskId)) {
        fail(
          400,
          "LEARNING_RECORD_ITEM_INVALID",
          "核对项缺少有效的 taskId"
        );
      }
      const result = String(raw.result ?? "").trim();
      if (
        result !== "correct" &&
        result !== "incorrect" &&
        result !== "unchecked"
      ) {
        fail(
          400,
          "LEARNING_RECORD_RESULT_INVALID",
          "核对结果只能是 correct、incorrect 或 unchecked"
        );
      }
      const allowedFields =
        result === "incorrect"
          ? new Set(["taskId", "result", "errorCategory"])
          : new Set(["taskId", "result"]);
      if (Object.keys(raw).some((key) => !allowedFields.has(key))) {
        fail(
          400,
          "LEARNING_RECORD_ITEM_INVALID",
          "核对项包含不允许的字段"
        );
      }
      if (
        result === "incorrect" &&
        raw.errorCategory !== undefined &&
        raw.errorCategory !== null &&
        typeof raw.errorCategory !== "string"
      ) {
        fail(
          400,
          "LEARNING_RECORD_ITEM_INVALID",
          "errorCategory 必须是字符串"
        );
      }
      if (taskIds.has(taskId)) {
        fail(
          400,
          "LEARNING_RECORD_ITEMS_INVALID",
          "核对项不能重复"
        );
      }
      taskIds.add(taskId);
      items.push(
        result === "incorrect"
          ? {
              taskId,
              result,
              errorCategory: normalizeErrorCategory(
                raw.errorCategory,
                subject
              )
            }
          : { taskId, result }
      );
    }
    return { eventId, items };
  }

  function replayVerificationReceipt(receipt, sessionId, requestHash) {
    if (
      !receipt ||
      receipt.sessionId !== sessionId ||
      receipt.requestHash !== requestHash ||
      !receipt.result
    ) {
      return null;
    }
    return receipt.result;
  }

  function verifyRecordSession(context, sessionIdValue, input = {}) {
    return withContext(context, () => {
      const verifier = requireRecordVerifier(context);
      const sessionId = String(sessionIdValue || "").trim();
      if (!RECORD_REF_PATTERN.test(sessionId)) {
        fail(
          404,
          "LEARNING_RECORD_NOT_FOUND",
          "没有找到学习记录"
        );
      }
      const initialRow = recordStore.getRecordRow(
        sessionId,
        verifier.familyId,
        verifier.studentId
      );
      if (!initialRow) {
        fail(
          404,
          "LEARNING_RECORD_NOT_FOUND",
          "没有找到学习记录"
        );
      }
      if (initialRow.source !== "esp32_terminal") {
        fail(
          409,
          "LEARNING_RECORD_VERIFICATION_UNSUPPORTED",
          "只有 ESP32 终端的待核对场次可以提交核对"
        );
      }
      if (initialRow.policy_version !== LEARNING_POLICY_VERSION) {
        fail(
          409,
          "LEARNING_RECORD_POLICY_UNSUPPORTED",
          "该学习记录使用了不支持核对的策略版本"
        );
      }

      const normalized = normalizeVerificationRequest(
        input,
        initialRow.subject
      );
      const requestHash = verificationRequestHash(
        sessionId,
        normalized.items
      );
      const existingReceipt = recordStore.getVerificationReceipt(
        verifier.familyId,
        verifier.studentId,
        normalized.eventId
      );
      if (existingReceipt) {
        const replayed = replayVerificationReceipt(
          existingReceipt,
          sessionId,
          requestHash
        );
        if (!replayed) {
          fail(
            409,
            "LEARNING_RECORD_EVENT_ID_CONFLICT",
            "eventId 已被其他核对请求使用"
          );
        }
        return replayed;
      }
      if (initialRow.status === "completed") {
        fail(
          409,
          "LEARNING_RECORD_ALREADY_COMPLETED",
          "这个学习场次已经完成核对"
        );
      }
      if (initialRow.status !== "pending_verification") {
        fail(
          409,
          "LEARNING_RECORD_STATE_CONFLICT",
          "这个学习场次当前不能核对"
        );
      }

      const current = now();
      const receivedAt = current.toISOString();
      const timeZone = familyTimeZone(verifier.familyId);

      return withImmediateTransaction(() => {
        const duplicateReceipt = recordStore.getVerificationReceipt(
          verifier.familyId,
          verifier.studentId,
          normalized.eventId
        );
        if (duplicateReceipt) {
          const replayed = replayVerificationReceipt(
            duplicateReceipt,
            sessionId,
            requestHash
          );
          if (!replayed) {
            fail(
              409,
              "LEARNING_RECORD_EVENT_ID_CONFLICT",
              "eventId 已被其他核对请求使用"
            );
          }
          return replayed;
        }
        const row = recordStore.getRecordRow(
          sessionId,
          verifier.familyId,
          verifier.studentId
        );
        if (!row) {
          fail(
            404,
            "LEARNING_RECORD_NOT_FOUND",
            "没有找到学习记录"
          );
        }
        if (row.status === "completed") {
          fail(
            409,
            "LEARNING_RECORD_ALREADY_COMPLETED",
            "这个学习场次已经完成核对"
          );
        }
        if (row.status !== "pending_verification") {
          fail(
            409,
            "LEARNING_RECORD_STATE_CONFLICT",
            "这个学习场次当前不能核对"
          );
        }

        const recordItems = recordStore.getItemRows(
          sessionId,
          verifier.familyId,
          verifier.studentId
        );
        if (!recordItems.length) {
          fail(
            409,
            "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
            "本场学习记录缺少可核对的词条快照"
          );
        }
        const normalizedByTask = new Map(
          normalized.items.map((item) => [item.taskId, item])
        );
        if (
          recordItems.length !== normalized.items.length ||
          recordItems.some(
            (item) =>
              !normalizedByTask.has(item.task_id) ||
              item.result !== null
          )
        ) {
          fail(
            400,
            "LEARNING_RECORD_ITEMS_INVALID",
            "核对项必须唯一且完整覆盖本场全部目标词"
          );
        }

        for (const item of recordItems) {
          const decision = normalizedByTask.get(item.task_id);
          const snapshot =
            item.snapshot_status === "available"
              ? parseJson(item.snapshot_json, null)
              : null;
          if (
            !snapshot ||
            snapshot.type !== "dictation" ||
            (decision.result !== "unchecked" &&
              !String(snapshot.expectedAnswer || "").trim())
          ) {
            fail(
              409,
              "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
              "听写目标快照不完整，不能完成核对"
            );
          }
          if (
            (row.subject === "english" ||
              row.subject === "chinese") &&
            decision.result !== "unchecked"
          ) {
            const expectedAnswer = String(
              snapshot.expectedAnswer || ""
            ).trim();
            if (!expectedAnswer) {
              fail(
                409,
                "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE",
                "听写目标答案快照缺失，不能完成核对"
              );
            }
          }
        }

        const sourceSession = db
          .prepare(
            `SELECT focus_json
             FROM learning_sessions
             WHERE id = ? AND family_id = ? AND student_id = ?`
          )
          .get(
            sessionId,
            verifier.familyId,
            verifier.studentId
          );
        const session = {
          id: row.session_id,
          familyId: Number(row.family_id),
          studentId: Number(row.student_id),
          kind: row.kind,
          subject: row.subject,
          status: "completed",
          policyVersion: row.policy_version,
          focus: parseJson(sourceSession?.focus_json, {}),
          createdAt: row.started_at,
          updatedAt: receivedAt,
          completedAt: receivedAt,
          currentTaskId: null
        };
        const recordTitle = row.title || sessionTitleFor(session);
        const policyVersion = row.policy_version;
        let judgedCount = 0;
        let uncheckedCount = 0;

        for (const item of recordItems) {
          const decision = normalizedByTask.get(item.task_id);
          if (decision.result === "unchecked") {
            uncheckedCount += 1;
            const committedSeq = recordStore.nextCommittedSeq();
            recordStore.finalizeItem({
              item,
              result: "unchecked",
              attemptMode: "unchecked",
              verification: null,
              operatorRole: null,
              operatorUserId: null,
              errorCategory: "",
              submittedRecordId: null,
              submittedAt: receivedAt,
              committedSeq
            });
            continue;
          }

          judgedCount += 1;
          const snapshot = parseJson(item.snapshot_json, null);
          const expectedAnswer = String(
            snapshot.expectedAnswer || ""
          ).trim();
          const hintLevel = Number(item.hint_level || 0);
          const answerRevealed =
            Number(item.answer_revealed) === 1;
          let assistance = normalizeAssistance(item.assistance);
          if (answerRevealed) {
            assistance = "answer";
          } else if (hintLevel > 0 && assistance === "none") {
            assistance = "prompt";
          }
          const evidence = deriveDictationEvidence({
            subject: row.subject,
            answerMode: "manual_check",
            submittedAnswer: "",
            selfReportedResult: decision.result,
            expectedAnswer,
            hintLevel,
            answerRevealed,
            assistance,
            matches: dictationAnswersMatch,
            policyVersion
          });
          const errorCategory = evidence.correct
            ? ""
            : normalizeErrorCategory(
                decision.errorCategory,
                row.subject
              );
          const previous = getMasteryRow(
            session,
            item.track_key
          );
          const isRetention =
            item.task_kind === "dictation_retest";
          const transition = evaluateMasteryTransition({
            kind: row.kind,
            subject: row.subject,
            previousStage: previous.stage,
            correct: evidence.correct,
            independent: evidence.independent,
            confidence: evidence.confidence,
            verification: evidence.verification,
            assistance,
            isTransfer: false,
            isRetention,
            occurredAt: current,
            timeZone,
            policyVersion
          });
          const evidenceEventId = `evt_verify_${createHash("sha256")
            .update(`${normalized.eventId}:${item.task_id}`)
            .digest("hex")}`;
          const evidenceInsert = db
            .prepare(
              `INSERT INTO learning_evidence (
                event_id, session_id, task_id, family_id, student_id, subject,
                track_key, content_type, content_id, evidence_kind,
                submitted_answer, answer_mode, source, correct, independent,
                confidence, hint_level, answer_revealed, is_transfer,
                is_retention, error_category, previous_stage, next_stage,
                interval_days, policy_version, occurred_at, received_at,
                verification, assistance, operator_role, operator_user_id
              ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              )`
            )
            .run(
              evidenceEventId,
              session.id,
              item.task_id,
              session.familyId,
              session.studentId,
              session.subject,
              item.track_key,
              item.content_type,
              Number(item.content_id),
              evidence.evidenceKind,
              "",
              "manual_check",
              "web",
              evidence.correct ? 1 : 0,
              evidence.independent ? 1 : 0,
              evidence.confidence,
              hintLevel,
              answerRevealed ? 1 : 0,
              0,
              isRetention ? 1 : 0,
              errorCategory,
              transition.previousStage,
              transition.nextStage,
              transition.intervalDays,
              policyVersion,
              receivedAt,
              receivedAt,
              evidence.verification,
              assistance,
              verifier.operatorRole,
              verifier.operatorUserId
            );
          const evidenceId = Number(evidenceInsert.lastInsertRowid);
          saveMastery({
            session,
            trackKey: item.track_key,
            contentType: item.content_type,
            contentId: Number(item.content_id),
            previous,
            transition,
            evidenceId,
            correct: evidence.correct,
            receivedAt,
            policyVersion
          });
          consumeReviewInstance({
            session,
            task: { id: item.task_id },
            eventId: evidenceEventId,
            nextDueAt: transition.nextReviewAt,
            receivedAt
          });
          saveReviewItem({
            session,
            trackKey: item.track_key,
            contentType: item.content_type,
            contentId: Number(item.content_id),
            previous,
            transition,
            receivedAt,
            policyVersion
          });
          const submittedSequence =
            recordStore.nextCommittedSeq();
          const saved = saveSubmittedRecord({
            session,
            task: {
              id: item.task_id,
              position: Number(item.position),
              taskKind: item.task_kind,
              contentType: item.content_type,
              contentId: Number(item.content_id),
              learningPhase: item.learning_phase || "",
              knowledgePoint: item.knowledge_point || "",
              hintLevel,
              answerRevealed
            },
            evidenceId,
            eventId: evidenceEventId,
            evidence,
            transition,
            answerMode: "manual_check",
            capturedAnswer: "",
            assistance,
            operatorRole: verifier.operatorRole,
            operatorUserId: verifier.operatorUserId,
            learningDate: row.learning_date,
            timeZone: row.time_zone,
            occurredAt: receivedAt,
            receivedAt,
            errorCategory,
            policyVersion,
            createdSeq: submittedSequence,
            sessionTitle: recordTitle
          });
          recordStore.finalizeItem({
            item,
            result: decision.result,
            attemptMode: "manual_check",
            verification: evidence.verification,
            operatorRole: verifier.operatorRole,
            operatorUserId: verifier.operatorUserId,
            errorCategory,
            submittedRecordId: saved.recordId,
            submittedAt: receivedAt,
            committedSeq: saved.createdSeq
          });
        }

        recordStore.completeRecord(
          sessionId,
          verifier.familyId,
          verifier.studentId,
          receivedAt
        );
        bumpLearningCursorRevision(
          verifier.familyId,
          verifier.studentId,
          receivedAt
        );
        repository.insertAuditEvent({
          familyId: verifier.familyId,
          actorType: "parent",
          actorId: verifier.operatorUserId,
          action: "learning.session_record.verified",
          targetType: "learning_session_record",
          targetId: null,
          after: {
            sessionId,
            status: "completed",
            judged: judgedCount,
            unchecked: uncheckedCount
          },
          createdAt: receivedAt
        });
        const response = {
          schemaVersion: 1,
          childId: String(verifier.studentId),
          record: recordStore.getAfterMutation(
            sessionId,
            verifier.familyId,
            verifier.studentId
          )
        };
        recordStore.writeVerificationReceipt({
          familyId: verifier.familyId,
          studentId: verifier.studentId,
          eventId: normalized.eventId,
          sessionId,
          requestHash,
          result: response,
          createdAt: receivedAt
        });
        return response;
      });
    });
  }

  function listRecordSessions(context, options = {}) {
    return withContext(context, () =>
      recordStore.listForStudent(context, options)
    );
  }

  function getRecordSession(context, sessionId) {
    return withContext(context, () =>
      recordStore.getForStudent(context, { sessionId })
    );
  }

  function listParentLearningRecords(context, options = {}) {
    return withContext(context, () =>
      recordStore.listForParent(context, options)
    );
  }

  function getParentLearningRecord(context, options = {}) {
    return withContext(context, () =>
      recordStore.getForParent(context, options)
    );
  }

  function submitLegacyVocabReviews(context, {
    studentId: studentIdValue,
    reviews
  } = {}) {
    return withContext(context, () => {
      if (
        context.source !== "parent_session" ||
        !Number.isInteger(Number(context.userId)) ||
        Number(context.userId) <= 0
      ) {
        fail(
          403,
          "VOCAB_REVIEW_FORBIDDEN",
          "当前身份不能提交字词复习结果"
        );
      }
      const student = requireActor(context, studentIdValue);
      if (!student || student.status !== "active") {
        fail(404, "STUDENT_NOT_FOUND", "当前家庭中没有这个孩子");
      }
      if (!Array.isArray(reviews) || reviews.length === 0) {
        fail(400, "VOCAB_REVIEW_REQUIRED", "请提供要提交的复习结果");
      }
      const seen = new Set();
      for (const review of reviews) {
        const itemId = Number(review?.itemId);
        if (seen.has(itemId)) {
          fail(
            400,
            "VOCAB_REVIEW_ITEM_DUPLICATE",
            "一次听写不能重复提交同一个字词条目"
          );
        }
        seen.add(itemId);
      }
      const current = now();
      return withImmediateTransaction(() => {
        const result = vocabStore.submitReviews({
          studentId: student.id,
          reviews,
          now: current
        });
        recordStore.createLegacyWebCompletedRecord({
          student,
          userId: context.userId,
          reviews,
          current,
          timeZone: familyTimeZone(student.familyId),
          policyVersion: LEARNING_POLICY_VERSION
        });
        bumpLearningCursorRevision(
          student.familyId,
          student.id,
          current.toISOString()
        );
        return result;
      });
    });
  }

  function authorizeAudio(context, audioId, requestedStudentId = null) {
    return withContext(context, () => {
      const actor = requireActor(context, requestedStudentId);
      const id = String(audioId || "").trim();
      const row = db
        .prepare(
          `SELECT g.audio_id, g.subject, g.term, g.expires_at,
                  s.family_id, s.student_id
           FROM learning_audio_grants g
           JOIN learning_sessions s ON s.id = g.session_id
           WHERE g.audio_id = ? AND g.family_id = ? AND g.student_id = ?`
        )
        .get(id, actor.familyId, actor.id);
      if (!row) {
        fail(404, "LEARNING_AUDIO_NOT_FOUND", "没有找到可播放的听写音频");
      }
      if (Date.parse(row.expires_at) <= now().getTime()) {
        fail(410, "LEARNING_AUDIO_EXPIRED", "听写音频授权已过期");
      }
      return {
        audioId: row.audio_id,
        subject: row.subject,
        term: row.term,
        expiresAt: row.expires_at
      };
    });
  }

  function getEventReceipt(context, sessionId, eventId) {
    return withContext(context, () => {
      const actor = requireActor(context, context.studentId);
      const session = getSessionRow(sessionId, {
        ...context,
        studentId: actor.id
      });
      const receipt = getReceipt(session, requireEventId(eventId));
      if (!receipt) return null;
      assertReceiptOwnership(receipt, session);
      return {
        eventId: receipt.eventId,
        sessionId: receipt.sessionId,
        taskId: receipt.taskId,
        eventKind: receipt.eventKind,
        result: receipt.result
      };
    });
  }

  function listMastery(context, requestedStudentId = null) {
    return withContext(context, () => {
      const actor = requireActor(context, requestedStudentId);
      return db
        .prepare(
          `SELECT subject, track_key, content_type, content_id, stage,
                  consecutive_trusted_correct, review_count,
                  last_correct_at, next_review_at, policy_version, updated_at
           FROM learning_mastery
           WHERE family_id = ? AND student_id = ?
           ORDER BY subject, id`
        )
        .all(actor.familyId, actor.id)
        .map((row) => ({
          subject: row.subject,
          trackKey: row.track_key,
          contentType: row.content_type,
          contentId: Number(row.content_id),
          stage: row.stage,
          consecutiveTrustedCorrect: Number(
            row.consecutive_trusted_correct
          ),
          reviewCount: Number(row.review_count),
          lastCorrectAt: row.last_correct_at,
          nextReviewAt: row.next_review_at,
          policyVersion: row.policy_version,
          updatedAt: row.updated_at
        }));
    });
  }

  function buildLegacyProgress(actor) {
    const mistakeRows = db
      .prepare(
        `SELECT TRIM(COALESCE(knowledge_point, '')) AS knowledge_point,
                COUNT(*) AS mistake_count,
                SUM(CASE WHEN status = 'mastered' THEN 1 ELSE 0 END) AS mastered_mistakes,
                MIN(created_at) AS first_mistake_at,
                MAX(created_at) AS last_mistake_at
         FROM mistakes
         WHERE student_id = ? AND subject = 'math'
         GROUP BY TRIM(COALESCE(knowledge_point, ''))
         ORDER BY mistake_count DESC, knowledge_point`
      )
      .all(actor.id);
    const attemptRows = db
      .prepare(
        `SELECT TRIM(COALESCE(m.knowledge_point, '')) AS knowledge_point,
                COUNT(*) AS attempt_count,
                MAX(a.created_at) AS last_attempt_at
         FROM attempts a
         JOIN mistakes m ON m.id = a.mistake_id
         WHERE m.student_id = ? AND m.subject = 'math'
         GROUP BY TRIM(COALESCE(m.knowledge_point, ''))`
      )
      .all(actor.id);
    const attemptsByPoint = new Map(
      attemptRows.map((row) => [row.knowledge_point, row])
    );
    const knowledgePoints = mistakeRows.map((row) => {
      const attempt = attemptsByPoint.get(row.knowledge_point);
      const candidateTimes = [row.last_mistake_at, attempt?.last_attempt_at]
        .filter(Boolean)
        .sort();
      return {
        subject: "math",
        knowledgePoint: row.knowledge_point || "未分类",
        mistakeCount: Number(row.mistake_count),
        masteredMistakes: Number(row.mastered_mistakes),
        activeMistakes:
          Number(row.mistake_count) - Number(row.mastered_mistakes),
        attemptCount: Number(attempt?.attempt_count || 0),
        firstMistakeAt: row.first_mistake_at || null,
        lastStudiedAt: candidateTimes[candidateTimes.length - 1] || null
      };
    });
    const totals = {
      mistakes: knowledgePoints.reduce((sum, item) => sum + item.mistakeCount, 0),
      activeMistakes: knowledgePoints.reduce(
        (sum, item) => sum + item.activeMistakes,
        0
      ),
      masteredMistakes: knowledgePoints.reduce(
        (sum, item) => sum + item.masteredMistakes,
        0
      ),
      attempts: attemptRows.reduce(
        (sum, item) => sum + Number(item.attempt_count || 0),
        0
      ),
      knowledgePoints: knowledgePoints.length,
      reports: Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM report_snapshots WHERE student_id = ?"
          )
          .get(actor.id).count
      ),
      masteryEvidence: Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count
             FROM mastery_evidence e
             JOIN mistakes m ON m.id = e.mistake_id
             WHERE m.student_id = ?`
          )
          .get(actor.id).count
      ),
      reviewSchedules: Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count
             FROM review_schedule rs
             JOIN mistakes m ON m.id = rs.mistake_id
             WHERE m.student_id = ?`
          )
          .get(actor.id).count
      )
    };
    const allTimes = knowledgePoints
      .flatMap((item) => [item.firstMistakeAt, item.lastStudiedAt])
      .filter(Boolean)
      .sort();
    return {
      source: "legacy",
      hasData:
        totals.mistakes > 0 || totals.attempts > 0 || totals.reports > 0,
      range: {
        from: allTimes[0] || null,
        to: allTimes[allTimes.length - 1] || null
      },
      totals,
      knowledgePoints,
      note:
        "旧版记录只用于回顾历史错题与作答，不会自动折算为 learning v2 掌握阶段。"
    };
  }

  function buildLegacyWeeklyReports(actor) {
    const items = db
      .prepare(
        `SELECT report_type, period_key, created_at
         FROM report_snapshots
         WHERE student_id = ?
         ORDER BY period_key DESC, report_type ASC, id DESC`
      )
      .all(actor.id)
      .map((row) => ({
        reportType: row.report_type,
        periodKey: row.period_key,
        createdAt: row.created_at
      }));
    return {
      source: "legacy",
      hasData: items.length > 0,
      count: items.length,
      latestReportAt: items[0]?.createdAt || null,
      items
    };
  }

  function getProgress(context, requestedStudentId = null) {
    return withContext(context, () => {
      const actor = requireActor(context, requestedStudentId);
      const currentIso = now().toISOString();
      const rows = db
        .prepare(
          `SELECT lm.subject, lm.track_key, lm.content_type, lm.content_id,
                  lm.stage, lm.consecutive_trusted_correct, lm.review_count,
                  lm.last_correct_at, lm.next_review_at, lm.updated_at,
                  lr.due_at, lr.interval_days, lr.status AS review_status,
                  m.question, m.knowledge_point AS mistake_knowledge_point
           FROM learning_mastery lm
           LEFT JOIN learning_review_items lr
             ON lr.family_id = lm.family_id
            AND lr.student_id = lm.student_id
            AND lr.subject = lm.subject
            AND lr.track_key = lm.track_key
           LEFT JOIN mistakes m
             ON lm.content_type = 'mistake'
            AND m.id = lm.content_id
            AND m.student_id = lm.student_id
           WHERE lm.family_id = ? AND lm.student_id = ?
           ORDER BY
             CASE lm.stage
               WHEN 'NOT_STARTED' THEN 0
               WHEN 'GUIDED' THEN 1
               WHEN 'INDEPENDENT' THEN 2
               WHEN 'TRANSFER' THEN 3
               WHEN 'RETAINED' THEN 4
             END,
             COALESCE(lr.due_at, lm.next_review_at, '9999-12-31'),
             lm.id`
        )
        .all(actor.familyId, actor.id);
      const knowledgePoints = rows.map((row) => ({
        subject: row.subject,
        trackKey: row.track_key,
        knowledgePoint: row.mistake_knowledge_point ||
          (row.track_key.startsWith("knowledge:")
            ? row.track_key.slice("knowledge:".length)
            : row.track_key),
        contentType: row.content_type,
        contentId: Number(row.content_id),
        question: row.question || "",
        stage: row.stage,
        consecutiveTrustedCorrect: Number(
          row.consecutive_trusted_correct
        ),
        reviewCount: Number(row.review_count),
        lastCorrectAt: row.last_correct_at || null,
        nextReviewAt: row.due_at || row.next_review_at || null,
        intervalDays: row.interval_days
          ? Number(row.interval_days)
          : null,
        due: Boolean(
          row.due_at && row.due_at <= currentIso && row.review_status !== "completed"
        ),
        reviewStatus: row.review_status || "not_scheduled",
        updatedAt: row.updated_at
      }));
      const stages = Object.fromEntries(
        ["NOT_STARTED", "GUIDED", "INDEPENDENT", "TRANSFER", "RETAINED"].map(
          (stage) => [
            stage,
            knowledgePoints.filter((point) => point.stage === stage).length
          ]
        )
      );
      const math = knowledgePoints.filter((point) => point.subject === "math");
      const dueReviews = knowledgePoints
        .filter((point) => point.nextReviewAt && point.reviewStatus !== "completed")
        .sort((left, right) =>
          left.nextReviewAt.localeCompare(right.nextReviewAt)
        );
      const current = now();
      const timeZone = familyTimeZone(actor.familyId);
      const todayKey = localDateKey(current, timeZone);
      const dayBounds = localDayBounds(todayKey, timeZone);
      const todayAttempts = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_evidence
             WHERE family_id = ? AND student_id = ?
               AND received_at >= ? AND received_at < ?`
          )
          .get(
            actor.familyId,
            actor.id,
            dayBounds.from,
            dayBounds.to
          ).count
      );
      const todayCompletedSessions = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_sessions
             WHERE family_id = ? AND student_id = ? AND kind = 'math'
               AND status = 'completed'
               AND completed_at >= ? AND completed_at < ?`
          )
          .get(
            actor.familyId,
            actor.id,
            dayBounds.from,
            dayBounds.to
          ).count
      );
      return {
        student: {
          id: actor.id,
          name: actor.name,
          grade: Number(actor.grade)
        },
        generatedAt: currentIso,
        summary: {
          tracked: knowledgePoints.length,
          mastered: knowledgePoints.filter((point) =>
            ["TRANSFER", "RETAINED"].includes(point.stage)
          ).length,
          learning: knowledgePoints.filter(
            (point) => point.stage === "GUIDED"
          ).length,
          independent: knowledgePoints.filter(
            (point) => point.stage === "INDEPENDENT"
          ).length,
          due: knowledgePoints.filter((point) => point.due).length,
          mathTracked: math.length,
          mathMastered: math.filter((point) =>
            ["TRANSFER", "RETAINED"].includes(point.stage)
          ).length,
          todayAttempts,
          todayCompletedSessions
        },
        stages,
        knowledgePoints,
        reviewPlan: dueReviews,
        recommendedFocus: selectMinimalMathGap(actor, now()),
        legacy: buildLegacyProgress(actor)
      };
    });
  }

  function buildWeeklyReport(
    context,
    { from, to, requestedStudentId = null } = {}
  ) {
    return withContext(context, () => {
      const actor = requireActor(context, requestedStudentId);
      const fromIso = parseIsoTime(from, "from");
      const toIso = parseIsoTime(to, "to");
      if (!fromIso || !toIso || fromIso > toIso) {
        fail(400, "WEEKLY_RANGE_INVALID", "周报时间范围无效");
      }
      const evidenceRows = db
        .prepare(
          `SELECT le.track_key, le.subject, le.correct, le.independent,
                  le.confidence, le.hint_level, le.answer_revealed,
                  le.error_category, le.previous_stage, le.next_stage,
                  le.received_at, lt.knowledge_point,
                  lt.learning_phase
           FROM learning_evidence le
           LEFT JOIN learning_tasks lt ON lt.id = le.task_id
           WHERE le.family_id = ? AND le.student_id = ?
             AND le.received_at >= ? AND le.received_at <= ?
           ORDER BY le.received_at, le.id`
        )
        .all(actor.familyId, actor.id, fromIso, toIso);
      const pointMap = new Map();
      for (const row of evidenceRows) {
        const key = row.track_key;
        const knowledgePoint =
          row.knowledge_point ||
          (key.startsWith("knowledge:")
            ? key.slice("knowledge:".length)
            : key);
        const point = pointMap.get(key) || {
          trackKey: key,
          knowledgePoint,
          subject: row.subject,
          attempts: 0,
          correct: 0,
          independentCorrect: 0,
          incorrect: 0,
          hints: 0,
          lastStage: "NOT_STARTED",
          stable: false
        };
        point.attempts += 1;
        if (Number(row.correct) === 1) point.correct += 1;
        else point.incorrect += 1;
        if (
          Number(row.correct) === 1 &&
          Number(row.independent) === 1 &&
          row.confidence === "verified"
        ) {
          point.independentCorrect += 1;
        }
        point.hints += Number(row.hint_level || 0) > 0 ? 1 : 0;
        point.lastStage = row.next_stage;
        point.stable =
          ["TRANSFER", "RETAINED"].includes(row.next_stage) &&
          Number(row.correct) === 1 &&
          Number(row.independent) === 1;
        pointMap.set(key, point);
      }
      const knowledgePoints = [...pointMap.values()];
      const weakest = knowledgePoints
        .filter((point) => point.incorrect > 0 || point.hints > 0)
        .sort(
          (left, right) =>
            right.incorrect - left.incorrect ||
            right.hints - left.hints ||
            left.independentCorrect - right.independentCorrect
        )[0];
      const attempts = evidenceRows.length;
      const correct = evidenceRows.filter(
        (row) => Number(row.correct) === 1
      ).length;
      const independentCorrect = evidenceRows.filter(
        (row) =>
          Number(row.correct) === 1 &&
          Number(row.independent) === 1 &&
          row.confidence === "verified"
      ).length;
      const hints = evidenceRows.filter(
        (row) => Number(row.hint_level || 0) > 0
      ).length;
      const stable = knowledgePoints.filter((point) => point.stable);
      const toTransferOrRetained = evidenceRows.filter(
        (row) =>
          ["TRANSFER", "RETAINED"].includes(row.next_stage) &&
          !["TRANSFER", "RETAINED"].includes(row.previous_stage)
      ).length;
      return {
        student: {
          id: actor.id,
          name: actor.name,
          grade: Number(actor.grade)
        },
        period: { from: fromIso, to: toIso },
        hasData: attempts > 0,
        totals: {
          attempts,
          correct,
          independentCorrect,
          hints,
          toTransferOrRetained
        },
        knowledgePoints,
        stableKnowledgePoints: stable,
        focusKnowledgePoint: weakest
          ? {
              trackKey: weakest.trackKey,
              knowledgePoint: weakest.knowledgePoint,
              reason:
                weakest.incorrect > 0
                  ? `本周在这一知识点有 ${weakest.incorrect} 次未独立答对。`
                  : `本周在这一知识点使用了 ${weakest.hints} 次提示。`
            }
          : null,
        parentAction: weakest
          ? `本周只陪孩子补“${weakest.knowledgePoint}”：请孩子先讲清第一步，再独立做一道题；不要直接告诉他答案。`
          : stable.length
            ? `请孩子挑一个本周已经稳定的知识点，讲给你听；讲清楚比多刷题更重要。`
            : "本周先完成一次数学诊断，系统会找到最小知识缺口。",
        encouragement:
          attempts >= 8
            ? `孩子本周完成了 ${attempts} 次真实作答，坚持本身就是进步。`
            : attempts > 0
              ? `孩子本周完成了 ${attempts} 次真实作答，每一次独立尝试都算数。`
              : "本周还没有学习证据，下一次开始就是新的进步。",
        limitations: attempts === 0
          ? ["本周没有 learning v2 学习证据，不能判断知识掌握变化。"]
          : [],
        legacy: buildLegacyWeeklyReports(actor)
      };
    });
  }

  return {
    resolveInternalContext,
    createSession,
    getSession,
    getTaskAsset,
    appendEvent,
    getEventReceipt,
    verifyRecordSession,
    listRecordSessions,
    getRecordSession,
    listParentLearningRecords,
    getParentLearningRecord,
    submitLegacyVocabReviews,
    authorizeAudio,
    listMastery,
    getProgress,
    buildWeeklyReport
  };
}

export {
  LEARNING_POLICY_VERSION,
  MASTERY_STAGES,
  REVIEW_INTERVALS_DAYS
} from "./policy.js";
