import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { createVocabStore } from "../src/vocab/store.js";
import {
  DICTATION_AUTO_WAIT_DEFAULT_SECONDS,
  DICTATION_POLICY_VERSION,
  LearningCoreError,
  createLearningService
} from "../src/learning/service.js";

function createFixture(words = ["alpha", "bravo"]) {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "听写流程家庭" });
  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "听写孩子",
    grade: 5
  });
  const vocabStore = createVocabStore(repository.db);
  const book = vocabStore.createEnglishWordbook({
    name: "流程词书",
    grade: 5,
    semester: "upper"
  });
  vocabStore.updateSettings(student.id, {
    englishTextbookId: book.id,
    dailyLimit: 20
  });
  for (const [index, word] of words.entries()) {
    const termId = vocabStore.findOrCreateEnTerm({
      term: word,
      phonetic: `/${word}/`,
      meaning: `释义-${word}`,
      exampleEn: `Example ${word}.`,
      exampleZh: `例句 ${word}。`
    });
    vocabStore.upsertEnOccurrence({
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
  }
  let current = new Date("2026-12-18T02:00:00.000Z");
  let sequence = 0;
  const service = createLearningService({
    repository,
    vocabStore,
    clock: () => new Date(current),
    idFactory: (prefix) => `${prefix}_${++sequence}`
  });
  const parentContext = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "guardian",
    source: "parent_session",
    userId: null
  });
  const serviceContext = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "service",
    source: "internal_service",
    capabilities: ["learning:read", "learning:write"]
  });
  return {
    repository,
    family,
    student,
    service,
    parentContext,
    serviceContext,
    setNow(value) {
      current = new Date(value);
    }
  };
}

function append(fixture, sessionId, eventId, kind, payload = undefined, context = fixture.parentContext) {
  return fixture.service.appendEvent(context, sessionId, {
    eventId,
    kind,
    ...(payload === undefined ? {} : { payload })
  });
}

function taskIds(fixture, sessionId, taskKind = null) {
  const sql = taskKind
    ? `SELECT id FROM learning_tasks
       WHERE session_id = ? AND task_kind = ?
       ORDER BY position, id`
    : `SELECT id FROM learning_tasks
       WHERE session_id = ?
       ORDER BY position, id`;
  return fixture.repository.db
    .prepare(sql)
    .all(...(taskKind ? [sessionId, taskKind] : [sessionId]))
    .map((row) => row.id);
}

