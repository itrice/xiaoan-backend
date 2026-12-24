// M1 learning-core policy v3. Legacy m6-v1 policy tests remain in learning-policy.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_LEARNING_POLICY_VERSION,
  LEARNING_POLICY_VERSION,
  deriveDictationEvidence,
  deriveMathAttemptEvidence,
  dictationAnswersMatch,
  evaluateMasteryTransition,
  normalizeErrorCategory
} from "../src/learning/policy.js";

const AT = "2026-12-18T08:00:00.000Z";

test("数学掌握必须依次取得独立、迁移和延迟保持证据", () => {
  const independent = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "GUIDED",
    correct: true,
    independent: true,
    confidence: "verified",
    verification: "system_check",
    occurredAt: AT
  });
  assert.equal(independent.nextStage, "INDEPENDENT");
  assert.equal(independent.intervalDays, 3);
  assert.equal(independent.nextReviewAt, "2026-12-21T08:00:00.000Z");

  const retentionTooEarly = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "verified",
    verification: "system_check",
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(retentionTooEarly.nextStage, "INDEPENDENT");
  assert.equal(retentionTooEarly.masteryReached, false);

  const transfer = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "verified",
    verification: "system_check",
    isTransfer: true,
    occurredAt: AT
  });
  assert.equal(transfer.nextStage, "TRANSFER");
  assert.equal(transfer.intervalDays, 14);

  const retained = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "TRANSFER",
    correct: true,
    independent: true,
    confidence: "verified",
    verification: "system_check",
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(retained.nextStage, "RETAINED");
  assert.equal(retained.masteryReached, true);
  assert.equal(retained.intervalDays, 30);
  assert.equal(retained.policyVersion, LEARNING_POLICY_VERSION);
});

test("提示、揭示和实质协助只能降权，不能产生独立掌握证据", () => {
  const hinted = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "NOT_STARTED",
    correct: true,
    independent: false,
    confidence: "verified",
    verification: "system_check",
    occurredAt: AT
  });
  assert.equal(hinted.nextStage, "GUIDED");
  assert.equal(hinted.highConfidenceEvidence, false);
  assert.equal(hinted.intervalDays, 1);

  const assisted = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "verified",
    verification: "system_check",
    assistance: "explanation",
    occurredAt: AT
  });
  assert.equal(assisted.nextStage, "GUIDED");
  assert.equal(assisted.highConfidenceEvidence, false);
  assert.equal(assisted.intervalDays, 1);
});

test("manual_check 与操作者无关，只能保留或延迟推进，不能伪装成系统验证", () => {
  const firstManual = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "NOT_STARTED",
    correct: true,
    independent: true,
    confidence: "self_reported",
    verification: "manual_check",
    occurredAt: AT
  });
  assert.equal(firstManual.nextStage, "GUIDED");
  assert.equal(firstManual.manualCheckEvidence, true);
  assert.equal(firstManual.highConfidenceEvidence, false);
  assert.equal(firstManual.intervalDays, 1);

  const preserveIndependent = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "self_reported",
    verification: "manual_check",
    occurredAt: AT
  });
  assert.equal(preserveIndependent.nextStage, "INDEPENDENT");
  assert.equal(preserveIndependent.highConfidenceEvidence, false);
  assert.equal(preserveIndependent.intervalDays, 1);

  const delayedManual = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "self_reported",
    verification: "manual_check",
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(delayedManual.nextStage, "RETAINED");
  assert.equal(delayedManual.masteryReached, true);
  assert.equal(delayedManual.delayedManualEvidence, true);
  assert.equal(delayedManual.highConfidenceEvidence, false);
  assert.equal(delayedManual.intervalDays, 30);

  const assistedManual = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: true,
    confidence: "self_reported",
    verification: "manual_check",
    assistance: "prompt",
    occurredAt: AT
  });
  assert.equal(assistedManual.nextStage, "GUIDED");
  assert.equal(assistedManual.intervalDays, 1);
});

test("延迟保持失败会降级并提前复习", () => {
  const failed = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "RETAINED",
    correct: false,
    independent: false,
    confidence: "verified",
    verification: "system_check",
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(failed.nextStage, "GUIDED");
  assert.equal(failed.masteryReached, false);
  assert.equal(failed.intervalDays, 1);
});

