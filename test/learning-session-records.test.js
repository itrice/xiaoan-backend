import test from "node:test";
import assert from "node:assert/strict";
import { createDailyLearningDetailService } from "../src/learning/daily-detail.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import {
  addChineseWord,
  addEnglishWord,
  createLearningCoreFixture,
  seedDueReview,
  submit
} from "./helpers/learning-core-fixture.js";

const DAY = "2026-12-18";
const CURSOR_SECRET = "learning-session-record-cursor-secret-2026";

function assertCoreError(error, { status, code }) {
  return (
    error instanceof Error &&
    error.status === status &&
    error.code === code
  );
}

function parentContext(familyId, studentId, userId = 42) {
  return createTenantContext({
    familyId,
    studentId,
    role: "guardian",
    source: "parent_session",
    userId
  });
}

function addEnglishWords(fixture, entries) {
  return entries.map(([word, meaning]) =>
    addEnglishWord(fixture, { word, meaning })
  );
}

function sessionTasks(fixture, sessionId) {
  return fixture.repository.db
    .prepare(
      `SELECT id, position, task_kind, content_id, status, presented_at
       FROM learning_tasks
       WHERE session_id = ?
       ORDER BY position ASC, id ASC`
    )
    .all(sessionId);
}

function recordForSession(fixture, sessionId) {
  return fixture.repository.db
    .prepare(
      `SELECT session_id, source, status, learning_date, time_zone,
              terminal_completed_at, completed_at
       FROM learning_session_records
       WHERE session_id = ?`
    )
    .get(sessionId);
}

function recordItemRows(fixture, sessionId) {
  return fixture.repository.db
    .prepare(
      `SELECT task_id, position, result, verification, answer_mode,
              operator_role, error_category, submitted_record_id
       FROM learning_session_record_items
       WHERE session_id = ?
       ORDER BY position ASC, task_id ASC`
    )
    .all(sessionId);
}

function tableCount(fixture, table, where = "1 = 1", parameters = []) {
  return Number(
    fixture.repository.db
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
      .get(...parameters).count || 0
  );
}

function completeTerminalSession(fixture, sessionId, eventId) {
  return fixture.service.appendEvent(fixture.internalContext, sessionId, {
    eventId,
    kind: "complete_session"
  });
}

function createDailyService(fixture, now = "2026-12-18T02:10:00.000Z") {
  return createDailyLearningDetailService({
    repository: fixture.repository,
    clock: () => new Date(now),
    cursorSecret: CURSOR_SECRET
  });
}

test("Web 听写在最后一项提交后形成唯一 completed 场次记录", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWords(fixture, [
      ["alpha", "甲"],
      ["bravo", "乙"]
    ]);
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const tasks = sessionTasks(fixture, created.session.id);
    assert.equal(tasks.length, 2);

    const first = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_web_record_first_01",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(first.completed, false);
    assert.equal(tableCount(fixture, "learning_session_records"), 0);

    const second = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_web_record_second_1",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(second.completed, true);

    const rows = fixture.repository.db
      .prepare(
        `SELECT session_id, source, status, learning_date, time_zone
         FROM learning_session_records`
      )
      .all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].session_id, created.session.id);
    assert.equal(rows[0].source, "web");
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].learning_date, DAY);
    assert.equal(rows[0].time_zone, "Asia/Shanghai");
    assert.deepEqual(
      recordItemRows(fixture, created.session.id).map((row) => row.result),
      ["correct", "correct"]
    );

    const replay = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_web_record_second_1",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(replay.completed, true);
    assert.equal(tableCount(fixture, "learning_session_records"), 1);
    assert.equal(
      tableCount(fixture, "learning_session_record_items"),
      2
    );
  } finally {
    fixture.close();
  }
});

