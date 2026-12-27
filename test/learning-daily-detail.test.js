import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DailyLearningDetailError,
  createDailyLearningDetailService
} from "../src/learning/daily-detail.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import {
  addChineseWord,
  addEnglishWord,
  addMathMistake,
  addQuestionAttachment,
  createLearningCoreFixture,
  makeTinyPng,
  seedDueReview,
  submit
} from "./helpers/learning-core-fixture.js";

const DAY = "2026-12-18";
const SECRET = "daily-detail-test-cursor-secret";

function createDetailFixture(
  fixture,
  {
    now = "2026-12-18T02:10:00.000Z",
    cursorTtlMs = 15 * 60 * 1000
  } = {}
) {
  let current = new Date(now);
  let sequence = 0;
  const service = createDailyLearningDetailService({
    repository: fixture.repository,
    clock: () => new Date(current),
    idFactory: (prefix) => `${prefix}_${++sequence}`,
    cursorSecret: SECRET,
    cursorTtlMs
  });
  return {
    service,
    setNow(value) {
      current = new Date(value);
    },
    advanceMs(milliseconds) {
      current = new Date(current.getTime() + milliseconds);
    }
  };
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

function createEnglishRecord(
  fixture,
  {
    at,
    word,
    meaning,
    result = "correct",
    eventId,
    payload = {}
  }
) {
  fixture.setNow(at);
  const content = addEnglishWord(fixture, { word, meaning });
  const created = fixture.service.createSession(fixture.context, {
    kind: "dictation",
    subject: "english"
  });
  const response = submit(
    fixture,
    fixture.context,
    created.session.id,
    eventId,
    {
      answerMode: "manual_check",
      result,
      ...payload
    }
  );
  return { content, created, response };
}

function collectRecordIds(response) {
  return response.sections.flatMap((section) =>
    section.sessions.flatMap((session) =>
      session.records.map((record) => record.recordId)
    )
  );
}

function assertDetailError(error, { status, code }) {
  return (
    error instanceof DailyLearningDetailError &&
    error.status === status &&
    error.code === code
  );
}

function insertUnavailableSubmittedRecord(fixture, created, {
  termId,
  submittedAt = "2026-12-18T02:00:00.000Z"
}) {
  const db = fixture.repository.db;
  const task = db
    .prepare(
      `SELECT id, content_type, content_id
       FROM learning_tasks
       WHERE id = ?`
    )
    .get(created.task.id);
  const evidenceId = Number(
    db
      .prepare(
        `INSERT INTO learning_evidence (
          event_id, session_id, task_id, family_id, student_id, subject,
          track_key, content_type, content_id, evidence_kind,
          submitted_answer, answer_mode, source, correct, independent,
          confidence, hint_level, answer_revealed, is_transfer,
          is_retention, error_category, previous_stage, next_stage,
          interval_days, policy_version, occurred_at, received_at,
          verification, assistance, operator_role
        ) VALUES (?, ?, ?, ?, ?, 'english', ?, ?, ?, 'answer',
          'legacy-answer', 'typed', 'web', 0, 0, 'none', 0, 0, 0, 0,
          'shape_sound', 'GUIDED', 'GUIDED', 1, 'm1-v3.0', ?, ?,
          'system_check', 'none', 'student')`
      )
      .run(
        "evt_legacy_unavailable_0001",
        created.session.id,
        task.id,
        fixture.family.id,
        fixture.student.id,
        `vocab:english:${termId}`,
        task.content_type,
        task.content_id,
        submittedAt,
        submittedAt
      ).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO learning_submitted_records (
      record_id, family_id, student_id, session_id, task_id, evidence_id,
      snapshot_task_id, source_event_id, learning_date, time_zone,
      submitted_at, occurred_at, received_at, subject, session_kind,
      session_title, task_kind, task_source, learning_phase,
      knowledge_point, content_type, content_id, submitted_answer, result,
      correct, verification, answer_mode, confidence, assistance,
      operator_role, operator_user_id, hint_level, hint_used,
      answer_revealed, independent, error_category, previous_stage,
      next_stage, interval_days, policy_version, snapshot_status, created_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'Asia/Shanghai', ?, ?, ?, 'english',
      'dictation', '英语新词', 'dictation_new', 'new', '', '', ?, ?, ?, ?,
      0, 'system_check', 'typed', 'none', 'none', 'student', NULL, 0, 0,
      0, 0, 'shape_sound', 'GUIDED', 'GUIDED', 1, 'm1-v3.0',
      'unavailable', ?
    )`
  ).run(
    "lrec_legacy_unavailable_0001",
    fixture.family.id,
    fixture.student.id,
    created.session.id,
    task.id,
    evidenceId,
    "evt_legacy_unavailable_0001",
    DAY,
    submittedAt,
    submittedAt,
    submittedAt,
    task.content_type,
    task.content_id,
    "legacy-answer",
    "incorrect",
    submittedAt
  );
  return "lrec_legacy_unavailable_0001";
}

test("每日明细只记录已提交事实，正确复习离队后仍保留且重复事件不重复", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    const content = addEnglishWord(fixture, {
      word: "apple",
      meaning: "苹果"
    });
    const trackKey = `vocab:english:${content.termId}`;
    seedDueReview(fixture, {
      subject: "english",
      contentId: content.itemId,
      trackKey
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      {
        eventId: "evt_daily_audio_only_0001",
        kind: "request_audio_replay"
      }
    );

    const before = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(before.summary.recordCount, 0);
    assert.deepEqual(before.sections, []);

    const submitted = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_daily_review_correct_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.equal(submitted.completed, true);

    const review = fixture.repository.db
      .prepare(
        `SELECT status, due_at
         FROM learning_review_items
         WHERE family_id = ? AND student_id = ? AND track_key = ?`
      )
      .get(fixture.family.id, fixture.student.id, trackKey);
    assert.equal(review.status, "scheduled");
    assert.ok(review.due_at > "2026-12-19T00:00:00.000Z");

    const after = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(after.summary.recordCount, 1);
    assert.equal(after.summary.sessionCount, 1);
    const record = after.sections[0].sessions[0].records[0];
    assert.equal(record.item.display, "apple");
    assert.equal(record.item.clue, "苹果");
    assert.equal(record.snapshotStatus, "available");
    assert.equal(record.learningDate, DAY);
    assert.equal(record.taskStage, "retest");
    assert.equal(record.result, "correct");
    assert.equal(record.verification, "manual_check");
    assert.equal(record.answerMode, "manual_check");
    assert.equal(record.capturedAnswer, null);
    assert.equal(record.operatorRole, "parent");
    assert.equal(record.hintUsed, false);
    assert.equal(record.answerRevealed, false);
    assert.equal(record.correctionCount, 0);

    const replay = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_daily_review_correct_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    assert.deepEqual(replay, submitted);
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_submitted_records"
        )
        .get().count,
      1
    );
    assert.throws(() =>
      fixture.service.createSession(fixture.context, {
        kind: "dictation",
        subject: "english"
      })
    );
    assert.equal(
      detail.service.list(fixture.context, {
        childId: fixture.student.id,
        date: DAY
      }).summary.recordCount,
      1
    );
  } finally {
    fixture.close();
  }
});

test("数学明细保存当时题面和受权附件，题库或图片更新不改写历史", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "3/4 + 1/4 等于多少？",
      correctAnswer: "1",
      knowledgePoint: "同分母分数加法"
    });
    const { saved } = addQuestionAttachment(fixture, mistakeId);
    const { saved: evidenceSaved } = addQuestionAttachment(
      fixture,
      mistakeId,
      makeTinyPng(24, 16),
      "question",
      { assetRole: "ocr_evidence" }
    );
    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      { eventId: "evt_math_snapshot_hint_0001", kind: "request_hint" }
    );
    const submitted = submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_math_snapshot_submit_0001",
      { answer: "1" }
    );
    assert.equal(submitted.result.correct, true);
    assert.equal(submitted.result.previousStage, "NOT_STARTED");
    assert.equal(submitted.result.nextStage, "GUIDED");
    assert.ok(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_tasks WHERE session_id = ?"
        )
        .get(created.session.id).count > 1,
      "已提交后仍存在未作答任务，用于验证未提交内容不进入明细"
    );

    const before = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(before.summary.recordCount, 1);
    const listed = before.sections[0].sessions[0].records[0];
    assert.equal(listed.subject, "math");
    assert.equal(listed.taskStage, "diagnostic");
    assert.equal(listed.item.type, "math");
    assert.deepEqual(listed.item.blocks, [
      { type: "text", text: "3/4 + 1/4 等于多少？" }
    ]);
    assert.equal(listed.item.knowledgePoint, "同分母分数加法");
    assert.equal(listed.item.assets.length, 1);
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          `SELECT storage_key
           FROM learning_snapshot_assets
           WHERE snapshot_task_id = ?`
        )
        .all(created.task.id)
        .map((row) => row.storage_key),
      [saved.storageKey]
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM learning_snapshot_assets
           WHERE snapshot_task_id = ? AND storage_key = ?`
        )
        .get(created.task.id, evidenceSaved.storageKey).count,
      0
    );
    assert.equal(listed.capturedAnswer, "1");
    assert.equal(listed.result, "correct");
    assert.equal(listed.verification, "system_check");
    assert.equal(listed.hintUsed, true);
    assert.equal(listed.hintLevel, 1);
    assert.equal(listed.assistance, "none");
    const assetRef = listed.item.assets[0].assetRef;
    assert.match(assetRef, /^asset_/);
    assert.equal(
      Object.hasOwn(listed.item.assets[0], "storageKey"),
      false
    );

    const originalAsset = detail.service.getAsset(fixture.context, {
      childId: fixture.student.id,
      assetRef
    });
    assert.equal(originalAsset.mimeType, "image/png");
    assert.equal(originalAsset.bytes.length, 24);

    fixture.repository.db
      .prepare("UPDATE mistakes SET question = ? WHERE id = ?")
      .run("这道题后来被编辑了", mistakeId);
    const replaced = fixture.repository.replaceMistakeAttachments(
      mistakeId,
      []
    );
    assert.equal(replaced.changed, true);
    assert.equal(replaced.removedStorageKeys.includes(saved.storageKey), true);
    fixture.repository.removeAttachmentFiles(replaced.removedStorageKeys);
    assert.equal(
      fs.existsSync(
        path.join(fixture.repository.attachmentDirectory, saved.storageKey)
      ),
      true,
      "历史快照仍引用图片时不能删除原文件"
    );

    const after = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    });
    assert.equal(after.summary.recordCount, 1);
    const history = after.sections[0].sessions[0].records[0];
    assert.deepEqual(history.item.blocks, [
      { type: "text", text: "3/4 + 1/4 等于多少？" }
    ]);
    assert.equal(history.item.assets[0].assetRef, assetRef);
    const detailRecord = detail.service.getRecord(fixture.context, {
      childId: fixture.student.id,
      recordId: history.recordId
    });
    assert.deepEqual(detailRecord.record.item.blocks, history.item.blocks);
    assert.deepEqual(
      detail.service.getAsset(fixture.context, {
        childId: fixture.student.id,
        assetRef
      }).bytes,
      originalAsset.bytes
    );
  } finally {
    fixture.close();
  }
});

