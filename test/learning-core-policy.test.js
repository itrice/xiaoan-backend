// M1 learning-core policy v2. Legacy m6-v1 policy tests remain in learning-policy.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DICTATION_POLICY_VERSION,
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
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(retained.nextStage, "RETAINED");
  assert.equal(retained.masteryReached, true);
  assert.equal(retained.intervalDays, 30);
  assert.equal(retained.policyVersion, LEARNING_POLICY_VERSION);
});

test("提示后做对、查看答案和自评正确不能提升为高置信掌握", () => {
  const guided = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "NOT_STARTED",
    correct: true,
    independent: false,
    confidence: "verified",
    occurredAt: AT
  });
  assert.equal(guided.nextStage, "GUIDED");
  assert.equal(guided.intervalDays, 1);

  const selfReported = evaluateMasteryTransition({
    kind: "dictation",
    subject: "english",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: false,
    confidence: "self_reported",
    occurredAt: AT
  });
  assert.equal(selfReported.nextStage, "INDEPENDENT");
  assert.equal(selfReported.highConfidenceEvidence, false);
  assert.equal(selfReported.intervalDays, 1);

  const firstSelfReport = evaluateMasteryTransition({
    kind: "dictation",
    subject: "chinese",
    previousStage: "NOT_STARTED",
    correct: true,
    independent: false,
    confidence: "self_reported",
    occurredAt: AT
  });
  assert.equal(firstSelfReport.nextStage, "GUIDED");
});

test("延迟保持失败会降级并提前复习", () => {
  const failed = evaluateMasteryTransition({
    kind: "math",
    subject: "math",
    previousStage: "RETAINED",
    correct: false,
    independent: false,
    confidence: "verified",
    isRetention: true,
    occurredAt: AT
  });
  assert.equal(failed.nextStage, "GUIDED");
  assert.equal(failed.masteryReached, false);
  assert.equal(failed.intervalDays, 1);
});

test("英语与语文听写只以用户自评作为结果，不采用键入或复核置信度", () => {
  assert.equal(dictationAnswersMatch("english", " Apple ", "apple"), true);
  assert.equal(dictationAnswersMatch("english", "apples", "apple"), false);
  assert.equal(dictationAnswersMatch("chinese", " 朋友 ", "朋友"), true);

  const englishTyped = deriveDictationEvidence({
    subject: "english",
    answerMode: "typed",
    submittedAnswer: "definitely-wrong",
    selfReportedResult: "correct"
  });
  assert.equal(englishTyped.correct, true);
  assert.equal(englishTyped.independent, false);
  assert.equal(englishTyped.confidence, "self_reported");

  const chineseTyped = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "typed",
    submittedAnswer: "朋友",
    selfReportedResult: "incorrect"
  });
  assert.equal(chineseTyped.correct, false);
  assert.equal(chineseTyped.independent, false);
  assert.equal(chineseTyped.confidence, "self_reported");

  const paper = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "paper_self_check",
    selfReportedResult: "correct"
  });
  assert.equal(paper.correct, true);
  assert.equal(paper.confidence, "self_reported");
  assert.equal(paper.independent, false);

  const trusted = deriveDictationEvidence({
    subject: "chinese",
    answerMode: "trusted_review",
    selfReportedResult: "correct"
  });
  assert.equal(trusted.confidence, "self_reported");
  assert.equal(trusted.independent, false);

  const transition = evaluateMasteryTransition({
    kind: "dictation",
    subject: "english",
    previousStage: "INDEPENDENT",
    correct: true,
    independent: false,
    confidence: "self_reported",
    occurredAt: "2026-12-18T02:00:00.000Z"
  });
  assert.equal(transition.nextStage, "INDEPENDENT");
  assert.equal(transition.masteryReached, false);
  assert.equal(transition.intervalDays, 1);
  assert.equal(transition.nextReviewAt, "2026-12-18T16:00:00.000Z");
  assert.equal(transition.policyVersion, DICTATION_POLICY_VERSION);
});

test("数学作答证据由提示等级和答案揭示状态推导", () => {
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

  const errorCategory = normalizeErrorCategory("homophone", "english");
  assert.equal(errorCategory, "unknown");
  assert.equal(
    normalizeErrorCategory("similar_form_or_homophone", "chinese"),
    "similar_form_or_homophone"
  );
});
