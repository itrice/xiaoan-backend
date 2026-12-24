import {
  DEFAULT_FAMILY_TIME_ZONE,
  ensureAfterLocalNaturalDay
} from "./family-time.js";

export const LEARNING_POLICY_VERSION = "m1-v3.0";
export const LEGACY_LEARNING_POLICY_VERSION = "m1-v2.0";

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

const ASSISTANCE_LEVELS = new Set([
  "none",
  "recording_only",
  "prompt",
  "explanation",
  "answer",
  "co_work",
  "unknown"
]);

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

export function normalizeAssistance(value) {
  const normalized = String(value || "none").trim().toLowerCase();
  return ASSISTANCE_LEVELS.has(normalized) ? normalized : "unknown";
}

export function hasSubstantiveAssistance(value) {
  const normalized = normalizeAssistance(value);
  return normalized !== "none" && normalized !== "recording_only";
}

function intervalForStage(stage, previousStage, correct, eligible) {
  if (!correct || !eligible) return 1;
  if (stage === "NOT_STARTED" || stage === "GUIDED") return 1;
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

function validateTransitionArguments({ kind, subject, correct }) {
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
}

function applyVerifiedMasteryTransition({
  kind,
  previous,
  isTransfer,
  isRetention
}) {
  let nextStage = previous;
  let masteryReached = false;
  if (kind === "math") {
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
    return { nextStage, masteryReached };
  }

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
  return { nextStage, masteryReached };
}

export function evaluateLegacyMasteryTransition({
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
  validateTransitionArguments({ kind, subject, correct });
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
  } else {
    ({ nextStage, masteryReached } = applyVerifiedMasteryTransition({
      kind,
      previous,
      isTransfer,
      isRetention
    }));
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
    manualCheckEvidence: false,
    delayedManualEvidence: false,
    intervalDays,
    nextReviewAt: addDaysIso(occurredAt, intervalDays),
    policyVersion: LEGACY_LEARNING_POLICY_VERSION
  };
}

/**
 * Deterministic mastery transition for one learning evidence record.
 *
 * New policy:
 * - system verification is the only automatic high-confidence evidence;
 * - manual_check is neutral across student/parent operators;
 * - hints, answer reveal, or substantive assistance can only downgrade;
 * - manual_check can preserve a delayed schedule but cannot self-promote;
 * - every next review is strictly after the server-side local natural day.
 */
export function evaluateMasteryTransition({
  kind,
  subject,
  previousStage = "NOT_STARTED",
  correct,
  independent,
  confidence,
  verification = null,
  assistance = "none",
  isTransfer = false,
  isRetention = false,
  occurredAt = new Date(),
  timeZone = DEFAULT_FAMILY_TIME_ZONE,
  policyVersion = LEARNING_POLICY_VERSION
} = {}) {
  if (policyVersion === LEGACY_LEARNING_POLICY_VERSION) {
    return evaluateLegacyMasteryTransition({
      kind,
      subject,
      previousStage,
      correct,
      independent,
      confidence,
      isTransfer,
      isRetention,
      occurredAt
    });
  }
  if (policyVersion !== LEARNING_POLICY_VERSION) {
    throw new TypeError("policyVersion 不受支持");
  }
  validateTransitionArguments({ kind, subject, correct });

  const previous = asStage(previousStage);
  const previousRank = STAGE_ORDER.get(previous);
  const manualCheck = verification === "manual_check";
  const substantiveHelp = hasSubstantiveAssistance(assistance);
  const independentFromHelp = independent === true && !substantiveHelp;
  const highConfidence =
    confidence === "verified" && !manualCheck && !substantiveHelp;
  const systemIndependent =
    correct === true && independentFromHelp && highConfidence;
  const delayedManual =
    correct === true &&
    manualCheck &&
    independentFromHelp &&
    isRetention &&
    previousRank >= STAGE_ORDER.get("GUIDED");

  let nextStage = previous;
  let masteryReached = false;
  let intervalDays = 1;

  if (!correct) {
    nextStage = "GUIDED";
  } else if (systemIndependent) {
    ({ nextStage, masteryReached } = applyVerifiedMasteryTransition({
      kind,
      previous,
      isTransfer,
      isRetention
    }));
    intervalDays = intervalForStage(nextStage, previous, true, true);
  } else if (delayedManual) {
    // A delayed, unassisted retest is the policy exception that can advance
    // mastery even when verification remains explicitly manual_check. The
    // operator is still audit-only and never upgrades the evidence itself.
    ({ nextStage, masteryReached } = applyVerifiedMasteryTransition({
      kind,
      previous,
      isTransfer,
      isRetention
    }));
    intervalDays = intervalForStage(nextStage, previous, true, true);
  } else if (manualCheck && independentFromHelp) {
    nextStage =
      previousRank >= STAGE_ORDER.get("GUIDED") ? previous : "GUIDED";
    intervalDays = 1;
  } else {
    // A hinted, revealed, co-worked, or otherwise assisted correct response
    // cannot claim independence or preserve a higher stage.
    nextStage = "GUIDED";
    intervalDays = 1;
  }

  const nextReviewAt = ensureAfterLocalNaturalDay(
    addDaysIso(occurredAt, intervalDays),
    occurredAt,
    timeZone
  );

  return {
    previousStage: previous,
    nextStage,
    masteryReached,
    highConfidenceEvidence: systemIndependent,
    independentEvidence: systemIndependent,
    manualCheckEvidence: manualCheck,
    delayedManualEvidence: delayedManual,
    intervalDays,
    nextReviewAt,
    policyVersion: LEARNING_POLICY_VERSION
  };
}

export function deriveMathAttemptEvidence({
  submittedAnswer,
  expectedAnswer,
  hintLevel,
  answerRevealed,
  assistance = "none",
  matches
}) {
  const correct = matches(submittedAnswer, expectedAnswer);
  const independent =
    Number(hintLevel || 0) === 0 &&
    !answerRevealed &&
    !hasSubstantiveAssistance(assistance);
  return {
    correct,
    independent,
    confidence: "verified",
    verification: "system_check",
    evidenceKind: correct
      ? independent
        ? "math_independent"
        : "math_hint_assisted"
      : "math_incorrect"
  };
}

export function deriveLegacyDictationEvidence({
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
      verification: "legacy_paper_self_check",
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
      independent: true,
      confidence: "verified",
      verification: "legacy_trusted_review",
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
    verification: verified ? "system_check" : "legacy_self_reported",
    evidenceKind: verified
      ? correct
        ? "dictation_typed_verified"
        : "dictation_typed_incorrect"
      : correct
        ? "dictation_digital_self_check"
        : "dictation_digital_incorrect"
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
  assistance = "none",
  matches,
  policyVersion = LEARNING_POLICY_VERSION
}) {
  if (policyVersion === LEGACY_LEARNING_POLICY_VERSION) {
    return deriveLegacyDictationEvidence({
      subject,
      answerMode,
      submittedAnswer,
      selfReportedResult,
      expectedAnswer,
      hintLevel,
      answerRevealed,
      matches
    });
  }
  if (policyVersion !== LEARNING_POLICY_VERSION) {
    throw new TypeError("policyVersion 不受支持");
  }

  const normalizedMode = String(answerMode || "typed").trim();
  const noHelp =
    Number(hintLevel || 0) === 0 &&
    !answerRevealed &&
    !hasSubstantiveAssistance(assistance);

  if (normalizedMode === "manual_check") {
    if (selfReportedResult !== "correct" && selfReportedResult !== "incorrect") {
      throw new TypeError(
        "manual_check 必须提供 selfReportedResult=correct 或 incorrect"
      );
    }
    const correct = selfReportedResult === "correct";
    return {
      correct,
      independent: noHelp,
      confidence: "self_reported",
      verification: "manual_check",
      evidenceKind: correct
        ? "dictation_manual_check_correct"
        : "dictation_manual_check_incorrect"
    };
  }

  if (normalizedMode !== "typed") {
    throw new TypeError("新策略 answerMode 只能是 typed 或 manual_check");
  }

  const correct = matches(subject, submittedAnswer, expectedAnswer);
  const systemVerified = subject === "english";
  return {
    correct,
    independent: systemVerified && noHelp,
    confidence: systemVerified ? "verified" : "self_reported",
    verification: systemVerified ? "system_check" : "manual_check",
    evidenceKind: systemVerified
      ? correct
        ? "dictation_typed_verified"
        : "dictation_typed_incorrect"
      : correct
        ? "dictation_typed_manual_check_correct"
        : "dictation_typed_manual_check_incorrect"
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