test("旧字词复习接口响应保持兼容并原子映射 Web completed 场次", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const english = addEnglishWord(fixture, {
      word: "legacy",
      meaning: "旧接口"
    });
    const first = fixture.service.submitLegacyVocabReviews(
      fixture.context,
      {
        studentId: fixture.student.id,
        reviews: [{ itemId: english.itemId, result: "correct" }]
      }
    );
    assert.deepEqual(Object.keys(first), ["updated"]);
    assert.equal(first.updated.length, 1);
    assert.equal(tableCount(fixture, "learning_session_records"), 1);
    assert.equal(tableCount(fixture, "learning_session_record_items"), 1);
    const listed = fixture.service.listRecordSessions(fixture.context);
    assert.equal(listed.records.length, 1);
    assert.equal(listed.records[0].source, "web");
    assert.equal(listed.records[0].status, "completed");
    const detail = fixture.service.getRecordSession(
      fixture.context,
      listed.records[0].sessionId
    );
    assert.equal(detail.record.items[0].result, "correct");
    assert.equal(detail.record.items[0].verification, "manual_check");
    assert.equal(detail.record.items[0].operatorRole, "parent");
    assert.equal(
      tableCount(fixture, "vocab_review_events"),
      1
    );

    const secondEnglish = addEnglishWord(fixture, {
      word: "legacy2",
      meaning: "旧接口二"
    });
    const chinese = addChineseWord(fixture, {
      word: "朋友",
      meaning: "彼此有交情的人"
    });
    const beforeItems = fixture.repository.db
      .prepare(
        `SELECT id, interval_index, last_reviewed_at
         FROM vocab_items
         WHERE id IN (?, ?)
         ORDER BY id`
      )
      .all(secondEnglish.itemId, chinese.itemId);
    assert.throws(
      () =>
        fixture.service.submitLegacyVocabReviews(fixture.context, {
          studentId: fixture.student.id,
          reviews: [
            { itemId: secondEnglish.itemId, result: "correct" },
            { itemId: chinese.itemId, result: "correct" }
          ]
        }),
      (error) =>
        assertCoreError(error, {
          status: 400,
          code: "LEARNING_RECORD_SUBJECT_MIXED"
        })
    );
    assert.equal(tableCount(fixture, "vocab_review_events"), 1);
    assert.equal(tableCount(fixture, "learning_session_records"), 1);
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          `SELECT id, interval_index, last_reviewed_at
           FROM vocab_items
           WHERE id IN (?, ?)
           ORDER BY id`
        )
        .all(secondEnglish.itemId, chinese.itemId),
      beforeItems
    );

    assert.throws(
      () =>
        fixture.service.submitLegacyVocabReviews(fixture.context, {
          studentId: fixture.student.id,
          reviews: [
            { itemId: english.itemId, result: "correct" },
            { itemId: english.itemId, result: "incorrect" }
          ]
        }),
      (error) =>
        assertCoreError(error, {
          status: 400,
          code: "VOCAB_REVIEW_ITEM_DUPLICATE"
        })
    );
    assert.equal(tableCount(fixture, "vocab_review_events"), 1);
    assert.equal(tableCount(fixture, "learning_session_records"), 1);
  } finally {
    fixture.close();
  }
});

test("ESP32 complete_session 固化已呈现前缀，待核对不进入每日明细", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWords(fixture, [
      ["alpha", "甲"],
      ["bravo", "乙"],
      ["charlie", "丙"]
    ]);
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    const tasks = sessionTasks(fixture, created.session.id);
    assert.equal(tasks.length, 3);
    assert.ok(tasks[0].presented_at);
    assert.equal(tasks[1].presented_at, null);
    assert.equal(tasks[2].presented_at, null);

    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_complete_01"
    );
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_complete_01"
    );

    const pending = fixture.service.listRecordSessions(fixture.context, {
      status: "pending_verification"
    });
    assert.equal(pending.pendingVerificationCount, 1);
    assert.equal(pending.records.length, 1);
    assert.equal(pending.records[0].source, "esp32_terminal");
    assert.equal(pending.records[0].status, "pending_verification");
    assert.equal(pending.records[0].summary.total, 1);
    assert.equal(pending.records[0].summary.pending, 1);
    assert.equal(
      fixture.service.listRecordSessions(fixture.context, {
        status: "completed"
      }).records.length,
      0
    );
    const detail = fixture.service.getRecordSession(
      fixture.context,
      created.session.id
    );
    assert.equal(detail.record.items.length, 1);
    assert.equal(detail.record.items[0].taskId, tasks[0].id);
    assert.equal(detail.record.items[0].result, null);
    assert.equal(tableCount(fixture, "learning_session_records"), 1);

    const daily = createDailyService(fixture).list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(daily.summary.recordCount, 0);
    assert.equal(daily.summary.sessionCount, 0);
    assert.equal(
      JSON.stringify({
        pending,
        detail,
        daily
      }).includes("expectedAnswer"),
      false
    );
  } finally {
    fixture.close();
  }
});

test("Web 会话入口不能冒充内部服务完成 ESP32 场次", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWord(fixture, {
      word: "sourceguard",
      meaning: "来源隔离"
    });
    const created = fixture.service.createSession(
      fixture.internalContext,
      { kind: "dictation", subject: "english" }
    );
    assert.throws(
      () =>
        fixture.service.appendEvent(
          fixture.context,
          created.session.id,
          {
            eventId: "evt_web_forged_terminal_01",
            kind: "complete_session"
          }
        ),
      (error) =>
        assertCoreError(error, {
          status: 403,
          code: "LEARNING_SESSION_SOURCE_FORBIDDEN"
        })
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT status FROM learning_sessions WHERE id = ?")
        .get(created.session.id).status,
      "active"
    );
    assert.equal(tableCount(fixture, "learning_session_records"), 0);
  } finally {
    fixture.close();
  }
});

