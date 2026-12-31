const REPORT_TYPES = new Set(["daily", "weekly"]);
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ARRAY_ITEMS = 200;

export class LegacyReportError extends Error {
  constructor(message, {
    status = 400,
    code = "LEGACY_REPORT_ERROR"
  } = {}) {
    super(message);
    this.name = "LegacyReportError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new LegacyReportError(message, { status, code });
}

function isPlainObject(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value)
  );
}

function safeText(value, maxLength = 500) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).trim().slice(0, maxLength);
}

function nonNegativeInteger(value, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.floor(number);
}

function nullableInteger(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.trunc(number);
}

function nullableRatio(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) return null;
  return number;
}

function safeBoolean(value, fallback = false) {
  return typeof value === "boolean" ? value : fallback;
}

function stringList(value, { maxItems = 20, maxLength = 500 } = {}) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => safeText(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function uniqueStringList(value, options) {
  return [...new Set(stringList(value, options))];
}

function parseReportType(value) {
  const reportType = String(value || "").trim().toLowerCase();
  if (!REPORT_TYPES.has(reportType)) {
    fail(
      400,
      "LEGACY_REPORT_TYPE_INVALID",
      "reportType 只能是 daily 或 weekly"
    );
  }
  return reportType;
}

function parsePeriodKey(value) {
  const periodKey = String(value || "").trim();
  if (!DATE_KEY_PATTERN.test(periodKey)) {
    fail(
      400,
      "LEGACY_REPORT_PERIOD_INVALID",
      "periodKey 必须是有效的 YYYY-MM-DD"
    );
  }
  const [year, month, day] = periodKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    fail(
      400,
      "LEGACY_REPORT_PERIOD_INVALID",
      "periodKey 必须是有效的 YYYY-MM-DD"
    );
  }
  return periodKey;
}

function parseSnapshotPayload(raw, reportType) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const payload = JSON.parse(raw);
    if (!isPlainObject(payload)) return null;
    if (payload.kind && payload.kind !== reportType) return null;
    const recognizable =
      isPlainObject(payload.totals) ||
      Array.isArray(payload.knowledgePoints) ||
      isPlainObject(payload.childSummary) ||
      isPlainObject(payload.parentReport);
    return recognizable ? payload : null;
  } catch {
    return null;
  }
}

function textbookScope(row, payload) {
  const scope = isPlainObject(payload?.textbookScope)
    ? payload.textbookScope
    : {};
  return {
    label:
      safeText(scope.label, 200) ||
      safeText(row.textbook_label, 200) ||
      null,
    grade: nullableInteger(scope.grade),
    semester: safeText(scope.semester, 32) || null,
    note: safeText(scope.note, 100) || "按当时教材"
  };
}

function normalizeTotals(raw) {
  const totals = isPlainObject(raw) ? raw : {};
  return {
    mistakes: nonNegativeInteger(totals.mistakes),
    activeMistakes: nonNegativeInteger(totals.activeMistakes),
    masteredMistakes: nonNegativeInteger(totals.masteredMistakes),
    relearningMistakes: nonNegativeInteger(totals.relearningMistakes),
    attempts: nonNegativeInteger(totals.attempts),
    correctAttempts: nonNegativeInteger(totals.correctAttempts),
    partialAttempts: nonNegativeInteger(totals.partialAttempts),
    incorrectAttempts: nonNegativeInteger(totals.incorrectAttempts),
    independentCorrectAttempts: nonNegativeInteger(
      totals.independentCorrectAttempts
    ),
    hintDependentCorrectAttempts: nonNegativeInteger(
      totals.hintDependentCorrectAttempts
    ),
    hints: nonNegativeInteger(totals.hints)
  };
}

function normalizeRates(raw) {
  const rates = isPlainObject(raw) ? raw : {};
  return {
    accuracy: nullableRatio(rates.accuracy),
    independentCorrectRate: nullableRatio(rates.independentCorrectRate),
    hintDependencyRate: nullableRatio(rates.hintDependencyRate),
    independentAnswerRate: nullableRatio(rates.independentAnswerRate)
  };
}

