import test from "node:test";
import assert from "node:assert/strict";
import { LearningCoreError } from "../src/learning/service.js";
import {
  addEnglishWord,
  createLearningCoreFixture,
  seedDueReview,
  seedMastery,
  submit
} from "./helpers/learning-core-fixture.js";

function trackForWord(subject, termId) {
  return `vocab:${subject}:${termId}`;
}

function prepareDelayedReview(fixture, word = "apple") {
  const content = addEnglishWord(fixture, { word });
  const trackKey = trackForWord("english", content.termId);
  seedMastery(fixture, {
    subject: "english",
    contentType: "vocabulary",
    contentId: content.itemId,
    trackKey,
    stage: "INDEPENDENT",
    nextReviewAt: "2026-12-18T00:00:00.000Z",
    reviewCount: 2
  });
  seedDueReview(fixture, {
    subject: "english",
    contentId: content.itemId,
    trackKey
  });
  return content;
}

test("学生与家长提交同一 manual_check 时结论和调度一致，实际操作者只进入审计字段", () => {
  const runs = ["parent", "student"].map((operator) => {
    const fixture = createLearningCoreFixture();
    try {
      prepareDelayedReview(fixture);
      const context =
        operator === "parent"
          ? fixture.context
          : fixture.internalContext;
      const created = fixture.service.createSession(context, {
        kind: "dictation",
        subject: "english"
      });
      const result = submit(
        fixture,
        context,
        created.session.id,
        `evt_operator_${operator}`,
        {
          answerMode: "manual_check",
          result: "correct",
          operatorRole: operator === "parent" ? "student" : "parent"
        }
      );
      const record = fixture.repository.db
        .prepare(
          `SELECT result, confidence, previous_stage, next_stage,
                  interval_days, policy_version, operator_role,
                  operator_user_id, verification
           FROM learning_submitted_records`
        )
        .get();
      const mastery = fixture.repository.db
        .prepare(
          `SELECT stage, next_review_at, policy_version
           FROM learning_mastery`
        )
        .get();
      const review = fixture.repository.db
        .prepare("SELECT due_at, interval_days FROM learning_review_items")
        .get();
      return {
        operator,
        result,
        record,
        mastery,
        review
      };
    } finally {
      fixture.close();
    }
  });

  const [parent, student] = runs;
  assert.equal(parent.result.result.confidence, "manual_check");
  assert.equal(parent.result.result.verification, "manual_check");
  assert.equal(parent.result.result.previousStage, "INDEPENDENT");
  assert.equal(parent.result.result.nextStage, "RETAINED");
  assert.equal(parent.result.result.intervalDays, 30);
  assert.equal(parent.result.result.nextReviewAt, student.result.result.nextReviewAt);
  assert.equal(parent.result.result.nextStage, student.result.result.nextStage);
  assert.equal(parent.record.result, student.record.result);
  assert.equal(parent.record.confidence, student.record.confidence);
  assert.equal(parent.record.previous_stage, student.record.previous_stage);
  assert.equal(parent.record.next_stage, student.record.next_stage);
  assert.equal(parent.record.interval_days, student.record.interval_days);
  assert.equal(parent.record.policy_version, "m1-v3.0");
  assert.equal(student.record.policy_version, "m1-v3.0");
  assert.equal(parent.record.verification, "manual_check");
  assert.equal(student.record.verification, "manual_check");
  assert.equal(parent.record.operator_role, "parent");
  assert.equal(parent.record.operator_user_id, 42);
  assert.equal(student.record.operator_role, "student");
  assert.equal(student.record.operator_user_id, null);
  assert.equal(parent.mastery.stage, student.mastery.stage);
  assert.equal(parent.mastery.next_review_at, student.mastery.next_review_at);
  assert.equal(parent.review.due_at, student.review.due_at);
  assert.equal(parent.review.interval_days, student.review.interval_days);
});

test("人工核对使用提示或协助时会降权，不能按延迟保持推进", () => {
  const fixture = createLearningCoreFixture();
  try {
    prepareDelayedReview(fixture);
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    fixture.service.appendEvent(fixture.context, created.session.id, {
      eventId: "evt_manual_hint_0001",
      kind: "request_hint"
    });
    const result = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_manual_hint_submit",
      {
        answerMode: "manual_check",
        result: "correct",
        assistance: "prompt"
      }
    );
    assert.equal(result.result.previousStage, "INDEPENDENT");
    assert.equal(result.result.nextStage, "GUIDED");
    assert.equal(result.result.intervalDays, 1);
    const record = fixture.repository.db
      .prepare(
        `SELECT hint_used, hint_level, assistance, confidence
         FROM learning_submitted_records`
      )
      .get();
    assert.equal(record.hint_used, 1);
    assert.equal(record.hint_level, 1);
    assert.equal(record.assistance, "prompt");
    assert.equal(record.confidence, "self_reported");
  } finally {
    fixture.close();
  }
});