test("next_item 与时间上限只纳入已经呈现的任务", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWords(fixture, [
      ["alpha", "甲"],
      ["bravo", "乙"],
      ["charlie", "丙"]
    ]);
    const navigated = fixture.service.createSession(
      fixture.internalContext,
      {
        kind: "dictation",
        subject: "english",
        timeBudgetSeconds: 300
      }
    );
    const tasks = sessionTasks(fixture, navigated.session.id);
    fixture.service.appendEvent(
      fixture.internalContext,
      navigated.session.id,
      {
        eventId: "evt_terminal_next_one_1",
        kind: "next_item"
      }
    );
    completeTerminalSession(
      fixture,
      navigated.session.id,
      "evt_terminal_nav_done_1"
    );
    const navigatedRows = recordItemRows(
      fixture,
      navigated.session.id
    );
    assert.deepEqual(
      navigatedRows.map((row) => row.task_id),
      [tasks[0].id, tasks[1].id]
    );
    assert.equal(navigatedRows.length, 2);

    fixture.setNow("2026-12-18T02:05:01.000Z");
    const limited = fixture.service.createSession(
      fixture.internalContext,
      {
        kind: "dictation",
        subject: "english",
        timeBudgetSeconds: 300
      }
    );
    const limitedTasks = sessionTasks(fixture, limited.session.id);
    fixture.setNow("2026-12-18T02:10:02.000Z");
    const settled = fixture.service.getSession(
      fixture.internalContext,
      limited.session.id
    );
    assert.equal(settled.session.status, "completed");
    assert.equal(settled.session.completionReason, "time_limit");
    const limitedRows = recordItemRows(fixture, limited.session.id);
    assert.equal(limitedRows.length, 1);
    assert.equal(limitedRows[0].task_id, limitedTasks[0].id);
    assert.equal(recordForSession(fixture, limited.session.id).status, "pending_verification");
  } finally {
    fixture.close();
  }
});

test("核对支持部分判断，unchecked 不写证据/掌握/调度并体现在每日明细", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const words = addEnglishWords(fixture, [
      ["alphax", "秘密含义甲"],
      ["bravox", "秘密含义乙"],
      ["charlix", "秘密含义丙"]
    ]);
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    for (const eventId of [
      "evt_terminal_advance_01",
      "evt_terminal_advance_02"
    ]) {
      fixture.service.appendEvent(
        fixture.internalContext,
        created.session.id,
        { eventId, kind: "next_item" }
      );
    }
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_partial_done"
    );
    const tasks = sessionTasks(fixture, created.session.id);
    assert.equal(tasks.length, 3);

    fixture.setNow("2026-12-18T02:00:01.000Z");
    const verified = fixture.service.verifyRecordSession(
      fixture.context,
      created.session.id,
      {
        eventId: "evt_verify_partial_0001",
        items: [
          { taskId: tasks[0].id, result: "correct" },
          {
            taskId: tasks[1].id,
            result: "incorrect",
            errorCategory: "sound_spelling"
          },
          { taskId: tasks[2].id, result: "unchecked" }
        ]
      }
    );
    assert.deepEqual(verified.record.summary, {
      total: 3,
      judged: 2,
      correct: 1,
      incorrect: 1,
      unchecked: 1,
      pending: 0
    });
    const [correctItem, incorrectItem, uncheckedItem] =
      verified.record.items;
    assert.equal(correctItem.verification, "manual_check");
    assert.equal(correctItem.answerMode, "manual_check");
    assert.equal(correctItem.operatorRole, "parent");
    assert.equal(incorrectItem.errorCategory, "sound_spelling");
    assert.equal(uncheckedItem.result, "unchecked");
    assert.equal(uncheckedItem.verification, null);
    assert.equal(uncheckedItem.answerMode, "unchecked");
    assert.equal(uncheckedItem.operatorRole, null);
    assert.equal(uncheckedItem.errorCategory, null);
    assert.ok(uncheckedItem.submittedAt);

    assert.equal(tableCount(fixture, "learning_evidence"), 2);
    assert.equal(tableCount(fixture, "learning_submitted_records"), 2);
    assert.equal(tableCount(fixture, "learning_mastery"), 2);
    assert.equal(tableCount(fixture, "learning_review_items"), 2);
    const uncheckedContentId = words[2].itemId;
    assert.equal(
      tableCount(
        fixture,
        "learning_evidence",
        "content_id = ? AND content_type = 'vocabulary'",
        [uncheckedContentId]
      ),
      0
    );
    assert.equal(
      tableCount(
        fixture,
        "learning_mastery",
        "content_id = ? AND content_type = 'vocabulary'",
        [uncheckedContentId]
      ),
      0
    );
    assert.equal(
      tableCount(
        fixture,
        "learning_review_items",
        "content_id = ? AND content_type = 'vocabulary'",
        [uncheckedContentId]
      ),
      0
    );

    const daily = createDailyService(fixture).list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(daily.summary.recordCount, 3);
    assert.equal(daily.summary.sessionCount, 1);
    assert.deepEqual(daily.summary.subjects, [
      {
        subject: "english",
        correct: 1,
        incorrect: 1,
        unchecked: 1
      }
    ]);
    const records = daily.sections[0].sessions[0].records;
    assert.deepEqual(
      records.map((record) => record.result),
      ["correct", "incorrect", "unchecked"]
    );
    const dailyUnchecked = records[2];
    assert.equal(dailyUnchecked.verification, null);
    assert.equal(dailyUnchecked.answerMode, "unchecked");
    assert.equal(dailyUnchecked.operatorRole, null);
    assert.equal(dailyUnchecked.capturedAnswer, null);

    const audit = fixture.repository
      .listAuditEvents(fixture.family.id, { limit: 200 })
      .filter(
        (event) => event.action === "learning.session_record.verified"
      );
    assert.equal(audit.length, 1);
    assert.deepEqual(audit[0].after, {
      sessionId: created.session.id,
      status: "completed",
      judged: 2,
      unchecked: 1
    });
    const serializedAudit = JSON.stringify(audit);
    for (const sensitive of [
      "alphax",
      "bravox",
      "charlix",
      "秘密含义甲",
      "expectedAnswer"
    ]) {
      assert.equal(
        serializedAudit.includes(sensitive),
        false,
        `审计泄露了 ${sensitive}`
      );
    }
  } finally {
    fixture.close();
  }
});

