import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import {
  LearningCoreError,
  createLearningService
} from "../src/learning/service.js";

function createFixture({ now = "2026-12-18T02:00:00.000Z" } = {}) {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "学习测试家庭" });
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
    userId: null
  });
  return {
    repository,
    family,
    student,
    service,
    context,
    setNow(value) {
      current = new Date(value);
    }
  };
}

function addMathMistake(repository, student) {
  const timestamp = "2026-12-01T00:00:00.000Z";
  return Number(
    repository.db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, created_at, updated_at
        ) VALUES (?, 'math', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'practicing', ?, ?, ?)`
      )
      .run(
        student.id,
        "3/4 + 1/4 等于多少？",
        "1",
        "分母相同时，分子相加。",
        "同分母分数加法",
        "计算错误",
        "分母不变，分子相加。",
        '["先确认分母相同","分子 3+1=4","4/4 化简为 1"]',
        '["把分母也相加"]',
        "先确认分数单位相同。",
        "2026-12-18T00:00:00.000Z",
        timestamp,
        timestamp
      ).lastInsertRowid
  );
}

function addEnglishWord(repository, student, word = "apple") {
  const timestamp = "2026-12-01T00:00:00.000Z";
  const termId = Number(
    repository.db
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
        "苹果",
        `I eat an ${word}.`,
        `我吃一个${word}。`,
        timestamp,
        timestamp
      ).lastInsertRowid
  );
  return Number(
    repository.db
      .prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'english', ?, ?, 'active', ?, ?)`
      )
      .run(student.id, termId, "2026-12-18", timestamp, timestamp)
      .lastInsertRowid
  );
}