test("到期复习正确后在原事务消费实例、移出当天队列并写入下一次到期", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T15:59:00.000Z"
  });
  try {
    const content = addEnglishWord(fixture);
    const trackKey = trackForWord("english", content.termId);
    seedDueReview(fixture, {
      subject: "english",
      contentId: content.itemId,
      trackKey
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(created.task.taskKind, "dictation_retest");
    const result = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_review_correct_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(result.result.nextStage, "GUIDED");
    assert.equal(result.result.intervalDays, 1);
    assert.equal(result.result.nextReviewAt, "2026-12-19T15:59:00.000Z");
    assert.equal(result.completed, true);

    const instance = fixture.repository.db
      .prepare(
        `SELECT status, consumed_event_id, next_due_at, consumed_at
         FROM learning_review_instances`
      )
      .get();
    assert.equal(instance.status, "consumed");
    assert.equal(instance.consumed_event_id, "evt_review_correct_0001");
    assert.equal(instance.next_due_at, result.result.nextReviewAt);
    assert.equal(instance.consumed_at, "2026-12-18T15:59:00.000Z");

    const review = fixture.repository.db
      .prepare("SELECT due_at, interval_days FROM learning_review_items")
      .get();
    assert.equal(review.due_at, result.result.nextReviewAt);
    assert.equal(review.interval_days, 1);

    const record = fixture.repository.db
      .prepare(
        `SELECT learning_date, time_zone, result, source_event_id,
                snapshot_status
         FROM learning_submitted_records`
      )
      .get();
    assert.equal(record.learning_date, "2026-12-18");
    assert.equal(record.time_zone, "Asia/Shanghai");
    assert.equal(record.result, "correct");
    assert.equal(record.snapshot_status, "available");

    assert.throws(
      () =>
        fixture.service.createSession(fixture.context, {
          kind: "dictation",
          subject: "english"
        }),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_NO_CONTENT"
    );

    const replay = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_review_correct_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.deepEqual(replay, result);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_evidence")
        .get().count,
      1
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_submitted_records")
        .get().count,
      1
    );
    assert.throws(
      () =>
        submit(
          fixture,
          fixture.context,
          created.session.id,
          "evt_review_duplicate_0002",
          { answerMode: "manual_check", result: "correct" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_SESSION_COMPLETED"
    );

    fixture.setNow("2026-12-19T15:59:00.000Z");
    const nextDay = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(nextDay.task.taskKind, "dictation_retest");
  } finally {
    fixture.close();
  }
});

test("到期复习错误也消费旧实例，错词订正不会在当前会话无限循环", () => {
  const fixture = createLearningCoreFixture();
  try {
    const content = addEnglishWord(fixture);
    const trackKey = trackForWord("english", content.termId);
    seedDueReview(fixture, {
      subject: "english",
      contentId: content.itemId,
      trackKey
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const wrong = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_review_wrong_0001",
      { answerMode: "manual_check", result: "incorrect" }
    );
    assert.equal(wrong.task.taskKind, "dictation_repair");
    assert.equal(wrong.completed, false);
    const consumed = fixture.repository.db
      .prepare(
        `SELECT status, consumed_event_id, next_due_at
         FROM learning_review_instances`
      )
      .get();
    assert.equal(consumed.status, "consumed");
    assert.equal(consumed.consumed_event_id, "evt_review_wrong_0001");
    assert.equal(consumed.next_due_at, wrong.result.nextReviewAt);

    const repairWrong = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_review_wrong_0002",
      { answerMode: "manual_check", result: "incorrect" }
    );
    assert.equal(repairWrong.completed, true);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_tasks
           WHERE session_id = ? AND task_kind = 'dictation_repair'`
        )
        .get(created.session.id).count,
      1
    );

    fixture.repository.db
      .prepare(
        "UPDATE learning_review_items SET due_at = ? WHERE content_id = ?"
      )
      .run("2026-12-18T00:00:00.000Z", content.itemId);
    const next = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(next.task.taskKind, "dictation_retest");
    assert.equal(next.dictationPlan.planned.total, 1);
    assert.equal(next.dictationPlan.planned.dueReview, 1);
    assert.equal(next.dictationPlan.planned.recentErrors, 0);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_tasks WHERE session_id = ?"
        )
        .get(next.session.id).count,
      1
    );
  } finally {
    fixture.close();
  }
});

test("已提交记录写入失败时，证据、掌握、复习实例、任务和回执在同一事务回滚", () => {
  const fixture = createLearningCoreFixture();
  try {
    prepareDelayedReview(fixture);
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const before = {
      mastery: fixture.repository.db
        .prepare(
          "SELECT stage, review_count, next_review_at FROM learning_mastery"
        )
        .get(),
      review: fixture.repository.db
        .prepare(
          "SELECT due_at, interval_days, review_count, status FROM learning_review_items"
        )
        .get(),
      task: fixture.repository.db
        .prepare(
          "SELECT status, attempts_count, completed_at FROM learning_tasks"
        )
        .get(),
      snapshots: fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_task_snapshots")
        .get().count
    };
    fixture.repository.db.exec(`
      CREATE TRIGGER inject_daily_record_failure
      BEFORE INSERT ON learning_submitted_records
      BEGIN
        SELECT RAISE(ABORT, 'injected daily record failure');
      END;
    `);
    try {
      assert.throws(
        () =>
          submit(
            fixture,
            fixture.context,
            created.session.id,
            "evt_atomic_rollback_0001",
            { answerMode: "manual_check", result: "correct" }
          ),
        /injected daily record failure/
      );
    } finally {
      fixture.repository.db.exec(
        "DROP TRIGGER IF EXISTS inject_daily_record_failure"
      );
    }
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_evidence")
        .get().count,
      0
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_submitted_records")
        .get().count,
      0
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_event_receipts")
        .get().count,
      0
    );
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          "SELECT stage, review_count, next_review_at FROM learning_mastery"
        )
        .get(),
      before.mastery
    );
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          "SELECT due_at, interval_days, review_count, status FROM learning_review_items"
        )
        .get(),
      before.review
    );
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          "SELECT status, attempts_count, completed_at FROM learning_tasks"
        )
        .get(),
      before.task
    );
    const instance = fixture.repository.db
      .prepare(
        "SELECT status, consumed_at, consumed_event_id, next_due_at FROM learning_review_instances"
      )
      .get();
    assert.equal(instance.status, "active");
    assert.equal(instance.consumed_at, null);
    assert.equal(instance.consumed_event_id, null);
    assert.equal(instance.next_due_at, null);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_task_snapshots")
        .get().count,
      before.snapshots
    );

    const success = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_atomic_rollback_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(success.result.nextStage, "RETAINED");
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_submitted_records")
        .get().count,
      1
    );
  } finally {
    fixture.close();
  }
});

test("听写到达时间上限时先保存本轮提交，已消费实例保持消费，其余实例取消", () => {
  const fixture = createLearningCoreFixture();
  try {
    const first = addEnglishWord(fixture, { word: "apple" });
    const second = addEnglishWord(fixture, { word: "banana" });
    for (const [content, subject] of [
      [first, "apple"],
      [second, "banana"]
    ]) {
      void subject;
      seedDueReview(fixture, {
        subject: "english",
        contentId: content.itemId,
        trackKey: trackForWord("english", content.termId)
      });
    }
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 300
    });
    assert.equal(created.progress.total, 2);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_review_instances WHERE status = 'active'"
        )
        .get().count,
      2
    );
    fixture.advanceMs(301_000);
    const result = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_time_limit_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(result.completed, true);
    assert.equal(result.session.status, "completed");
    assert.equal(result.session.completionReason, "time_limit");

    const instances = fixture.repository.db
      .prepare(
        `SELECT task_id, status, consumed_event_id, next_due_at
         FROM learning_review_instances
         ORDER BY task_id`
      )
      .all();
    assert.equal(instances.length, 2);
    const consumed = instances.find(
      (instance) => instance.task_id === created.task.id
    );
    const cancelled = instances.find(
      (instance) => instance.task_id !== created.task.id
    );
    assert.equal(consumed.status, "consumed");
    assert.equal(consumed.consumed_event_id, "evt_time_limit_0001");
    assert.equal(consumed.next_due_at, result.result.nextReviewAt);
    assert.equal(cancelled.status, "cancelled");

    const tasks = fixture.repository.db
      .prepare("SELECT status FROM learning_tasks ORDER BY position")
      .all();
    assert.deepEqual(tasks.map((task) => task.status), [
      "completed",
      "skipped"
    ]);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM learning_submitted_records")
        .get().count,
      1
    );
  } finally {
    fixture.close();
  }
});