test("未核对的新词保持未学并在后续新词场次再次出现", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const word = addEnglishWord(fixture, {
      word: "fresh",
      meaning: "新的"
    });
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_fresh_done1"
    );
    fixture.service.verifyRecordSession(fixture.context, created.session.id, {
      eventId: "evt_verify_fresh_0001",
      items: [{ taskId: created.task.id, result: "unchecked" }]
    });

    for (const table of [
      "learning_evidence",
      "learning_submitted_records",
      "learning_mastery",
      "learning_review_items",
      "learning_review_instances"
    ]) {
      assert.equal(tableCount(fixture, table), 0, `${table} 不应写入`);
    }
    const next = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(next.task.taskKind, "dictation_new");
    const nextTask = fixture.repository.db
      .prepare("SELECT task_kind, content_id FROM learning_tasks WHERE id = ?")
      .get(next.task.id);
    assert.equal(nextTask.task_kind, "dictation_new");
    assert.equal(Number(nextTask.content_id), word.itemId);
  } finally {
    fixture.close();
  }
});

test("未核对复习保留原实例和到期，正确复习消费并安排到后续自然日", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const good = addEnglishWord(fixture, {
      word: "reviewok",
      meaning: "复习正确"
    });
    const skipped = addEnglishWord(fixture, {
      word: "reviewskip",
      meaning: "复习未核对"
    });
    const originalDue = "2026-12-18T00:00:00.000Z";
    seedDueReview(fixture, {
      subject: "english",
      contentId: good.itemId,
      trackKey: `vocab:english:${good.termId}`,
      dueAt: originalDue
    });
    seedDueReview(fixture, {
      subject: "english",
      contentId: skipped.itemId,
      trackKey: `vocab:english:${skipped.termId}`,
      dueAt: originalDue
    });
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    const instancesBefore = fixture.repository.db
      .prepare(
        `SELECT id, content_id, status, due_at, next_due_at
         FROM learning_review_instances
         ORDER BY content_id`
      )
      .all();
    const goodInstanceBefore = instancesBefore.find(
      (row) => Number(row.content_id) === good.itemId
    );
    const skippedInstanceBefore = instancesBefore.find(
      (row) => Number(row.content_id) === skipped.itemId
    );
    assert.ok(goodInstanceBefore);
    assert.ok(skippedInstanceBefore);
    fixture.service.appendEvent(
      fixture.internalContext,
      created.session.id,
      {
        eventId: "evt_terminal_review_next1",
        kind: "next_item"
      }
    );
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_review_done1"
    );
    const tasks = sessionTasks(fixture, created.session.id).filter(
      (task) =>
        Number(task.content_id) === good.itemId ||
        Number(task.content_id) === skipped.itemId
    );
    assert.equal(tasks.length, 2);
    const goodTask = tasks.find(
      (task) => Number(task.content_id) === good.itemId
    );
    const skippedTask = tasks.find(
      (task) => Number(task.content_id) === skipped.itemId
    );
    fixture.setNow("2026-12-18T02:00:02.000Z");
    const verified = fixture.service.verifyRecordSession(
      fixture.context,
      created.session.id,
      {
        eventId: "evt_verify_review_mix_1",
        items: [
          { taskId: goodTask.id, result: "correct" },
          { taskId: skippedTask.id, result: "unchecked" }
        ]
      }
    );
    assert.equal(verified.record.status, "completed");
    assert.equal(verified.record.summary.correct, 1);
    assert.equal(verified.record.summary.unchecked, 1);

    const goodInstanceAfter = fixture.repository.db
      .prepare(
        `SELECT id, status, due_at, next_due_at, consumed_at
         FROM learning_review_instances
         WHERE id = ?`
      )
      .get(goodInstanceBefore.id);
    const skippedInstanceAfter = fixture.repository.db
      .prepare(
        `SELECT id, content_id, status, due_at, next_due_at, session_id, task_id
         FROM learning_review_instances
         WHERE id = ?`
      )
      .get(skippedInstanceBefore.id);
    assert.equal(goodInstanceAfter.status, "consumed");
    assert.ok(goodInstanceAfter.consumed_at);
    assert.ok(
      Date.parse(goodInstanceAfter.next_due_at) >
        Date.parse("2026-12-18T23:59:59.999+08:00")
    );
    assert.equal(skippedInstanceAfter.status, "active");
    assert.equal(skippedInstanceAfter.due_at, originalDue);
    assert.equal(skippedInstanceAfter.next_due_at, null);
    assert.equal(tableCount(fixture, "learning_evidence"), 1);
    assert.equal(tableCount(fixture, "learning_submitted_records"), 1);

    const skippedReviewBefore = fixture.repository.db
      .prepare(
        `SELECT id, due_at, interval_days, review_count, status
         FROM learning_review_items
         WHERE content_id = ?`
      )
      .get(skipped.itemId);
    assert.equal(skippedReviewBefore.due_at, originalDue);

    const next = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(next.task.taskKind, "dictation_retest");
    const nextTask = fixture.repository.db
      .prepare("SELECT content_id FROM learning_tasks WHERE id = ?")
      .get(next.task.id);
    assert.equal(Number(nextTask.content_id), skipped.itemId);
    const skippedInstanceReused = fixture.repository.db
      .prepare(
        `SELECT id, status, due_at, interval_days, review_count
         FROM learning_review_items
         WHERE content_id = ?`
      )
      .get(skipped.itemId);
    assert.equal(skippedInstanceReused.id, skippedReviewBefore.id);
    assert.equal(skippedInstanceReused.due_at, originalDue);
    const activeInstances = fixture.repository.db
      .prepare(
        `SELECT id, content_id, session_id, due_at
         FROM learning_review_instances
         WHERE status = 'active'`
      )
      .all();
    assert.equal(activeInstances.length, 1);
    assert.equal(activeInstances[0].id, skippedInstanceBefore.id);
    assert.equal(Number(activeInstances[0].content_id), skipped.itemId);
    assert.equal(activeInstances[0].due_at, originalDue);
    assert.equal(activeInstances[0].session_id, next.session.id);
  } finally {
    fixture.close();
  }
});

