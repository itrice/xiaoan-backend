import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { createVocabStore } from "../src/vocab/store.js";
import {
  LearningCoreError,
  createLearningService
} from "../src/learning/service.js";
import { dictationAnswerFits } from "../src/eink/dictation-layout.js";

function createFixture({ now = "2026-12-18T02:00:00.000Z" } = {}) {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "听写计划家庭" });
  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "听写孩子",
    grade: 5
  });
  const vocabStore = createVocabStore(repository.db);
  let current = new Date(now);
  let sequence = 0;
  const makeService = () =>
    createLearningService({
      repository,
      vocabStore,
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
    vocabStore,
    context,
    service: makeService(),
    makeService,
    setNow(value) {
      current = new Date(value);
    },
    advanceSeconds(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
    }
  };
}

function addEnglishWordbook(
  fixture,
  words,
  { dailyLimit = 5, duplicateWord = null } = {}
) {
  const book = fixture.vocabStore.createEnglishWordbook({
    name: "学习词书",
    grade: 5,
    semester: "upper"
  });
  fixture.vocabStore.updateSettings(fixture.student.id, {
    englishTextbookId: book.id,
    dailyLimit
  });
  const termIds = [];
  words.forEach((word, index) => {
    const termId = fixture.vocabStore.findOrCreateEnTerm({
      term: word,
      phonetic: `/${word}/`,
      pos: "n.",
      meaning: `释义-${word}`,
      exampleEn: `Example ${word}.`,
      exampleZh: `例句 ${word}。`
    });
    termIds.push(termId);
    fixture.vocabStore.upsertEnOccurrence({
      termId,
      textbookId: book.id,
      unitId: book.unitId,
      listType: "单词",
      position: index + 1,
      meaning: `释义-${word}`,
      phonetic: `/${word}/`,
      pos: "n.",
      exampleEn: `Example ${word}.`,
      exampleZh: `例句 ${word}。`
    });
    if (word === duplicateWord) {
      fixture.vocabStore.upsertEnOccurrence({
        termId,
        textbookId: book.id,
        unitId: book.unitId,
        listType: "短语",
        position: 100 + index,
        meaning: `释义-${word}`,
        phonetic: `/${word}/`,
        pos: "n."
      });
    }
  });
  return { book, termIds };
}

function createSeedSession(fixture) {
  const timestamp = "2026-12-15T00:00:00.000Z";
  const sessionId = "seed_session_0001";
  const taskId = "seed_task_0001";
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_sessions (
        id, family_id, student_id, kind, subject, status,
        time_budget_seconds, current_task_id, policy_version,
        created_by_source, created_at, updated_at, expires_at, completed_at
      ) VALUES (?, ?, ?, 'dictation', 'english', 'completed',
                900, NULL, 'm1-v2.0', 'parent_session', ?, ?, ?, ?)`
    )
    .run(
      sessionId,
      fixture.family.id,
      fixture.student.id,
      timestamp,
      timestamp,
      "2026-12-16T00:00:00.000Z",
      timestamp
    );
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_tasks (
        id, session_id, family_id, student_id, position, task_kind,
        content_type, content_id, status, created_at, completed_at
      ) VALUES (?, ?, ?, ?, 0, 'dictation_new', 'vocabulary',
                1, 'completed', ?, ?)`
    )
    .run(
      taskId,
      sessionId,
      fixture.family.id,
      fixture.student.id,
      timestamp,
      timestamp
    );
  return { sessionId, taskId };
}