test("旧记录缺失历史快照时显式标记 unavailable，不从当前题库回填", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    const content = addEnglishWord(fixture, {
      word: "legacy",
      meaning: "旧版释义"
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    const recordId = insertUnavailableSubmittedRecord(fixture, created, {
      termId: content.termId
    });
    assert.equal(
      fixture.repository.db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_task_snapshots WHERE task_id = ?"
        )
        .get(created.task.id).count,
      1,
      "即使 task 上有新快照，旧记录也必须按自己的 NULL 快照引用显示 unavailable"
    );
    fixture.repository.db
      .prepare("UPDATE en_terms SET meaning_zh = ? WHERE id = ?")
      .run("现在被修改过的释义", content.termId);

    const listed = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY
    }).sections[0].sessions[0].records[0];
    assert.equal(listed.recordId, recordId);
    assert.equal(listed.snapshotStatus, "unavailable");
    assert.equal(listed.item, null);
    assert.equal(listed.capturedAnswer, "legacy-answer");
    assert.equal(listed.result, "incorrect");
    const detailRecord = detail.service.getRecord(fixture.context, {
      childId: fixture.student.id,
      recordId
    }).record;
    assert.equal(detailRecord.snapshotStatus, "unavailable");
    assert.equal(detailRecord.item, null);
  } finally {
    fixture.close();
  }
});

