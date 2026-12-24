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

test("英语听写从人工核对到修复键入再到延迟保持", () => {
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

    const selfReport = submit(
      fixture.service,
      fixture.context,
      first.session.id,
      "evt_dictation_0001",
      { answerMode: "manual_check", result: "incorrect" }
    );
    assert.equal(selfReport.result.correct, false);
    assert.equal(selfReport.result.confidence, "manual_check");
    assert.equal(selfReport.result.verification, "manual_check");
    assert.equal(selfReport.result.independent, false);
    assert.equal(selfReport.result.nextStage, "GUIDED");
    assert.equal(selfReport.result.intervalDays, 1);
    assert.equal(selfReport.task.taskKind, "dictation_repair");
    assert.match(selfReport.task.presentation.audioId, /^aud_/);
    const repairAudio = fixture.service.authorizeAudio(
      fixture.context,
      selfReport.task.presentation.audioId
    );
    assert.equal(repairAudio.term, "apple");

    const repair = submit(
      fixture.service,
      fixture.context,
      first.session.id,
      "evt_dictation_0002",
      { answerMode: "typed", answer: "APPLE" }
    );
    assert.equal(repair.result.confidence, "verified");
    assert.equal(repair.result.independent, true);
    assert.equal(repair.result.nextStage, "INDEPENDENT");
    assert.equal(repair.result.intervalDays, 3);
    assert.equal(repair.completed, true);

    fixture.setNow("2026-12-21T02:00:00.000Z");
    const retest = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(retest.task.taskKind, "dictation_retest");
    const retained = submit(
      fixture.service,
      fixture.context,
      retest.session.id,
      "evt_dictation_0003",
      { answerMode: "typed", answer: "apple" }
    );
    assert.equal(retained.result.previousStage, "INDEPENDENT");
    assert.equal(retained.result.nextStage, "RETAINED");
    assert.equal(retained.result.masteryReached, true);
    assert.equal(retained.result.intervalDays, 30);

    const mastery = fixture.service.listMastery(fixture.context);
    assert.equal(mastery.length, 1);
    assert.equal(mastery[0].stage, "RETAINED");
    assert.equal(mastery[0].nextReviewAt, "2027-01-20T02:00:00.000Z");
  } finally {
    fixture.repository.close();
  }
});

test("语文键入不被当成纸笔独立证据，且家庭间音频与会话彻底隔离", () => {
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

    const typed = submit(
      fixture.service,
      fixture.context,
      session.session.id,
      "evt_chinese_0001",
      { answerMode: "typed", answer: "朋友" }
    );
    assert.equal(typed.result.correct, true);
    assert.equal(typed.result.confidence, "manual_check");
    assert.equal(typed.result.verification, "manual_check");
    assert.equal(typed.result.independent, false);
    assert.equal(typed.result.nextStage, "GUIDED");
    assert.equal(typed.result.intervalDays, 1);
    assert.equal(typed.completed, true);
    assert.equal(typed.task, null);

    assert.throws(
      () =>
        fixture.service.appendEvent(
          fixture.context,
          session.session.id,
          {
            eventId: "evt_reveal_0001",
            kind: "reveal_answer"
          }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_SESSION_COMPLETED"
    );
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
    assert.ok(resumed.allowedActions.includes("submit_answer"));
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
        error.status === 400 &&
        error.code === "LEARNING_ANSWER_MODE_RETIRED"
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
    fixture.service.appendEvent(
      fixture.context,
      first.session.id,
      {
        eventId: "evt_close_first_0001",
        kind: "complete_session"
      }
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

test("新策略拒绝历史复核模式，已有 m1-v2.0 会话保持原语义", () => {
  const fixture = createFixture();
  try {
    addEnglishWord(fixture.repository, fixture.student, "friend");
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const rejected = () => submit(
      fixture.service,
      fixture.context,
      session.session.id,
      "evt_trusted_review_1",
      { answerMode: "trusted_review", result: "correct" }
    );
    assert.throws(
      rejected,
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 400 &&
        error.code === "LEARNING_ANSWER_MODE_RETIRED"
    );
    assert.throws(
      () =>
        submit(
          fixture.service,
          fixture.context,
          session.session.id,
          "evt_paper_review_1",
          { answerMode: "paper_self_check", result: "correct" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 400 &&
        error.code === "LEARNING_ANSWER_MODE_RETIRED"
    );

    fixture.repository.db
      .prepare("UPDATE learning_sessions SET policy_version = 'm1-v2.0' WHERE id = ?")
      .run(session.session.id);
    const reviewed = submit(
      fixture.service,
      fixture.context,
      session.session.id,
      "evt_trusted_review_2",
      { answerMode: "trusted_review", result: "correct" }
    );
    assert.equal(reviewed.result.confidence, "verified");
    assert.equal(reviewed.result.verification, "legacy_trusted_review");
    assert.equal(reviewed.result.independent, true);
    assert.equal(reviewed.result.nextStage, "INDEPENDENT");
    assert.equal(reviewed.result.policyVersion, "m1-v2.0");
  } finally {
    fixture.repository.close();
  }
});

test("最后一项听写收到“下一个”时自动完成并保留幂等结果", () => {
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

    const finished = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      { eventId: "evt_auto_finish_next_2", kind: "next_item" }
    );
    assert.equal(finished.session.status, "completed");
    assert.equal(finished.completed, true);
    assert.equal(finished.isLastTask, false);
    assert.equal(finished.task, null);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_tasks WHERE session_id = ? AND status = 'skipped'"
        )
        .get(session.session.id).count,
      2
    );

    const replayed = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      { eventId: "evt_auto_finish_next_2", kind: "next_item" }
    );
    assert.deepEqual(replayed, finished);
  } finally {
    fixture.repository.close();
  }
});