test("第一遍错词先入队，末尾统一重做一次且次日再次听写", () => {
  const fixture = createFixture(["alpha", "bravo"]);
  try {
    const created = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    const sessionId = created.session.id;
    const firstPass = taskIds(fixture, sessionId);
    assert.equal(created.session.policyVersion, DICTATION_POLICY_VERSION);
    assert.equal(created.dictationFlow.phase, "dictation");
    assert.equal(created.dictationFlow.autoWaitSeconds, 10);
    assert.equal(created.allowedActions.includes("submit_answer"), false);
    assert.equal(created.allowedActions.includes("begin_grading"), false);
    assert.equal(created.allowedActions.includes("reveal_answer"), false);
    assert.equal(created.allowedActions.includes("request_hint"), false);
    assert.deepEqual(created.task.presentation.dictationCue, {
      type: "meaning",
      text: "释义-alpha"
    });
    assert.equal(Object.hasOwn(created.task.presentation, "answer"), false);

    assert.throws(
      () => append(fixture, sessionId, "evt_flow_early_begin", "begin_grading"),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_NOT_COMPLETED"
    );
    assert.throws(
      () => append(fixture, sessionId, "evt_flow_early_reveal", "reveal_answer"),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_NOT_COMPLETED"
    );
    assert.throws(
      () =>
        append(
          fixture,
          sessionId,
          "evt_flow_early_submit",
          "submit_answer",
          { answerMode: "paper_self_check", result: "correct" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_GRADING_REQUIRED"
    );
    assert.throws(
      () =>
        append(
          fixture,
          sessionId,
          "evt_flow_early_repair",
          "record_repair",
          { answerMode: "record_repair", result: "correct" }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_GRADING_REQUIRED"
    );
    const stillDictation = fixture.service.getSession(
      fixture.parentContext,
      sessionId
    );
    assert.equal(stillDictation.dictationFlow.phase, "dictation");
    assert.equal(
      Object.hasOwn(stillDictation.task.presentation, "answer"),
      false
    );

    const last = append(fixture, sessionId, "evt_flow_next", "next_item");
    assert.equal(last.dictationFlow.currentIndex, 1);
    assert.equal(last.dictationFlow.isLast, true);
    assert.equal(last.allowedActions.includes("next_item"), false);
    assert.equal(last.allowedActions.includes("begin_grading"), true);
    assert.equal(last.allowedActions.includes("submit_answer"), false);

    const grading = append(fixture, sessionId, "evt_flow_grading", "begin_grading");
    assert.equal(grading.dictationFlow.phase, "grading");
    assert.equal(grading.dictationFlow.currentIndex, 0);
    assert.equal(grading.task.presentation.answer, "alpha");

    const firstWrong = append(
      fixture,
      sessionId,
      "evt_flow_first_wrong",
      "submit_answer",
      { answerMode: "paper_self_check", result: "incorrect" }
    );
    assert.equal(firstWrong.dictationFlow.phase, "grading");
    assert.equal(firstWrong.dictationFlow.pendingRetryCount, 1);
    assert.equal(firstWrong.task.presentation.answer, "bravo");
    assert.equal(taskIds(fixture, sessionId, "dictation_repair").length, 0);

    const lastWrong = append(
      fixture,
      sessionId,
      "evt_flow_last_wrong",
      "submit_answer",
      { answerMode: "paper_self_check", result: "incorrect" }
    );
    assert.equal(lastWrong.dictationFlow.phase, "retry");
    assert.equal(lastWrong.dictationFlow.retryTotal, 2);
    assert.equal(lastWrong.dictationFlow.currentIndex, 0);
    assert.equal(lastWrong.task.presentation.answer, "alpha");

    const retryIds = taskIds(fixture, sessionId, "dictation_repair");
    assert.equal(retryIds.length, 2);
    assert.deepEqual(
      fixture.repository.db
        .prepare(
          `SELECT content_id FROM learning_tasks
           WHERE session_id = ? AND task_kind = 'dictation_repair'
           ORDER BY position`
        )
        .all(sessionId)
        .map((row) => Number(row.content_id)),
      firstPass.map((taskId) =>
        Number(
          fixture.repository.db
            .prepare("SELECT content_id FROM learning_tasks WHERE id = ?")
            .get(taskId).content_id
        )
      )
    );

    const firstRepair = append(
      fixture,
      sessionId,
      "evt_flow_repair_1",
      "record_repair",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(firstRepair.completed, false);
    assert.equal(firstRepair.dictationFlow.phase, "retry");
    assert.equal(firstRepair.dictationFlow.currentIndex, 1);
    assert.equal(firstRepair.task.presentation.answer, "bravo");

    const replay = append(
      fixture,
      sessionId,
      "evt_flow_repair_1",
      "record_repair",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.deepEqual(replay, firstRepair);
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM learning_evidence
           WHERE session_id = ? AND task_id = ?`
        )
        .get(sessionId, retryIds[0]).count,
      1
    );

    assert.throws(
      () => append(fixture, sessionId, "evt_flow_retry_next", "next_item"),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_NO_NEXT_ITEM"
    );

    const finished = append(
      fixture,
      sessionId,
      "evt_flow_repair_2",
      "record_repair",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(finished.completed, true);
    assert.equal(finished.dictationFlow.phase, "result");
    assert.equal(finished.dictationResult.summary.total, 2);
    assert.equal(finished.dictationResult.summary.correctCount, 0);
    assert.equal(finished.dictationResult.summary.incorrectCount, 2);
    assert.equal(finished.dictationResult.summary.retryCount, 2);
    assert.equal(finished.dictationResult.summary.repairedCount, 2);
    assert.equal(
      finished.dictationResult.summary.nextReviewAt,
      "2026-12-18T16:00:00.000Z"
    );
    assert.throws(
      () => append(fixture, sessionId, "evt_flow_after_result", "next_item"),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 409 &&
        error.code === "LEARNING_SESSION_COMPLETED"
    );
  } finally {
    fixture.repository.close();
  }
});

test("无错词时最后一项自评后直接完成，单项首尾导航都禁用", () => {
  const fixture = createFixture(["alpha"]);
  try {
    const created = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    const sessionId = created.session.id;
    assert.equal(created.dictationFlow.currentTotal, 1);
    assert.equal(created.dictationFlow.isFirst, true);
    assert.equal(created.dictationFlow.isLast, true);
    assert.equal(created.allowedActions.includes("previous_item"), false);
    assert.equal(created.allowedActions.includes("next_item"), false);

    append(fixture, sessionId, "evt_single_begin", "begin_grading");
    const finished = append(
      fixture,
      sessionId,
      "evt_single_correct",
      "submit_answer",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(finished.completed, true);
    assert.equal(finished.dictationFlow.phase, "result");
    assert.equal(finished.dictationResult.summary.correctCount, 1);
    assert.equal(finished.dictationResult.summary.retryCount, 0);
    assert.equal(finished.dictationResult.summary.repairedCount, 0);
  } finally {
    fixture.repository.close();
  }
});

test("错词重做可以前后导航，但必须完成全部错词后才结束", () => {
  const fixture = createFixture(["alpha", "bravo"]);
  try {
    const created = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    const sessionId = created.session.id;
    append(fixture, sessionId, "evt_retry_nav_next_before_grading", "next_item");
    append(fixture, sessionId, "evt_retry_nav_begin", "begin_grading");
    append(
      fixture,
      sessionId,
      "evt_retry_nav_wrong_1",
      "submit_answer",
      { result: "incorrect" }
    );
    const retry = append(
      fixture,
      sessionId,
      "evt_retry_nav_wrong_2",
      "submit_answer",
      { result: "incorrect" }
    );
    assert.equal(retry.dictationFlow.phase, "retry");
    assert.equal(retry.dictationFlow.currentIndex, 0);

    const moved = append(
      fixture,
      sessionId,
      "evt_retry_nav_next",
      "next_item"
    );
    assert.equal(moved.dictationFlow.currentIndex, 1);

    const completedLast = append(
      fixture,
      sessionId,
      "evt_retry_nav_record_2",
      "record_repair",
      { result: "correct" }
    );
    assert.equal(completedLast.completed, false);
    assert.equal(completedLast.dictationFlow.phase, "retry");
    assert.equal(completedLast.dictationFlow.retryCompleted, 1);
    assert.equal(completedLast.dictationFlow.currentIndex, 0);

    const finished = append(
      fixture,
      sessionId,
      "evt_retry_nav_record_1",
      "record_repair",
      { result: "correct" }
    );
    assert.equal(finished.completed, true);
    assert.equal(finished.dictationResult.summary.repairedCount, 2);
    assert.equal(finished.dictationResult.summary.retryCount, 2);
  } finally {
    fixture.repository.close();
  }
});

test("上一个返回后可重新自评，重复事件不会越过下一项", () => {
  const fixture = createFixture(["alpha", "bravo"]);
  try {
    const created = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    const sessionId = created.session.id;
    append(fixture, sessionId, "evt_rechoose_next_before_grading", "next_item");
    append(fixture, sessionId, "evt_rechoose_begin", "begin_grading");
    const firstCorrect = append(
      fixture,
      sessionId,
      "evt_rechoose_first_correct",
      "submit_answer",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(firstCorrect.dictationFlow.currentIndex, 1);
    assert.equal(firstCorrect.dictationFlow.isLast, true);
    assert.equal(firstCorrect.allowedActions.includes("next_item"), false);
    assert.ok(firstCorrect.allowedActions.includes("previous_item"));

    const previous = append(
      fixture,
      sessionId,
      "evt_rechoose_previous",
      "previous_item"
    );
    assert.equal(previous.dictationFlow.currentIndex, 0);
    assert.equal(previous.dictationFlow.isFirst, true);
    assert.equal(previous.allowedActions.includes("previous_item"), false);

    const changed = append(
      fixture,
      sessionId,
      "evt_rechoose_first_wrong",
      "submit_answer",
      { answerMode: "paper_self_check", result: "incorrect" }
    );
    assert.equal(changed.dictationFlow.currentIndex, 1);
    assert.equal(changed.task.presentation.answer, "bravo");

    const replay = append(
      fixture,
      sessionId,
      "evt_rechoose_first_wrong",
      "submit_answer",
      { answerMode: "paper_self_check", result: "incorrect" }
    );
    assert.deepEqual(replay, changed);

    const secondCorrect = append(
      fixture,
      sessionId,
      "evt_rechoose_second_correct",
      "submit_answer",
      { answerMode: "paper_self_check", result: "correct" }
    );
    assert.equal(secondCorrect.dictationFlow.phase, "retry");
    assert.equal(secondCorrect.dictationFlow.retryTotal, 1);
    assert.equal(secondCorrect.dictationFlow.pendingRetryCount, 1);
  } finally {
    fixture.repository.close();
  }
});

test("听写等待时间按孩子和学科保存、只影响下一场并冻结暂停倒计时", () => {
  const fixture = createFixture(["alpha", "bravo"]);
  try {
    const initial = fixture.service.getDictationSettings(
      fixture.parentContext,
      fixture.student.id,
      "english"
    );
    assert.equal(initial.autoWaitSeconds, DICTATION_AUTO_WAIT_DEFAULT_SECONDS);
    assert.equal(initial.defaultUsed, true);

    for (const invalid of [2, 61, 3.5, "abc", null]) {
      assert.throws(
        () =>
          fixture.service.updateDictationSettings(
            fixture.parentContext,
            fixture.student.id,
            "english",
            { autoWaitSeconds: invalid }
          ),
        (error) =>
          error instanceof LearningCoreError &&
          error.status === 400 &&
          error.code === "LEARNING_DICTATION_AUTO_WAIT_INVALID"
      );
    }
    assert.throws(
      () =>
        fixture.service.updateDictationSettings(
          fixture.serviceContext,
          fixture.student.id,
          "english",
          { autoWaitSeconds: 10 }
        ),
      (error) =>
        error instanceof LearningCoreError &&
        error.status === 403 &&
        error.code === "LEARNING_PARENT_SETTING_FORBIDDEN"
    );

    const saved = fixture.service.updateDictationSettings(
      fixture.parentContext,
      fixture.student.id,
      "english",
      { autoWaitSeconds: 3 }
    );
    assert.equal(saved.autoWaitSeconds, 3);
    const first = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(first.dictationFlow.autoWaitSeconds, 3);

    fixture.service.updateDictationSettings(
      fixture.parentContext,
      fixture.student.id,
      "english",
      { autoWaitSeconds: 60 }
    );
    assert.equal(
      fixture.service.getSession(fixture.parentContext, first.session.id)
        .dictationFlow.autoWaitSeconds,
      3
    );

    const paused = append(
      fixture,
      first.session.id,
      "evt_wait_pause",
      "pause",
      { autoWaitRemainingSeconds: 2 }
    );
    assert.equal(paused.session.status, "paused");
    assert.equal(paused.dictationFlow.autoWaitRemainingSeconds, 2);
    assert.equal(paused.dictationFlow.autoWaitSeconds, 3);

    const resumed = append(
      fixture,
      first.session.id,
      "evt_wait_resume",
      "resume"
    );
    assert.equal(resumed.session.status, "active");
    assert.equal(resumed.dictationFlow.autoWaitRemainingSeconds, 2);

    const manualSwitch = append(
      fixture,
      first.session.id,
      "evt_wait_next",
      "next_item"
    );
    assert.equal(manualSwitch.dictationFlow.currentIndex, 1);
    assert.equal(manualSwitch.dictationFlow.autoWaitRemainingSeconds, null);

    const second = fixture.service.createSession(fixture.parentContext, {
      kind: "dictation",
      subject: "english"
    });
    assert.equal(second.dictationFlow.autoWaitSeconds, 60);
    assert.equal(
      fixture.service.getDictationSettings(
        fixture.parentContext,
        fixture.student.id,
        "chinese"
      ).autoWaitSeconds,
      10
    );
  } finally {
    fixture.repository.close();
  }
});
