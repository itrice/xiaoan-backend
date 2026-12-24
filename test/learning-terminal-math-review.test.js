import test from "node:test";
import assert from "node:assert/strict";
import { LearningCoreError } from "../src/learning/service.js";
import {
  addMathMistake,
  createLearningCoreFixture,
  seedDueReview,
  seedMastery,
  submit
} from "./helpers/learning-core-fixture.js";

function assertLearningError(fn, code) {
  assert.throws(
    fn,
    (error) =>
      error instanceof LearningCoreError &&
      error.status === 409 &&
      error.code === code
  );
}

test("内部数学会话只选择当前孩子已到期的数学错题，不回退诊断或题库", () => {
  const fixture = createLearningCoreFixture();
  try {
    const otherFamily = fixture.repository.createFamily({
      name: "其他家庭"
    });
    const otherFamilyStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "其他家庭孩子",
      grade: 5
    });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "同家庭另一个孩子",
      grade: 5
    });

    const otherFamilyQuestion = addMathMistake(fixture, {
      student: otherFamilyStudent,
      question: "其他家庭的题",
      knowledgePoint: "其他家庭知识点"
    });
    seedDueReview(fixture, {
      family: otherFamily,
      student: otherFamilyStudent,
      subject: "math",
      contentType: "mistake",
      contentId: otherFamilyQuestion,
      trackKey: "knowledge:其他家庭知识点",
      dueAt: "2026-12-15T00:00:00.000Z",
      status: "active"
    });

    const otherStudentQuestion = addMathMistake(fixture, {
      student: otherStudent,
      question: "另一个孩子的题",
      knowledgePoint: "另一个孩子知识点"
    });
    seedDueReview(fixture, {
      student: otherStudent,
      subject: "math",
      contentType: "mistake",
      contentId: otherStudentQuestion,
      trackKey: "knowledge:另一个孩子知识点",
      dueAt: "2026-12-16T00:00:00.000Z",
      status: "active"
    });

    const cancelledQuestion = addMathMistake(fixture, {
      question: "已取消复习项对应的题",
      knowledgePoint: "已取消知识点"
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: cancelledQuestion,
      trackKey: "knowledge:已取消知识点",
      dueAt: "2026-12-16T01:00:00.000Z",
      status: "cancelled"
    });

    const completedQuestion = addMathMistake(fixture, {
      question: "已完成复习项对应的题",
      knowledgePoint: "已完成知识点"
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: completedQuestion,
      trackKey: "knowledge:已完成知识点",
      dueAt: "2026-12-16T02:00:00.000Z",
      status: "completed"
    });

    const wrongSubjectQuestion = addMathMistake(fixture, {
      question: "学科不匹配的题",
      knowledgePoint: "学科不匹配知识点"
    });
    seedDueReview(fixture, {
      subject: "english",
      contentType: "mistake",
      contentId: wrongSubjectQuestion,
      trackKey: "knowledge:学科不匹配知识点",
      dueAt: "2026-12-16T03:00:00.000Z",
      status: "active"
    });

    const libraryQuestion = addMathMistake(fixture, {
      question: "只属于题库的题",
      knowledgePoint: "题库知识点"
    });
    fixture.repository.db
      .prepare(
        `INSERT INTO question_categories (
          question_id, category, source, created_at
        ) VALUES (?, 'library', 'user', ?)`
      )
      .run(libraryQuestion, "2026-12-01T00:00:00.000Z");
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: libraryQuestion,
      trackKey: "knowledge:题库知识点",
      dueAt: "2026-12-16T04:00:00.000Z",
      status: "active"
    });

    const staleTrackQuestion = addMathMistake(fixture, {
      question: "知识点变更后遗留的复习项",
      knowledgePoint: "新知识点"
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: staleTrackQuestion,
      trackKey: "knowledge:旧知识点",
      dueAt: "2026-12-16T05:00:00.000Z",
      status: "active"
    });

    const futureQuestion = addMathMistake(fixture, {
      question: "尚未到期复习的题",
      knowledgePoint: "未来复习知识点"
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: futureQuestion,
      trackKey: "knowledge:未来复习知识点",
      dueAt: "2026-12-19T00:00:00.000Z",
      status: "scheduled"
    });

    const eligibleQuestion = addMathMistake(fixture, {
      question: "5/8 + 3/8 等于多少？",
      correctAnswer: "1",
      knowledgePoint: "分数乘除法"
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: eligibleQuestion,
      trackKey: "knowledge:分数乘除法",
      dueAt: "2026-12-18T00:30:00.000Z",
      status: "active"
    });

    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "math",
      subject: "math",
      requestId: "terminal-math-eligible"
    });
    assert.equal(created.progress.total, 1);
    assert.equal(created.task.taskKind, "math_retention");
    assert.equal(created.task.phase, "retention");
    assert.equal(created.task.knowledgePoint, "分数乘除法");
    assert.equal(created.task.presentation.question, "5/8 + 3/8 等于多少？");
    assert.equal(created.isLastTask, true);

    const instance = fixture.repository.db
      .prepare(
        `SELECT track_key, content_type, content_id, due_at, status
         FROM learning_review_instances
         WHERE session_id = ?`
      )
      .get(created.session.id);
    assert.equal(instance.track_key, "knowledge:分数乘除法");
    assert.equal(instance.content_type, "mistake");
    assert.equal(instance.content_id, eligibleQuestion);
    assert.equal(instance.due_at, "2026-12-18T00:30:00.000Z");
    assert.equal(instance.status, "active");
  } finally {
    fixture.close();
  }
});