function seedEvidence(
  fixture,
  seed,
  itemId,
  { eventId, correct, receivedAt }
) {
  const item = fixture.repository.db
    .prepare(
      `SELECT term_id FROM vocab_items
       WHERE id = ? AND student_id = ?`
    )
    .get(itemId, fixture.student.id);
  assert.ok(item);
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_evidence (
        event_id, session_id, task_id, family_id, student_id, subject,
        track_key, content_type, content_id, evidence_kind, submitted_answer,
        answer_mode, source, correct, independent, confidence, hint_level,
        answer_revealed, is_transfer, is_retention, error_category,
        previous_stage, next_stage, interval_days, policy_version,
        occurred_at, received_at
      ) VALUES (?, ?, ?, ?, ?, 'english', ?, 'vocabulary', ?,
                ?, '', 'typed', 'web', ?, 0, 'self_reported', 0, 0, 0, 0,
                ?, 'NOT_STARTED', ?, 1, 'm1-v2.0', ?, ?)`
    )
    .run(
      eventId,
      seed.sessionId,
      seed.taskId,
      fixture.family.id,
      fixture.student.id,
      `vocab:english:${item.term_id}`,
      itemId,
      correct
        ? "dictation_typed_verified"
        : "dictation_typed_incorrect",
      correct ? 1 : 0,
      correct ? "" : "not_heard",
      correct ? "GUIDED" : "GUIDED",
      receivedAt,
      receivedAt
    );
}

function seedDueReview(fixture, itemId, dueAt) {
  const timestamp = "2026-12-15T00:00:00.000Z";
  fixture.repository.db
    .prepare(
      `INSERT INTO learning_review_items (
        family_id, student_id, subject, track_key, content_type, content_id,
        due_at, interval_days, review_count, status, policy_version,
        created_at, updated_at
      ) VALUES (?, ?, 'english', ?, 'vocabulary', ?, ?, 1, 1,
                'scheduled', 'm1-v2.0', ?, ?)`
    )
    .run(
      fixture.family.id,
      fixture.student.id,
      `vocab:english:${itemId}`,
      itemId,
      dueAt,
      timestamp,
      timestamp
    );
}

function sessionTerms(fixture, sessionId) {
  return fixture.repository.db
    .prepare(
      `SELECT g.term
       FROM learning_tasks t
       JOIN learning_audio_grants g ON g.task_id = t.id
       WHERE t.session_id = ?
       ORDER BY t.position`
    )
    .all(sessionId)
    .map((row) => row.term);
}

function currentTerm(fixture, sessionId) {
  const row = fixture.repository.db
    .prepare(
      `SELECT g.term
       FROM learning_sessions s
       JOIN learning_audio_grants g ON g.task_id = s.current_task_id
       WHERE s.id = ?`
    )
    .get(sessionId);
  return row.term;
}

function submitCurrent(fixture, sessionId, eventId, answer) {
  let current = fixture.service.getSession(fixture.context, sessionId);
  let navigationIndex = 0;
  while (
    current.dictationFlow?.phase === "dictation" &&
    !current.dictationFlow.isLast
  ) {
    current = fixture.service.appendEvent(fixture.context, sessionId, {
      eventId: `${eventId}_next_${navigationIndex++}`,
      kind: "next_item"
    });
  }
  if (current.dictationFlow?.phase === "dictation") {
    current = fixture.service.appendEvent(fixture.context, sessionId, {
      eventId: `${eventId}_begin`,
      kind: "begin_grading"
    });
    assert.equal(current.dictationFlow?.phase, "grading");
  }
  return fixture.service.appendEvent(fixture.context, sessionId, {
    eventId,
    kind: "submit_answer",
    payload: {
      answerMode: "typed",
      answer,
      result: String(answer).startsWith("wrong") ? "incorrect" : "correct"
    }
  });
}

test("听写计划按多次错词到期、普通到期、近期错词、新词排序并去重", () => {
  const fixture = createFixture();
  try {
    const { termIds } = addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo"],
      { dailyLimit: 10, duplicateWord: "delta" }
    );
    const seed = createSeedSession(fixture);
    const dueWrong = fixture.vocabStore.createItem({
      studentId: fixture.student.id,
      subject: "english",
      termId: termIds[0]
    }).item.id;
    const dueClean = fixture.vocabStore.createItem({
      studentId: fixture.student.id,
      subject: "english",
      termId: termIds[1]
    }).item.id;
    const recentWrong = fixture.vocabStore.createItem({
      studentId: fixture.student.id,
      subject: "english",
      termId: termIds[2]
    }).item.id;

    seedDueReview(fixture, dueWrong, "2026-12-17T00:00:00.000Z");
    seedDueReview(fixture, dueClean, "2026-12-17T08:00:00.000Z");
    seedEvidence(fixture, seed, dueWrong, {
      eventId: "seed_due_wrong_001",
      correct: false,
      receivedAt: "2026-12-16T01:00:00.000Z"
    });
    seedEvidence(fixture, seed, dueWrong, {
      eventId: "seed_due_wrong_002",
      correct: false,
      receivedAt: "2026-12-16T02:00:00.000Z"
    });
    seedEvidence(fixture, seed, recentWrong, {
      eventId: "seed_recent_wrong_001",
      correct: false,
      receivedAt: "2026-12-17T08:00:00.000Z"
    });

    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 600
    });

    assert.deepEqual(sessionTerms(fixture, session.session.id), [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo"
    ]);
    assert.deepEqual(session.dictationPlan.available, {
      dueReview: 2,
      recentErrors: 1,
      newWords: 2
    });
    assert.deepEqual(session.dictationPlan.planned, {
      dueReview: 2,
      recentErrors: 1,
      newWords: 2,
      total: 5
    });
    assert.equal(session.dictationPlan.limits.dailyLimit, 10);
    assert.equal(session.dictationPlan.limits.dailyUsedBefore, 0);
    assert.equal(session.dictationPlan.limits.dailyRemainingAfter, 5);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM vocab_items
           WHERE student_id = ? AND subject = 'english'`
        )
        .get(fixture.student.id).count,
      5
    );
  } finally {
    fixture.repository.close();
  }
});