function normalizeKnowledgePoints(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isPlainObject)
    .slice(0, MAX_ARRAY_ITEMS)
    .map((point) => ({
      knowledgePoint:
        safeText(point.knowledgePoint, 100) || "未分类",
      unit: safeText(point.unit, 200) || null,
      unitTitle: safeText(point.unitTitle, 200) || null,
      teachingUnitNo: nullableInteger(point.teachingUnitNo),
      unitMatched: safeBoolean(point.unitMatched),
      mistakes: nonNegativeInteger(point.mistakes),
      activeMistakes: nonNegativeInteger(point.activeMistakes),
      masteredMistakes: nonNegativeInteger(point.masteredMistakes),
      relearningMistakes: nonNegativeInteger(point.relearningMistakes),
      attempts: nonNegativeInteger(point.attempts),
      correctAttempts: nonNegativeInteger(point.correctAttempts),
      independentCorrectAttempts: nonNegativeInteger(
        point.independentCorrectAttempts
      ),
      hintDependentAttempts: nonNegativeInteger(
        point.hintDependentAttempts
      ),
      hints: nonNegativeInteger(point.hints),
      mastery:
        point.mastery === null || point.mastery === undefined
          ? null
          : nonNegativeInteger(point.mastery)
    }));
}

function normalizeMasteryChanges(rawReport) {
  const changes = isPlainObject(rawReport.masteryChanges)
    ? rawReport.masteryChanges
    : {};
  const parentReport = isPlainObject(rawReport.parentReport)
    ? rawReport.parentReport
    : {};
  const rawItems = Array.isArray(changes.items)
    ? changes.items
    : Array.isArray(parentReport.masteryChanges)
      ? parentReport.masteryChanges
      : [];
  return {
    toMastered: nonNegativeInteger(changes.toMastered),
    toRelearning: nonNegativeInteger(changes.toRelearning),
    items: rawItems
      .filter(isPlainObject)
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => ({
        knowledgePoint:
          safeText(item.knowledgePoint, 100) || "未分类",
        previousStatus: safeText(item.previousStatus, 40) || null,
        nextStatus: safeText(item.nextStatus, 40) || null,
        outcome: safeText(item.outcome, 40) || null,
        independent:
          typeof item.independent === "boolean"
            ? item.independent
            : null,
        createdAt: safeText(item.createdAt, 64) || null
      }))
  };
}

function normalizeSummary(rawReport, reportType) {
  if (reportType === "weekly") {
    const parentReport = isPlainObject(rawReport.parentReport)
      ? rawReport.parentReport
      : {};
    const statements = Array.isArray(parentReport.statements)
      ? parentReport.statements
          .map((statement) =>
            isPlainObject(statement)
              ? safeText(statement.text, 1000)
              : safeText(statement, 1000)
          )
          .filter(Boolean)
          .slice(0, 30)
      : [];
    const summaryText = safeText(parentReport.summaryText, 3000);
    return {
      headline: summaryText || statements[0] || "",
      sentences: statements,
      nextStep: null
    };
  }

  const childSummary = isPlainObject(rawReport.childSummary)
    ? rawReport.childSummary
    : {};
  return {
    headline: safeText(childSummary.headline, 300),
    sentences: stringList(childSummary.sentences, {
      maxItems: 20,
      maxLength: 500
    }),
    nextStep: safeText(childSummary.nextStep, 500) || null
  };
}

function normalizeLimitations(rawReport) {
  const reportLimitations = Array.isArray(rawReport.limitations)
    ? rawReport.limitations
    : [];
  const parentReport = isPlainObject(rawReport.parentReport)
    ? rawReport.parentReport
    : {};
  const parentLimitations = Array.isArray(parentReport.limitations)
    ? parentReport.limitations
    : [];
  return uniqueStringList(
    [...reportLimitations, ...parentLimitations],
    { maxItems: 20, maxLength: 500 }
  );
}

function normalizeAvailableReport(row, rawReport, reportType) {
  const hasData = safeBoolean(
    rawReport.hasData,
    safeBoolean(rawReport.dataStatus?.hasData)
  );
  const period = isPlainObject(rawReport.period)
    ? rawReport.period
    : {};
  return {
    reportType,
    periodKey: row.period_key,
    createdAt: row.created_at,
    snapshotStatus: "available",
    textbookScope: textbookScope(row, rawReport),
    period: {
      from: safeText(period.from, 64) || null,
      to: safeText(period.to, 64) || null
    },
    hasData,
    insufficientData: safeBoolean(
      rawReport.insufficientData,
      !hasData
    ),
    dueCount: nullableInteger(rawReport.dueCount),
    summary: normalizeSummary(rawReport, reportType),
    totals: normalizeTotals(rawReport.totals),
    rates: normalizeRates(rawReport.rates),
    knowledgePoints: normalizeKnowledgePoints(
      rawReport.knowledgePoints
    ),
    masteryChanges: normalizeMasteryChanges(rawReport),
    limitations: normalizeLimitations(rawReport)
  };
}

