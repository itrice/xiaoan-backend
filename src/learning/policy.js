export const LEARNING_POLICY_VERSION = "m1-v2.0";

export const MASTERY_STAGES = Object.freeze([
  "NOT_STARTED",
  "GUIDED",
  "INDEPENDENT",
  "TRANSFER",
  "RETAINED"
]);

export const REVIEW_INTERVALS_DAYS = Object.freeze([1, 3, 7, 14, 30]);

const STAGE_ORDER = new Map(
  MASTERY_STAGES.map((stage, index) => [stage, index])
);

function asStage(value) {
  return STAGE_ORDER.has(value) ? value : "NOT_STARTED";
}

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ");
}

export function normalizeMathAnswer(value) {
  return normalizeText(value)
    .replace(/[（）()]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

export function normalizeDictationAnswer(subject, value) {
  const text = normalizeText(value);
  return subject === "english" ? text.toLowerCase() : text.replace(/\s+/g, "");
}

export function dictationAnswersMatch(subject, submitted, expected) {
  const left = normalizeDictationAnswer(subject, submitted);
  const right = normalizeDictationAnswer(subject, expected);
  return Boolean(left && right && left === right);
}

function intervalForStage(stage, previousStage, correct, highConfidence) {
  if (!correct || !highConfidence) return 1;
  if (stage === "NOT_STARTED") return 1;
  if (stage === "GUIDED") return 1;
  if (stage === "INDEPENDENT") {
    return previousStage === "INDEPENDENT" ? 7 : 3;
  }
  if (stage === "TRANSFER") return 14;
  if (stage === "RETAINED") return 30;
  return 1;
}

export function addDaysIso(now, days) {
  const date = new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("occurredAt 必须是有效时间");
  }
  date.setUTCDate(date.getUTCDate() + Number(days));
  return date.toISOString();
}

/**
 * Deterministic mastery transition for one learning evidence record.
 *
 * The caller must derive independence and confidence from server-side state.
 * In particular, a self-reported correct answer or an answer shown before the
 * response can never promote a learner beyond GUIDED.
 */
export function evaluateMasteryTransition({
  kind,
  subject,
  previousStage = "NOT_STARTED",
  correct,
  independent,
  confidence,
  isTransfer = false,
  isRetention = false,
  occurredAt = new Date()
} = {}) {
  if (kind !== "math" && kind !== "dictation") {
    throw new TypeError("kind 只能是 math 或 dictation");
  }
  if (kind === "math" && subject !== "math") {
    throw new TypeError("数学会话 subject 必须为 math");
  }
  if (
    kind === "dictation" &&
    subject !== "chinese" &&
    subject !== "english"
  ) {
    throw new TypeError("听写会话 subject 必须为 chinese 或 english");
  }
  if (typeof correct !== "boolean") {
    throw new TypeError("correct 必须是布尔值");
  }

  const previous = asStage(previousStage);
  const highConfidence = confidence === "verified";
  const canProvideIndependentEvidence =
    correct === true && independent === true && highConfidence;

  let nextStage = previous;
  let masteryReached = false;

  if (!correct) {
    nextStage = "GUIDED";
  } else if (!canProvideIndependentEvidence) {
    nextStage =
      STAGE_ORDER.get(previous) > STAGE_ORDER.get("GUIDED")
        ? previous
        : previous === "NOT_STARTED"
          ? "GUIDED"
          : previous;
  } else if (kind === "math") {
    if (isRetention) {
      if (previous === "TRANSFER" || previous === "RETAINED") {
        nextStage = "RETAINED";
        masteryReached = true;
      } else {
        nextStage = "INDEPENDENT";
      }
    } else if (isTransfer) {
      nextStage =
        previous === "TRANSFER" || previous === "RETAINED"
          ? previous
          : previous === "INDEPENDENT"
            ? "TRANSFER"
            : "INDEPENDENT";
    } else {
      nextStage =
        previous === "RETAINED" || previous === "TRANSFER"
          ? previous
          : "INDEPENDENT";
    }
  } else {
    if (isRetention) {
      if (
        previous === "INDEPENDENT" ||
        previous === "TRANSFER" ||
        previous === "RETAINED"
      ) {
        nextStage = "RETAINED";
        masteryReached = true;
      } else {
        nextStage = "INDEPENDENT";
      }
    } else if (isTransfer) {
      nextStage = "TRANSFER";
    } else {
      nextStage =
        previous === "RETAINED" || previous === "TRANSFER"
          ? previous
          : "INDEPENDENT";
    }
  }

  const intervalDays = intervalForStage(
    nextStage,
    previous,
    correct,
    highConfidence
  );

  return {
    previousStage: previous,
    nextStage,
    masteryReached,
    highConfidenceEvidence: highConfidence,
    independentEvidence: canProvideIndependentEvidence,
    intervalDays,
    nextReviewAt: addDaysIso(occurredAt, intervalDays),
    policyVersion: LEARNING_POLICY_VERSION
  };
}

export function deriveMathAttemptEvidence({
  submittedAnswer,
  expectedAnswer,
  hintLevel,
  answerRevealed,
  matches
}) {
  const correct = matches(submittedAnswer, expectedAnswer);
  const independent = Number(hintLevel || 0) === 0 && !answerRevealed;
  return {
    correct,
    independent,
    confidence: "verified",
    evidenceKind: correct
      ? independent
        ? "math_independent"
        : "math_hint_assisted"
      : "math_incorrect"
  };
}

export function deriveDictationEvidence({
  subject,
  answerMode,
  submittedAnswer = "",
  selfReportedResult = null,
  expectedAnswer,
  hintLevel,
  answerRevealed,
  matches
}) {
  const normalizedMode = String(answerMode || "typed").trim();
  const noHelp = Number(hintLevel || 0) === 0 && !answerRevealed;

  if (normalizedMode === "paper_self_check") {
    if (selfReportedResult !== "correct" && selfReportedResult !== "incorrect") {
      throw new TypeError(
        "paper_self_check 必须提供 selfReportedResult=correct 或 incorrect"
      );
    }
    return {
      correct: selfReportedResult === "correct",
      independent: false,
      confidence: "self_reported",
      evidenceKind:
        selfReportedResult === "correct"
          ? "dictation_self_reported_correct"
          : "dictation_self_reported_incorrect"
    };
  }

  if (normalizedMode === "trusted_review") {
    if (selfReportedResult !== "correct" && selfReportedResult !== "incorrect") {
      throw new TypeError(
        "trusted_review 必须提供 selfReportedResult=correct 或 incorrect"
      );
    }
    return {
      correct: selfReportedResult === "correct",
      // A trusted parent/guardian is recording a paper dictation review.
      // The answer key is necessarily visible during the review; that does
      // not turn the child's independently written answer into a hinted one.
      independent: true,
      confidence: "verified",
      evidenceKind:
        selfReportedResult === "correct"
          ? "dictation_trusted_correct"
          : "dictation_trusted_incorrect"
    };
  }

  if (normalizedMode !== "typed") {
    throw new TypeError(
      "answerMode 只能是 typed、paper_self_check 或 trusted_review"
    );
  }

  const correct = matches(subject, submittedAnswer, expectedAnswer);
  const verified = subject === "english";
  return {
    correct,
    independent: verified && noHelp,
    confidence: verified ? "verified" : "self_reported",
    evidenceKind: verified
      ? correct
        ? "dictation_typed_verified"
        : "dictation_typed_incorrect"
      : correct
        ? "dictation_digital_self_check"
        : "dictation_digital_incorrect"
  };
}

export function normalizeErrorCategory(value, subject) {
  const allowed = new Set(
    subject === "math"
      ? [
          "concept",
          "method",
          "calculation",
          "reading",
          "carelessness",
          "forgetting",
          "state",
          "unknown"
        ]
      : [
          "not_learned",
          "not_heard",
          "sound_spelling",
          "similar_form_or_homophone",
          "spelling_rule",
          "meaning",
          "forgetting",
          "unknown"
        ]
  );
  const normalized = String(value || "").trim();
  return allowed.has(normalized) ? normalized : "unknown";
}