test("内部数学会话没有到期错题时返回明确冲突，浏览器诊断流程不变", () => {
  const fixture = createLearningCoreFixture();
  try {
    const questionId = addMathMistake(fixture, {
      question: "3/4 + 1/4 等于多少？",
      knowledgePoint: "同分母分数加法"
    });

    assertLearningError(
      () =>
        fixture.service.createSession(fixture.internalContext, {
          kind: "math",
          subject: "math",
          requestId: "terminal-math-no-review"
        }),
      "LEARNING_NO_DUE_MATH_REVIEW"
    );

    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: questionId,
      trackKey: "knowledge:同分母分数加法",
      dueAt: "2026-12-19T00:00:00.000Z"
    });
    assertLearningError(
      () =>
        fixture.service.createSession(fixture.internalContext, {
          kind: "math",
          subject: "math",
          requestId: "terminal-math-future-only"
        }),
      "LEARNING_NO_DUE_MATH_REVIEW"
    );

    const web = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math",
      requestId: "web-math-diagnostic"
    });
    assert.equal(web.task.taskKind, "math_independent");
    assert.equal(web.task.phase, "diagnostic");
    assert.equal(web.task.presentation.question, "3/4 + 1/4 等于多少？");
  } finally {
    fixture.close();
  }
});

test("数学到期错题完成时原子消费实例并推进下一次到期", () => {
  const fixture = createLearningCoreFixture();
  try {
    const questionId = addMathMistake(fixture, {
      question: "5/8 + 3/8 等于多少？",
      correctAnswer: "1",
      knowledgePoint: "分数乘除法"
    });
    const trackKey = "knowledge:分数乘除法";
    seedMastery(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: questionId,
      trackKey,
      stage: "INDEPENDENT",
      nextReviewAt: "2026-12-18T00:00:00.000Z",
      reviewCount: 2
    });
    seedDueReview(fixture, {
      subject: "math",
      contentType: "mistake",
      contentId: questionId,
      trackKey,
      dueAt: "2026-12-18T00:00:00.000Z",
      reviewCount: 2,
      status: "active"
    });

    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "math",
      subject: "math",
      requestId: "terminal-math-lifecycle"
    });
    assert.equal(created.task.taskKind, "math_retention");
    assert.equal(created.task.phase, "retention");

    assertLearningError(
      () =>
        fixture.service.createSession(fixture.internalContext, {
          kind: "math",
          subject: "math",
          requestId: "terminal-math-active-track"
        }),
      "LEARNING_NO_DUE_MATH_REVIEW"
    );

    const eventId = "evt_terminal_math_review_0001";
    const completed = submit(
      fixture,
      fixture.internalContext,
      created.session.id,
      eventId,
      { answer: "1" }
    );
    assert.equal(completed.completed, true);
    assert.equal(completed.result.correct, true);
    assert.equal(completed.result.previousStage, "INDEPENDENT");
    assert.equal(completed.result.nextStage, "INDEPENDENT");
    assert.equal(completed.result.intervalDays, 7);
    assert.ok(
      Date.parse(completed.result.nextReviewAt) >
        Date.parse("2026-12-18T02:00:00.000Z")
    );

    const instance = fixture.repository.db
      .prepare(
        `SELECT status, consumed_event_id, consumed_at, next_due_at
         FROM learning_review_instances
         WHERE session_id = ? AND task_id = ?`
      )
      .get(created.session.id, created.task.id);
    assert.equal(instance.status, "consumed");
    assert.equal(instance.consumed_event_id, eventId);
    assert.equal(instance.consumed_at, "2026-12-18T02:00:00.000Z");
    assert.equal(instance.next_due_at, completed.result.nextReviewAt);

    const review = fixture.repository.db
      .prepare(
        `SELECT due_at, interval_days, review_count, status
         FROM learning_review_items
         WHERE student_id = ? AND subject = 'math' AND track_key = ?`
      )
      .get(fixture.student.id, trackKey);
    assert.equal(review.due_at, completed.result.nextReviewAt);
    assert.equal(review.interval_days, 7);
    assert.equal(review.review_count, 3);
    assert.equal(review.status, "scheduled");

    assertLearningError(
      () =>
        fixture.service.createSession(fixture.internalContext, {
          kind: "math",
          subject: "math",
          requestId: "terminal-math-after-review"
        }),
      "LEARNING_NO_DUE_MATH_REVIEW"
    );

    const replay = submit(
      fixture,
      fixture.internalContext,
      created.session.id,
      eventId,
      { answer: "1" }
    );
    assert.deepEqual(replay, completed);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_evidence")
        .get().count,
      1
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_review_instances")
        .get().count,
      1
    );
  } finally {
    fixture.close();
  }
});
