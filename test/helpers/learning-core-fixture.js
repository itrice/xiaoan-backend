import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AttachmentStore } from "../../src/attachments.js";
import { LearningRepository } from "../../src/database.js";
import { createLearningService } from "../../src/learning/service.js";
import { createTenantContext } from "../../src/security/tenant-context.js";

const TIMESTAMP = "2026-12-01T00:00:00.000Z";

export function makeTinyPng(width = 8, height = 6) {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

export function createLearningCoreFixture({
  now = "2026-12-18T02:00:00.000Z",
  timeZone = "Asia/Shanghai"
} = {}) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-learning-core-")
  );
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite"),
    {
      attachmentDirectory: path.join(directory, "attachments")
    }
  );
  const attachmentStore = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  const family = repository.createFamily({
    name: "学习核心测试家庭",
    timezone: timeZone
  });
  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "测试孩子",
    grade: 5
  });
  let current = new Date(now);
  let sequence = 0;
  const service = createLearningService({
    repository,
    clock: () => new Date(current),
    idFactory: (prefix) => `${prefix}_${++sequence}`
  });
  const context = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "guardian",
    source: "parent_session",
    userId: 42
  });
  const internalContext = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "service",
    source: "internal_service",
    capabilities: ["learning:read", "learning:write"]
  });
  return {
    directory,
    repository,
    attachmentStore,
    family,
    student,
    service,
    context,
    internalContext,
    setNow(value) {
      current = new Date(value);
    },
    advanceMs(milliseconds) {
      current = new Date(current.getTime() + milliseconds);
    },
    close() {
      repository.close();
      try {
        fs.rmSync(directory, { recursive: true, force: true });
      } catch {
        // Windows 偶尔会短暂保留 SQLite 文件句柄；断言错误优先。
      }
    }
  };
}

export function addEnglishWord(
  fixture,
  {
    word = "apple",
    meaning = "苹果",
    dueAt = "2026-12-18",
    status = "active"
  } = {}
) {
  const termId = Number(
    fixture.repository.db
      .prepare(
        `INSERT INTO en_terms (
          term, phonetic, pos, meaning_zh, example_en, example_zh,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        word,
        "/ˈæpəl/",
        "n.",
        meaning,
        `I use ${word}.`,
        `我使用${meaning}。`,
        TIMESTAMP,
        TIMESTAMP
      ).lastInsertRowid
  );
  const itemId = Number(
    fixture.repository.db
      .prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'english', ?, ?, ?, ?, ?)`
      )
      .run(
        fixture.student.id,
        termId,
        dueAt,
        status,
        TIMESTAMP,
        TIMESTAMP
      ).lastInsertRowid
  );
  return { termId, itemId };
}

export function addChineseWord(
  fixture,
  {
    word = "朋友",
    pinyin = "péng you",
    meaning = "彼此有交情的人",
    dueAt = "2026-12-18",
    status = "active"
  } = {}
) {
  const termId = Number(
    fixture.repository.db
      .prepare(
        `INSERT INTO zh_terms (
          word, kind, pinyin_primary, meaning, created_at, updated_at
        ) VALUES (?, 'word', ?, ?, ?, ?)`
      )
      .run(word, pinyin, meaning, TIMESTAMP, TIMESTAMP).lastInsertRowid
  );
  const itemId = Number(
    fixture.repository.db
      .prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'chinese', ?, ?, ?, ?, ?)`
      )
      .run(
        fixture.student.id,
        termId,
        dueAt,
        status,
        TIMESTAMP,
        TIMESTAMP
      ).lastInsertRowid
  );
  return { termId, itemId };
}

export function addMathMistake(
  fixture,
  {
    question = "3/4 + 1/4 等于多少？",
    correctAnswer = "1",
    knowledgePoint = "同分母分数加法",
    questionType = "general",
    calculationLayout = null,
    student = fixture.student
  } = {}
) {
  return Number(
    fixture.repository.db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, question_type, calculation_layout,
          created_at, updated_at
        ) VALUES (?, 'math', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'practicing', ?,
                  ?, ?, ?, ?)`
      )
      .run(
        student.id,
        question,
        correctAnswer,
        "分母相同时，分子相加。",
        knowledgePoint,
        "计算错误",
        "分母不变，分子相加。",
        '["先确认分母相同","分子相加","化简结果"]',
        '["把分母也相加"]',
        "先确认分数单位相同。",
        "2026-12-18T00:00:00.000Z",
        questionType,
        calculationLayout,
        TIMESTAMP,
        TIMESTAMP
      ).lastInsertRowid
  );
}

export function seedDueReview(
  fixture,
  {
    family = fixture.family,
    student = fixture.student,
    subject,
    contentType = "vocabulary",
    contentId,
    trackKey,
    dueAt = "2026-12-18T00:00:00.000Z",
    intervalDays = 1,
    reviewCount = 1,
    status = "scheduled"
  }
) {
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_review_items (
        family_id, student_id, subject, track_key, content_type, content_id,
        due_at, interval_days, review_count, status, policy_version,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'm1-v3.0', ?, ?)`
    )
    .run(
      family.id,
      student.id,
      subject,
      trackKey,
      contentType,
      contentId,
      dueAt,
      intervalDays,
      reviewCount,
      status,
      TIMESTAMP,
      TIMESTAMP
    );
}

export function seedMastery(
  fixture,
  {
    subject,
    contentType,
    contentId,
    trackKey,
    stage,
    nextReviewAt,
    reviewCount = 1
  }
) {
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_mastery (
        family_id, student_id, subject, track_key, content_type, content_id,
        stage, consecutive_trusted_correct, review_count, next_review_at,
        policy_version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'm1-v3.0', ?, ?)`
    )
    .run(
      fixture.family.id,
      fixture.student.id,
      subject,
      trackKey,
      contentType,
      contentId,
      stage,
      stage === "INDEPENDENT" || stage === "TRANSFER" || stage === "RETAINED"
        ? 1
        : 0,
      reviewCount,
      nextReviewAt,
      TIMESTAMP,
      TIMESTAMP
    );
}

export function addQuestionAttachment(
  fixture,
  mistakeId,
  buffer = makeTinyPng(),
  kind = "question",
  { assetRole = "content" } = {}
) {
  const saved = fixture.attachmentStore.save(buffer, {
    declaredMime: "image/png",
    originalName: "question.png",
    kind
  });
  const attachment = fixture.repository.insertAttachment({
    ...saved,
    mistakeId,
    familyId: fixture.family.id,
    assetRole
  });
  return { attachment, saved };
}

export function submit(
  fixture,
  context,
  sessionId,
  eventId,
  payload = {},
  { studentId = null } = {}
) {
  return fixture.service.appendEvent(context, sessionId, {
    eventId,
    kind: "submit_answer",
    payload,
    ...(studentId === null ? {} : { studentId })
  });
}