function normalizeUnavailableReport(row, reportType) {
  return {
    reportType,
    periodKey: row.period_key,
    createdAt: row.created_at,
    snapshotStatus: "unavailable",
    textbookScope: textbookScope(row, null),
    unavailableReason: "snapshot_payload_unavailable"
  };
}

function readReportRow(db, studentId, reportType, periodKey) {
  return db
    .prepare(
      `SELECT report_type, period_key, textbook_label, payload_json,
              created_at
       FROM report_snapshots
       WHERE student_id = ? AND report_type = ? AND period_key = ?`
    )
    .get(studentId, reportType, periodKey);
}

export function createLegacyReportHistoryService({
  repository,
  clock = () => new Date()
} = {}) {
  if (!repository?.db) {
    throw new TypeError(
      "createLegacyReportHistoryService 需要 LearningRepository"
    );
  }
  const db = repository.db;

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
  }

  function requireParentStudent(context) {
    if (!context?.familyId) {
      fail(
        401,
        "PARENT_SESSION_REQUIRED",
        "需要有效的家长会话"
      );
    }
    if (
      context.source !== "parent_session" ||
      !Number.isInteger(Number(context.userId)) ||
      Number(context.userId) <= 0
    ) {
      fail(
        403,
        "LEGACY_REPORT_FORBIDDEN",
        "当前身份不能查看历史报告"
      );
    }
    const studentId = Number(context.studentId);
    if (!Number.isInteger(studentId) || studentId <= 0) {
      fail(
        404,
        "LEGACY_REPORT_NOT_FOUND",
        "当前家庭中没有这个孩子"
      );
    }
    const student = repository.getStudent(studentId, {
      familyId: Number(context.familyId)
    });
    if (
      !student ||
      Number(student.familyId) !== Number(context.familyId) ||
      student.status !== "active"
    ) {
      fail(
        404,
        "LEGACY_REPORT_NOT_FOUND",
        "当前家庭中没有这个孩子"
      );
    }
    return student;
  }

  function list(context) {
    const student = requireParentStudent(context);
    const rows = db
      .prepare(
        `SELECT report_type, period_key, textbook_label, payload_json,
                created_at, id
         FROM report_snapshots
         WHERE student_id = ?
         ORDER BY period_key DESC, report_type ASC, id DESC`
      )
      .all(student.id);
    const reports = rows.map((row) => {
      const reportType = REPORT_TYPES.has(row.report_type)
        ? row.report_type
        : null;
      const payload = reportType
        ? parseSnapshotPayload(row.payload_json, reportType)
        : null;
      return {
        reportType: reportType || row.report_type,
        periodKey: row.period_key,
        createdAt: row.created_at,
        textbookLabel: safeText(row.textbook_label, 200) || null,
        snapshotStatus: payload ? "available" : "unavailable"
      };
    });
    return {
      schemaVersion: 1,
      childId: String(student.id),
      generatedAt: now().toISOString(),
      count: reports.length,
      reports
    };
  }

  function get(context, reportTypeValue, periodKeyValue) {
    const student = requireParentStudent(context);
    const reportType = parseReportType(reportTypeValue);
    const periodKey = parsePeriodKey(periodKeyValue);
    const row = readReportRow(
      db,
      student.id,
      reportType,
      periodKey
    );
    if (!row) {
      fail(
        404,
        "LEGACY_REPORT_NOT_FOUND",
        "没有找到这份历史报告"
      );
    }
    const payload = parseSnapshotPayload(row.payload_json, reportType);
    if (!payload) {
      return {
        schemaVersion: 1,
        childId: String(student.id),
        generatedAt: now().toISOString(),
        report: normalizeUnavailableReport(row, reportType)
      };
    }
    const enriched = repository.enrichReportUnitLabels(payload);
    return {
      schemaVersion: 1,
      childId: String(student.id),
      generatedAt: now().toISOString(),
      report: normalizeAvailableReport(row, enriched, reportType)
    };
  }

  return {
    list,
    get
  };
}