test("新策略听写证据只接受 typed 和 manual_check，并统一人工核对置信度", () => {
  assert.equal(dictationAnswersMatch("english", " Apple ", "apple"), true);
  assert.equal(dictationAnswersMatch("english", "apples", "apple"), false);
  assert.equal(dictationAnswersMatch("chinese", " 朋友 ", "朋友"), true);

  const englishTyped = deriveDictationEvidence({
    subject: "english",
    answerMode: "typed",
    submittedAnswer: "apple",
    expectedAnswer: "apple",
    hintLevel: 0,
    answerRevealed: false,
    matches: dictationAnswersMatch
  });
  assert.equal(englishTyped.correct, true);
  assert.equal(englishTyped.independent, true);
  assert.equal(englishTyped.confidence, "verified");
  assert.equal(englishTyped.verification, "system_check");

  const chineseTyped = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "typed",
    submittedAnswer: "朋友",
    expectedAnswer: "朋友",
    hintLevel: 0,
    answerRevealed: false,
    matches: dictationAnswersMatch
  });
  assert.equal(chineseTyped.correct, true);
  assert.equal(chineseTyped.independent, false);
  assert.equal(chineseTyped.confidence, "self_reported");
  assert.equal(chineseTyped.verification, "manual_check");

  const manual = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "manual_check",
    selfReportedResult: "correct",
    expectedAnswer: "朋友",
    hintLevel: 0,
    answerRevealed: false,
    matches: dictationAnswersMatch
  });
  assert.equal(manual.correct, true);
  assert.equal(manual.confidence, "self_reported");
  assert.equal(manual.verification, "manual_check");
  assert.equal(manual.independent, true);

  const assistedManual = deriveDictationEvidence({
    subject: "english",
    answerMode: "manual_check",
    selfReportedResult: "correct",
    expectedAnswer: "apple",
    hintLevel: 0,
    answerRevealed: false,
    assistance: "answer",
    matches: dictationAnswersMatch
  });
  assert.equal(assistedManual.independent, false);

  for (const answerMode of ["paper_self_check", "trusted_review"]) {
    assert.throws(
      () =>
        deriveDictationEvidence({
          subject: "chinese",
          answerMode,
          selfReportedResult: "correct",
          expectedAnswer: "朋友",
          hintLevel: 0,
          answerRevealed: false,
          matches: dictationAnswersMatch
        }),
      /typed 或 manual_check/
    );
  }
});

test("历史 m1-v2.0 策略保持旧复核语义，不随新策略改写", () => {
  const paper = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "paper_self_check",
    selfReportedResult: "correct",
    expectedAnswer: "朋友",
    hintLevel: 0,
    answerRevealed: false,
    matches: dictationAnswersMatch,
    policyVersion: LEGACY_LEARNING_POLICY_VERSION
  });
  assert.equal(paper.confidence, "self_reported");
  assert.equal(paper.verification, "legacy_paper_self_check");

  const trusted = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "trusted_review",
    selfReportedResult: "correct",
    expectedAnswer: "朋友",
    hintLevel: 0,
    answerRevealed: true,
    matches: dictationAnswersMatch,
    policyVersion: LEGACY_LEARNING_POLICY_VERSION
  });
  assert.equal(trusted.confidence, "verified");
  assert.equal(trusted.independent, true);
  assert.equal(trusted.verification, "legacy_trusted_review");

  const transition = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "NOT_STARTED",
    correct: true,
    independent: true,
    confidence: "verified",
    occurredAt: AT,
    policyVersion: LEGACY_LEARNING_POLICY_VERSION
  });
  assert.equal(transition.nextStage, "INDEPENDENT");
  assert.equal(transition.manualCheckEvidence, false);
  assert.equal(transition.policyVersion, LEGACY_LEARNING_POLICY_VERSION);
});

test("数学作答证据由提示等级、答案揭示和协助状态推导", () => {
  const assisted = deriveMathAttemptEvidence({
    submittedAnswer: "120元",
    expectedAnswer: "120元",
    hintLevel: 2,
    answerRevealed: false,
    matches: (left, right) => left === right
  });
  assert.equal(assisted.correct, true);
  assert.equal(assisted.independent, false);
  assert.equal(assisted.evidenceKind, "math_hint_assisted");

  const revealed = deriveMathAttemptEvidence({
    submittedAnswer: "120元",
    expectedAnswer: "120元",
    hintLevel: 0,
    answerRevealed: true,
    matches: (left, right) => left === right
  });
  assert.equal(revealed.independent, false);

  const collaborated = deriveMathAttemptEvidence({
    submittedAnswer: "120元",
    expectedAnswer: "120元",
    hintLevel: 0,
    answerRevealed: false,
    assistance: "co_work",
    matches: (left, right) => left === right
  });
  assert.equal(collaborated.independent, false);

  const errorCategory = normalizeErrorCategory("homophone", "english");
  assert.equal(errorCategory, "unknown");
  assert.equal(
    normalizeErrorCategory("similar_form_or_homophone", "chinese"),
    "similar_form_or_homophone"
  );
});