test("稳定游标分页冻结概览和集合，新提交不插入旧游标且不静默截断", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    for (let index = 1; index <= 5; index += 1) {
      createEnglishRecord(fixture, {
        at: `2026-12-18T02:00:0${index}.000Z`,
        word: `word${index}`,
        meaning: `词${index}`,
        eventId: `evt_page_seed_${index}`
      });
    }
    const first = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 2
    });
    assert.equal(first.summary.recordCount, 5);
    assert.equal(first.summary.sessionCount, 5);
    assert.deepEqual(first.summary.subjects, [
      { subject: "english", correct: 5, incorrect: 0, unchecked: 0 }
    ]);
    assert.equal(collectRecordIds(first).length, 2);
    assert.equal(first.page.hasMore, true);
    assert.ok(first.page.nextCursor);

    createEnglishRecord(fixture, {
      at: "2026-12-18T02:00:06.000Z",
      word: "word6",
      meaning: "词6",
      eventId: "evt_page_new_after_snapshot"
    });

    detail.setNow("2026-12-18T02:11:00.000Z");
    const second = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      cursor: first.page.nextCursor,
      limit: 2
    });
    assert.equal(second.summary.recordCount, 5);
    assert.equal(second.page.hasMore, true);
    assert.equal(collectRecordIds(second).length, 2);

    detail.setNow("2026-12-18T02:12:00.000Z");
    const third = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      cursor: second.page.nextCursor,
      limit: 2
    });
    assert.equal(third.summary.recordCount, 5);
    assert.equal(third.page.hasMore, false);
    assert.equal(third.page.nextCursor, null);
    assert.equal(collectRecordIds(third).length, 1);

    const ids = [
      ...collectRecordIds(first),
      ...collectRecordIds(second),
      ...collectRecordIds(third)
    ];
    assert.equal(ids.length, 5);
    assert.equal(new Set(ids).size, 5);
    assert.equal(
      ids.includes(
        fixture.repository.db
          .prepare(
            `SELECT record_id FROM learning_submitted_records
             WHERE source_event_id = 'evt_page_new_after_snapshot'`
          )
          .get().record_id
      ),
      false
    );

    createEnglishRecord(fixture, {
      at: "2026-12-18T02:00:07.000Z",
      word: "word7",
      meaning: "词7",
      eventId: "evt_page_subject_other"
    });
    fixture.setNow("2026-12-18T02:00:08.000Z");
    addChineseWord(fixture, { word: "朋友", meaning: "彼此有交情的人" });
    const chineseSession = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "chinese"
    });
    submit(
      fixture,
      fixture.context,
      chineseSession.session.id,
      "evt_page_subject_chinese",
      { answerMode: "manual_check", result: "correct" }
    );
    fixture.setNow("2026-12-18T02:00:09.000Z");
    addMathMistake(fixture);
    const mathSession = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    submit(
      fixture,
      fixture.context,
      mathSession.session.id,
      "evt_page_subject_math",
      { answer: "1" }
    );

    detail.setNow("2026-12-18T02:13:00.000Z");
    const englishOnly = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      subject: "english",
      limit: 2
    });
    assert.equal(englishOnly.summary.recordCount, 9);
    assert.deepEqual(
      englishOnly.summary.subjects.map((subject) => subject.subject),
      ["english", "chinese", "math"]
    );
    assert.deepEqual(
      englishOnly.sections.map((section) => section.subject),
      ["english"]
    );
    const chineseOnly = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      subject: "chinese"
    });
    const chineseRecord =
      chineseOnly.sections[0].sessions[0].records[0];
    assert.equal(chineseRecord.item.type, "dictation");
    assert.equal(chineseRecord.item.display, "朋友");
    assert.equal(chineseRecord.item.clue, "péng you");
    assert.equal(chineseRecord.verification, "manual_check");
  } finally {
    fixture.close();
  }
});