function addChineseWord(repository, student, word = "朋友") {
  const timestamp = "2026-12-01T00:00:00.000Z";
  const termId = Number(
    repository.db
      .prepare(
        `INSERT INTO zh_terms (
          word, kind, pinyin_primary, meaning, created_at, updated_at
        ) VALUES (?, 'word', ?, ?, ?, ?)`
      )
      .run(word, "péng you", "彼此有交情的人", timestamp, timestamp)
      .lastInsertRowid
  );
  return Number(
    repository.db
      .prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'chinese', ?, ?, 'active', ?, ?)`
      )
      .run(student.id, termId, "2026-12-18", timestamp, timestamp)
      .lastInsertRowid
  );
}

function submit(service, context, sessionId, eventId, payload = {}) {
  return service.appendEvent(context, sessionId, {
    eventId,
    kind: "submit_answer",
    payload
  });
}

test("数学会话由服务端控制提示、证据、修复和幂等", () => {
  const fixture = createFixture();
  try {
    addMathMistake(fixture.repository, fixture.student);
    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    assert.equal(created.session.kind, "math");
    assert.equal(created.task.taskKind, "math_independent");
    assert.equal(created.task.phase, "diagnostic");
    assert.equal(created.task.presentation.question, "3/4 + 1/4 等于多少？");
    assert.equal(Object.hasOwn(created.task.presentation, "answer"), false);

    const hint = fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      { eventId: "evt_hint_0001", kind: "request_hint" }
    );
    assert.equal(hint.task.hintLevel, 1);
    assert.match(hint.task.presentation.hint, /分母不变/);
    assert.equal(Object.hasOwn(hint.task.presentation, "answer"), false);

    const duplicateHint = fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      { eventId: "evt_hint_0001", kind: "request_hint" }
    );
    assert.deepEqual(duplicateHint, hint);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT hint_level FROM learning_tasks WHERE id = ?")
        .get(hint.task.id).hint_level,
      1
    );

    const assisted = submit(
      fixture.service,
      fixture.context,
      created.session.id,
      "evt_submit_0001",
      { answer: "1" }
    );
    assert.equal(assisted.result.correct, true);
    assert.equal(assisted.result.independent, false);
    assert.equal(assisted.result.previousStage, "NOT_STARTED");
    assert.equal(assisted.result.nextStage, "GUIDED");
    assert.equal(assisted.result.intervalDays, 1);
    assert.equal(assisted.completed, false);
    assert.equal(assisted.task.taskKind, "math_repair");

    const independent = submit(
      fixture.service,
      fixture.context,
      created.session.id,
      "evt_submit_0002",
      { answer: "1" }
    );
    assert.equal(independent.result.independent, true);
    assert.equal(independent.result.nextStage, "INDEPENDENT");
    assert.equal(independent.result.intervalDays, 3);
    assert.equal(independent.completed, false);
    assert.equal(independent.task.taskKind, "math_independent");
    assert.equal(independent.task.phase, "independent");

    const consolidated = submit(
      fixture.service,
      fixture.context,
      created.session.id,
      "evt_submit_0003",
      { answer: "1" }
    );
    assert.equal(consolidated.result.independent, true);
    assert.equal(consolidated.completed, true);

    const replay = submit(
      fixture.service,
      fixture.context,
      created.session.id,
      "evt_submit_0001",
      { answer: "1" }
    );
    assert.deepEqual(replay, assisted);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_evidence")
        .get().count,
      3
    );

    const activeSession = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    assert.throws(
      () =>
        submit(
          fixture.service,
          fixture.context,
          activeSession.session.id,
          "evt_submit_0001",
          { answer: "1" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_EVENT_ID_CONFLICT"
    );
  } finally {
    fixture.repository.close();
  }
});

test("英语听写以用户自评结果为准并始终安排次日再次听写", () => {
  const fixture = createFixture();
  try {
    addEnglishWord(fixture.repository, fixture.student);
    const first = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 600
    });
    assert.equal(first.task.presentation.mode, "listen_to_spell");
    assert.match(first.task.presentation.audioId, /^aud_/);
    assert.equal(Object.hasOwn(first.task.presentation, "answer"), false);
    const audio = fixture.service.authorizeAudio(
      fixture.context,
      first.task.presentation.audioId
    );
    assert.equal(audio.term, "apple");
    assert.equal(first.dictationFlow.autoWaitSeconds, 10);
    assert.equal(first.allowedActions.includes("submit_answer"), false);

    const grading = fixture.service.appendEvent(
      fixture.context,
      first.session.id,
      {
        eventId: "evt_dictation_begin_1",
        kind: "begin_grading"
      }
    );
    assert.equal(grading.task.answerRevealed, true);
    assert.equal(grading.allowedActions.includes("submit_answer"), true);

    const selfReport = submit(
      fixture.service,
      fixture.context,
      first.session.id,
      "evt_dictation_0001",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(selfReport.result.confidence, "self_reported");
    assert.equal(selfReport.result.independent, false);
    assert.equal(selfReport.result.nextStage, "GUIDED");
    assert.equal(selfReport.result.intervalDays, 1);
    assert.equal(selfReport.completed, true);
    assert.equal(selfReport.dictationResult.summary.correctCount, 1);

    fixture.setNow("2026-12-19T02:00:00.000Z");
    const retest = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(retest.task.taskKind, "dictation_retest");
    const retestGrading = fixture.service.appendEvent(
      fixture.context,
      retest.session.id,
      { eventId: "evt_dictation_retest_begin", kind: "begin_grading" }
    );
    assert.equal(retestGrading.task.answerRevealed, true);
    const nextDay = submit(
      fixture.service,
      fixture.context,
      retest.session.id,
      "evt_dictation_0003",
      { answerMode: "typed", answer: "completely-different", result: "correct" }
    );
    assert.equal(nextDay.result.nextStage, "GUIDED");
    assert.equal(nextDay.result.masteryReached, false);
    assert.equal(nextDay.result.intervalDays, 1);

    const mastery = fixture.service.listMastery(fixture.context);
    assert.equal(mastery.length, 1);
    assert.equal(mastery[0].stage, "GUIDED");
    assert.equal(mastery[0].nextReviewAt, "2026-12-19T16:00:00.000Z");
  } finally {
    fixture.repository.close();
  }
});

test("语文键入仅作辅助记录，结果以自评为准且家庭间音频与会话彻底隔离", () => {
  const fixture = createFixture();
  const otherFamily = fixture.repository.createFamily({
    name: "另一个家庭"
  });
  const otherStudent = fixture.repository.createFamilyStudent({
    familyId: otherFamily.id,
    name: "另一个孩子",
    grade: 5
  });
  const otherContext = createTenantContext({
    familyId: otherFamily.id,
    studentId: otherStudent.id,
    role: "guardian",
    source: "parent_session",
    userId: null
  });
  try {
    addChineseWord(fixture.repository, fixture.student);
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "chinese"
    });
    const audioId = session.task.presentation.audioId;
    assert.equal(session.task.presentation.mode, "listen_to_write");
    assert.throws(
      () => fixture.service.authorizeAudio(otherContext, audioId),
      (error) => error instanceof LearningCoreError && error.status === 404
    );
    assert.throws(
      () => fixture.service.getSession(otherContext, session.session.id),
      (error) => error instanceof LearningCoreError && error.status === 404
    );

    const revealed = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      { eventId: "evt_begin_grading_0001", kind: "begin_grading" }
    );
    assert.equal(revealed.task.answerRevealed, true);
    const typed = submit(
      fixture.service,
      fixture.context,
      session.session.id,
      "evt_chinese_0001",
      { answerMode: "typed", answer: "完全不同的输入", result: "correct" }
    );
    assert.equal(typed.result.correct, true);
    assert.equal(typed.result.confidence, "self_reported");
    assert.equal(typed.result.independent, false);
    assert.equal(typed.result.nextStage, "GUIDED");
    assert.equal(typed.result.intervalDays, 1);
    assert.equal(typed.completed, true);
  } finally {
    fixture.repository.close();
  }
});

test("Agent 内部身份只能通过显式孩子归属创建会话，暂停与恢复可重放", () => {
  const fixture = createFixture();
  try {
    addEnglishWord(fixture.repository, fixture.student);
    const internalContext = createTenantContext({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      role: "service",
      source: "internal_service",
      capabilities: ["learning:read", "learning:write"]
    });
    const created = fixture.service.createSession(internalContext, {
      kind: "dictation",
      subject: "english",
      studentId: fixture.student.id
    });
    const paused = fixture.service.appendEvent(
      internalContext,
      created.session.id,
      {
        eventId: "evt_pause_0001",
        kind: "pause",
        studentId: fixture.student.id
      }
    );
    assert.equal(paused.session.status, "paused");
    assert.deepEqual(paused.allowedActions, ["resume", "end_session"]);

    const resumed = fixture.service.appendEvent(
      internalContext,
      created.session.id,
      {
        eventId: "evt_resume_0001",
        kind: "resume",
        studentId: fixture.student.id
      }
    );
    assert.equal(resumed.session.status, "active");
    assert.ok(resumed.allowedActions.includes("begin_grading"));
    assert.equal(resumed.allowedActions.includes("submit_answer"), false);
    const replay = fixture.service.appendEvent(
      internalContext,
      created.session.id,
      {
        eventId: "evt_resume_0001",
        kind: "resume",
        studentId: fixture.student.id
      }
    );
    assert.deepEqual(replay, resumed);

    const otherFamily = fixture.repository.createFamily({ name: "无权限家庭" });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "其他孩子",
      grade: 5
    });
    const forgedContext = createTenantContext({
      familyId: otherFamily.id,
      studentId: otherStudent.id,
      role: "service",
      source: "internal_service"
    });
    assert.throws(
      () => fixture.service.getSession(forgedContext, created.session.id),
      (error) => error instanceof LearningCoreError && error.status === 404
    );

    const sibling = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "同家庭另一个孩子",
      grade: 5
    });
    assert.throws(
      () =>
        fixture.service.appendEvent(
          internalContext,
          created.session.id,
          {
            eventId: "evt_sibling_scope_01",
            kind: "pause",
            studentId: sibling.id
          }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 403 &&
        error.code === "LEARNING_CHILD_SCOPE_MISMATCH"
    );
    assert.throws(
      () =>
        submit(
          fixture.service,
          internalContext,
          created.session.id,
          "evt_agent_review_01",
          {
            answerMode: "trusted_review",
            result: "correct",
            studentId: fixture.student.id
          }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_GRADING_REQUIRED"
    );
  } finally {
    fixture.repository.close();
  }
});

test("会话创建支持 requestId 幂等，事件标识按孩子隔离", () => {
  const fixture = createFixture();
  try {
    addMathMistake(fixture.repository, fixture.student);
    const first = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math",
      requestId: "req_math_0001"
    });
    const replay = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math",
      requestId: "req_math_0001"
    });
    assert.equal(replay.session.id, first.session.id);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_sessions WHERE request_id = ?"
        )
        .get("req_math_0001").count,
      1
    );

    addEnglishWord(fixture.repository, fixture.student);
    assert.throws(
      () =>
        fixture.service.createSession(fixture.context, {
          kind: "dictation",
          subject: "english",
          requestId: "req_math_0001"
        }),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_REQUEST_ID_CONFLICT"
    );

    const otherFamily = fixture.repository.createFamily({ name: "隔离家庭" });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "隔离孩子",
      grade: 5
    });
    const otherContext = createTenantContext({
      familyId: otherFamily.id,
      studentId: otherStudent.id,
      role: "guardian",
      source: "parent_session",
      userId: null
    });
    addMathMistake(fixture.repository, otherStudent);
    const otherSession = fixture.service.createSession(otherContext, {
      kind: "math",
      subject: "math",
      requestId: "req_math_0001"
    });
    assert.notEqual(otherSession.session.id, first.session.id);

    submit(
      fixture.service,
      fixture.context,
      first.session.id,
      "evt_same_across_tenants",
      { answer: "1" }
    );
    submit(
      fixture.service,
      otherContext,
      otherSession.session.id,
      "evt_same_across_tenants",
      { answer: "1" }
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_evidence WHERE event_id = ?"
        )
        .get("evt_same_across_tenants").count,
      2
    );

    const completable = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math",
      requestId: "req_complete_0001"
    });
    const completed = fixture.service.appendEvent(
      fixture.context,
      completable.session.id,
      {
        eventId: "evt_complete_0001",
        kind: "complete_session"
      }
    );
    assert.equal(completed.session.status, "completed");
    assert.equal(completed.task, null);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_tasks WHERE session_id = ? AND status = 'skipped'"
        )
        .get(completable.session.id).count,
      1
    );
  } finally {
    fixture.repository.close();
  }
});

test("家长复核标签不改写用户自评结果，也不再产生独立掌握证据", () => {
  const fixture = createFixture();
  try {
    addEnglishWord(fixture.repository, fixture.student, "friend");
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const revealed = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      { eventId: "evt_trusted_begin_grading_1", kind: "begin_grading" }
    );
    assert.equal(revealed.task.answerRevealed, true);
    const reviewed = submit(
      fixture.service,
      fixture.context,
      session.session.id,
      "evt_trusted_review_1",
      { answerMode: "trusted_review", result: "correct" }
    );
    assert.equal(reviewed.result.confidence, "self_reported");
    assert.equal(reviewed.result.independent, false);
    assert.equal(reviewed.result.nextStage, "GUIDED");
  } finally {
    fixture.repository.close();
  }
});

test("最后一项听写的“下一个”严格禁用，不用它伪装完成会话", () => {
  const fixture = createFixture();
  try {
    addEnglishWord(fixture.repository, fixture.student, "friend");
    addEnglishWord(fixture.repository, fixture.student, "apple");
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(session.allowedActions.includes("next_item"), true);
    assert.equal(session.allowedActions.includes("complete_session"), true);

    const second = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      { eventId: "evt_auto_finish_next_1", kind: "next_item" }
    );
    assert.equal(second.session.id, session.session.id);
    assert.equal(second.allowedActions.includes("next_item"), false);
    assert.equal(second.allowedActions.includes("complete_session"), true);
    assert.equal(second.isLastTask, true);

    assert.throws(
      () =>
        fixture.service.appendEvent(
          fixture.context,
          session.session.id,
          { eventId: "evt_auto_finish_next_2", kind: "next_item" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_NO_NEXT_ITEM"
    );
    assert.equal(
      fixture.service.getSession(fixture.context, session.session.id).session
        .status,
      "active"
    );
  } finally {
    fixture.repository.close();
  }
});