test("核对请求严格校验完整目标，回执幂等且冲突不能改写", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWord(fixture, { word: "valid", meaning: "有效" });
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_validate_1"
    );
    const taskId = created.task.id;
    const invalidCases = [
      [
        {
          eventId: "evt_verify_missing_01",
          items: []
        },
        "LEARNING_RECORD_ITEMS_INVALID"
      ],
      [
        {
          eventId: "evt_verify_duplicate_1",
          items: [
            { taskId, result: "correct" },
            { taskId, result: "unchecked" }
          ]
        },
        "LEARNING_RECORD_ITEMS_INVALID"
      ],
      [
        {
          eventId: "evt_verify_extra_task1",
          items: [
            { taskId, result: "correct" },
            { taskId: "task_not_in_record", result: "unchecked" }
          ]
        },
        "LEARNING_RECORD_ITEMS_INVALID"
      ],
      [
        {
          eventId: "evt_verify_forged_001",
          items: [
            {
              taskId,
              result: "correct",
              verification: "manual_check"
            }
          ]
        },
        "LEARNING_RECORD_ITEM_INVALID"
      ],
      [
        {
          eventId: "evt_verify_bad_result1",
          items: [{ taskId, result: "skipped" }]
        },
        "LEARNING_RECORD_RESULT_INVALID"
      ],
      [
        {
          eventId: "evt_verify_top_field_1",
          familyId: 999,
          items: [{ taskId, result: "correct" }]
        },
        "LEARNING_RECORD_REQUEST_INVALID"
      ]
    ];
    for (const [input, code] of invalidCases) {
      assert.throws(
        () =>
          fixture.service.verifyRecordSession(
            fixture.context,
            created.session.id,
            input
          ),
        (error) => assertCoreError(error, { status: 400, code })
      );
    }
    assert.equal(recordForSession(fixture, created.session.id).status, "pending_verification");
    assert.equal(
      tableCount(fixture, "learning_session_verification_receipts"),
      0
    );

    const validInput = {
      eventId: "evt_verify_valid_0001",
      items: [{ taskId, result: "correct" }]
    };
    const first = fixture.service.verifyRecordSession(
      fixture.context,
      created.session.id,
      validInput
    );
    const replay = fixture.service.verifyRecordSession(
      fixture.context,
      created.session.id,
      validInput
    );
    assert.deepEqual(replay, first);
    assert.equal(tableCount(fixture, "learning_evidence"), 1);
    assert.equal(
      tableCount(fixture, "learning_session_verification_receipts"),
      1
    );

    assert.throws(
      () =>
        fixture.service.verifyRecordSession(
          fixture.context,
          created.session.id,
          {
            eventId: "evt_verify_valid_0001",
            items: [{ taskId, result: "unchecked" }]
          }
        ),
      (error) =>
        assertCoreError(error, {
          status: 409,
          code: "LEARNING_RECORD_EVENT_ID_CONFLICT"
        })
    );
    assert.throws(
      () =>
        fixture.service.verifyRecordSession(
          fixture.context,
          created.session.id,
          {
            eventId: "evt_verify_second_0001",
            items: [{ taskId, result: "unchecked" }]
          }
        ),
      (error) =>
        assertCoreError(error, {
          status: 409,
          code: "LEARNING_RECORD_ALREADY_COMPLETED"
        })
    );

    addEnglishWord(fixture, { word: "second", meaning: "第二场" });
    const another = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    completeTerminalSession(
      fixture,
      another.session.id,
      "evt_terminal_second_done1"
    );
    assert.throws(
      () =>
        fixture.service.verifyRecordSession(
          fixture.context,
          another.session.id,
          {
            eventId: "evt_verify_valid_0001",
            items: [{ taskId: another.task.id, result: "unchecked" }]
          }
        ),
      (error) =>
        assertCoreError(error, {
          status: 409,
          code: "LEARNING_RECORD_EVENT_ID_CONFLICT"
        })
    );
    assert.equal(recordForSession(fixture, another.session.id).status, "pending_verification");
  } finally {
    fixture.close();
  }
});