test("训练计划会跳过超宽英文对白并顺延到后续可显示词汇", () => {
  const fixture = createFixture();
  try {
    const longDialogues = [
      "Where did you go over the summer holidays, Binbin?",
      "I visited the \"Gingerbread House\" last Saturday.",
      "It was great! I climbed the Great Wall."
    ];
    const words = Array.from(
      { length: 25 },
      (_, index) => `word${String(index + 1).padStart(2, "0")}`
    );
    assert.ok(longDialogues.every((answer) => !dictationAnswerFits(answer)));
    assert.ok(words.every(dictationAnswerFits));
    const { book } = addEnglishWordbook(
      fixture,
      [...longDialogues, ...words],
      { dailyLimit: 25 }
    );
    fixture.vocabStore.saveTrainingPlan({
      studentId: fixture.student.id,
      subject: "english",
      textbookId: book.id,
      durationDays: 1,
      todayKey: "2026-12-18"
    });

    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(session.dictationPlan.limits.count, 24);
    assert.equal(session.dictationPlan.available.newWords, 25);
    assert.equal(session.dictationPlan.planned.newWords, 24);
    assert.equal(session.dictationPlan.deferred.newWords, 1);
    const terms = sessionTerms(fixture, session.session.id);
    assert.equal(terms.length, 24);
    assert.ok(terms.every(dictationAnswerFits));
    assert.ok(terms.every((term) => !longDialogues.includes(term)));
  } finally {
    fixture.repository.close();
  }
});

test("已完成旧会话超过 24 项时完整返回答案并由页面层明确拒绝", () => {
  const fixture = createFixture();
  try {
    const words = Array.from(
      { length: 25 },
      (_, index) => `legacy${String(index + 1).padStart(2, "0")}`
    );
    const { termIds } = addEnglishWordbook(fixture, words, {
      dailyLimit: 25
    });
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(created.progress.total, 24);

    const extraItem = fixture.vocabStore.createItem({
      studentId: fixture.student.id,
      subject: "english",
      termId: termIds[24]
    }).item;
    const taskId = "legacy_task_25";
    const audioId = "aud_legacy_25";
    const timestamp = "2026-12-18T02:00:00.000Z";
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_tasks (
          id, session_id, family_id, student_id, position, task_kind,
          content_type, content_id, status, created_at
        ) VALUES (?, ?, ?, ?, 24, 'dictation_new', 'vocabulary', ?,
                  'pending', ?)`
      )
      .run(
        taskId,
        created.session.id,
        fixture.family.id,
        fixture.student.id,
        extraItem.id,
        timestamp
      );
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_audio_grants (
          audio_id, family_id, student_id, session_id, task_id,
          subject, term, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, 'english', ?, ?, ?)`
      )
      .run(
        audioId,
        fixture.family.id,
        fixture.student.id,
        created.session.id,
        taskId,
        words[24],
        timestamp,
        "2026-12-19T02:00:00.000Z"
      );

    const completed = fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      {
        eventId: "evt_legacy_complete_25",
        kind: "complete_session"
      }
    );
    assert.equal(completed.session.status, "completed");
    assert.equal(completed.dictationResult.answers.length, 25);
    assert.equal(completed.dictationResult.answers.at(-1), words[24]);
  } finally {
    fixture.repository.close();
  }
});

