import { randomUUID } from "node:crypto";
import {
  getCurrentTenantContext,
  runWithTenantContext
} from "../database.js";
import { createTenantContext } from "../security/tenant-context.js";
import { answersMatch } from "../agent.js";
import { toDateKey } from "../vocab/schedule.js";
import { shanghaiDayBounds } from "../feedback-calendar.js";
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
  DICTATION_AUTO_WAIT_DEFAULT_SECONDS,
  DICTATION_AUTO_WAIT_MAX_SECONDS,
  DICTATION_AUTO_WAIT_MIN_SECONDS,
  DICTATION_POLICY_VERSION,
  LEARNING_POLICY_VERSION,
  addDaysIso,
  deriveDictationEvidence,
  deriveMathAttemptEvidence,
  evaluateMasteryTransition,
  normalizeErrorCategory
} from "./policy.js";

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

function feedbackForEvidence({ kind, nextStage, correct, confidence, intervalDays }) {
  if (kind === "dictation") {
    if (!correct) {
      return "已记录错误。完成本场一次订正后，明天再次听写。";
    }
    return confidence === "verified" || nextStage !== "GUIDED"
      ? "已记录本次结果，明天再次听写。"
      : "已记录本次自评结果，明天再次听写。";
  }
  if (!correct) {
    return `这次还没有独立完成，已安排 ${intervalDays} 天后重测。先完成一次订正。`;
  }
  if (confidence !== "verified") {
    return `已记录本次结果，但自评或受输入方式影响，需要在 ${intervalDays} 天后再次独立验证。`;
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

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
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

  function requireParentChild(context, childId) {
    if (context.source !== "parent_session") {
      fail(
        403,
        "LEARNING_PARENT_SETTING_FORBIDDEN",
        "只有家长会话可以设置听写节奏"
      );
    }
    const normalizedChildId = positiveInteger(childId, "孩子编号");
    const student = repository.getStudent(normalizedChildId, context);
    if (!student || student.familyId !== Number(context.familyId)) {
      fail(404, "STUDENT_NOT_FOUND", "当前家庭中没有这个孩子");
    }
    return student;
  }

  function parseDictationSettingsSubject(value) {
    const subject = String(value || "").trim();
    if (subject !== "chinese" && subject !== "english") {
      fail(
        400,
        "LEARNING_DICTATION_SUBJECT_INVALID",
        "听写学科只能是 chinese 或 english"
      );
    }
    return subject;
  }

  function parseDictationAutoWaitSeconds(value) {
    const seconds = Number(value);
    if (
      !Number.isInteger(seconds) ||
      seconds < DICTATION_AUTO_WAIT_MIN_SECONDS ||
      seconds > DICTATION_AUTO_WAIT_MAX_SECONDS
    ) {
      fail(
        400,
        "LEARNING_DICTATION_AUTO_WAIT_INVALID",
        `autoWaitSeconds 必须是 ${DICTATION_AUTO_WAIT_MIN_SECONDS}～${DICTATION_AUTO_WAIT_MAX_SECONDS} 的整数秒`
      );
    }
    return seconds;
  }

  function readDictationAutoWaitSeconds(familyId, studentId, subject) {
    const row = db
      .prepare(
        `SELECT auto_wait_seconds
         FROM learning_dictation_settings
         WHERE family_id = ? AND student_id = ? AND subject = ?`
      )
      .get(familyId, studentId, subject);
    const seconds = Number(row?.auto_wait_seconds);
    return Number.isInteger(seconds) &&
      seconds >= DICTATION_AUTO_WAIT_MIN_SECONDS &&
      seconds <= DICTATION_AUTO_WAIT_MAX_SECONDS
      ? seconds
      : DICTATION_AUTO_WAIT_DEFAULT_SECONDS;
  }

  function getDictationSettings(context, childId, subjectValue) {
    return withContext(context, () => {
      const student = requireParentChild(context, childId);
      const subject = parseDictationSettingsSubject(subjectValue);
      const row = db
        .prepare(
          `SELECT auto_wait_seconds, updated_at
           FROM learning_dictation_settings
           WHERE family_id = ? AND student_id = ? AND subject = ?`
        )
        .get(context.familyId, student.id, subject);
      return {
        childId: student.id,
        subject,
        autoWaitSeconds: row
          ? Number(row.auto_wait_seconds)
          : DICTATION_AUTO_WAIT_DEFAULT_SECONDS,
        updatedAt: row?.updated_at || null,
        defaultUsed: !row,
        appliesTo: "next_session"
      };
    });
  }

  function updateDictationSettings(
    context,
    childId,
    subjectValue,
    input = {}
  ) {
    return withContext(context, () => {
      const student = requireParentChild(context, childId);
      const subject = parseDictationSettingsSubject(subjectValue);
      const autoWaitSeconds = parseDictationAutoWaitSeconds(
        input.autoWaitSeconds
      );
      const before = getDictationSettings(context, student.id, subject);
      const updatedAt = now().toISOString();
      db.prepare(
        `INSERT INTO learning_dictation_settings (
          family_id, student_id, subject, auto_wait_seconds,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(family_id, student_id, subject) DO UPDATE SET
          auto_wait_seconds = excluded.auto_wait_seconds,
          updated_at = excluded.updated_at`
      ).run(
        context.familyId,
        student.id,
        subject,
        autoWaitSeconds,
        updatedAt,
        updatedAt
      );
      if (typeof repository.insertAuditEvent === "function") {
        repository.insertAuditEvent({
          familyId: context.familyId,
          actorType: "parent",
          actorId: context.userId,
          action: "student.dictation_settings_updated",
          targetType: "student",
          targetId: student.id,
          before: { subject, autoWaitSeconds: before.autoWaitSeconds },
          after: { subject, autoWaitSeconds }
        });
      }
      return {
        childId: student.id,
        subject,
        autoWaitSeconds,
        updatedAt,
        defaultUsed: false,
        appliesTo: "next_session"
      };
    });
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
                m.method_steps, m.common_errors, m.diagnosis
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         WHERE m.id = ? AND m.student_id = ? AND s.family_id = ?
           AND m.subject = 'math'`
      )
      .get(contentId, studentId, Number(getCurrentTenantContext().familyId));
    if (!row) {
      fail(404, "LEARNING_CONTENT_NOT_FOUND", "学习任务对应的数学题不存在");
    }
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
      diagnosis: row.diagnosis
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
    const todayKey = toDateKey(nowDate);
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
    const dayBounds = shanghaiDayBounds(todayKey);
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
        if (dailyCountedIds.has(Number(item.id))) return [];
        const latest = latestEvidenceByContentId.get(Number(item.id));
        if (!latest || latest.correct) return [];
        return [
          {
            ...dictationCandidateForItem(item, "dictation_repair"),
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
        dailyCountedIds.has(Number(item.id))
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

  function selectMinimalMathGap(student, current = now()) {
    const currentIso = current.toISOString();
    const groups = loadMathGroups(student).sort((left, right) => {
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
    createdAt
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
    return insertTask({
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
  }

  function createMathTask({ sessionId, student, nowDate }) {
    const groups = loadMathGroups(student);
    const nowIsoValue = nowDate.toISOString();
    const dueReview = groups
      .filter(
        (group) =>
          group.reviewDueAt &&
          group.reviewDueAt <= nowIsoValue &&
          ["TRANSFER", "RETAINED"].includes(group.stage)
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
          createdAt: nowIsoValue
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
    const gap = selectMinimalMathGap(student, nowDate);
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

  function buildTaskPresentation(session, task) {
    const showAnswer =
      task.answerRevealed || task.status === "completed" || session.status === "completed";
    if (task.contentType === "mistake") {
      const content = loadMistakeContent(session.studentId, task.contentId);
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
          question: content.question,
          knowledgePoint: content.knowledgePoint,
          hint: hintForMath(content, task.hintLevel),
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

  function dictationFlowForSession(session) {
    if (session.kind !== "dictation") return null;
    const raw =
      session.focus?.dictationFlow &&
      typeof session.focus.dictationFlow === "object"
        ? session.focus.dictationFlow
        : {};
    const fallbackFirstPassTaskIds = db
      .prepare(
        `SELECT id FROM learning_tasks
         WHERE session_id = ? AND task_kind != 'dictation_repair'
         ORDER BY position, id`
      )
      .all(session.id)
      .map((row) => row.id);
    const firstPassTaskIds = Array.isArray(raw.firstPassTaskIds)
      ? raw.firstPassTaskIds.map(String)
      : fallbackFirstPassTaskIds;
    const retryTasks = Array.isArray(raw.retryTasks)
      ? raw.retryTasks.filter(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            entry.taskId &&
            entry.sourceTaskId
        )
      : [];
    const rawPhase = String(raw.phase || "").trim();
    const phase = ["dictation", "grading", "retry", "result"].includes(
      rawPhase
    )
      ? rawPhase
      : session.status === "completed"
        ? "result"
        : "dictation";
    const snapshotWait = Number(raw.autoWaitSeconds);
    const autoWaitSeconds =
      Number.isInteger(snapshotWait) &&
      snapshotWait >= DICTATION_AUTO_WAIT_MIN_SECONDS &&
      snapshotWait <= DICTATION_AUTO_WAIT_MAX_SECONDS
        ? snapshotWait
        : DICTATION_AUTO_WAIT_DEFAULT_SECONDS;
    const remainingWait =
      raw.autoWaitRemainingSeconds === null ||
      raw.autoWaitRemainingSeconds === undefined
        ? null
        : Number(raw.autoWaitRemainingSeconds);
    const results =
      raw.results && typeof raw.results === "object" ? { ...raw.results } : {};
    return {
      policyVersion: DICTATION_POLICY_VERSION,
      phase,
      autoWaitSeconds,
      autoWaitRemainingSeconds:
        remainingWait !== null &&
        Number.isFinite(remainingWait) &&
        remainingWait >= 0
          ? Math.min(autoWaitSeconds, Math.round(remainingWait))
          : null,
      firstPassTaskIds,
      gradingIndex: Math.max(0, Number(raw.gradingIndex) || 0),
      results,
      retryTasks,
      retryIndex: Math.max(0, Number(raw.retryIndex) || 0),
      nextReviewAt: raw.nextReviewAt || null
    };
  }

  function persistDictationFlow(session, flow, updatedAt) {
    if (session.kind !== "dictation") return session;
    const nextFocus = {
      ...(session.focus && typeof session.focus === "object"
        ? session.focus
        : {}),
      dictationFlow: flow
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

  function dictationFlowView(session, flow = dictationFlowForSession(session)) {
    if (!flow) return null;
    const phaseTaskIds =
      flow.phase === "retry"
        ? flow.retryTasks.map((entry) => entry.taskId)
        : flow.firstPassTaskIds;
    const currentIndex = phaseTaskIds.indexOf(String(session.currentTaskId || ""));
    const retryBySource = new Map(
      flow.retryTasks.map((entry) => [entry.sourceTaskId, entry.taskId])
    );
    const incorrectTaskIds = flow.firstPassTaskIds.filter(
      (taskId) => flow.results[taskId] === "incorrect"
    );
    const retryCompletedCount = flow.retryTasks.filter(
      (entry) => Boolean(flow.results[entry.taskId])
    ).length;
    return {
      policyVersion: flow.policyVersion,
      phase: flow.phase,
      autoWaitSeconds: flow.autoWaitSeconds,
      autoWaitRemainingSeconds: flow.autoWaitRemainingSeconds,
      firstPassTotal: flow.firstPassTaskIds.length,
      firstPassCompleted: flow.firstPassTaskIds.filter(
        (taskId) => flow.results[taskId] === "correct" ||
          flow.results[taskId] === "incorrect"
      ).length,
      retryTotal: flow.retryTasks.length,
      retryCompleted: retryCompletedCount,
      pendingRetryCount: Math.max(
        0,
        incorrectTaskIds.length - retryCompletedCount
      ),
      retrySources: incorrectTaskIds.map((taskId) => ({
        sourceTaskId: taskId,
        retryTaskId: retryBySource.get(taskId) || null
      })),
      currentIndex:
        currentIndex >= 0
          ? currentIndex
          : flow.phase === "retry"
            ? flow.retryIndex
            : flow.gradingIndex,
      currentTotal: phaseTaskIds.length,
      isFirst: currentIndex <= 0,
      isLast: currentIndex >= Math.max(phaseTaskIds.length - 1, 0),
      nextReviewAt: flow.nextReviewAt || null
    };
  }

  function appendDictationRetryTasks(session, flow, sourceTaskIds, receivedAt) {
    if (flow.retryTasks.length || !sourceTaskIds.length) return flow;
    let lastPosition = Number(
      db
        .prepare(
          "SELECT COALESCE(MAX(position), -1) AS position FROM learning_tasks WHERE session_id = ?"
        )
        .get(session.id).position
    );
    const retryTasks = [...flow.retryTasks];
    for (const sourceTaskId of sourceTaskIds) {
      const sourceTask = getTaskRow(sourceTaskId);
      if (!sourceTask || sourceTask.sessionId !== session.id) continue;
      lastPosition += 1;
      const retryTaskId = insertTask({
        sessionId: session.id,
        familyId: session.familyId,
        studentId: session.studentId,
        position: lastPosition,
        taskKind: "dictation_repair",
        contentType: sourceTask.contentType,
        contentId: sourceTask.contentId,
        learningPhase: "repair",
        createdAt: receivedAt
      });
      if (sourceTask.contentType === "vocabulary") {
        const sourceAudio = getActiveAudioGrant(sourceTask.id);
        const content = loadVocabularyContent(
          session.studentId,
          session.subject,
          sourceTask.contentId
        );
        insertAudioGrant({
          sessionId: session.id,
          taskId: retryTaskId,
          familyId: session.familyId,
          studentId: session.studentId,
          subject: session.subject,
          term: sourceAudio?.term || content.term,
          displayTerm: sourceAudio?.displayTerm || content.term,
          phonetic: sourceAudio?.phonetic || content.phonetic,
          nowDate: new Date(receivedAt)
        });
      }
      retryTasks.push({
        sourceTaskId,
        taskId: retryTaskId,
        contentId: sourceTask.contentId
      });
    }
    return { ...flow, retryTasks, retryIndex: 0 };
  }

  function openDictationTask(
    session,
    taskId,
    { revealAnswer = false, receivedAt }
  ) {
    db.prepare(
      `UPDATE learning_tasks
       SET status = 'presented',
           presented_at = COALESCE(presented_at, ?),
           completed_at = NULL,
           answer_revealed = CASE WHEN ? THEN 1 ELSE answer_revealed END
       WHERE id = ? AND session_id = ?`
    ).run(receivedAt, revealAnswer ? 1 : 0, taskId, session.id);
    db.prepare(
      `UPDATE learning_sessions
       SET current_task_id = ?, updated_at = ?
       WHERE id = ?`
    ).run(taskId, receivedAt, session.id);
    return {
      ...session,
      currentTaskId: taskId,
      updatedAt: receivedAt
    };
  }

  function finishDictationFlow(
    session,
    flow,
    timing,
    completedAt,
    completionReason = "completed"
  ) {
    const nextFlow = { ...flow, phase: "result" };
    const nextFocus = {
      ...(session.focus && typeof session.focus === "object"
        ? session.focus
        : {}),
      dictationFlow: nextFlow,
      dictationTiming: {
        ...timing,
        activeSince: null
      },
      dictationCompletionReason: completionReason,
      dictationCompletedAt: completedAt
    };
    db.prepare(
      `UPDATE learning_sessions
       SET current_task_id = NULL, status = 'completed',
           focus_json = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(nextFocus),
      completedAt,
      completedAt,
      session.id
    );
    return {
      ...session,
      currentTaskId: null,
      status: "completed",
      focus: nextFocus,
      completedAt,
      updatedAt: completedAt
    };
  }

  function advanceDictationAfterAssessment({
    session,
    flow,
    timing,
    receivedAt
  }) {
    const nextFirstPassTaskId = flow.firstPassTaskIds.find(
      (taskId) => !flow.results[taskId]
    );
    if (nextFirstPassTaskId) {
      const nextFlow = {
        ...flow,
        phase: "grading",
        gradingIndex: flow.firstPassTaskIds.indexOf(nextFirstPassTaskId),
        retryIndex: 0
      };
      let updatedSession = persistDictationFlow(
        session,
        nextFlow,
        receivedAt
      );
      updatedSession = openDictationTask(
        updatedSession,
        nextFirstPassTaskId,
        { revealAnswer: true, receivedAt }
      );
      return updatedSession;
    }

    const incorrectTaskIds = flow.firstPassTaskIds.filter(
      (taskId) => flow.results[taskId] === "incorrect"
    );
    const retryFlow = appendDictationRetryTasks(
      session,
      flow,
      incorrectTaskIds,
      receivedAt
    );
    if (!retryFlow.retryTasks.length) {
      return finishDictationFlow(
        session,
        { ...retryFlow, phase: "result" },
        timing,
        receivedAt
      );
    }
    const firstRetryTaskId = retryFlow.retryTasks[0].taskId;
    let updatedSession = persistDictationFlow(
      session,
      { ...retryFlow, phase: "retry", retryIndex: 0 },
      receivedAt
    );
    updatedSession = openDictationTask(
      updatedSession,
      firstRetryTaskId,
      { revealAnswer: true, receivedAt }
    );
    return updatedSession;
  }

  function dictationCompletionForSession(session) {
    if (session.kind !== "dictation" || session.status !== "completed") {
      return null;
    }
    const tasks = db
      .prepare(
        `SELECT t.id, t.task_kind, t.status, t.content_type, t.content_id,
                (SELECT le.correct
                 FROM learning_evidence le
                 WHERE le.task_id = t.id
                 ORDER BY le.id DESC
                 LIMIT 1) AS result_correct,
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
    const retryTasks = [];
    const firstPassTasks = [];
    for (const task of tasks) {
      if (task.content_type !== "vocabulary") continue;
      if (task.task_kind === "dictation_repair") {
        retryTasks.push(task);
      } else {
        firstPassTasks.push(task);
      }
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
    if (!answers.length) return null;
    const flow = dictationFlowForSession(session);
    const correctCount = firstPassTasks.filter(
      (task) => Number(task.result_correct) === 1
    ).length;
    const incorrectCount = firstPassTasks.filter(
      (task) =>
        task.result_correct !== null &&
        task.result_correct !== undefined &&
        Number(task.result_correct) === 0
    ).length;
    const repairedCount = retryTasks.filter((task) =>
      Boolean(flow.results[task.id])
    ).length;
    return {
      answers,
      summary: {
        total: firstPassTasks.length,
        correctCount,
        incorrectCount,
        repairedCount,
        retryCount: retryTasks.length,
        nextReviewAt: flow.nextReviewAt || null
      }
    };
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
      dictationFlow: {
        ...(dictationFlowForSession(session) || {}),
        phase: "result"
      },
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
    return {
      ...session,
      currentTaskId: null,
      status: "completed",
      focus: nextFocus,
      completedAt,
      updatedAt: completedAt
    };
  }

  function settleDictationTimeLimit(session, current) {
    if (session.kind !== "dictation" || session.status !== "active") {
      return session;
    }
    const elapsedActiveSeconds = dictationElapsedSeconds(session, current);
    if (elapsedActiveSeconds < dictationTimeBudget(session)) {
      return session;
    }
    return finishDictationAtLimit(
      session,
      {
        elapsedActiveSeconds,
        activeSince: null
      },
      current.toISOString()
    );
  }

  function buildSessionView(session) {
    const progress = countSessionTasks(session.id);
    const task = getTaskRow(session.currentTaskId);
    const mathFlow = mathFlowForSession(session);
    const dictationResult = dictationCompletionForSession(session);
    const dictationPlan = dictationPlanView(session);
    const dictationFlowRecord =
      session.kind === "dictation"
        ? dictationFlowForSession(session)
        : null;
    const dictationFlow = dictationFlowView(
      session,
      dictationFlowRecord
    );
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
        ...(dictationFlow ? { dictationFlow } : {}),
        ...(dictationResult ? { dictationResult } : {}),
        isLastTask: false,
        allowedActions: [],
        completed: session.status === "completed"
      };
    }
    const dictationTaskIds = dictationFlowRecord
      ? dictationFlowRecord.phase === "retry"
        ? dictationFlowRecord.retryTasks.map((entry) => entry.taskId)
        : dictationFlowRecord.firstPassTaskIds
      : [];
    const dictationTaskIndex = dictationTaskIds.indexOf(String(task.id));
    const hasNextDictationTask =
      session.kind === "dictation" &&
      dictationTaskIndex >= 0 &&
      dictationTaskIndex < dictationTaskIds.length - 1;
    const hasPreviousDictationTask =
      session.kind === "dictation" && dictationTaskIndex > 0;
    const isLastTask =
      session.kind === "dictation"
        ? dictationTaskIndex === dictationTaskIds.length - 1
        : session.kind === "math" &&
          MATH_FINAL_PHASES.has(task.learningPhase);
    let allowedActions = [];
    if (session.status === "paused") {
      allowedActions = ["resume", "end_session"];
    } else if (session.status === "active") {
      allowedActions = [
        "request_hint",
        "reveal_answer",
        "pause",
        "end_session"
      ];
      if (session.kind === "math") {
        allowedActions.push("submit_answer");
      } else {
        allowedActions.push("complete_session");
        if (hasPreviousDictationTask) {
          allowedActions.push("previous_item");
        }
        if (hasNextDictationTask) {
          allowedActions.push("next_item");
        }
        if (dictationFlowRecord.phase === "dictation") {
          allowedActions.push("begin_grading");
        } else if (dictationFlowRecord.phase === "grading") {
          allowedActions.push("submit_answer");
        } else if (dictationFlowRecord.phase === "retry") {
          allowedActions.push("submit_answer", "record_repair");
        }
      }
    }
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
      ...(dictationFlow ? { dictationFlow } : {}),
      ...(dictationResult ? { dictationResult } : {}),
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
    db.prepare(
      `UPDATE learning_sessions SET status = 'expired', updated_at = ?
       WHERE id = ?`
    ).run(current.toISOString(), session.id);
    return { ...session, status: "expired", updatedAt: current.toISOString() };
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
      let dictationFlow = null;

      db.exec("BEGIN IMMEDIATE");
      try {
        const racedExisting = findByRequestId();
        if (racedExisting) {
          db.exec("COMMIT");
          return racedExisting;
        }
        const sessionPolicyVersion =
          kind === "dictation"
            ? DICTATION_POLICY_VERSION
            : LEARNING_POLICY_VERSION;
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
          sessionPolicyVersion,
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
          const autoWaitSeconds = readDictationAutoWaitSeconds(
            actor.familyId,
            actor.id,
            subject
          );
          dictationPlan = {
            ...dictationPlan,
            limits: {
              ...dictationPlan.limits,
              autoWaitSeconds
            }
          };
          dictationFlow = {
            policyVersion: DICTATION_POLICY_VERSION,
            phase: "dictation",
            autoWaitSeconds,
            autoWaitRemainingSeconds: null,
            firstPassTaskIds: [...taskIds],
            gradingIndex: 0,
            results: {},
            retryTasks: [],
            retryIndex: 0,
            nextReviewAt: null
          };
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
                  dictationFlow,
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
    receivedAt
  }) {
    const trustedCorrect =
      correct && transition.highConfidenceEvidence
        ? previous.consecutiveTrustedCorrect + 1
        : 0;
    const reviewCount =
      transition.policyVersion === DICTATION_POLICY_VERSION ||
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
        LEARNING_POLICY_VERSION,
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
        LEARNING_POLICY_VERSION,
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
    receivedAt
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
        LEARNING_POLICY_VERSION,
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
      LEARNING_POLICY_VERSION,
      receivedAt,
      receivedAt
    );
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
      const gap = selectMinimalMathGap(student, new Date(receivedAt));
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

  function appendEvent(context, sessionId, input = {}) {
    return withContext(context, () => {
      const actor = requireActor(context, input.studentId);
      const sessionContext = { ...context, studentId: actor.id };
      const eventId = requireEventId(input.eventId);
      const eventKind = String(input.kind || "").trim();
      let session = getSessionRow(sessionId, sessionContext);
      const existingReceipt = getReceipt(session, eventId);
      if (existingReceipt) {
        assertReceiptOwnership(existingReceipt, session);
        return existingReceipt.result;
      }
      const current = now();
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
            const payload =
              input.payload && typeof input.payload === "object"
                ? input.payload
                : {};
            if (
              eventKind === "pause" &&
              Object.hasOwn(payload, "autoWaitRemainingSeconds")
            ) {
              const flow = dictationFlowForSession(session);
              const rawRemaining = payload.autoWaitRemainingSeconds;
              const remaining =
                rawRemaining === null || rawRemaining === undefined
                  ? null
                  : Number(rawRemaining);
              if (
                remaining !== null &&
                (!Number.isInteger(remaining) ||
                  remaining < 0 ||
                  remaining > flow.autoWaitSeconds)
              ) {
                fail(
                  400,
                  "LEARNING_DICTATION_COUNTDOWN_INVALID",
                  "autoWaitRemainingSeconds 必须在 0 到本场等待秒数之间"
                );
              }
              session = persistDictationFlow(
                session,
                {
                  ...flow,
                  autoWaitRemainingSeconds: remaining
                },
                receivedAt
              );
            }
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
            session = persistDictationFlow(
              session,
              {
                ...dictationFlowForSession(session),
                phase: "result"
              },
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
          const result = buildSessionView({
            ...session,
            currentTaskId: null,
            status: "completed",
            completedAt: receivedAt,
            updatedAt: receivedAt
          });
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
          "begin_grading",
          "record_repair",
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
          !["submit_answer", "record_repair"].includes(eventKind)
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
          const flow = dictationFlowForSession(session);
          if (flow.phase === "result") {
            fail(409, "LEARNING_NO_NEXT_ITEM", "本次听写已经进入结果页");
          }
          const orderedIds =
            flow.phase === "retry"
              ? flow.retryTasks.map((entry) => entry.taskId)
              : flow.firstPassTaskIds;
          const currentIndex = orderedIds.indexOf(task.id);
          const nextTaskId = orderedIds[currentIndex + 1];
          if (!nextTaskId) {
            fail(409, "LEARNING_NO_NEXT_ITEM", "当前已经是最后一项");
          }
          const nextFlow = {
            ...flow,
            autoWaitRemainingSeconds: null,
            ...(flow.phase === "retry"
              ? { retryIndex: currentIndex + 1 }
              : { gradingIndex: currentIndex + 1 })
          };
          let updatedSession = persistDictationFlow(
            session,
            nextFlow,
            receivedAt
          );
          updatedSession = openDictationTask(
            updatedSession,
            nextTaskId,
            {
              revealAnswer: flow.phase !== "dictation",
              receivedAt
            }
          );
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

        if (eventKind === "previous_item") {
          if (session.kind !== "dictation") {
            fail(422, "LEARNING_PREVIOUS_ITEM_UNSUPPORTED", "只有听写会话支持“上一个”");
          }
          const flow = dictationFlowForSession(session);
          if (flow.phase === "result") {
            fail(409, "LEARNING_NO_PREVIOUS_ITEM", "本次听写已经进入结果页");
          }
          const orderedIds =
            flow.phase === "retry"
              ? flow.retryTasks.map((entry) => entry.taskId)
              : flow.firstPassTaskIds;
          const currentIndex = orderedIds.indexOf(task.id);
          const previousTaskId = orderedIds[currentIndex - 1];
          if (!previousTaskId) {
            fail(409, "LEARNING_NO_PREVIOUS_ITEM", "当前已经是第一项");
          }
          const nextFlow = {
            ...flow,
            autoWaitRemainingSeconds: null,
            ...(flow.phase === "retry"
              ? { retryIndex: currentIndex - 1 }
              : { gradingIndex: currentIndex - 1 })
          };
          let updatedSession = persistDictationFlow(
            session,
            nextFlow,
            receivedAt
          );
          updatedSession = openDictationTask(
            updatedSession,
            previousTaskId,
            {
              revealAnswer: flow.phase !== "dictation",
              receivedAt
            }
          );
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

        if (eventKind === "begin_grading") {
          if (session.kind !== "dictation") {
            fail(
              422,
              "LEARNING_BEGIN_GRADING_UNSUPPORTED",
              "只有听写会话支持进入核对批改"
            );
          }
          const flow = dictationFlowForSession(session);
          if (flow.phase === "retry" || flow.phase === "result") {
            fail(409, "LEARNING_GRADING_NOT_AVAILABLE", "当前不在第一遍核对阶段");
          }
          const currentTaskId = String(task.id);
          const nextTaskId =
            flow.firstPassTaskIds.includes(currentTaskId) &&
            !flow.results[currentTaskId]
              ? currentTaskId
              : flow.firstPassTaskIds.find(
                  (taskId) => !flow.results[taskId]
                );
          if (!nextTaskId) {
            fail(409, "LEARNING_GRADING_COMPLETED", "第一遍核对已经结束");
          }
          const nextIndex = flow.firstPassTaskIds.indexOf(nextTaskId);
          let updatedSession = persistDictationFlow(
            session,
            {
              ...flow,
              phase: "grading",
              gradingIndex: nextIndex,
              autoWaitRemainingSeconds: null
            },
            receivedAt
          );
          updatedSession = openDictationTask(
            updatedSession,
            nextTaskId,
            { revealAnswer: true, receivedAt }
          );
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
          let updatedSession = session;
          if (session.kind === "dictation") {
            const flow = dictationFlowForSession(session);
            if (flow.phase === "dictation") {
              updatedSession = persistDictationFlow(
                updatedSession,
                {
                  ...flow,
                  phase: "grading",
                  gradingIndex: Math.max(
                    0,
                    flow.firstPassTaskIds.indexOf(task.id)
                  ),
                  autoWaitRemainingSeconds: null
                },
                receivedAt
              );
            }
            updatedSession = openDictationTask(
              updatedSession,
              task.id,
              { revealAnswer: true, receivedAt }
            );
          } else {
            db.prepare(
              `UPDATE learning_tasks
               SET answer_revealed = 1, status = 'presented',
                   presented_at = COALESCE(presented_at, ?)
               WHERE id = ?`
            ).run(receivedAt, task.id);
          }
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

        if (!["submit_answer", "record_repair"].includes(eventKind)) {
          fail(400, "LEARNING_EVENT_KIND_INVALID", "不支持的学习事件类型");
        }

        const payload = input.payload && typeof input.payload === "object"
          ? input.payload
          : {};
        const isRepairEvent = eventKind === "record_repair";
        const dictationFlow =
          session.kind === "dictation"
            ? dictationFlowForSession(session)
            : null;
        if (isRepairEvent && session.kind !== "dictation") {
          fail(
            422,
            "LEARNING_RECORD_REPAIR_UNSUPPORTED",
            "只有听写会话支持记录错词重做"
          );
        }
        const answerMode = String(
          payload.answerMode ||
            (isRepairEvent ? "record_repair" : "paper_self_check")
        ).trim();
        const submittedAnswer = String(payload.answer || "").trim();
        let selfReportedResult =
          payload.result === "correct" || payload.result === "incorrect"
            ? payload.result
            : null;
        if (session.kind === "math" && !submittedAnswer) {
          fail(400, "LEARNING_ANSWER_REQUIRED", "请填写本次答案");
        }
        if (session.kind === "dictation") {
          if (
            dictationFlow.phase !== "grading" &&
            dictationFlow.phase !== "retry"
          ) {
            fail(
              409,
              "LEARNING_DICTATION_GRADING_REQUIRED",
              "请先进入核对批改，再提交正确或错误"
            );
          }
          if (isRepairEvent && dictationFlow.phase !== "retry") {
            fail(
              409,
              "LEARNING_DICTATION_RETRY_REQUIRED",
              "当前不在错词重做阶段"
            );
          }
          if (!task.answerRevealed) {
            fail(
              409,
              "LEARNING_ANSWER_NOT_REVEALED",
              "请先查看参考答案，再提交用户自评结果"
            );
          }
          if (isRepairEvent && !selfReportedResult) {
            selfReportedResult = "correct";
          }
          if (!selfReportedResult) {
            fail(
              400,
              "LEARNING_DICTATION_RESULT_REQUIRED",
              "听写必须提交 result=correct 或 incorrect"
            );
          }
        }

        const content =
          task.contentType === "mistake"
            ? loadMistakeContent(session.studentId, task.contentId)
            : loadVocabularyContent(
                session.studentId,
                session.subject,
                task.contentId
              );
        const evidence =
          session.kind === "math"
            ? deriveMathAttemptEvidence({
                submittedAnswer,
                expectedAnswer: content.correctAnswer,
                hintLevel: task.hintLevel,
                answerRevealed: task.answerRevealed,
                matches: answersMatch
              })
            : deriveDictationEvidence({
                subject: session.subject,
                answerMode,
                submittedAnswer,
                selfReportedResult
              });
        const trackKey =
          task.contentType === "mistake"
            ? trackKeyForMath(content)
            : trackKeyForVocab(session.subject, content.termId);
        const previous = getMasteryRow(session, trackKey);
        const isTransfer = task.taskKind === "math_transfer";
        const isRetention = task.taskKind === "math_retention";
        const transition = evaluateMasteryTransition({
          kind: session.kind,
          subject: session.subject,
          previousStage: previous.stage,
          correct: evidence.correct,
          independent: evidence.independent,
          confidence: evidence.confidence,
          isTransfer,
          isRetention,
          occurredAt: current
        });
        const source =
          context.source === "internal_service"
            ? String(payload.source || "agent")
            : "web";
        if (!["web", "agent", "device"].includes(source)) {
          fail(400, "LEARNING_SOURCE_INVALID", "source 只能是 web、agent 或 device");
        }

        const evidenceInsert = db.prepare(
          `INSERT INTO learning_evidence (
            event_id, session_id, task_id, family_id, student_id, subject,
            track_key, content_type, content_id, evidence_kind,
            submitted_answer, answer_mode, source, correct, independent,
            confidence, hint_level, answer_revealed, is_transfer, is_retention,
            error_category, previous_stage, next_stage, interval_days,
            policy_version, occurred_at, received_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          submittedAnswer,
          answerMode,
          source,
          evidence.correct ? 1 : 0,
          evidence.independent ? 1 : 0,
          evidence.confidence,
          task.hintLevel,
          task.answerRevealed ? 1 : 0,
          isTransfer ? 1 : 0,
          isRetention ? 1 : 0,
          evidence.correct
            ? ""
            : normalizeErrorCategory(payload.errorCategory, session.subject),
          transition.previousStage,
          transition.nextStage,
          transition.intervalDays,
          transition.policyVersion,
          parseIsoTime(payload.occurredAt, "occurredAt") || receivedAt,
          receivedAt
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
          receivedAt
        });
        saveReviewItem({
          session,
          trackKey,
          contentType: task.contentType,
          contentId: task.contentId,
          previous,
          transition,
          receivedAt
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
        } else if (session.kind === "math") {
          appendNextMathTask({
            session,
            task,
            correct: evidence.correct,
            independent: evidence.independent,
            confidence: evidence.confidence,
            receivedAt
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
        } else {
          if (dictationFlow.phase === "retry") {
            const nextFlow = {
              ...dictationFlow,
              results: {
                ...dictationFlow.results,
                [task.id]: evidence.correct ? "correct" : "incorrect"
              }
            };
            const nextRetry = nextFlow.retryTasks.find(
              (entry) => !nextFlow.results[entry.taskId]
            );
            if (nextRetry) {
              const nextRetryIndex = nextFlow.retryTasks.findIndex(
                (entry) => entry.taskId === nextRetry.taskId
              );
              updatedSession = persistDictationFlow(
                session,
                {
                  ...nextFlow,
                  phase: "retry",
                  retryIndex: nextRetryIndex,
                  autoWaitRemainingSeconds: null
                },
                receivedAt
              );
              updatedSession = openDictationTask(
                updatedSession,
                nextRetry.taskId,
                { revealAnswer: true, receivedAt }
              );
            } else {
              updatedSession = finishDictationFlow(
                session,
                nextFlow,
                stoppedTiming,
                receivedAt
              );
            }
          } else {
            const nextFlow = {
              ...dictationFlow,
              results: {
                ...dictationFlow.results,
                [task.id]: evidence.correct ? "correct" : "incorrect"
              },
              nextReviewAt: transition.nextReviewAt
            };
            updatedSession = persistDictationFlow(
              session,
              nextFlow,
              receivedAt
            );
            updatedSession = advanceDictationAfterAssessment({
              session: updatedSession,
              flow: nextFlow,
              timing: stoppedTiming,
              receivedAt
            });
          }
        }
        const result = {
          ...buildSessionView(updatedSession),
          result: {
            correct: evidence.correct,
            independent: transition.independentEvidence,
            confidence: evidence.confidence,
            previousStage: transition.previousStage,
            nextStage: transition.nextStage,
            masteryReached: transition.masteryReached,
            intervalDays: transition.intervalDays,
            nextReviewAt: transition.nextReviewAt,
            policyVersion: transition.policyVersion,
            feedback:
              task.taskKind === "dictation_repair"
                ? "已记录本次订正，明天再次听写。"
                : feedbackForEvidence({
                    kind: session.kind,
                    nextStage: transition.nextStage,
                    correct: evidence.correct,
                    confidence: evidence.confidence,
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
      const dayStart = new Date(
        `${toDateKey(current)}T00:00:00+08:00`
      ).toISOString();
      const dayEnd = addDaysIso(new Date(dayStart), 1);
      const todayAttempts = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_evidence
             WHERE family_id = ? AND student_id = ?
               AND received_at >= ? AND received_at < ?`
          )
          .get(actor.familyId, actor.id, dayStart, dayEnd).count
      );
      const todayCompletedSessions = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM learning_sessions
             WHERE family_id = ? AND student_id = ? AND kind = 'math'
               AND status = 'completed'
               AND completed_at >= ? AND completed_at < ?`
          )
          .get(actor.familyId, actor.id, dayStart, dayEnd).count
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
    getDictationSettings,
    updateDictationSettings,
    createSession,
    getSession,
    appendEvent,
    getEventReceipt,
    authorizeAudio,
    listMastery,
    getProgress,
    buildWeeklyReport
  };
}

export {
  DICTATION_AUTO_WAIT_DEFAULT_SECONDS,
  DICTATION_AUTO_WAIT_MAX_SECONDS,
  DICTATION_AUTO_WAIT_MIN_SECONDS,
  DICTATION_POLICY_VERSION,
  LEARNING_POLICY_VERSION,
  MASTERY_STAGES,
  REVIEW_INTERVALS_DAYS
} from "./policy.js";
