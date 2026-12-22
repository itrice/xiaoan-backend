import { randomUUID } from "node:crypto";
import {
  getCurrentTenantContext,
  runWithTenantContext
} from "../database.js";
import { createTenantContext } from "../security/tenant-context.js";
import { answersMatch } from "../agent.js";
import { toDateKey } from "../vocab/schedule.js";
import {
  loadChineseOccurrenceRows,
  planChineseDictationRows
} from "../vocab/chinese-dictation.js";
import {
  LEARNING_POLICY_VERSION,
  addDaysIso,
  deriveDictationEvidence,
  deriveMathAttemptEvidence,
  dictationAnswersMatch,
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
  clock = () => new Date(),
  idFactory = publicId
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createLearningService 需要 LearningRepository");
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
                created_by_source, created_by_user_id, created_at,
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
                attempts_count, created_at, presented_at, completed_at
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
    createdAt
  }) {
    const taskId = idFactory("task");
    db.prepare(
      `INSERT INTO learning_tasks (
        id, session_id, family_id, student_id, position, task_kind,
        content_type, content_id, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      taskId,
      sessionId,
      familyId,
      studentId,
      position,
      taskKind,
      contentType,
      contentId,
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

  function createDictationTasks({ sessionId, student, subject, nowDate }) {
    const todayKey = toDateKey(nowDate);
    const currentIso = nowDate.toISOString();
    const settings = db
      .prepare("SELECT daily_limit FROM vocab_settings WHERE student_id = ?")
      .get(student.id);
    const limit = Math.max(
      1,
      Math.min(12, Number(settings?.daily_limit || 12))
    );
    const rows = db
      .prepare(
        `SELECT i.id, i.term_id, i.source_occurrence_id, i.due_at,
                i.last_reviewed_at,
                COALESCE(z.word, e.term) AS content_term,
                z.kind AS zh_kind, z.pinyin_primary AS zh_pinyin,
                e.phonetic AS en_phonetic,
                r.due_at AS learning_due_at,
                EXISTS (
                  SELECT 1 FROM learning_evidence e
                  WHERE e.family_id = s.family_id
                    AND e.student_id = i.student_id
                    AND e.subject = i.subject
                    AND e.track_key = 'vocab:' || i.subject || ':' || i.term_id
                ) AS has_learning_evidence
         FROM vocab_items i
         JOIN students s ON s.id = i.student_id
         LEFT JOIN zh_terms z
           ON i.subject = 'chinese' AND z.id = i.term_id
         LEFT JOIN en_terms e
           ON i.subject = 'english' AND e.id = i.term_id
         LEFT JOIN learning_review_items r
           ON r.family_id = s.family_id
          AND r.student_id = i.student_id
          AND r.subject = i.subject
          AND r.track_key = 'vocab:' || i.subject || ':' || i.term_id
         WHERE i.student_id = ? AND s.family_id = ? AND i.subject = ?
           AND i.status = 'active'
         ORDER BY
           CASE
             WHEN r.due_at IS NOT NULL AND r.due_at <= ? THEN 0
             WHEN i.due_at IS NOT NULL AND i.due_at <= ? THEN 1
             WHEN i.last_reviewed_at IS NULL THEN 2
             ELSE 3
           END,
           COALESCE(r.due_at, i.due_at, '9999-12-31'),
           i.id`
      )
      .all(
        student.id,
        student.familyId,
        subject,
        currentIso,
        todayKey
      );
    const candidates = resolveDictationCandidates(student, subject, rows).slice(
      0,
      limit
    );
    const tasks = [];
    candidates.forEach((row, position) => {
      const taskKind =
        !row.has_learning_evidence
          ? "dictation_new"
          : row.learning_due_at && row.learning_due_at <= currentIso
            ? "dictation_retest"
            : "dictation_review";
      const taskId = insertTask({
        sessionId,
        familyId: student.familyId,
        studentId: student.id,
        position,
        taskKind,
        contentType: "vocabulary",
        contentId: Number(row.id),
        createdAt: nowDate.toISOString()
      });
      const content = loadVocabularyContent(student.id, subject, Number(row.id));
      insertAudioGrant({
        sessionId,
        taskId,
        familyId: student.familyId,
        studentId: student.id,
        subject,
        term: row.audioTerm || content.term,
        displayTerm: row.displayTerm || content.term,
        phonetic: row.dictationPhonetic || content.phonetic,
        nowDate
      });
      tasks.push(taskId);
    });
    return tasks;
  }

  function createMathTask({ sessionId, student, nowDate }) {
    const rows = db
      .prepare(
        `SELECT m.id, m.knowledge_point
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         WHERE m.student_id = ? AND s.family_id = ? AND m.subject = 'math'
         ORDER BY
           CASE
             WHEN m.status IN ('mastered') THEN 2
             WHEN m.due_at IS NOT NULL AND m.due_at <= ? THEN 0
             ELSE 1
           END,
           COALESCE(m.due_at, '9999-12-31'),
           m.id
         LIMIT 1`
      )
      .get(student.id, student.familyId, nowDate.toISOString());
    if (!rows) return [];
    const mastery = db
      .prepare(
        `SELECT stage FROM learning_mastery
         WHERE family_id = ? AND student_id = ? AND subject = 'math'
           AND track_key = ?`
      )
      .get(
        student.familyId,
        student.id,
        `knowledge:${String(rows.knowledge_point || "未分类").trim()}`
      );
    const stage = mastery?.stage || "NOT_STARTED";
    const taskKind =
      stage === "INDEPENDENT"
        ? "math_transfer"
        : stage === "TRANSFER" || stage === "RETAINED"
          ? "math_retention"
          : "math_repair";
    return [
      insertTask({
        sessionId,
        familyId: student.familyId,
        studentId: student.id,
        position: 0,
        taskKind,
        contentType: "mistake",
        contentId: Number(rows.id),
        createdAt: nowDate.toISOString()
      })
    ];
  }

  function getActiveAudioGrant(taskId) {
    const current = now().toISOString();
    const row = db
      .prepare(
        `SELECT audio_id, subject, term, expires_at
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

  function buildSessionView(session) {
    const progress = countSessionTasks(session.id);
    const task = getTaskRow(session.currentTaskId);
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
          createdAt: session.createdAt
        },
        progress,
        task: null,
        allowedActions: [],
        completed: session.status === "completed"
      };
    }
    const hasNextDictationTask =
      session.kind === "dictation" &&
      Boolean(nextPendingTask(session.id, session.currentTaskId));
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
              ...(hasNextDictationTask ? ["next_item"] : [])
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
        createdAt: session.createdAt
      },
      progress,
      task: buildTaskPresentation(session, task),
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
          getSessionRow(row.id, sessionContext),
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

        taskIds =
          kind === "dictation"
            ? createDictationTasks({
                sessionId,
                student: actor,
                subject,
                nowDate: current
              })
            : createMathTask({
                sessionId,
                student: actor,
                nowDate: current
              });
        if (!taskIds.length) {
          fail(
            409,
            "LEARNING_NO_CONTENT",
            kind === "dictation"
              ? "当前没有可听写的词条"
              : "当前没有可学习的数学题"
          );
        }
        db.prepare(
          `UPDATE learning_sessions SET current_task_id = ?, updated_at = ?
           WHERE id = ?`
        ).run(taskIds[0], createdAt, sessionId);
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
      let session = expireIfNeeded(
        getSessionRow(sessionId, sessionContext),
        now()
      );
      const current = now();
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

  function appendRepairIfNeeded({
    session,
    task,
    correct,
    independent,
    confidence,
    receivedAt
  }) {
    if (correct && confidence === "verified" && independent) return;
    const category = taskCategory(task.taskKind);
    const existing = db
      .prepare(
        `SELECT id FROM learning_tasks
         WHERE session_id = ? AND content_type = ? AND content_id = ?
           AND task_kind = ? AND status IN ('pending', 'presented')
         LIMIT 1`
      )
      .get(
        session.id,
        task.contentType,
        task.contentId,
        category.repairKind
      );
    if (existing) return;
    const lastPosition = db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS position FROM learning_tasks WHERE session_id = ?"
      )
      .get(session.id);
    const repairTaskId = insertTask({
      sessionId: session.id,
      familyId: session.familyId,
      studentId: session.studentId,
      position: Number(lastPosition.position) + 1,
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
    }
  }

  function appendEvent(context, sessionId, input = {}) {
    return withContext(context, () => {
      const actor = requireActor(context, input.studentId);
      const sessionContext = { ...context, studentId: actor.id };
      const eventId = requireEventId(input.eventId);
      const eventKind = String(input.kind || "").trim();
      const session = getSessionRow(sessionId, sessionContext);
      const existingReceipt = getReceipt(session, eventId);
      if (existingReceipt) {
        assertReceiptOwnership(existingReceipt, session);
        return existingReceipt.result;
      }
      const current = now();
      const receivedAt = current.toISOString();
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

        if (session.status === "paused") {
          fail(409, "LEARNING_SESSION_PAUSED", "请先恢复学习会话");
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
            fail(409, "LEARNING_NO_NEXT_ITEM", "当前已经是最后一项");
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

        if (
          eventKind === "request_audio_replay" ||
          eventKind === "request_slow_audio"
        ) {
          const result = buildSessionView(session);
          if (result.task?.presentation) {
            result.task.presentation.rate =
              eventKind === "request_slow_audio" ? "slow" : "normal";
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

        const payload = input.payload && typeof input.payload === "object"
          ? input.payload
          : {};
        const answerMode = String(payload.answerMode || "typed").trim();
        const submittedAnswer = String(payload.answer || "").trim();
        const selfReportedResult =
          payload.result === "correct" || payload.result === "incorrect"
            ? payload.result
            : null;
        if (answerMode === "typed" && !submittedAnswer) {
          fail(400, "LEARNING_ANSWER_REQUIRED", "请填写本次答案");
        }
        if (
          answerMode === "trusted_review" &&
          context.source !== "parent_session"
        ) {
          fail(403, "LEARNING_REVIEW_FORBIDDEN", "当前身份不能复核听写结果");
        }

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
                matches: dictationAnswersMatch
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
          LEARNING_POLICY_VERSION,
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
        appendRepairIfNeeded({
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

        const updatedSession = nextTask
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
            feedback: feedbackForEvidence({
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

  return {
    resolveInternalContext,
    createSession,
    getSession,
    appendEvent,
    getEventReceipt,
    authorizeAudio,
    listMastery
  };
}

export {
  LEARNING_POLICY_VERSION,
  MASTERY_STAGES,
  REVIEW_INTERVALS_DAYS
} from "./policy.js";