test("核对事务中途失败整场回滚，缺失答案快照明确拒绝", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    addEnglishWords(fixture, [
      ["atomic", "原子"],
      ["rollback", "回滚"]
    ]);
    const created = fixture.service.createSession(fixture.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    fixture.service.appendEvent(
      fixture.internalContext,
      created.session.id,
      {
        eventId: "evt_terminal_atomic_next",
        kind: "next_item"
      }
    );
    completeTerminalSession(
      fixture,
      created.session.id,
      "evt_terminal_atomic_done"
    );
    const tasks = sessionTasks(fixture, created.session.id);
    assert.equal(tasks.length, 2);
    fixture.repository.db.exec(
      `CREATE TRIGGER test_fail_verification_submit
       BEFORE INSERT ON learning_submitted_records
       WHEN NEW.task_id = '${tasks[1].id}'
       BEGIN
         SELECT RAISE(ABORT, 'forced verification failure');
       END;`
    );
    const failedInput = {
      eventId: "evt_verify_atomic_0001",
      items: [
        { taskId: tasks[0].id, result: "correct" },
        { taskId: tasks[1].id, result: "correct" }
      ]
    };
    assert.throws(
      () =>
        fixture.service.verifyRecordSession(
          fixture.context,
          created.session.id,
          failedInput
        ),
      /forced verification failure/
    );
    assert.equal(recordForSession(fixture, created.session.id).status, "pending_verification");
    assert.equal(
      tableCount(
        fixture,
        "learning_session_record_items",
        "session_id = ? AND result IS NULL",
        [created.session.id]
      ),
      2
    );
    for (const table of [
      "learning_evidence",
      "learning_submitted_records",
      "learning_mastery",
      "learning_review_items",
      "learning_session_verification_receipts"
    ]) {
      assert.equal(tableCount(fixture, table), 0, `${table} 未回滚`);
    }
    assert.equal(
      fixture.repository
        .listAuditEvents(fixture.family.id, { limit: 200 })
        .filter(
          (event) =>
            event.action === "learning.session_record.verified"
        ).length,
      0
    );
    fixture.repository.db.exec("DROP TRIGGER test_fail_verification_submit");

    const retried = fixture.service.verifyRecordSession(
      fixture.context,
      created.session.id,
      failedInput
    );
    assert.equal(retried.record.status, "completed");
    assert.equal(tableCount(fixture, "learning_evidence"), 2);
    assert.equal(
      tableCount(fixture, "learning_session_verification_receipts"),
      1
    );

    addEnglishWord(fixture, { word: "snapshot", meaning: "快照" });
    const corrupted = fixture.service.createSession(
      fixture.internalContext,
      { kind: "dictation", subject: "english" }
    );
    completeTerminalSession(
      fixture,
      corrupted.session.id,
      "evt_terminal_snapshot_done"
    );
    fixture.repository.db.exec(
      "DROP TRIGGER trg_learning_task_snapshots_immutable"
    );
    fixture.repository.db
      .prepare(
        "UPDATE learning_task_snapshots SET snapshot_json = ? WHERE task_id = ?"
      )
      .run(
        JSON.stringify({
          schemaVersion: 1,
          type: "dictation",
          display: "snapshot",
          clue: "快照",
          phonetic: "",
          meaning: "快照",
          term: "snapshot"
        }),
        corrupted.task.id
      );
    assert.throws(
      () =>
        fixture.service.verifyRecordSession(
          fixture.context,
          corrupted.session.id,
          {
            eventId: "evt_verify_snapshot_bad1",
            items: [{ taskId: corrupted.task.id, result: "correct" }]
          }
        ),
      (error) =>
        assertCoreError(error, {
          status: 409,
          code: "LEARNING_RECORD_SNAPSHOT_UNAVAILABLE"
        })
    );
    assert.equal(recordForSession(fixture, corrupted.session.id).status, "pending_verification");
    assert.equal(tableCount(fixture, "learning_evidence"), 2);
  } finally {
    fixture.close();
  }
});