test("学习日期按提交时的家庭时区冻结，跨本地午夜和后续时区修改不漂移", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T07:30:00.000Z",
    timeZone: "America/Los_Angeles"
  });
  const detail = createDetailFixture(fixture, {
    now: "2026-12-18T07:45:00.000Z"
  });
  try {
    addEnglishWord(fixture, {
      word: "midnight",
      meaning: "午夜",
      dueAt: "2026-12-17"
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_family_timezone_midnight_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    const stored = fixture.repository.db
      .prepare(
        `SELECT learning_date, time_zone, submitted_at
         FROM learning_submitted_records
         WHERE source_event_id = 'evt_family_timezone_midnight_0001'`
      )
      .get();
    assert.equal(stored.learning_date, "2026-12-17");
    assert.equal(stored.time_zone, "America/Los_Angeles");

    const defaultToday = detail.service.list(fixture.context, {
      childId: fixture.student.id
    });
    assert.equal(defaultToday.date, "2026-12-17");
    assert.equal(defaultToday.recordCount, undefined);
    assert.equal(defaultToday.summary.recordCount, 1);
    assert.equal(defaultToday.sections[0].sessions[0].records[0].learningDate, "2026-12-17");
    assert.equal(
      defaultToday.sections[0].sessions[0].records[0].timeZone,
      "America/Los_Angeles"
    );

    detail.setNow("2026-12-18T08:15:00.000Z");
    const nextLocalDay = detail.service.list(fixture.context, {
      childId: fixture.student.id
    });
    assert.equal(nextLocalDay.date, "2026-12-18");
    assert.equal(nextLocalDay.summary.recordCount, 0);

    fixture.repository.db
      .prepare("UPDATE families SET timezone = ? WHERE id = ?")
      .run("Asia/Shanghai", fixture.family.id);
    const historical = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: "2026-12-17"
    });
    assert.equal(historical.summary.recordCount, 1);
    assert.equal(
      historical.sections[0].sessions[0].records[0].timeZone,
      "America/Los_Angeles"
    );
  } finally {
    fixture.close();
  }
});

test("游标严格校验签名、作用域、过期时间和记录修订代次", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture, {
    now: "2026-12-18T02:10:00.000Z",
    cursorTtlMs: 60_000
  });
  try {
    for (let index = 1; index <= 2; index += 1) {
      createEnglishRecord(fixture, {
        at: `2026-12-18T02:00:0${index}.000Z`,
        word: `cursor${index}`,
        meaning: `游标词${index}`,
        eventId: `evt_cursor_seed_${index}`
      });
    }
    const sameFamilyChild = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "同家庭第二个孩子",
      grade: 5
    });
    const otherFamily = fixture.repository.createFamily({
      name: "游标隔离家庭"
    });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "游标隔离孩子",
      grade: 5
    });
    const otherContext = parentContext(otherFamily.id, otherStudent.id, 88);
    const first = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    const cursor = first.page.nextCursor;
    assert.ok(cursor);

    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor: "not-a-valid-cursor"
        }),
      (error) =>
        assertDetailError(error, {
          status: 400,
          code: "LEARNING_DAILY_CURSOR_INVALID"
        })
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          subject: "chinese",
          cursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 409,
          code: "LEARNING_DAILY_CURSOR_SCOPE_MISMATCH"
        })
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: "2026-12-17",
          cursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 409,
          code: "LEARNING_DAILY_CURSOR_SCOPE_MISMATCH"
        })
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: sameFamilyChild.id,
          date: DAY,
          cursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 409,
          code: "LEARNING_DAILY_CURSOR_SCOPE_MISMATCH"
        })
    );
    assert.throws(
      () =>
        detail.service.list(otherContext, {
          childId: otherStudent.id,
          date: DAY,
          cursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 409,
          code: "LEARNING_DAILY_CURSOR_SCOPE_MISMATCH"
        })
    );

    const recordId = collectRecordIds(first)[0];
    detail.service.appendSystemCorrection({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      recordId,
      correctedResult: "incorrect",
      reason: "验证修订代次",
      actorType: "system",
      actorId: 9001
    });
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 410,
          code: "LEARNING_DAILY_CURSOR_REVISION_STALE"
        })
    );

    const refreshed = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    assert.ok(refreshed.page.nextCursor);
    detail.advanceMs(60_001);
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor: refreshed.page.nextCursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 410,
          code: "LEARNING_DAILY_CURSOR_EXPIRED"
        })
    );

    const audit = fixture.repository
      .listAuditEvents(fixture.family.id, { limit: 200 })
      .filter((event) => event.action === "learning.daily_detail.viewed");
    const statuses = new Set(audit.map((event) => event.after.resultStatus));
    for (const expected of [
      "ok",
      "cursor_invalid",
      "cursor_scope_mismatch",
      "cursor_revision_stale",
      "cursor_expired"
    ]) {
      assert.equal(statuses.has(expected), true, `审计缺少 ${expected}`);
    }
    const auditText = JSON.stringify(audit);
    assert.equal(auditText.includes(cursor), false);
    assert.equal(auditText.includes("cursor="), false);
  } finally {
    fixture.close();
  }
});