test("同一自然日多次听写共享数量配额，同词订正只占一个名额", () => {
  const fixture = createFixture();
  try {
    addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"],
      { dailyLimit: 5 }
    );
    const first = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(first.dictationPlan.limits.count, 5);
    assert.equal(first.dictationPlan.planned.total, 5);

    const wrong = submitCurrent(
      fixture,
      first.session.id,
      "evt_quota_wrong_001",
      "wrong-alpha"
    );
    assert.equal(wrong.dictationFlow.phase, "grading");
    assert.equal(wrong.dictationFlow.pendingRetryCount, 1);
    submitCurrent(
      fixture,
      first.session.id,
      "evt_quota_beta_001",
      "bravo"
    );
    submitCurrent(
      fixture,
      first.session.id,
      "evt_quota_charlie_001",
      "charlie"
    );
    fixture.service.appendEvent(fixture.context, first.session.id, {
      eventId: "evt_quota_end_0001",
      kind: "end_session"
    });

    const second = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(second.dictationPlan.limits.dailyUsedBefore, 3);
    assert.equal(second.dictationPlan.limits.dailyRemainingBefore, 2);
    assert.equal(second.dictationPlan.planned.total, 2);
    assert.deepEqual(sessionTerms(fixture, second.session.id), [
      "delta",
      "echo"
    ]);

    submitCurrent(
      fixture,
      second.session.id,
      "evt_quota_delta_001",
      "delta"
    );
    const finished = submitCurrent(
      fixture,
      second.session.id,
      "evt_quota_echo_001",
      "echo"
    );
    assert.equal(finished.completed, true);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(DISTINCT content_id) AS count
           FROM learning_evidence
           WHERE family_id = ? AND student_id = ? AND subject = 'english'
             AND received_at >= '2026-12-17T16:00:00.000Z'
             AND received_at < '2026-12-18T16:00:00.000Z'`
        )
        .get(fixture.family.id, fixture.student.id).count,
      5
    );
    assert.throws(
      () =>
        fixture.service.createSession(fixture.context, {
          kind: "dictation",
          subject: "english"
        }),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_DAILY_LIMIT_REACHED"
    );
  } finally {
    fixture.repository.close();
  }
});

test("家长训练计划的新词配额限制单日新词，完成后不追加新词", () => {
  const fixture = createFixture();
  try {
    const { book } = addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"],
      { dailyLimit: 5 }
    );
    const plan = fixture.vocabStore.saveTrainingPlan({
      studentId: fixture.student.id,
      subject: "english",
      textbookId: book.id,
      durationDays: 4,
      todayKey: "2026-12-18"
    });
    assert.equal(plan.todayNewCount, 2);

    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(session.dictationPlan.textbookId, book.id);
    assert.equal(session.dictationPlan.planned.newWords, 2);
    assert.equal(session.dictationPlan.planned.total, 2);

    submitCurrent(
      fixture,
      session.session.id,
      "evt_plan_alpha_001",
      "alpha"
    );
    const finished = submitCurrent(
      fixture,
      session.session.id,
      "evt_plan_bravo_001",
      "bravo"
    );
    assert.equal(finished.completed, true);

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
  } finally {
    fixture.repository.close();
  }
});

test("按每日新词数设置计划时固定每日配额并自动计算剩余天数", () => {
  const fixture = createFixture();
  try {
    const { book } = addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"],
      { dailyLimit: 5 }
    );
    const plan = fixture.vocabStore.saveTrainingPlan({
      studentId: fixture.student.id,
      subject: "english",
      textbookId: book.id,
      dailyNewCount: 4,
      todayKey: "2026-12-18"
    });
    assert.equal(plan.planMode, "daily");
    assert.equal(plan.dailyNewCount, 4);
    assert.equal(plan.durationDays, 3);
    assert.equal(plan.daysRemaining, 3);
    assert.equal(plan.targetDate, "2026-12-20");
    assert.equal(plan.todayNewCount, 4);
    assert.deepEqual(
      plan.todayNewWords.map((item) => item.word),
      ["alpha", "bravo", "charlie", "delta"]
    );

    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(session.dictationPlan.textbookId, book.id);
    assert.equal(session.dictationPlan.planned.newWords, 4);
    assert.equal(session.dictationPlan.planned.total, 4);

    const nextDay = fixture.vocabStore.getTrainingPlan({
      studentId: fixture.student.id,
      subject: "english",
      textbookId: book.id,
      todayKey: "2026-12-19"
    });
    assert.equal(nextDay.planMode, "daily");
    assert.equal(nextDay.dailyNewCount, 4);
    assert.equal(nextDay.durationDays, 4);
    assert.equal(nextDay.targetDate, "2026-12-21");
    assert.equal(nextDay.daysRemaining, 3);
    assert.equal(nextDay.todayNewCount, 4);

    for (const [index, word] of [
      "alpha",
      "bravo",
      "charlie",
      "delta"
    ].entries()) {
      submitCurrent(
        fixture,
        session.session.id,
        `evt_daily_plan_${index + 1}`,
        word
      );
    }
    const slowerPlan = fixture.vocabStore.saveTrainingPlan({
      studentId: fixture.student.id,
      subject: "english",
      textbookId: book.id,
      dailyNewCount: 2,
      todayKey: "2026-12-18"
    });
    assert.equal(slowerPlan.dailyNewCount, 2);
    assert.equal(slowerPlan.durationDays, 4);
    assert.equal(slowerPlan.daysRemaining, 4);
    assert.equal(slowerPlan.todayNewCount, 0);

    const { book: emptyBook } = addEnglishWordbook(fixture, []);
    assert.throws(
      () =>
        fixture.vocabStore.saveTrainingPlan({
          studentId: fixture.student.id,
          subject: "english",
          textbookId: emptyBook.id,
          dailyNewCount: 1,
          todayKey: "2026-12-18"
        }),
      (error) =>
        error.status === 400 &&
        error.code === "VOCAB_TRAINING_NO_REMAINING_NEW_WORDS"
    );
  } finally {
    fixture.repository.close();
  }
});

test("暂停恢复与服务重启后保留听写计划和累计活跃时间", () => {
  const fixture = createFixture();
  try {
    addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo"],
      { dailyLimit: 5 }
    );
    const created = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 300
    });
    const originalTaskId = created.task.id;
    fixture.advanceSeconds(60);
    const paused = fixture.service.appendEvent(
      fixture.context,
      created.session.id,
      {
        eventId: "evt_plan_pause_001",
        kind: "pause"
      }
    );
    assert.equal(paused.session.status, "paused");
    assert.equal(paused.dictationPlan.timing.elapsedActiveSeconds, 60);
    assert.equal(paused.dictationPlan.timing.remainingSeconds, 240);

    const restarted = fixture.makeService();
    fixture.advanceSeconds(300);
    const stillPaused = restarted.getSession(
      fixture.context,
      created.session.id
    );
    assert.equal(stillPaused.session.status, "paused");
    assert.equal(stillPaused.task.id, originalTaskId);
    assert.equal(
      stillPaused.dictationPlan.timing.elapsedActiveSeconds,
      60
    );
    assert.equal(
      stillPaused.dictationPlan.timing.remainingSeconds,
      240
    );

    restarted.appendEvent(fixture.context, created.session.id, {
      eventId: "evt_plan_resume_001",
      kind: "resume"
    });
    fixture.advanceSeconds(40);
    const resumed = restarted.getSession(
      fixture.context,
      created.session.id
    );
    assert.equal(resumed.session.status, "active");
    assert.equal(resumed.task.id, originalTaskId);
    assert.equal(
      resumed.dictationPlan.timing.elapsedActiveSeconds,
      100
    );
    assert.equal(resumed.dictationPlan.timing.remainingSeconds, 200);
  } finally {
    fixture.repository.close();
  }
});

test("听写活跃时间到上限后自动完成并跳过剩余任务，已提交证据保留", () => {
  const fixture = createFixture();
  try {
    addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo"],
      { dailyLimit: 5 }
    );
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 300
    });
    fixture.advanceSeconds(240);
    const submitted = submitCurrent(
      fixture,
      session.session.id,
      "evt_timing_submit_001",
      "alpha"
    );
    assert.equal(submitted.completed, false);
    assert.equal(
      submitted.dictationPlan.timing.elapsedActiveSeconds,
      240
    );

    fixture.advanceSeconds(60);
    const completed = fixture.service.getSession(
      fixture.context,
      session.session.id
    );
    assert.equal(completed.session.status, "completed");
    assert.equal(completed.session.completionReason, "time_limit");
    assert.equal(completed.task, null);
    assert.deepEqual(completed.progress, { total: 5, completed: 1 });
    assert.equal(
      completed.dictationPlan.timing.elapsedActiveSeconds,
      300
    );
    assert.equal(completed.dictationPlan.timing.remainingSeconds, 0);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_evidence
           WHERE session_id = ?`
        )
        .get(session.session.id).count,
      1
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_tasks
           WHERE session_id = ? AND status = 'skipped'`
        )
        .get(session.session.id).count,
      4
    );
  } finally {
    fixture.repository.close();
  }
});

test("到达时限后收到本轮作答仍先保存证据，再自动结束且不追加修复任务", () => {
  const fixture = createFixture();
  try {
    addEnglishWordbook(
      fixture,
      ["alpha", "bravo", "charlie", "delta", "echo"],
      { dailyLimit: 5 }
    );
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english",
      timeBudgetSeconds: 300
    });
    let current = session;
    let navigationIndex = 0;
    while (
      current.dictationFlow?.phase === "dictation" &&
      !current.dictationFlow.isLast
    ) {
      current = fixture.service.appendEvent(
        fixture.context,
        session.session.id,
        {
          eventId: `evt_timing_last_next_${navigationIndex++}`,
          kind: "next_item"
        }
      );
    }
    current = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      {
        eventId: "evt_timing_last_begin",
        kind: "begin_grading"
      }
    );
    assert.equal(current.dictationFlow.phase, "grading");
    fixture.advanceSeconds(300);
    const submitted = fixture.service.appendEvent(
      fixture.context,
      session.session.id,
      {
        eventId: "evt_timing_last_001",
        kind: "submit_answer",
        payload: {
          answerMode: "paper_self_check",
          result: "correct"
        }
      }
    );
    assert.equal(submitted.result.correct, true);
    assert.equal(submitted.session.status, "completed");
    assert.equal(submitted.session.completionReason, "time_limit");
    assert.equal(submitted.task, null);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_evidence
           WHERE session_id = ?`
        )
        .get(session.session.id).count,
      1
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_tasks
           WHERE session_id = ?`
        )
        .get(session.session.id).count,
      5
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_tasks
           WHERE session_id = ? AND status = 'skipped'`
        )
        .get(session.session.id).count,
      4
    );
  } finally {
    fixture.repository.close();
  }
});

test("慢速听写音频明确拒绝，不把正常音频伪装成慢速", () => {
  const fixture = createFixture();
  try {
    addEnglishWordbook(fixture, ["alpha"], { dailyLimit: 5 });
    const session = fixture.service.createSession(fixture.context, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(
      session.allowedActions.includes("request_slow_audio"),
      false
    );
    assert.throws(
      () =>
        fixture.service.appendEvent(fixture.context, session.session.id, {
          eventId: "evt_slow_unsupported_01",
          kind: "request_slow_audio"
        }),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 422 &&
        error.code === "LEARNING_AUDIO_RATE_UNSUPPORTED"
    );
  } finally {
    fixture.repository.close();
  }
});