test("跨日核对保留终端上报日期，待核对陈旧清理不会取消实例", () => {
  const stale = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const word = addEnglishWord(stale, {
      word: "pending",
      meaning: "待核对"
    });
    seedDueReview(stale, {
      subject: "english",
      contentId: word.itemId,
      trackKey: `vocab:english:${word.termId}`
    });
    const created = stale.service.createSession(stale.internalContext, {
      kind: "dictation",
      subject: "english"
    });
    const instanceBefore = stale.repository.db
      .prepare("SELECT id, status, due_at FROM learning_review_instances")
      .get();
    completeTerminalSession(
      stale,
      created.session.id,
      "evt_terminal_stale_done1"
    );
    stale.setNow("2026-12-21T02:00:00.000Z");
    assert.throws(
      () =>
        stale.service.createSession(stale.context, {
          kind: "dictation",
          subject: "english"
        }),
      (error) =>
        assertCoreError(error, {
          status: 409,
          code: "LEARNING_NO_CONTENT"
        })
    );
    const instanceAfter = stale.repository.db
      .prepare(
        "SELECT id, status, due_at FROM learning_review_instances WHERE id = ?"
      )
      .get(instanceBefore.id);
    assert.equal(instanceAfter.status, "active");
    assert.equal(instanceAfter.due_at, instanceBefore.due_at);
  } finally {
    stale.close();
  }

  const crossDay = createLearningCoreFixture({
    now: "2026-12-18T15:59:00.000Z"
  });
  try {
    addEnglishWord(crossDay, { word: "midnight", meaning: "午夜" });
    const created = crossDay.service.createSession(
      crossDay.internalContext,
      { kind: "dictation", subject: "english" }
    );
    completeTerminalSession(
      crossDay,
      created.session.id,
      "evt_terminal_crossday_done"
    );
    crossDay.setNow("2026-12-18T16:05:00.000Z");
    const verified = crossDay.service.verifyRecordSession(
      crossDay.context,
      created.session.id,
      {
        eventId: "evt_verify_crossday_001",
        items: [{ taskId: created.task.id, result: "correct" }]
      }
    );
    assert.equal(verified.record.learningDate, "2026-12-18");
    assert.equal(verified.record.timeZone, "Asia/Shanghai");
    assert.equal(verified.record.completedAt, "2026-12-18T16:05:00.000Z");

    const daily = createDailyService(
      crossDay,
      "2026-12-18T16:05:00.000Z"
    );
    assert.equal(
      daily.list(crossDay.context, {
        childId: crossDay.student.id,
        date: "2026-12-19"
      }).summary.recordCount,
      0
    );
    crossDay.repository.db
      .prepare("UPDATE families SET timezone = ? WHERE id = ?")
      .run("America/Los_Angeles", crossDay.family.id);
    const historical = daily.list(crossDay.context, {
      childId: crossDay.student.id,
      date: "2026-12-18"
    });
    assert.equal(historical.summary.recordCount, 1);
    assert.equal(
      historical.sections[0].sessions[0].records[0].timeZone,
      "Asia/Shanghai"
    );
  } finally {
    crossDay.close();
  }
});

test("场次查询执行家庭与孩子隔离、只读身份限制且快照不随词书修改", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const completedWord = addEnglishWord(fixture, {
      word: "completed",
      meaning: "已完成"
    });
    const completedSession = fixture.service.createSession(
      fixture.context,
      { kind: "dictation", subject: "english" }
    );
    submit(
      fixture,
      fixture.context,
      completedSession.session.id,
      "evt_web_isolation_done1",
      { answerMode: "manual_check", result: "correct" }
    );

    const snapshotWord = addEnglishWord(fixture, {
      word: "snapshot",
      meaning: "原义"
    });
    const pendingSession = fixture.service.createSession(
      fixture.internalContext,
      { kind: "dictation", subject: "english" }
    );
    completeTerminalSession(
      fixture,
      pendingSession.session.id,
      "evt_terminal_isolation_done"
    );
    fixture.repository.db
      .prepare(
        "UPDATE en_terms SET term = ?, meaning_zh = ? WHERE id = ?"
      )
      .run("changed", "新义", snapshotWord.termId);

    const all = fixture.service.listRecordSessions(fixture.context);
    assert.equal(all.records.length, 2);
    assert.equal(all.pendingVerificationCount, 1);
    assert.equal(
      fixture.service.listRecordSessions(fixture.context, {
        status: "completed"
      }).records.length,
      1
    );
    assert.equal(
      fixture.service.listRecordSessions(fixture.context, {
        status: "pending_verification"
      }).records.length,
      1
    );
    assert.throws(
      () =>
        fixture.service.listRecordSessions(fixture.context, {
          status: "other"
        }),
      (error) =>
        assertCoreError(error, {
          status: 400,
          code: "LEARNING_RECORD_STATUS_INVALID"
        })
    );

    const sibling = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "同家庭另一个孩子",
      grade: 5
    });
    const siblingContext = parentContext(
      fixture.family.id,
      sibling.id,
      44
    );
    const otherFamily = fixture.repository.createFamily({
      name: "其他隔离家庭"
    });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "其他家庭孩子",
      grade: 5
    });
    const otherContext = parentContext(
      otherFamily.id,
      otherStudent.id,
      88
    );
    const deviceContext = createTenantContext({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      role: "device",
      source: "device_token",
      capabilities: ["learning:read", "eink:read"]
    });
    const adminLikeContext = createTenantContext({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      role: "admin",
      source: "platform_admin",
      userId: 9001
    });

    assert.equal(
      fixture.service.listParentLearningRecords(fixture.context, {
        childId: fixture.student.id
      }).records.length,
      2
    );
    assert.equal(
      fixture.service.listParentLearningRecords(fixture.context, {
        childId: sibling.id
      }).records.length,
      0
    );
    assert.throws(
      () =>
        fixture.service.listParentLearningRecords(fixture.context, {
          childId: otherStudent.id
        }),
      (error) =>
        assertCoreError(error, {
          status: 404,
          code: "LEARNING_RECORD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        fixture.service.listParentLearningRecords(fixture.context, {}),
      (error) =>
        assertCoreError(error, {
          status: 404,
          code: "LEARNING_RECORD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        fixture.service.getRecordSession(
          siblingContext,
          completedSession.session.id
        ),
      (error) =>
        assertCoreError(error, {
          status: 404,
          code: "LEARNING_RECORD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        fixture.service.getParentLearningRecord(fixture.context, {
          sessionId: completedSession.session.id,
          childId: sibling.id
        }),
      (error) =>
        assertCoreError(error, {
          status: 404,
          code: "LEARNING_RECORD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        fixture.service.getParentLearningRecord(otherContext, {
          sessionId: completedSession.session.id
        }),
      (error) =>
        assertCoreError(error, {
          status: 404,
          code: "LEARNING_RECORD_NOT_FOUND"
        })
    );

    for (const forbiddenContext of [
      fixture.internalContext,
      deviceContext,
      adminLikeContext
    ]) {
      for (const action of [
        () => fixture.service.listRecordSessions(forbiddenContext),
        () =>
          fixture.service.getRecordSession(
            forbiddenContext,
            completedSession.session.id
          ),
        () =>
          fixture.service.listParentLearningRecords(forbiddenContext, {
            childId: fixture.student.id
          }),
        () =>
          fixture.service.verifyRecordSession(
            forbiddenContext,
            pendingSession.session.id,
            {
              eventId: "evt_verify_forbidden_01",
              items: [
                { taskId: pendingSession.task.id, result: "correct" }
              ]
            }
          )
      ]) {
        assert.throws(
          action,
          (error) =>
            assertCoreError(error, {
              status: 403,
              code: "LEARNING_RECORD_FORBIDDEN"
            })
        );
      }
    }

    const verified = fixture.service.verifyRecordSession(
      fixture.context,
      pendingSession.session.id,
      {
        eventId: "evt_verify_snapshot_ok01",
        items: [{ taskId: pendingSession.task.id, result: "correct" }]
      }
    );
    assert.equal(verified.record.items[0].item.term, "snapshot");
    assert.equal(verified.record.items[0].item.meaning, "原义");
    const parentDetail = fixture.service.getParentLearningRecord(
      fixture.context,
      {
        sessionId: pendingSession.session.id,
        childId: fixture.student.id
      }
    );
    assert.equal(parentDetail.record.items[0].item.term, "snapshot");
    assert.equal(
      JSON.stringify({ verified, parentDetail }).includes("expectedAnswer"),
      false
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT term FROM en_terms WHERE id = ?")
        .get(snapshotWord.termId).term,
      "changed"
    );
    assert.ok(completedWord.itemId);
  } finally {
    fixture.close();
  }
});