test("系统更正追加事实而不覆盖原记录，并使旧游标失效", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    createEnglishRecord(fixture, {
      at: "2026-12-18T02:00:01.000Z",
      word: "correct1",
      meaning: "原错一",
      result: "incorrect",
      eventId: "evt_correction_seed_1"
    });
    createEnglishRecord(fixture, {
      at: "2026-12-18T02:00:02.000Z",
      word: "correct2",
      meaning: "原错二",
      result: "incorrect",
      eventId: "evt_correction_seed_2"
    });
    const first = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    const recordId = collectRecordIds(first)[0];
    const oldCursor = first.page.nextCursor;

    assert.throws(
      () =>
        detail.service.appendSystemCorrection({
          familyId: fixture.family.id,
          studentId: fixture.student.id,
          recordId,
          correctedResult: "correct",
          reason: "家长试图重评",
          actorType: "parent"
        }),
      (error) =>
        assertDetailError(error, {
          status: 403,
          code: "LEARNING_DAILY_CORRECTION_FORBIDDEN"
        })
    );
    assert.throws(
      () =>
        detail.service.appendSystemCorrection({
          familyId: fixture.family.id,
          studentId: fixture.student.id,
          recordId,
          correctedResult: "correct",
          reason: "学生试图重评",
          actorType: "student"
        }),
      (error) =>
        assertDetailError(error, {
          status: 403,
          code: "LEARNING_DAILY_CORRECTION_FORBIDDEN"
        })
    );

    const correction = detail.service.appendSystemCorrection({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      recordId,
      correctedResult: "correct",
      reason: "核对到系统记录录入错误",
      actorType: "system_reconciliation",
      actorId: 901
    });
    assert.equal(correction.recordId, recordId);
    assert.equal(correction.actorType, "system_reconciliation");

    const original = fixture.repository.db
      .prepare(
        `SELECT result, correct, source_event_id
         FROM learning_submitted_records WHERE record_id = ?`
      )
      .get(recordId);
    assert.equal(original.result, "incorrect");
    assert.equal(original.correct, 0);
    assert.equal(original.source_event_id, "evt_correction_seed_1");
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM learning_submitted_record_corrections
           WHERE record_id = ?`
        )
        .get(recordId).count,
      1
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor: oldCursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 410,
          code: "LEARNING_DAILY_CURSOR_REVISION_STALE"
        })
    );

    const detailResponse = detail.service.getRecord(fixture.context, {
      childId: fixture.student.id,
      recordId
    });
    assert.equal(detailResponse.record.result, "incorrect");
    assert.equal(detailResponse.record.correctionCount, 1);
    assert.equal(detailResponse.record.corrections.length, 1);
    assert.equal(detailResponse.record.corrections[0].correctedResult, "correct");
    assert.equal(
      detailResponse.record.corrections[0].reason,
      "核对到系统记录录入错误"
    );
    assert.equal(detailResponse.record.corrections[0].actorId, 901);

    const refreshed = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    const listed = refreshed.sections[0].sessions[0].records[0];
    assert.equal(listed.result, "incorrect");
    assert.equal(listed.correctionCount, 1);
  } finally {
    fixture.close();
  }
});

test("明细权限、参数边界与审计只保留最小元数据", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture, {
    now: "2026-12-18T02:10:00.000Z"
  });
  try {
    const sensitiveAnswer = "secret-answer-909";
    fixture.setNow("2026-12-18T02:00:01.000Z");
    addEnglishWord(fixture, { word: "visible", meaning: "可见词" });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    submit(
      fixture,
      fixture.context,
      created.session.id,
      "evt_permission_sensitive_0001",
      { answerMode: "typed", answer: sensitiveAnswer }
    );
    createEnglishRecord(fixture, {
      at: "2026-12-18T02:00:02.000Z",
      word: "second",
      meaning: "第二词",
      eventId: "evt_permission_second_0001"
    });
    const firstPage = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    assert.ok(firstPage.page.nextCursor);
    assert.equal(
      collectRecordIds(firstPage).length,
      1
    );

    const otherFamily = fixture.repository.createFamily({
      name: "明细权限隔离家庭"
    });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "隔离孩子",
      grade: 5
    });
    const otherContext = parentContext(otherFamily.id, otherStudent.id, 77);
    const archivedStudent = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "待归档孩子",
      grade: 5
    });
    fixture.repository.archiveFamilyStudent({
      familyId: fixture.family.id,
      studentId: archivedStudent.id
    });
    const deviceContext = createTenantContext({
      familyId: fixture.family.id,
      deviceId: 19,
      studentId: fixture.student.id,
      role: "device",
      source: "device_token"
    });

    assert.throws(
      () =>
        detail.service.list(null, {
          childId: fixture.student.id,
          date: DAY
        }),
      (error) =>
        assertDetailError(error, {
          status: 401,
          code: "PARENT_SESSION_REQUIRED"
        })
    );
    for (const context of [fixture.internalContext, deviceContext]) {
      assert.throws(
        () =>
          detail.service.list(context, {
            childId: fixture.student.id,
            date: DAY
          }),
        (error) =>
          assertDetailError(error, {
            status: 403,
            code: "LEARNING_DAILY_DETAIL_FORBIDDEN"
          })
      );
    }
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: otherStudent.id,
          date: DAY
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_CHILD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        detail.service.list(otherContext, {
          childId: fixture.student.id,
          date: DAY
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_CHILD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: archivedStudent.id,
          date: DAY
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_CHILD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: "not-a-child",
          date: DAY
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_CHILD_NOT_FOUND"
        })
    );

    for (const [input, expectedCode] of [
      [{ date: "2026-02-30" }, "LEARNING_DAILY_DATE_INVALID"],
      [{ date: "2026-12-19" }, "LEARNING_DAILY_DATE_FUTURE"],
      [{ date: DAY, subject: "history" }, "LEARNING_DAILY_SUBJECT_INVALID"],
      [{ date: DAY, limit: 0 }, "LEARNING_DAILY_LIMIT_INVALID"],
      [{ date: DAY, limit: 101 }, "LEARNING_DAILY_LIMIT_INVALID"]
    ]) {
      assert.throws(
        () =>
          detail.service.list(fixture.context, {
            childId: fixture.student.id,
            ...input
          }),
        (error) =>
          assertDetailError(error, {
            status: 400,
            code: expectedCode
          })
      );
    }
    assert.throws(
      () =>
        detail.service.getRecord(fixture.context, {
          childId: fixture.student.id,
          recordId: "missing-record"
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_RECORD_NOT_FOUND"
        })
    );
    assert.throws(
      () =>
        detail.service.getAsset(fixture.context, {
          childId: fixture.student.id,
          assetRef: "missing-asset"
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_ASSET_NOT_FOUND"
        })
    );

    const audit = fixture.repository
      .listAuditEvents(fixture.family.id, { limit: 200 })
      .filter((event) => event.action.startsWith("learning.daily_detail."));
    assert.ok(audit.length >= 8);
    for (const event of audit) {
      assert.deepEqual(
        Object.keys(event.after).sort(),
        Object.keys(event.after)
          .filter((key) => ["date", "resultStatus"].includes(key))
          .sort()
      );
      assert.equal(event.before && Object.keys(event.before).length, 0);
    }
    const auditText = JSON.stringify(audit);
    for (const sensitive of [
      sensitiveAnswer,
      "visible",
      "second",
      firstPage.page.nextCursor,
      "?date="
    ]) {
      assert.equal(
        auditText.includes(sensitive),
        false,
        `审计泄露了 ${sensitive}`
      );
    }
  } finally {
    fixture.close();
  }
});

test("删除家庭学习数据会清理明细、快照附件、复习实例并失效旧游标", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  try {
    const mistakeId = addMathMistake(fixture);
    const { saved, attachment } = addQuestionAttachment(
      fixture,
      mistakeId
    );
    const mathSession = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    submit(
      fixture,
      fixture.context,
      mathSession.session.id,
      "evt_delete_math_0001",
      { answer: "1" }
    );

    fixture.setNow("2026-12-18T02:00:01.000Z");
    const english = addEnglishWord(fixture, {
      word: "delete",
      meaning: "删除词"
    });
    const trackKey = `vocab:english:${english.termId}`;
    seedDueReview(fixture, {
      subject: "english",
      contentId: english.itemId,
      trackKey
    });
    const englishSession = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    submit(
      fixture,
      fixture.context,
      englishSession.session.id,
      "evt_delete_english_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    const recordId = fixture.repository.db
      .prepare(
        `SELECT record_id FROM learning_submitted_records
         WHERE source_event_id = 'evt_delete_english_0001'`
      )
      .get().record_id;
    detail.service.appendSystemCorrection({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      recordId,
      correctedResult: "incorrect",
      reason: "删除前验证系统更正联动",
      actorType: "system_reconciliation"
    });
    const cursorPage = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    assert.ok(cursorPage.page.nextCursor);

    const timestamp = "2026-12-18T02:00:00.000Z";
    fixture.repository.db
      .prepare(
        `INSERT INTO devices (
          family_id, public_id, name, kind, bound_student_id, status,
          token_hash, paired_at, created_at, updated_at, revoked_at
        ) VALUES (?, ?, '删除清理设备', 'eink', ?, 'active', ?, ?, ?, ?, NULL)`
      )
      .run(
        fixture.family.id,
        "dev_daily_delete_cleanup",
        fixture.student.id,
        "hash-dev-daily-delete",
        timestamp,
        timestamp,
        timestamp
      );
    const beforeDevice = fixture.repository.db
      .prepare("SELECT cache_epoch FROM devices WHERE public_id = ?")
      .get("dev_daily_delete_cleanup");
    assert.equal(beforeDevice.cache_epoch, 1);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_review_instances
           WHERE family_id = ?`
        )
        .get(fixture.family.id).count,
      1
    );
    assert.ok(attachment && saved.storageKey);
    const snapshotPath = path.join(
      fixture.repository.attachmentDirectory,
      saved.storageKey
    );
    assert.equal(fs.existsSync(snapshotPath), true);

    const deleted = fixture.repository.deleteFamilyLearningData(
      fixture.family.id
    );
    assert.ok(deleted.deleted.learning_submitted_records >= 2);
    assert.ok(deleted.deleted.learning_submitted_record_corrections >= 1);
    assert.ok(deleted.deleted.learning_snapshot_assets >= 1);
    assert.ok(deleted.deleted.learning_task_snapshots >= 2);
    assert.ok(deleted.deleted.learning_review_instances >= 1);
    for (const table of [
      "learning_submitted_records",
      "learning_submitted_record_corrections",
      "learning_snapshot_assets",
      "learning_task_snapshots",
      "learning_review_instances"
    ]) {
      assert.equal(
        fixture.repository.db
          .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE family_id = ?`)
          .get(fixture.family.id).count,
        0,
        `${table} 未清理`
      );
    }
    assert.equal(fs.existsSync(snapshotPath), false);
    const afterDevice = fixture.repository.db
      .prepare("SELECT cache_epoch FROM devices WHERE public_id = ?")
      .get("dev_daily_delete_cleanup");
    assert.equal(afterDevice.cache_epoch, beforeDevice.cache_epoch + 1);
    const revision = fixture.repository.db
      .prepare(
        `SELECT revision FROM learning_cursor_revisions
         WHERE family_id = ? AND student_id = ?`
      )
      .get(fixture.family.id, fixture.student.id);
    assert.ok(Number(revision.revision) >= 2);

    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor: cursorPage.page.nextCursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 410,
          code: "LEARNING_DAILY_CURSOR_REVISION_STALE"
        })
    );
    assert.throws(
      () =>
        detail.service.getRecord(fixture.context, {
          childId: fixture.student.id,
          recordId
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_RECORD_NOT_FOUND"
        })
    );
  } finally {
    fixture.close();
  }
});

test("按孩子删除学习数据会单事务清理并保留其他孩子和共享附件", () => {
  const fixture = createLearningCoreFixture({
    now: "2026-12-18T02:00:00.000Z"
  });
  const detail = createDetailFixture(fixture);
  const learningTables = [
    "learning_result_page_grants",
    "learning_page_grants",
    "learning_submitted_record_corrections",
    "learning_submitted_records",
    "learning_snapshot_assets",
    "learning_task_snapshots",
    "learning_review_instances",
    "learning_audio_grants",
    "learning_mastery",
    "learning_evidence",
    "learning_event_receipts",
    "learning_tasks",
    "learning_sessions",
    "learning_review_items",
    "learning_dictation_settings"
  ];
  const countForStudent = (studentId, table) =>
    Number(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM ${table}
           WHERE family_id = ? AND student_id = ?`
        )
        .get(fixture.family.id, studentId).count || 0
    );
  const snapshotCounts = (studentId) =>
    Object.fromEntries(
      learningTables.map((table) => [table, countForStudent(studentId, table)])
    );
  try {
    const sibling = fixture.repository.createFamilyStudent({
      familyId: fixture.family.id,
      name: "其他孩子",
      grade: 5
    });
    const siblingContext = parentContext(
      fixture.family.id,
      sibling.id,
      43
    );
    const siblingFixture = {
      ...fixture,
      student: sibling,
      context: siblingContext
    };

    const mathMistakeId = addMathMistake(fixture);
    const { saved: sharedSaved } = addQuestionAttachment(
      fixture,
      mathMistakeId
    );
    const mathSession = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    submit(
      fixture,
      fixture.context,
      mathSession.session.id,
      "evt_child_cleanup_math_0001",
      { answer: "1" }
    );

    const targetSnapshot = fixture.repository.db
      .prepare(
        `SELECT task_id, session_id
         FROM learning_task_snapshots
         WHERE family_id = ? AND student_id = ?
         ORDER BY created_at, task_id
         LIMIT 1`
      )
      .get(fixture.family.id, fixture.student.id);
    assert.ok(targetSnapshot);
    const orphanSaved = fixture.attachmentStore.save(makeTinyPng(10, 7), {
      declaredMime: "image/png",
      originalName: "historical-only.png",
      kind: "question"
    });
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_snapshot_assets (
           asset_ref, family_id, student_id, snapshot_task_id, storage_key,
           mime_type, alt_text, sort_order, created_at
         ) VALUES (?, ?, ?, ?, ?, 'image/png', '仅历史快照引用', 99, ?)`
      )
      .run(
        "asset_child_cleanup_orphan",
        fixture.family.id,
        fixture.student.id,
        targetSnapshot.task_id,
        orphanSaved.storageKey,
        "2026-12-18T02:00:00.000Z"
      );

    fixture.setNow("2026-12-18T02:00:01.000Z");
    const english = addEnglishWord(fixture, {
      word: "cleanup",
      meaning: "清理"
    });
    const trackKey = `vocab:english:${english.termId}`;
    seedDueReview(fixture, {
      subject: "english",
      contentId: english.itemId,
      trackKey
    });
    const dictationSession = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    fixture.service.appendEvent(
      fixture.context,
      dictationSession.session.id,
      {
        eventId: "evt_child_cleanup_audio_0001",
        kind: "request_audio_replay"
      }
    );
    submit(
      fixture,
      fixture.context,
      dictationSession.session.id,
      "evt_child_cleanup_english_0001",
      { answerMode: "manual_check", result: "correct" }
    );
    const targetRecordId = fixture.repository.db
      .prepare(
        `SELECT record_id FROM learning_submitted_records
         WHERE family_id = ? AND student_id = ?
           AND source_event_id = 'evt_child_cleanup_english_0001'`
      )
      .get(fixture.family.id, fixture.student.id).record_id;
    detail.service.appendSystemCorrection({
      familyId: fixture.family.id,
      studentId: fixture.student.id,
      recordId: targetRecordId,
      correctedResult: "incorrect",
      reason: "验证按孩子删除前的更正联动",
      actorType: "system_reconciliation"
    });
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_dictation_settings (
           family_id, student_id, subject, auto_wait_seconds,
           created_at, updated_at
         ) VALUES (?, ?, 'english', 10, ?, ?)`
      )
      .run(
        fixture.family.id,
        fixture.student.id,
        "2026-12-18T02:00:01.000Z",
        "2026-12-18T02:00:01.000Z"
      );

    fixture.setNow("2026-12-18T02:00:02.000Z");
    const siblingMistakeId = addMathMistake(siblingFixture, {
      question: "其他孩子的题"
    });
    const { saved: siblingSaved } = addQuestionAttachment(
      siblingFixture,
      siblingMistakeId
    );
    const siblingSession = fixture.service.createSession(siblingContext, {
      kind: "math",
      subject: "math"
    });
    submit(
      siblingFixture,
      siblingContext,
      siblingSession.session.id,
      "evt_child_cleanup_sibling_0001",
      { answer: "1" }
    );

    const insertDevice = fixture.repository.db.prepare(
      `INSERT INTO devices (
         family_id, public_id, name, kind, bound_student_id, status,
         token_hash, paired_at, created_at, updated_at, revoked_at
       ) VALUES (?, ?, ?, 'eink', ?, 'active', ?, ?, ?, ?, NULL)`
    );
    insertDevice.run(
      fixture.family.id,
      "dev_child_cleanup_target",
      "目标孩子设备",
      fixture.student.id,
      "hash-child-cleanup-target",
      "2026-12-18T02:00:02.000Z",
      "2026-12-18T02:00:02.000Z",
      "2026-12-18T02:00:02.000Z"
    );
    insertDevice.run(
      fixture.family.id,
      "dev_child_cleanup_sibling",
      "其他孩子设备",
      sibling.id,
      "hash-child-cleanup-sibling",
      "2026-12-18T02:00:02.000Z",
      "2026-12-18T02:00:02.000Z",
      "2026-12-18T02:00:02.000Z"
    );
    const getDeviceEpoch = (publicId) =>
      Number(
        fixture.repository.db
          .prepare("SELECT cache_epoch FROM devices WHERE public_id = ?")
          .get(publicId).cache_epoch
      );
    const cursorPage = detail.service.list(fixture.context, {
      childId: fixture.student.id,
      date: DAY,
      limit: 1
    });
    assert.ok(cursorPage.page.nextCursor);

    const targetCountsBefore = snapshotCounts(fixture.student.id);
    const siblingCountsBefore = snapshotCounts(sibling.id);
    const targetEpochBefore = getDeviceEpoch("dev_child_cleanup_target");
    const siblingEpochBefore = getDeviceEpoch("dev_child_cleanup_sibling");
    const getCursorRevision = (studentId) =>
      Number(
        fixture.repository.db
          .prepare(
            `SELECT revision FROM learning_cursor_revisions
             WHERE family_id = ? AND student_id = ?`
          )
          .get(fixture.family.id, studentId)?.revision || 0
      );
    const targetRevisionBefore = getCursorRevision(fixture.student.id);
    const siblingRevisionBefore = getCursorRevision(sibling.id);
    assert.ok(targetCountsBefore.learning_submitted_records >= 2);
    assert.ok(targetCountsBefore.learning_snapshot_assets >= 2);
    assert.ok(targetCountsBefore.learning_review_instances >= 1);
    assert.equal(
      fs.existsSync(
        path.join(
          fixture.repository.attachmentDirectory,
          orphanSaved.storageKey
        )
      ),
      true
    );

    fixture.repository.db.exec(
      `CREATE TRIGGER test_fail_child_cleanup
       BEFORE DELETE ON learning_evidence
       BEGIN
         SELECT RAISE(ABORT, 'forced child cleanup failure');
       END;`
    );
    assert.throws(
      () =>
        fixture.repository.deleteFamilyStudentLearningData({
          familyId: fixture.family.id,
          studentId: fixture.student.id
        }),
      /forced child cleanup failure/
    );
    assert.deepEqual(snapshotCounts(fixture.student.id), targetCountsBefore);
    assert.deepEqual(snapshotCounts(sibling.id), siblingCountsBefore);
    assert.equal(getDeviceEpoch("dev_child_cleanup_target"), targetEpochBefore);
    assert.equal(getCursorRevision(fixture.student.id), targetRevisionBefore);
    assert.equal(
      fs.existsSync(
        path.join(
          fixture.repository.attachmentDirectory,
          orphanSaved.storageKey
        )
      ),
      true,
      "事务回滚时不得删除快照文件"
    );
    fixture.repository.db.exec("DROP TRIGGER test_fail_child_cleanup");

    const deleted = fixture.repository.deleteFamilyStudentLearningData({
      familyId: fixture.family.id,
      studentId: fixture.student.id
    });
    assert.equal(deleted.familyId, fixture.family.id);
    assert.equal(deleted.studentId, fixture.student.id);
    assert.equal(
      deleted.total,
      Object.values(deleted.deleted).reduce((sum, value) => sum + value, 0)
    );
    for (const table of learningTables) {
      assert.equal(
        deleted.deleted[table],
        targetCountsBefore[table],
        `${table} 删除计数不一致`
      );
      assert.equal(countForStudent(fixture.student.id, table), 0);
      assert.equal(
        countForStudent(sibling.id, table),
        siblingCountsBefore[table],
        `${table} 不应影响其他孩子`
      );
    }
    assert.equal(getDeviceEpoch("dev_child_cleanup_target"), targetEpochBefore + 1);
    assert.equal(getDeviceEpoch("dev_child_cleanup_sibling"), siblingEpochBefore);
    assert.equal(
      getCursorRevision(fixture.student.id),
      targetRevisionBefore + 1
    );
    assert.equal(getCursorRevision(sibling.id), siblingRevisionBefore);
    assert.equal(
      fs.existsSync(
        path.join(
          fixture.repository.attachmentDirectory,
          orphanSaved.storageKey
        )
      ),
      false,
      "只被目标孩子历史快照引用的文件应被删除"
    );
    assert.equal(
      fs.existsSync(
        path.join(
          fixture.repository.attachmentDirectory,
          sharedSaved.storageKey
        )
      ),
      true,
      "仍被现有错题附件引用的共享文件不得误删"
    );
    assert.equal(
      fs.existsSync(
        path.join(
          fixture.repository.attachmentDirectory,
          siblingSaved.storageKey
        )
      ),
      true
    );
    assert.throws(
      () =>
        detail.service.list(fixture.context, {
          childId: fixture.student.id,
          date: DAY,
          cursor: cursorPage.page.nextCursor
        }),
      (error) =>
        assertDetailError(error, {
          status: 410,
          code: "LEARNING_DAILY_CURSOR_REVISION_STALE"
        })
    );
    assert.throws(
      () =>
        detail.service.getRecord(fixture.context, {
          childId: fixture.student.id,
          recordId: targetRecordId
        }),
      (error) =>
        assertDetailError(error, {
          status: 404,
          code: "LEARNING_DAILY_RECORD_NOT_FOUND"
        })
    );

    const otherFamily = fixture.repository.createFamily({
      name: "其他家庭"
    });
    fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "其他家庭孩子",
      grade: 5
    });
    assert.throws(
      () =>
        fixture.repository.deleteFamilyStudentLearningData({
          familyId: otherFamily.id,
          studentId: fixture.student.id
        }),
      (error) => error.status === 400 && error.code === "STUDENT_NOT_FOUND"
    );
  } finally {
    fixture.close();
  }
});