test("删除孩子或家庭联动清理场次、项和核对回执", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  try {
    const sibling = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "保留孩子",
      grade: 5
    });
    addEnglishWord(fixture, { word: "target", meaning: "目标孩子" });
    const terminal = fixture.service.createSession(
      fixture.internalContext,
      { kind: "dictation", subject: "english" }
    );
    completeTerminalSession(
      fixture,
      terminal.session.id,
      "evt_terminal_delete_done"
    );
    fixture.service.verifyRecordSession(fixture.context, terminal.session.id, {
      eventId: "evt_verify_delete_001",
      items: [{ taskId: terminal.task.id, result: "correct" }]
    });

    const siblingFixture = {
      ...fixture,
      student: sibling,
      context: parentContext(fixture.family.id, sibling.id, 45)
    };
    addEnglishWord(siblingFixture, {
      word: "sibling",
      meaning: "保留词"
    });
    const web = fixture.service.createSession(siblingFixture.context, {
      kind: "dictation",
      subject: "english"
    });
    submit(
      fixture,
      siblingFixture.context,
      web.session.id,
      "evt_web_sibling_done_1",
      { answerMode: "manual_check", result: "correct" }
    );

    const expectedSibling = {
      learning_session_records: 1,
      learning_session_record_items: 1,
      learning_session_verification_receipts: 0
    };
    for (const table of Object.keys(expectedSibling)) {
      assert.ok(tableCount(fixture, table) >= 1, `${table} 缺少准备数据`);
    }
    const deletedChild = fixture.repository.deleteFamilyStudentLearningData({
      familyId: fixture.family.id,
      studentId: fixture.student.id
    });
    assert.equal(deletedChild.deleted.learning_session_records, 1);
    assert.equal(deletedChild.deleted.learning_session_record_items, 1);
    assert.equal(
      deletedChild.deleted.learning_session_verification_receipts,
      1
    );
    for (const table of [
      "learning_session_records",
      "learning_session_record_items",
      "learning_session_verification_receipts"
    ]) {
      assert.equal(
        tableCount(
          fixture,
          table,
          "family_id = ? AND student_id = ?",
          [fixture.family.id, fixture.student.id]
        ),
        0,
        `${table} 未删除目标孩子数据`
      );
      assert.equal(
        tableCount(
          fixture,
          table,
          "family_id = ? AND student_id = ?",
          [fixture.family.id, sibling.id]
        ),
        expectedSibling[table],
        `${table} 不应影响其他孩子`
      );
    }

    const deletedFamily = fixture.repository.deleteFamilyLearningData(
      fixture.family.id
    );
    assert.ok(deletedFamily.deleted.learning_session_records >= 1);
    assert.ok(deletedFamily.deleted.learning_session_record_items >= 1);
    for (const table of [
      "learning_session_records",
      "learning_session_record_items",
      "learning_session_verification_receipts"
    ]) {
      assert.equal(
        tableCount(fixture, table, "family_id = ?", [fixture.family.id]),
        0,
        `${table} 未随家庭删除清理`
      );
    }
  } finally {
    fixture.close();
  }
});
