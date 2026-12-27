import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import { diagnoseMistake } from "./agent.js";
import {
  LEARNING_POLICY_VERSION,
  REVIEW_INTERVAL_DAYS,
  evaluateAttemptState,
  toIsoAfterDays
} from "./domain/learning-policy.js";
import {
  evaluatePartResponses,
  validateSubmittedPartAnswers
} from "./domain/part-evaluation.js";
import { LearningValidationError } from "./domain/errors.js";
import {
  getSchemaVersion,
  migrateDatabase
} from "./migrations.js";
import {
  KNOWLEDGE_CARDS,
  KNOWLEDGE_CONTENT_VERSION,
  KNOWLEDGE_SOURCES
} from "./knowledge/catalog.js";
import {
  buildKnowledgeFtsQuery,
  searchKnowledgeCards,
  segmentKnowledgeText
} from "./knowledge/search.js";
import { evaluateEinkFit } from "./eink/fit.js";
import {
  ATTACHMENT_ASSET_ROLE,
  defaultAttachmentsDirectory,
  MAX_ATTACHMENTS_PER_MISTAKE,
  MAX_ATTACHMENTS_TOTAL_BYTES,
  normalizeAttachmentAssetRole
} from "./attachments.js";
import {
  CURRICULUM_MAPPING_VERSION,
  CURRICULUM_MAPPING_OVERRIDES,
  CURRICULUM_NEW_POINT_NAMES,
  CURRICULUM_POINTS,
  CURRICULUM_SOURCES,
  LEGACY_BEISHIDA_TEXTBOOKS,
  TEXTBOOK_BY_KEY,
  TEXTBOOK_CATALOGS
} from "./curriculum/catalog.js";
import {
  shanghaiDateKey,
  shanghaiDayBounds,
  shanghaiMonthBounds
} from "./feedback-calendar.js";
import {
  MAX_QUESTION_TAGS,
  MAX_SCAN_IMPORT_TAGS,
  normalizeQuestionTag,
  normalizeQuestionTags
} from "./question-bank/tags.js";
import {
  parseCalculationLayout,
  parseQuestionSubject,
  parseQuestionType
} from "./question-bank/subject-policy.js";
import {
  createCandidateFailure,
  detectQuestionFailureCodes,
  failureCodesFromReasons,
  isNoAnswerRequired,
  normalizeCandidateFailures,
  unresolvedBlockerCount
} from "./question-bank/failures.js";

const nowIso = () => new Date().toISOString();
const toolWriteLeaseStorage = new AsyncLocalStorage();
const tenantContextStorage = new AsyncLocalStorage();
const FAMILY_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAMILIES = 5;
const DEFAULT_CHILD_QUOTA = 2;
const DEFAULT_DEVICE_QUOTA = 10;
const LEARNING_CHILD_DATA_DELETE_TABLES = Object.freeze([
  "learning_result_page_grants",
  "learning_page_grants",
  "learning_session_verification_receipts",
  "learning_session_record_items",
  "learning_session_records",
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
]);

function hashFamilySessionToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

function hashInviteCode(code) {
  return createHash("sha256").update(String(code || "").trim()).digest("hex");
}

function normalizeDevicePairingCode(code) {
  return String(code || "").trim().toUpperCase().replace(/\s+/g, "");
}

function hashDevicePairingCode(code) {
  return createHash("sha256")
    .update(normalizeDevicePairingCode(code))
    .digest("hex");
}

function hashDeviceToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

function mapFamilyRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    status: row.status,
    timezone: row.timezone,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapFamilyUserRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    loginName: row.login_name,
    role: row.role,
    status: row.status,
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapFamilyQuotaRow(row) {
  if (!row) return null;
  return {
    familyId: Number(row.family_id),
    maxChildren: Number(row.max_children),
    maxDevices: Number(row.max_devices),
    updatedByType: row.updated_by_type,
    updatedById: row.updated_by_id === null ? null : Number(row.updated_by_id),
    updatedAt: row.updated_at
  };
}

function mapInviteCodeRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    createdByAdmin: Number(row.created_by_admin),
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
    expiresAt: row.expires_at,
    status: row.status,
    usedByFamilyId:
      row.used_by_family_id === null ? null : Number(row.used_by_family_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapPlatformFeatureFlagRow(row) {
  if (!row) return null;
  return {
    key: row.key,
    enabled: Boolean(row.enabled),
    updatedByAdminId:
      row.updated_by_admin_id === null || row.updated_by_admin_id === undefined
        ? null
        : Number(row.updated_by_admin_id),
    updatedAt: row.updated_at
  };
}

function mapDeviceRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    publicId: row.public_id,
    name: row.name,
    kind: row.kind,
    boundStudentId: Number(row.bound_student_id),
    status: row.status,
    cacheEpoch: Number(row.cache_epoch ?? 1),
    pairedAt: row.paired_at,
    lastSeenAt: row.last_seen_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revokedAt: row.revoked_at || null
  };
}

function mapDevicePairingCodeRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    studentId: Number(row.student_id),
    codeHash: row.code_hash,
    status: row.status,
    expiresAt: row.expires_at,
    usedAt: row.used_at || null,
    usedDeviceId:
      row.used_device_id === null ? null : Number(row.used_device_id),
    createdByUserId: Number(row.created_by_user_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapDevicePairingClaimRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    pollSecretHash: row.poll_secret_hash,
    name: row.name,
    kind: row.kind,
    status: row.status,
    familyId: row.family_id === null ? null : Number(row.family_id),
    studentId: row.student_id === null ? null : Number(row.student_id),
    approvedByUserId:
      row.approved_by_user_id === null
        ? null
        : Number(row.approved_by_user_id),
    approvedAt: row.approved_at || null,
    claimedAt: row.claimed_at || null,
    claimedDeviceId:
      row.claimed_device_id === null
        ? null
        : Number(row.claimed_device_id),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at
  };
}

function mapPlatformAdminRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    loginName: row.login_name,
    role: row.role,
    status: row.status,
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapAuditEventRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    actorType: row.actor_type,
    actorId: row.actor_id === null ? null : Number(row.actor_id),
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id === null ? null : Number(row.target_id),
    before: parseJsonObject(row.before_json),
    after: parseJsonObject(row.after_json),
    createdAt: row.created_at
  };
}

function mapPlatformAuditEventRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    adminId: row.admin_id === null ? null : Number(row.admin_id),
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id === null ? null : Number(row.target_id),
    before: parseJsonObject(row.before_json),
    after: parseJsonObject(row.after_json),
    createdAt: row.created_at
  };
}

function normalizeAttemptOutcome(outcome, isCorrect) {
  if (outcome === "correct") return "correct";
  if (outcome === "partial") return "partial";
  if (outcome === "incorrect") return "incorrect";
  if (outcome === "ungraded") return "ungraded";
  return isCorrect ? "correct" : "incorrect";
}

function safeRatio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}

export function runWithToolWriteLease(lease, callback) {
  return toolWriteLeaseStorage.run(lease, callback);
}

export function runWithTenantContext(context, callback) {
  return tenantContextStorage.run(context || null, callback);
}

export function getCurrentTenantContext() {
  return tenantContextStorage.getStore() || null;
}

function resolveDeviceStudentScope(context = getCurrentTenantContext()) {
  if (context?.source !== "device_token") {
    return { restricted: false, studentId: null };
  }
  const studentId = Number(context.studentId);
  return {
    restricted: true,
    studentId:
      Number.isInteger(studentId) && studentId > 0 ? studentId : null
  };
}

function assertToolWriteAllowed() {
  const lease = toolWriteLeaseStorage.getStore();
  if (lease?.aborted) {
    throw new Error("工具执行已超时，禁止继续写入数据");
  }
}

function parseJson(text) {
  if (!text) return [];
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function parseJsonObject(text) {
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}

function hasMeaningfulText(value) {
  if (typeof value === "string") return Boolean(value.trim());
  if (value && typeof value === "object") {
    return ["name", "title", "url", "publisher", "description", "value"].some(
      (key) => hasMeaningfulText(value[key])
    );
  }
  return false;
}

function normalizeQuestionSourceInfo({ content, source, copyright, license } = {}) {
  return {
    source:
      source ??
      content?.source ??
      content?.sourceInfo ??
      content?.citation ??
      null,
    copyright:
      copyright ??
      content?.copyright ??
      content?.copyrightNotice ??
      null,
    license: license ?? content?.license ?? content?.licenseInfo ?? null
  };
}

function assertPublicQuestionPublishable(sourceInfo = {}, content = {}) {
  const normalized = normalizeQuestionSourceInfo({ content, ...sourceInfo });
  if (!hasMeaningfulText(normalized.source)) {
    const error = new Error("公共题发布前必须填写来源");
    error.status = 400;
    error.code = "PUBLIC_QUESTION_SOURCE_REQUIRED";
    throw error;
  }
  if (
    !hasMeaningfulText(normalized.copyright) &&
    !hasMeaningfulText(normalized.license)
  ) {
    const error = new Error("公共题发布前必须填写版权或授权说明");
    error.status = 400;
    error.code = "PUBLIC_QUESTION_COPYRIGHT_REQUIRED";
    throw error;
  }
  return normalized;
}

function buildMistakeDiagnosis(input) {
  const base = diagnoseMistake(input);
  const confirmed = input.confirmedDiagnosis;
  if (!confirmed || typeof confirmed !== "object") {
    return {
      ...base,
      _meta: {
        acceptedByUser: false,
        provider: "rules",
        model: "",
        promptVersion: "",
        rawOutput: {}
      }
    };
  }

  const knowledgePoint =
    String(input.knowledgePoint || "").trim() ||
    String(confirmed.knowledgePoint || "").trim() ||
    base.knowledgePoint;
  const errorType =
    String(input.errorType || "").trim() ||
    String(confirmed.errorType || "").trim() ||
    base.errorType;
  const hint =
    String(confirmed.initialHint || "").trim() || base.hint;
  const diagnosis = [
    `初步归因：${errorType}。`,
    confirmed.errorStep
      ? `可能出错步骤：${confirmed.errorStep}`
      : "",
    confirmed.missingConcept
      ? `需要补足：${confirmed.missingConcept}`
      : "",
    ...(confirmed.evidence || []).map((item) => `依据：${item}`)
  ]
    .filter(Boolean)
    .join("\n");

  return {
    ...base,
    knowledgePoint,
    errorType,
    hint,
    diagnosis,
    confidence: confirmed.confidence ?? base.confidence,
    knowledgeSources: confirmed.knowledgeSources || [],
    partAnalyses: confirmed.partAnalyses || [],
    _meta: {
      acceptedByUser: true,
      provider: confirmed.provider || "rules",
      model: confirmed.model || "",
      promptVersion: confirmed.promptVersion || "",
      agentRunId: confirmed.agentRunId || null,
      rawOutput: confirmed.rawOutput || confirmed
    }
  };
}

function buildGeneralSubjectDiagnosis(input, subject) {
  const confirmed =
    input.confirmedDiagnosis && typeof input.confirmedDiagnosis === "object"
      ? input.confirmedDiagnosis
      : {};
  const knowledgePoint =
    String(input.knowledgePoint || "").trim() ||
    String(confirmed.knowledgePoint || "").trim() ||
    "待归类";
  const errorType =
    String(input.errorType || "").trim() ||
    String(confirmed.errorType || "").trim() ||
    "待确认";
  return {
    knowledgePoint,
    errorType,
    errorStep: String(confirmed.errorStep || ""),
    missingConcept: String(confirmed.missingConcept || ""),
    hint: String(confirmed.initialHint || ""),
    methodSteps: [],
    commonErrors: [],
    diagnosis: String(confirmed.diagnosis || ""),
    confidence: confirmed.confidence ?? null,
    evidence: Array.isArray(confirmed.evidence) ? confirmed.evidence : [],
    knowledgeSources: Array.isArray(confirmed.knowledgeSources)
      ? confirmed.knowledgeSources
      : [],
    _meta: {
      acceptedByUser: Boolean(input.confirmedDiagnosis),
      provider: "manual",
      model: subject,
      promptVersion: "",
      rawOutput: input.confirmedDiagnosis || {}
    }
  };
}

function mapDraft(row) {
  if (!row) return null;
  const storedDiagnosis = parseJsonObject(row.diagnosis_json);
  const draftMetadata =
    storedDiagnosis._draft &&
    typeof storedDiagnosis._draft === "object" &&
    !Array.isArray(storedDiagnosis._draft)
      ? storedDiagnosis._draft
      : {};
  const { _draft: _ignoredDraftMetadata, ...diagnosis } = storedDiagnosis;
  return {
    id: row.id,
    studentId: row.student_id,
    question: row.question,
    studentAnswer: row.student_answer,
    correctAnswer: row.correct_answer,
    analysis: row.analysis,
    knowledgePoint: row.knowledge_point,
    errorType: row.error_type,
    questionType: draftMetadata.questionType || "general",
    calculationLayout: draftMetadata.calculationLayout || null,
    diagnosis,
    parts: parseJson(row.parts_json),
    status: row.status,
    savedMistakeId: row.saved_mistake_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at
  };
}

function splitAcceptedAnswers(value) {
  return String(value || "")
    .split(/[或;；\n]/)
    .map((answer) => answer.trim())
    .filter(Boolean);
}

function normalizePartCalculationLayout(questionType, value) {
  if (value === undefined || value === null || value === "") return null;
  return parseCalculationLayout(
    questionType || "general",
    String(value).trim()
  );
}

function normalizeParts(input, { questionType = null } = {}) {
  const sourceParts =
    Array.isArray(input.parts) && input.parts.length
      ? input.parts
      : [
          {
            label: "",
            prompt: "",
            studentAnswer: input.studentAnswer || "",
            answerType: "auto",
            comparisonRule: "auto",
            knowledgePoint: input.knowledgePoint || "",
            acceptedAnswers: splitAcceptedAnswers(input.correctAnswer)
          }
        ];

  return sourceParts.map((part, index) => {
    const acceptedAnswers = Array.isArray(part.acceptedAnswers)
      ? part.acceptedAnswers
          .map((answer) => String(answer || "").trim())
          .filter(Boolean)
      : splitAcceptedAnswers(part.correctAnswer);
    return {
      partNo: index + 1,
      label: String(part.label || "").trim(),
      prompt: String(part.prompt || "").trim(),
      studentAnswer: String(part.studentAnswer || "").trim(),
      answerType: String(part.answerType || "auto"),
      comparisonRule: String(part.comparisonRule || "auto"),
      knowledgePoint: String(part.knowledgePoint || "").trim(),
      hint: String(part.hint || "").trim(),
      explanation: String(part.explanation || "").trim(),
      calculationLayout: normalizePartCalculationLayout(
        questionType,
        part.calculationLayout
      ),
      acceptedAnswers
    };
  });
}

function mapPart(row, answers = [], { includeSolution = false } = {}) {
  const part = {
    id: row.id,
    partNo: row.part_no,
    label: row.label,
    prompt: row.prompt,
    studentAnswer: row.student_answer,
    answerType: row.answer_type,
    comparisonRule: row.comparison_rule,
    knowledgePoint: row.knowledge_point,
    calculationLayout: row.calculation_layout || null
  };
  if (includeSolution) {
    part.hint = row.hint;
    part.explanation = row.explanation;
    part.acceptedAnswers = answers;
  }
  return part;
}

const ATTACHMENT_SELECT = `
  SELECT a.*,
         c.storage_key AS crop_storage_key,
         c.mime_type AS crop_mime_type,
         c.byte_size AS crop_byte_size,
         c.width AS crop_width_px,
         c.height AS crop_height_px,
         c.sha256 AS crop_sha256,
         c.crop_x,
         c.crop_y,
         c.crop_width,
         c.crop_height,
         c.rotation,
         c.source_width,
         c.source_height,
         c.updated_at AS crop_updated_at
  FROM attachments a
  LEFT JOIN attachment_crops c ON c.attachment_id = a.id
`;

function mapAttachment(row) {
  if (!row) return null;
  const hasCrop = Boolean(row.crop_storage_key);
  const version = encodeURIComponent(row.crop_updated_at || row.created_at);
  return {
    id: row.id,
    kind: row.kind,
    assetRole: row.asset_role || ATTACHMENT_ASSET_ROLE.CONTENT,
    mimeType: hasCrop ? row.crop_mime_type : row.mime_type,
    byteSize: hasCrop ? row.crop_byte_size : row.byte_size,
    width: hasCrop ? row.crop_width_px : row.width,
    height: hasCrop ? row.crop_height_px : row.height,
    url: `/api/attachments/${row.id}`,
    displayUrl: `/api/attachments/${row.id}?variant=${
      hasCrop ? "crop" : "original"
    }&v=${version}`,
    originalUrl: `/api/attachments/${row.id}?variant=original`,
    hasCrop,
    crop: hasCrop
      ? {
          x: row.crop_x,
          y: row.crop_y,
          width: row.crop_width,
          height: row.crop_height,
          rotation: row.rotation,
          sourceWidth: row.source_width,
          sourceHeight: row.source_height,
          updatedAt: row.crop_updated_at
        }
      : null,
    createdAt: row.created_at
  };
}

function normalizeAttachmentIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new LearningValidationError(
      "INVALID_ATTACHMENTS",
      "图片附件列表格式无效"
    );
  }
  const ids = [];
  for (const valueId of value) {
    const id = Number(valueId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LearningValidationError(
        "INVALID_ATTACHMENTS",
        "图片附件编号无效"
      );
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_ATTACHMENTS_PER_MISTAKE) {
    throw new LearningValidationError(
      "TOO_MANY_ATTACHMENTS",
      `每道错题最多添加 ${MAX_ATTACHMENTS_PER_MISTAKE} 张图片`
    );
  }
  return ids;
}

function mapMistake(row, { includeSolution = false } = {}) {
  if (!row) return null;
  const mistake = {
    id: row.id,
    subject: row.subject,
    question: row.question,
    studentAnswer: row.student_answer,
    knowledgePoint: row.knowledge_point,
    textbookId: row.textbook_id ?? null,
    curriculumPointId: row.curriculum_point_id ?? null,
    curriculumStatus: row.curriculum_status || "legacy",
    errorType: row.error_type,
    revision: row.revision,
    questionType: row.question_type || "general",
    calculationLayout: row.calculation_layout || null,
    completenessStatus: row.completeness_status || "confirmed",
    sourceStatus: row.source_status || "legacy",
    answerReviewStatus: row.answer_review_status || "confirmed",
    einkFitStatus: row.eink_fit_status || "unchecked",
    status: row.status,
    consecutiveCorrect: row.consecutive_correct,
    attemptCount: row.attempt_count,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastReviewedAt: row.last_reviewed_at
  };
  if (includeSolution) {
    Object.assign(mistake, {
      correctAnswer: row.correct_answer,
      analysis: row.analysis,
      hint: row.hint,
      methodSteps: parseJson(row.method_steps),
      commonErrors: parseJson(row.common_errors),
      diagnosis: row.diagnosis
    });
  }
  return mistake;
}

function mapTextbook(row) {
  if (!row) return null;
  return {
    id: row.id,
    textbookKey: row.textbook_key,
    editionKey: row.edition_key,
    publisher: row.publisher,
    edition: row.edition,
    grade: row.grade,
    semester: row.semester,
    subject: row.subject,
    displayName: row.display_name,
    selectable: row.selectable === 1,
    reviewStatus: row.review_status,
    sourceKey: row.source_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapCurriculumPoint(row) {
  if (!row) return null;
  return {
    id: row.id,
    textbookId: row.textbook_id,
    unitId: row.unit_id,
    unitNo: row.unit_no,
    unitTitle: row.unit_title,
    teachingUnitNo: row.teaching_unit_no ?? null,
    name: row.name,
    slug: row.slug,
    aliases: parseJson(row.aliases_json),
    semanticKeys: parseJson(row.semantic_keys_json),
    sourceKnowledgeSlug: row.source_knowledge_slug,
    position: row.position,
    reviewStatus: row.review_status,
    sourceKey: row.source_key,
    contentVersion: row.content_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function curriculumUnitLabel(textbook, point) {
  if (!point) return "";
  return point.teachingUnitNo == null
    ? `${textbook.displayName} · 附加板块 · ${point.unitTitle}`
    : `${textbook.displayName} 第${point.teachingUnitNo}单元 ${point.unitTitle}`;
}

function mapCurriculumMapping(row) {
  if (!row) return null;
  return {
    id: row.id,
    mappingVersion: row.mapping_version,
    sourceTextbookId: row.source_textbook_id,
    targetTextbookId: row.target_textbook_id,
    sourcePointId: row.source_point_id,
    targetPointId: row.target_point_id,
    status: row.status,
    requiresConfirmation: row.requires_confirmation === 1,
    confidence: row.confidence,
    note: row.note,
    sourcePointName: row.source_point_name || "",
    targetPointName: row.target_point_name || "",
    targetUnitTitle: row.target_unit_title || ""
  };
}

function slugToken(value) {
  const normalized = String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || createHash("sha1").update(String(value || "")).digest("hex").slice(0, 12);
}

function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dayRangeForKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  const start = new Date(year, month - 1, day);
  const end = new Date(year, month - 1, day + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function withTextbookScope(report, textbook, note = "按当时教材") {
  if (!textbook) return report;
  return {
    ...report,
    textbookScope: {
      textbookId: textbook.id,
      label: textbook.displayName,
      semester: textbook.semester,
      grade: textbook.grade,
      note
    }
  };
}

function curriculumValidationError(code, message, status = 400) {
  const error = new LearningValidationError(code, message);
  error.status = status;
  return error;
}

export const QUESTION_SCAN_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SCAN_CANDIDATES = 20;
export const MAX_SCAN_IMAGES = 1;

const SCAN_COMPLETENESS = new Set(["complete", "incomplete", "unknown"]);
const SCAN_ANSWER_TYPES = new Set([
  "auto",
  "text",
  "number",
  "fraction",
  "percent",
  "ratio"
]);

function normalizeScanRegion(value, { strict = false } = {}) {
  if (value === undefined || value === null || value === "") {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    if (strict) {
      throw new LearningValidationError("INVALID_SCAN_REGION", "候选区域格式无效");
    }
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const region = {
    x: Number(value.x),
    y: Number(value.y),
    width: Number(value.width),
    height: Number(value.height)
  };
  const valid =
    Number.isFinite(region.x) &&
    Number.isFinite(region.y) &&
    Number.isFinite(region.width) &&
    Number.isFinite(region.height) &&
    region.x >= 0 &&
    region.y >= 0 &&
    region.width > 0 &&
    region.height > 0 &&
    region.x + region.width <= 1.000001 &&
    region.y + region.height <= 1.000001;
  if (!valid) {
    if (strict) {
      throw new LearningValidationError(
        "INVALID_SCAN_REGION",
        "候选区域必须在整张图片范围内"
      );
    }
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  return {
    x: Math.max(0, region.x),
    y: Math.max(0, region.y),
    width: Math.min(1 - Math.max(0, region.x), region.width),
    height: Math.min(1 - Math.max(0, region.y), region.height)
  };
}

function normalizeScanCompleteness(value) {
  const text = String(value || "").trim();
  return SCAN_COMPLETENESS.has(text) ? text : "unknown";
}

function normalizeScanBoolean(value) {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  return false;
}

function normalizeOptionalConfidence(value) {
  if (value === null || value === undefined || value === "") return null;
  const confidence = Number(value);
  return Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
    ? confidence
    : null;
}

function normalizeScanCandidateParts(
  value,
  {
    prompt = "",
    studentAnswer = "",
    suggestedAnswer = "",
    confidence = null,
    pendingReasons = [],
    questionType = null
  } = {}
) {
  const source =
    Array.isArray(value) && value.length
      ? value
      : [
          {
            label: "小问 1",
            prompt,
            studentAnswer,
            suggestedAnswer,
            answerType: "auto",
            confidence,
            pendingReasons,
            answerSource: "system_suggested"
          }
        ];
  return source.slice(0, 20).map((part, index) => {
    const acceptedAnswers = Array.isArray(part?.acceptedAnswers)
      ? part.acceptedAnswers
      : [];
    const answer = String(
      part?.suggestedAnswer ||
        part?.correctAnswer ||
        acceptedAnswers.join("；") ||
        (source.length === 1 ? suggestedAnswer : "")
    )
      .trim()
      .slice(0, 2000);
    const partConfidence = Number(part?.confidence);
    const reasons = Array.isArray(part?.pendingReasons)
      ? part.pendingReasons
      : part?.pendingReasons
        ? [part.pendingReasons]
        : [];
    return {
      partNo: index + 1,
      label: String(part?.label || `小问 ${index + 1}`)
        .trim()
        .slice(0, 50),
      prompt: String(
        part?.prompt || (source.length === 1 ? prompt : "")
      )
        .trim()
        .slice(0, 2000),
      studentAnswer: String(
        part?.studentAnswer || (source.length === 1 ? studentAnswer : "")
      )
        .trim()
        .slice(0, 2000),
      suggestedAnswer: answer,
      answerType: SCAN_ANSWER_TYPES.has(String(part?.answerType || "auto"))
        ? String(part?.answerType || "auto")
        : "auto",
      calculationLayout: normalizePartCalculationLayout(
        questionType,
        part?.calculationLayout
      ),
      confidence:
        part?.confidence !== null &&
        part?.confidence !== undefined &&
        Number.isFinite(partConfidence) &&
        partConfidence >= 0 &&
        partConfidence <= 1
          ? partConfidence
          : source.length === 1 &&
              confidence !== null &&
              confidence !== undefined &&
              Number.isFinite(Number(confidence))
            ? normalizeOptionalConfidence(confidence)
            : null,
      pendingReasons: [
        ...new Set(
          reasons
            .map((reason) => String(reason || "").trim().slice(0, 100))
            .filter(Boolean)
        )
      ].slice(0, 20),
      answerSource:
        part?.answerSource === "user_confirmed"
          ? "user_confirmed"
          : "system_suggested",
      origin: ["printed", "handwritten", "model", "user"].includes(
        part?.origin
      )
        ? part.origin
        : "model",
      suggestedAnswerOrigin: ["model", "user"].includes(
        part?.suggestedAnswerOrigin
      )
        ? part.suggestedAnswerOrigin
        : part?.answerSource === "user_confirmed"
          ? "user"
          : "model",
      answerReviewStatus: part?.answerReviewStatus === "confirmed"
        ? "confirmed"
        : part?.answerSource === "user_confirmed"
          ? "confirmed"
          : "pending"
    };
  });
}

function candidateFailureTargetFields(candidate) {
  return {
    candidateId: null,
    field: candidate?.field || "",
    partNo: candidate?.partNo || null,
    blockIds: Array.isArray(candidate?.blockIds)
      ? candidate.blockIds
      : [],
    region: candidate?.region || null
  };
}

function deriveCandidateFailures(candidate, { manualEdited = false } = {}) {
  const failures = normalizeCandidateFailures(candidate?.failures || []);
  const add = (code, target = {}) => {
    if (failures.some((failure) => failure.code === code)) return;
    const failure = createCandidateFailure(code, {
      ...candidateFailureTargetFields(candidate),
      ...target
    });
    if (failure) failures.push(failure);
  };

  const text = String(candidate?.text || "").trim();
  const parts = Array.isArray(candidate?.parts) ? candidate.parts : [];
  if (!text) add("MISSING_QUESTION", { field: "text" });
  if (!manualEdited) {
    for (const reason of Array.isArray(candidate?.pendingReasons)
      ? candidate.pendingReasons
      : []) {
      const code = failureCodesFromReasons([reason])[0];
      if (code) add(code);
    }
    for (const [index, part] of parts.entries()) {
      for (const reason of Array.isArray(part?.pendingReasons)
        ? part.pendingReasons
        : []) {
        const code = failureCodesFromReasons([reason])[0];
        if (code) add(code, {
          scope: "part",
          partNo: index + 1,
          field: `parts[${index}]`
        });
      }
    }
  }
  for (const [index, part] of parts.entries()) {
    if (!String(part?.prompt || "").trim()) {
      add("MISSING_PART", {
        scope: "part",
        partNo: index + 1,
        field: `parts[${index}].prompt`
      });
    }
    const prompt = String(part?.prompt || "");
    const answer = String(part?.suggestedAnswer || "").trim();
    if (!answer && isNoAnswerRequired(candidate?.questionType, prompt)) {
      add("NO_ANSWER_REQUIRED", {
        scope: "part",
        partNo: index + 1,
        field: `parts[${index}].suggestedAnswer`
      });
    } else if (!answer) {
      add("ANSWER_MISSING", {
        scope: "part",
        partNo: index + 1,
        field: `parts[${index}].suggestedAnswer`
      });
    }
    for (const code of detectQuestionFailureCodes(prompt)) {
      add(code, {
        scope: "field",
        partNo: index + 1,
        field: `parts[${index}].prompt`
      });
    }
  }
  for (const code of detectQuestionFailureCodes(text)) {
    add(code, { scope: "field", field: "text" });
  }
  if (Number(candidate?.uncoveredInkRatio) >= 0.18) {
    add("HANDWRITING_UNRECOGNIZED", {
      scope: "field",
      field: "studentAnswer",
      uncoveredInkRatio: Number(candidate.uncoveredInkRatio)
    });
  }
  return normalizeCandidateFailures(failures);
}

function mapQuestionContentUnit(row) {
  return {
    id: row.id,
    position: row.position,
    type: row.unit_type,
    text: row.text_content,
    attachmentId: row.attachment_id,
    region: parseJsonObject(row.region_json),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapQuestionSource(row) {
  return {
    id: row.id,
    status: row.status,
    sourceType: row.source_type,
    name: row.name,
    locator: parseJsonObject(row.locator_json),
    confidence: row.confidence,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export const QUESTION_IS_MISTAKE_SQL = `(
  EXISTS (
    SELECT 1 FROM question_categories qc
    WHERE qc.question_id = m.id AND qc.category = 'mistake'
  )
  OR NOT EXISTS (
    SELECT 1 FROM question_categories qc
    WHERE qc.question_id = m.id
  )
)`;

function mapCandidateFailureRow(row) {
  return {
    id: row.id,
    code: row.code,
    severity: row.severity,
    retryable: row.retryable === 1,
    target: parseJsonObject(row.target_json),
    resolution: row.resolution,
    resolvedBy: row.resolved_by || null,
    resolvedAt: row.resolved_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizeAnalysisStatus(value, fallback = "pending") {
  return ["pending", "running", "succeeded", "failed"].includes(value)
    ? value
    : fallback;
}

function normalizeSolutionSteps(value) {
  return (Array.isArray(value) ? value : [])
    .slice(0, 20)
    .map((step) => String(step || "").trim().slice(0, 2000))
    .filter(Boolean);
}

function normalizeReviewStatus(value, fallback = "pending") {
  return ["pending", "confirmed", "excluded"].includes(value)
    ? value
    : fallback;
}

function mapQuestionScanCandidate(row, scanId, failures = []) {
  const analysis = parseJsonObject(row.analysis_json);
  const analysisStage =
    analysis.analysisStage === "discovered" ? "discovered" : "analyzed";
  const parts =
    analysisStage === "discovered"
      ? []
      : normalizeScanCandidateParts(analysis.parts, {
          prompt: row.recognized_text,
          studentAnswer: analysis.studentAnswer,
          suggestedAnswer: analysis.suggestedAnswer,
          confidence: row.confidence,
          pendingReasons: analysis.pendingReasons,
          questionType: analysis.questionType || "general"
        });
  const solutionThought = String(
    analysis.solutionThought || analysis.analysis || ""
  )
    .trim()
    .slice(0, 4000);
  const solutionSteps = normalizeSolutionSteps(analysis.solutionSteps);
  const suggestedAnswer = String(analysis.suggestedAnswer || "");
  return {
    id: row.id,
    candidateNo: row.candidate_no,
    status: row.status,
    completenessStatus: row.completeness_status,
    suspectedWrong: row.suspected_wrong === 1,
    answerPending: row.answer_pending === 1,
    selected: row.selected === 1,
    manuallySelected: row.manually_selected === 1,
    text: row.recognized_text,
    questionNo: analysis.questionNo || row.candidate_no,
    analysisStage,
    questionType: analysis.questionType || "general",
    calculationLayout: analysis.calculationLayout || null,
    solutionThought,
    solutionSteps,
    solutionPending: !solutionThought || !solutionSteps.length,
    answer: String(analysis.answer || suggestedAnswer),
    options: Array.isArray(analysis.options) ? analysis.options : [],
    studentAnswer: analysis.studentAnswer || "",
    suggestedAnswer,
    parts,
    pendingReasons: failures
      .filter((failure) => !failure.resolvedAt)
      .map((failure) => failure.code),
    failures,
    unresolvedBlockerCount: unresolvedBlockerCount(failures),
    warningCount: failures.filter(
      (failure) => failure.severity === "warning" && !failure.resolvedAt
    ).length,
    sourceBlocks: Array.isArray(analysis.sourceBlocks)
      ? analysis.sourceBlocks
      : [],
    confidence: row.confidence,
    region: normalizeScanRegion(parseJsonObject(row.region_json)),
    recognitionError: row.recognition_error,
    imageUrl: `/api/questions/scans/${scanId}/candidates/${row.id}/image`,
    importedQuestionId: row.imported_question_id || null,
    analysisStatus: normalizeAnalysisStatus(row.analysis_status),
    reviewStatus: normalizeReviewStatus(row.review_status),
    version: Number(row.version) || 1,
    pageNo: Number(row.page_no) || 1,
    reviewedBy: row.reviewed_by || null,
    reviewedAt: row.reviewed_at || null,
    importedAt: row.imported_at || null,
    importBatchId: row.import_batch_id || null,
    hasAnalysisRaw: Boolean(String(row.analysis_raw_json || "")),
    analysisVersion: row.analysis_version || "",
    promptVersion: row.prompt_version || "",
    ocrRunId: row.ocr_run_id || "",
    canConfirm:
      normalizeAnalysisStatus(row.analysis_status) === "succeeded" &&
      normalizeReviewStatus(row.review_status) !== "excluded" &&
      !row.imported_question_id &&
      unresolvedBlockerCount(failures) === 0,
    canImport:
      normalizeAnalysisStatus(row.analysis_status) === "succeeded" &&
      normalizeReviewStatus(row.review_status) === "confirmed" &&
      !row.imported_question_id &&
      unresolvedBlockerCount(failures) === 0 &&
      Boolean(String(row.recognized_text || "").trim()),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class LearningRepository {
  constructor(filePath = ":memory:", { attachmentDirectory } = {}) {
    let existingDatabase = false;
    if (filePath !== ":memory:") {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      try {
        const stats = fs.statSync(filePath);
        existingDatabase = stats.isFile() && stats.size > 0;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }

    this.db = new DatabaseSync(filePath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.lastBackupPath = null;
    this.attachmentDirectory = attachmentDirectory
      ? path.resolve(attachmentDirectory)
      : defaultAttachmentsDirectory(filePath);

    try {
      migrateDatabase(this.db, {
        beforeMigration: ({ targetVersion }) => {
          if (existingDatabase) {
            this.lastBackupPath = this.createMigrationBackup(
              filePath,
              targetVersion
            );
          }
        }
      });
      this.syncKnowledgeBase();
      this.syncCurriculum();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  createMigrationBackup(filePath, targetVersion) {
    const backupDirectory = path.join(path.dirname(filePath), "backups");
    fs.mkdirSync(backupDirectory, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupName = `${path.basename(filePath)}.before-v${targetVersion}-${timestamp}-${process.pid}.bak`;
    const backupPath = path.join(backupDirectory, backupName);
    const escapedBackupPath = backupPath.replaceAll("'", "''");
    this.db.exec(`VACUUM INTO '${escapedBackupPath}'`);

    const verification = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const result = verification.prepare("PRAGMA quick_check").get();
      if (result.quick_check !== "ok") {
        throw new Error("迁移备份完整性检查失败");
      }
    } finally {
      verification.close();
      for (const suffix of ["-shm", "-wal"]) {
        const sidecarPath = `${backupPath}${suffix}`;
        if (fs.existsSync(sidecarPath)) {
          fs.unlinkSync(sidecarPath);
        }
      }
    }
    return backupPath;
  }

  getSchemaVersion() {
    return getSchemaVersion(this.db);
  }

  getFamily(familyId) {
    const row = this.db
      .prepare(
        `SELECT id, name, status, timezone, created_at, updated_at
         FROM families WHERE id = ?`
      )
      .get(Number(familyId));
    return mapFamilyRow(row);
  }

  getDefaultFamily() {
    const row = this.db
      .prepare(
        `SELECT id, name, status, timezone, created_at, updated_at
         FROM families
         WHERE status = 'active'
         ORDER BY id
         LIMIT 1`
      )
      .get();
    return mapFamilyRow(row);
  }

  listFamilies({ limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 200));
    return this.db
      .prepare(
        `SELECT id, name, status, timezone, created_at, updated_at
         FROM families
         ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit)
      .map(mapFamilyRow);
  }

  setFamilyStatus({ familyId, status } = {}) {
    const normalized = String(status || "");
    if (!["active", "disabled"].includes(normalized)) {
      throw new Error("家庭状态无效");
    }
    const before = this.getFamily(familyId);
    if (!before) throw new Error("家庭不存在");
    const timestamp = nowIso();
    this.db
      .prepare(
        "UPDATE families SET status = ?, updated_at = ? WHERE id = ?"
      )
      .run(normalized, timestamp, before.id);
    return { before, after: this.getFamily(before.id) };
  }

  questionBankVisibilityClause(context = getCurrentTenantContext()) {
    if (!context) {
      return { clause: "1 = 1", parameters: [] };
    }
    if (context.source === "platform_admin") {
      return { clause: "q.scope = 'public'", parameters: [] };
    }
    return {
      clause: "(q.scope = 'public' OR q.owner_family_id = ?)",
      parameters: [Number(context.familyId)]
    };
  }

  createQuestionBankQuestion({
    scope = "family",
    ownerFamilyId = null,
    subject,
    grade = null,
    content,
    textbookAlignments = [],
    contentTags = [],
    createdByType = "parent",
    createdById = null,
    status = null,
    source = null,
    copyright = null,
    license = null
  } = {}) {
    const context = getCurrentTenantContext();
    const normalizedScope = String(scope);
    if (!["public", "family"].includes(normalizedScope)) {
      throw new Error("题目作用域无效");
    }
    if (!content || typeof content !== "object" || Array.isArray(content)) {
      throw new Error("题目内容必须是对象");
    }
    if (
      normalizedScope === "public" &&
      !["admin", "platform_admin"].includes(createdByType)
    ) {
      throw new Error("只有平台管理员可以创建公共题");
    }
    let familyId = null;
    if (normalizedScope === "family") {
      familyId = ownerFamilyId ?? context?.familyId ?? this.getDefaultFamily()?.id;
      if (!familyId) throw new Error("家庭题必须指定所属家庭");
      if (
        context &&
        context.source !== "platform_admin" &&
        Number(context.familyId) !== Number(familyId)
      ) {
        throw new Error("不能为其他家庭创建题目");
      }
    }
    const parsedSubject = parseQuestionSubject(subject);
    const isPublic = normalizedScope === "public";
    const requestedStatus =
      status === null || status === undefined
        ? isPublic
          ? "draft"
          : "published"
        : String(status);
    if (!["draft", "reviewing", "published"].includes(requestedStatus)) {
      throw new Error("题目状态无效");
    }
    if (isPublic && requestedStatus === "published") {
      const error = new Error("公共题必须先保存草稿或送审，不能创建即发布");
      error.status = 400;
      error.code = "PUBLIC_QUESTION_REVIEW_REQUIRED";
      throw error;
    }
    const sourceInfo = normalizeQuestionSourceInfo({
      content,
      source,
      copyright,
      license
    });
    const timestamp = nowIso();
    const contentJson = JSON.stringify(content);
    const contentHash = createHash("sha256").update(contentJson).digest("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const question = this.db
        .prepare(
          `INSERT INTO questions (
            scope, owner_family_id, status, current_version_id,
            origin_question_id, origin_version_id, subject, grade,
            textbook_alignments_json, content_tags_json,
            created_by_type, created_by_id, created_at, updated_at
          ) VALUES (?, ?, 'draft', NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          normalizedScope,
          familyId,
          parsedSubject,
          grade === null ? null : Number(grade),
          JSON.stringify(textbookAlignments || []),
          JSON.stringify(contentTags || []),
          createdByType,
          createdById,
          timestamp,
          timestamp
        );
      const questionId = Number(question.lastInsertRowid);
      const version = this.db
        .prepare(
          `INSERT INTO question_versions (
            question_id, version_no, content_json, content_hash, source_json,
            published_at,
            published_by_type, published_by_id, created_at
          ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          questionId,
          contentJson,
          contentHash,
          JSON.stringify(sourceInfo),
          timestamp,
          createdByType,
          createdById,
          timestamp
        );
      const versionId = Number(version.lastInsertRowid);
      this.db
        .prepare(
          `UPDATE questions
           SET status = ?, current_version_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(requestedStatus, versionId, timestamp, questionId);
      this.db.exec("COMMIT");
      return this.getQuestionBankQuestion(questionId, { includeContent: true });
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  addQuestionBankVersion(
    questionId,
    {
      content,
      publishedByType = "parent",
      publishedById = null,
      status = null,
      source = null,
      copyright = null,
      license = null
    } = {}
  ) {
    const question = this.getQuestionBankQuestion(questionId, {
      includeContent: false
    });
    if (!question) throw new Error("题目不存在或无权访问");
    if (
      question.scope === "public" &&
      !["admin", "platform_admin"].includes(publishedByType)
    ) {
      throw new Error("只有平台管理员可以修改公共题");
    }
    if (!content || typeof content !== "object" || Array.isArray(content)) {
      throw new Error("题目内容必须是对象");
    }
    const isPublic = question.scope === "public";
    const requestedStatus =
      status === null || status === undefined
        ? isPublic
          ? "draft"
          : "published"
        : String(status);
    if (!["draft", "reviewing", "published"].includes(requestedStatus)) {
      throw new Error("题目状态无效");
    }
    const sourceInfo = normalizeQuestionSourceInfo({
      content,
      source,
      copyright,
      license
    });
    if (isPublic && requestedStatus === "published") {
      assertPublicQuestionPublishable(sourceInfo, content);
    }
    const timestamp = nowIso();
    const contentJson = JSON.stringify(content);
    const contentHash = createHash("sha256").update(contentJson).digest("hex");
    const next = this.db
      .prepare(
        "SELECT COALESCE(MAX(version_no), 0) + 1 AS versionNo FROM question_versions WHERE question_id = ?"
      )
      .get(question.id).versionNo;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const version = this.db
        .prepare(
          `INSERT INTO question_versions (
            question_id, version_no, content_json, content_hash, source_json,
            published_at,
            published_by_type, published_by_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          question.id,
          next,
          contentJson,
          contentHash,
          JSON.stringify(sourceInfo),
          timestamp,
          publishedByType,
          publishedById,
          timestamp
        );
      const versionId = Number(version.lastInsertRowid);
      const shouldPublish =
        !isPublic || requestedStatus === "published";
      const isUnpublishedQuestion =
        question.status === "draft" || question.status === "reviewing";
      if (shouldPublish || isUnpublishedQuestion) {
        this.db
          .prepare(
            `UPDATE questions
             SET status = ?, current_version_id = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            requestedStatus === "published" ? "published" : requestedStatus,
            versionId,
            timestamp,
            question.id
          );
      } else {
        this.db
          .prepare("UPDATE questions SET updated_at = ? WHERE id = ?")
          .run(timestamp, question.id);
      }
      this.db.exec("COMMIT");
      return this.getQuestionBankQuestion(question.id, { includeContent: true });
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getQuestionBankQuestion(questionId, { includeContent = true } = {}) {
    const row = this.db
      .prepare(
        `SELECT q.*, v.version_no, v.content_json, v.content_hash, v.source_json,
                v.published_at, v.published_by_type, v.published_by_id
         FROM questions q
         LEFT JOIN question_versions v ON v.id = q.current_version_id
         WHERE q.id = ?`
      )
      .get(Number(questionId));
    if (!row) return null;
    const context = getCurrentTenantContext();
    if (context) {
      if (context.source === "platform_admin") {
        if (row.scope !== "public") return null;
      } else {
        if (row.scope === "public" && row.status !== "published") return null;
        if (
          row.scope === "family" &&
          Number(row.owner_family_id) !== Number(context.familyId)
        ) {
          return null;
        }
      }
    }
    const question = {
      id: Number(row.id),
      scope: row.scope,
      ownerFamilyId:
        row.owner_family_id === null ? null : Number(row.owner_family_id),
      status: row.status,
      currentVersionId:
        row.current_version_id === null ? null : Number(row.current_version_id),
      originQuestionId:
        row.origin_question_id === null ? null : Number(row.origin_question_id),
      originVersionId:
        row.origin_version_id === null ? null : Number(row.origin_version_id),
      subject: row.subject,
      grade: row.grade === null ? null : Number(row.grade),
      textbookAlignments: parseJson(row.textbook_alignments_json),
      contentTags: parseJson(row.content_tags_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
    if (includeContent) {
      question.currentVersion = row.version_no
        ? {
            id: question.currentVersionId,
            versionNo: Number(row.version_no),
            content: parseJsonObject(row.content_json),
            source: parseJsonObject(row.source_json),
            contentHash: row.content_hash,
            publishedAt: row.published_at,
            publishedByType: row.published_by_type,
            publishedById:
              row.published_by_id === null ? null : Number(row.published_by_id)
          }
        : null;
    }
    return question;
  }

  publishQuestionBankQuestion(
    questionId,
    { publishedByType = "admin", publishedById = null } = {}
  ) {
    const question = this.getQuestionBankQuestion(questionId, {
      includeContent: true
    });
    if (!question) throw new Error("题目不存在或无权访问");
    if (question.scope !== "public") {
      throw new Error("只有公共题需要平台审核发布");
    }
    const latest = this.db
      .prepare(
        `SELECT id, content_json, source_json
         FROM question_versions
         WHERE question_id = ?
         ORDER BY version_no DESC LIMIT 1`
      )
      .get(question.id);
    if (!latest) throw new Error("题目版本不存在");
    assertPublicQuestionPublishable(
      parseJsonObject(latest.source_json),
      parseJsonObject(latest.content_json)
    );
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE questions
         SET status = 'published', current_version_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(Number(latest.id), timestamp, question.id);
    return this.getQuestionBankQuestion(question.id, { includeContent: true });
  }

  retireQuestionBankQuestion(
    questionId,
    { retiredByType = "admin", retiredById = null } = {}
  ) {
    const question = this.getQuestionBankQuestion(questionId, {
      includeContent: false
    });
    if (!question) throw new Error("题目不存在或无权访问");
    if (question.scope !== "public") {
      throw new Error("只有公共题可以由平台下架");
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE questions
         SET status = 'retired', updated_at = ?
         WHERE id = ? AND scope = 'public' AND status != 'retired'`
      )
      .run(timestamp, question.id);
    return {
      before: question,
      after: this.getQuestionBankQuestion(question.id, { includeContent: true }),
      changed: Number(result.changes) > 0,
      retiredByType,
      retiredById
    };
  }

  listQuestionBankQuestions({
    scope = null,
    subject = null,
    grade = null,
    studentId = null,
    textbookId = null,
    includeRetired = false
  } = {}) {
    const context = getCurrentTenantContext();
    const visibility = this.questionBankVisibilityClause(context);
    const clauses = [visibility.clause];
    const parameters = [...visibility.parameters];
    if (context && context.source !== "platform_admin") {
      clauses.push(
        "((q.scope = 'public' AND q.status = 'published') OR (q.scope = 'family' AND q.owner_family_id = ? AND q.status != 'retired'))"
      );
      parameters.push(Number(context.familyId));
    } else if (!includeRetired) {
      clauses.push("q.status != 'retired'");
    }
    if (scope) {
      clauses.push("q.scope = ?");
      parameters.push(String(scope));
    }
    if (subject) {
      clauses.push("q.subject = ?");
      parameters.push(parseQuestionSubject(subject));
    }
    if (grade !== null && grade !== undefined && grade !== "") {
      clauses.push("q.grade = ?");
      parameters.push(Number(grade));
    }
    const scopedStudent =
      studentId === null || studentId === undefined
        ? null
        : this.getStudent(studentId);
    const effectiveTextbookId =
      textbookId ?? scopedStudent?.textbookId ?? null;
    if (effectiveTextbookId) {
      clauses.push(
        `(
          COALESCE(json_array_length(q.textbook_alignments_json), 0) = 0
          OR EXISTS (
            SELECT 1 FROM json_each(q.textbook_alignments_json) AS alignment
            WHERE json_extract(alignment.value, '$.textbookId') = ?
          )
        )`
      );
      parameters.push(Number(effectiveTextbookId));
    }
    if (scopedStudent && grade === null && grade !== undefined) {
      clauses.push("(q.grade IS NULL OR q.grade = ?)");
      parameters.push(Number(scopedStudent.grade));
    }
    const rows = this.db
      .prepare(
        `SELECT q.*, v.version_no
         FROM questions q
         LEFT JOIN question_versions v ON v.id = q.current_version_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY
           CASE WHEN q.scope = 'family' THEN 0 ELSE 1 END,
           q.updated_at DESC, q.id DESC`
      )
      .all(...parameters);
    return rows.map((row) => ({
      id: Number(row.id),
      scope: row.scope,
      ownerFamilyId:
        row.owner_family_id === null ? null : Number(row.owner_family_id),
      status: row.status,
      currentVersionId:
        row.current_version_id === null ? null : Number(row.current_version_id),
      currentVersionNo: row.version_no ? Number(row.version_no) : null,
      subject: row.subject,
      grade: row.grade === null ? null : Number(row.grade),
      textbookAlignments: parseJson(row.textbook_alignments_json),
      contentTags: parseJson(row.content_tags_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  copyPublicQuestionToFamily(questionId, { createdById = null } = {}) {
    const source = this.getQuestionBankQuestion(questionId, {
      includeContent: true
    });
    if (!source || source.scope !== "public") {
      throw new Error("公共题不存在或无权访问");
    }
    if (source.status !== "published") {
      throw new Error("只能复制已发布的公共题");
    }
    const familyId = getCurrentTenantContext()?.familyId;
    if (!familyId) throw new Error("复制公共题需要家庭上下文");
    const result = this.createQuestionBankQuestion({
      scope: "family",
      ownerFamilyId: familyId,
      subject: source.subject,
      grade: source.grade,
      content: source.currentVersion?.content || {},
      textbookAlignments: source.textbookAlignments,
      contentTags: source.contentTags,
      createdByType: "parent",
      createdById
    });
    this.db
      .prepare(
        `UPDATE questions
         SET origin_question_id = ?, origin_version_id = ?
         WHERE id = ?`
      )
      .run(source.id, source.currentVersionId, result.id);
    return this.getQuestionBankQuestion(result.id, { includeContent: true });
  }

  listStudentQuestionItems(studentId = null) {
    const student = this.getStudent(studentId);
    if (!student) return [];
    return this.db
      .prepare(
        `SELECT i.*, q.scope, q.owner_family_id, q.subject, q.grade,
                q.status AS question_status, v.version_no
         FROM student_question_items i
         JOIN questions q ON q.id = i.question_id
         JOIN question_versions v ON v.id = i.question_version_id
         WHERE i.student_id = ? AND i.family_id = ?
         ORDER BY i.added_at DESC, i.id DESC`
      )
      .all(student.id, student.familyId)
      .map((row) => ({
        id: Number(row.id),
        familyId: Number(row.family_id),
        studentId: Number(row.student_id),
        questionId: Number(row.question_id),
        questionVersionId: Number(row.question_version_id),
        scope: row.scope,
        ownerFamilyId:
          row.owner_family_id === null ? null : Number(row.owner_family_id),
        subject: row.subject,
        grade: row.grade === null ? null : Number(row.grade),
        questionStatus: row.question_status,
        versionNo: Number(row.version_no),
        categoryTags: parseJson(row.category_tags_json),
        status: row.status,
        mastery: row.mastery === null ? null : Number(row.mastery),
        addedAt: row.added_at,
        updatedAt: row.updated_at
      }));
  }

  addStudentQuestionItem({
    questionId,
    studentId = null,
    categoryTags = [],
    status = "new"
  } = {}) {
    const student = this.getStudent(studentId);
    if (!student) throw new Error("孩子不存在或无权访问");
    const question = this.getQuestionBankQuestion(questionId, {
      includeContent: false
    });
    if (!question) throw new Error("题目不存在或无权访问");
    const timestamp = nowIso();
    const existing = this.db
      .prepare(
        "SELECT id FROM student_question_items WHERE student_id = ? AND question_id = ?"
      )
      .get(student.id, question.id);
    if (existing) return Number(existing.id);
    const result = this.db
      .prepare(
        `INSERT INTO student_question_items (
          family_id, student_id, question_id, question_version_id,
          category_tags_json, status, mastery, added_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        student.familyId,
        student.id,
        question.id,
        question.currentVersionId,
        JSON.stringify(categoryTags || []),
        status,
        timestamp,
        timestamp
      );
    return Number(result.lastInsertRowid);
  }

  updateFamily({ familyId, name } = {}) {
    const before = this.getFamily(familyId);
    if (!before) throw new Error("家庭不存在");
    const normalizedName = String(name || "").trim();
    if (!normalizedName) throw new Error("请填写家庭名称");
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE families SET name = ?, updated_at = ? WHERE id = ?`
      )
      .run(normalizedName, timestamp, before.id);
    return { before, after: this.getFamily(before.id) };
  }

  createFamily({ name, timezone = "Asia/Shanghai" } = {}) {
    const normalizedName = String(name || "").trim();
    if (!normalizedName) throw new Error("请填写家庭名称");
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO families (name, status, timezone, created_at, updated_at)
         VALUES (?, 'active', ?, ?, ?)`
      )
      .run(normalizedName, String(timezone || "Asia/Shanghai"), timestamp, timestamp);
    const familyId = Number(result.lastInsertRowid);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO family_quotas (
          family_id, max_children, max_devices, updated_by_type,
          updated_by_id, updated_at
        ) VALUES (?, ?, ?, 'system', NULL, ?)`
      )
      .run(familyId, DEFAULT_CHILD_QUOTA, DEFAULT_DEVICE_QUOTA, timestamp);
    return this.getFamily(familyId);
  }

  getFamilyUser(userId) {
    const row = this.db
      .prepare(
        `SELECT id, family_id, login_name, role, status, last_login_at,
                created_at, updated_at
         FROM family_users WHERE id = ?`
      )
      .get(Number(userId));
    return mapFamilyUserRow(row);
  }

  createFamilyUser({
    familyId,
    loginName,
    passwordHash,
    role = "owner",
    status = "active"
  } = {}) {
    const family = this.getFamily(familyId);
    if (!family || family.status !== "active") {
      throw new Error("家庭不存在或已停用");
    }
    const normalizedLoginName = String(loginName || "").trim();
    if (!normalizedLoginName) throw new Error("请填写家长登录名");
    const normalizedPasswordHash = String(passwordHash || "").trim();
    if (normalizedPasswordHash.length < 20) {
      throw new Error("家长密码哈希格式无效");
    }
    const normalizedRole = String(role || "owner");
    if (normalizedRole !== "owner") throw new Error("首期只支持家庭所有者账号");
    const normalizedStatus = String(status || "active");
    if (!["active", "disabled"].includes(normalizedStatus)) {
      throw new Error("家长账号状态无效");
    }

    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO family_users (
          family_id, login_name, password_hash, role, status,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        family.id,
        normalizedLoginName,
        normalizedPasswordHash,
        normalizedRole,
        normalizedStatus,
        timestamp,
        timestamp
      );
    return this.getFamilyUser(Number(result.lastInsertRowid));
  }

  listFamilyUsers(familyId) {
    return this.db
      .prepare(
        `SELECT id, family_id, login_name, role, status, last_login_at,
                created_at, updated_at
         FROM family_users
         WHERE family_id = ?
         ORDER BY id`
      )
      .all(Number(familyId))
      .map(mapFamilyUserRow);
  }

  createFamilySession({
    familyId,
    userId,
    currentStudentId = null,
    ttlMs = FAMILY_SESSION_TTL_MS
  } = {}) {
    const user = this.getFamilyUser(userId);
    if (!user || user.familyId !== Number(familyId) || user.status !== "active") {
      throw new Error("家长账号不存在或不属于该家庭");
    }
    const family = this.getFamily(user.familyId);
    if (!family || family.status !== "active") {
      throw new Error("家庭不存在或已停用");
    }
    const duration = Number(ttlMs);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("会话有效期无效");
    }

    let initialStudentId = null;
    if (currentStudentId !== null && currentStudentId !== undefined) {
      const student = this.getStudent(currentStudentId, {
        familyId: user.familyId
      });
      if (!student || student.status !== "active") {
        throw new Error("当前孩子不存在、已归档或不属于该家庭");
      }
      initialStudentId = student.id;
    } else {
      const firstActive = this.db
        .prepare(
          `SELECT id FROM students
           WHERE family_id = ? AND status = 'active'
           ORDER BY id LIMIT 1`
        )
        .get(user.familyId);
      initialStudentId = firstActive ? Number(firstActive.id) : null;
    }

    const token = randomBytes(32).toString("base64url");
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + duration);
    this.db
      .prepare(
        `INSERT INTO family_sessions (
          family_id, user_id, token_hash, created_at, expires_at,
          current_student_id
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        user.familyId,
        user.id,
        hashFamilySessionToken(token),
        createdAt.toISOString(),
        expiresAt.toISOString(),
        initialStudentId
      );

    return {
      token,
      session: this.resolveFamilySession(token)
    };
  }

  resolveFamilySession(token) {
    const normalizedToken = String(token || "").trim();
    if (!normalizedToken) return null;
    const row = this.db
      .prepare(
        `SELECT s.id, s.family_id, s.user_id, s.expires_at, s.revoked_at,
                s.created_at, s.last_seen_at,
                s.current_student_id,
                u.role, u.status AS user_status,
                f.status AS family_status
         FROM family_sessions s
         JOIN family_users u ON u.id = s.user_id
         JOIN families f ON f.id = s.family_id
         WHERE s.token_hash = ?`
      )
      .get(hashFamilySessionToken(normalizedToken));
    if (!row || row.revoked_at) return null;
    if (row.user_status !== "active" || row.family_status !== "active") {
      return null;
    }
    const now = nowIso();
    if (String(row.expires_at) <= now) return null;

    let currentStudentId = null;
    if (row.current_student_id) {
      const current = this.db
        .prepare(
          `SELECT id FROM students
           WHERE id = ? AND family_id = ? AND status = 'active'`
        )
        .get(row.current_student_id, row.family_id);
      if (current) {
        currentStudentId = Number(current.id);
      } else {
        this.db
          .prepare(
            "UPDATE family_sessions SET current_student_id = NULL WHERE id = ?"
          )
          .run(row.id);
      }
    }
    if (!currentStudentId) {
      const firstActive = this.db
        .prepare(
          `SELECT id FROM students
           WHERE family_id = ? AND status = 'active'
           ORDER BY id LIMIT 1`
        )
        .get(row.family_id);
      if (firstActive) {
        currentStudentId = Number(firstActive.id);
        this.db
          .prepare(
            "UPDATE family_sessions SET current_student_id = ? WHERE id = ?"
          )
          .run(currentStudentId, row.id);
      }
    }
    this.db
      .prepare("UPDATE family_sessions SET last_seen_at = ? WHERE id = ?")
      .run(now, row.id);
    return {
      id: Number(row.id),
      familyId: Number(row.family_id),
      userId: Number(row.user_id),
      role: row.role,
      currentStudentId,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeenAt: now
    };
  }

  revokeFamilySession(token) {
    const normalizedToken = String(token || "").trim();
    if (!normalizedToken) return false;
    const result = this.db
      .prepare(
        `UPDATE family_sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND revoked_at IS NULL`
      )
      .run(nowIso(), hashFamilySessionToken(normalizedToken));
    return Number(result.changes) > 0;
  }

  setFamilySessionCurrentStudent({
    familyId,
    sessionId,
    studentId
  } = {}) {
    const session = this.db
      .prepare(
        `SELECT id, family_id, current_student_id, revoked_at, expires_at
         FROM family_sessions WHERE id = ? AND family_id = ?`
      )
      .get(Number(sessionId), Number(familyId));
    if (!session || session.revoked_at) {
      throw new Error("家长会话无效或已失效");
    }
    if (String(session.expires_at) <= nowIso()) {
      throw new Error("家长会话已过期");
    }
    const student = this.getStudent(studentId, { familyId });
    if (!student || student.status !== "active") {
      throw new Error("当前孩子不存在、已归档或不属于该家庭");
    }
    const before = session.current_student_id
      ? this.getStudent(session.current_student_id, { familyId })
      : null;
    this.db
      .prepare(
        "UPDATE family_sessions SET current_student_id = ? WHERE id = ?"
      )
      .run(student.id, session.id);
    return { before, after: student };
  }

  createDevicePairingCode({
    familyId,
    studentId,
    codeHash,
    expiresAt,
    createdByUserId
  } = {}) {
    const student = this.getStudent(studentId, { familyId });
    if (!student || student.status !== "active") {
      throw new LearningValidationError(
        "DEVICE_STUDENT_NOT_FOUND",
        "绑定孩子不存在或已归档"
      );
    }
    if (!String(codeHash || "").trim()) {
      throw new LearningValidationError(
        "PAIRING_CODE_INVALID",
        "配对码无效"
      );
    }
    if (!String(expiresAt || "").trim()) {
      throw new LearningValidationError(
        "PAIRING_CODE_EXPIRY_REQUIRED",
        "配对码必须有有效期"
      );
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO device_pairing_codes (
          family_id, student_id, code_hash, status, expires_at,
          created_by_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run(
        Number(familyId),
        Number(studentId),
        String(codeHash),
        String(expiresAt),
        Number(createdByUserId),
        timestamp,
        timestamp
      );
    return this.getDevicePairingCodeByHash(codeHash);
  }

  getDevicePairingCodeByHash(codeHash) {
    return mapDevicePairingCodeRow(
      this.db
        .prepare(
          `SELECT * FROM device_pairing_codes WHERE code_hash = ?`
        )
        .get(String(codeHash || ""))
    );
  }

  countActiveDevices(familyId) {
    return Number(
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM devices
           WHERE family_id = ? AND status = 'active' AND revoked_at IS NULL`
        )
        .get(Number(familyId)).count
    );
  }

  redeemDevicePairingCode({
    codeHash,
    publicId,
    name,
    kind,
    tokenHash
  } = {}) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const code = this.getDevicePairingCodeByHash(codeHash);
      if (!code) {
        throw new LearningValidationError(
          "PAIRING_CODE_NOT_FOUND",
          "配对码不存在"
        );
      }
      if (code.status !== "active" || code.usedAt) {
        const error = new LearningValidationError(
          "PAIRING_CODE_USED",
          "配对码已使用"
        );
        error.status = 409;
        throw error;
      }
      if (String(code.expiresAt) <= nowIso()) {
        const error = new LearningValidationError(
          "PAIRING_CODE_EXPIRED",
          "配对码已过期"
        );
        error.status = 409;
        throw error;
      }
      const student = this.getStudent(code.studentId, {
        familyId: code.familyId
      });
      if (!student || student.status !== "active") {
        throw new LearningValidationError(
          "DEVICE_STUDENT_NOT_FOUND",
          "绑定孩子不存在或已归档"
        );
      }
      const quotaRow = this.db
        .prepare(
          "SELECT max_devices FROM family_quotas WHERE family_id = ?"
        )
        .get(code.familyId);
      const maxDevices = Number(quotaRow?.max_devices || DEFAULT_DEVICE_QUOTA);
      if (this.countActiveDevices(code.familyId) >= maxDevices) {
        const error = new LearningValidationError(
          "DEVICE_QUOTA_REACHED",
          "家庭设备数量已达到上限"
        );
        error.status = 409;
        throw error;
      }
      const timestamp = nowIso();
      const inserted = this.db
        .prepare(
          `INSERT INTO devices (
            family_id, public_id, name, kind, bound_student_id, status,
            token_hash, paired_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
        )
        .run(
          code.familyId,
          String(publicId),
          String(name || "").slice(0, 100),
          kind,
          code.studentId,
          String(tokenHash),
          timestamp,
          timestamp,
          timestamp
        );
      const deviceId = Number(inserted.lastInsertRowid);
      this.db
        .prepare(
          `UPDATE device_pairing_codes
           SET status = 'used', used_at = ?, used_device_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(timestamp, deviceId, timestamp, code.id);
      this.db.exec("COMMIT");
      return {
        code,
        device: this.getDevice(deviceId, code.familyId),
        student
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createDevicePairingClaim({
    id,
    pollSecretHash,
    name,
    kind,
    expiresAt
  } = {}) {
    const claimId = String(id || "").trim();
    const secretHash = String(pollSecretHash || "").trim();
    if (!claimId || !secretHash) {
      throw new LearningValidationError(
        "DEVICE_CLAIM_INVALID",
        "设备绑定申请无效"
      );
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE device_pairing_claims
         SET status = 'expired', updated_at = ?
         WHERE status IN ('pending', 'approved') AND expires_at <= ?`
      )
      .run(timestamp, timestamp);
    this.db
      .prepare(
        `INSERT INTO device_pairing_claims (
          id, poll_secret_hash, name, kind, status, expires_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
      )
      .run(
        claimId,
        secretHash,
        String(name || "").slice(0, 100),
        kind,
        String(expiresAt),
        timestamp,
        timestamp
      );
    return this.getDevicePairingClaim(claimId);
  }

  getDevicePairingClaim(claimId) {
    const id = String(claimId || "").trim();
    if (!id) return null;
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE device_pairing_claims
         SET status = 'expired', updated_at = ?
         WHERE id = ? AND status IN ('pending', 'approved')
           AND expires_at <= ?`
      )
      .run(timestamp, id, timestamp);
    return mapDevicePairingClaimRow(
      this.db
        .prepare("SELECT * FROM device_pairing_claims WHERE id = ?")
        .get(id)
    );
  }

  approveDevicePairingClaim({
    claimId,
    familyId,
    studentId,
    approvedByUserId
  } = {}) {
    const claim = this.getDevicePairingClaim(claimId);
    if (!claim) {
      throw new LearningValidationError(
        "DEVICE_CLAIM_NOT_FOUND",
        "绑定二维码不存在或已失效"
      );
    }
    if (claim.status === "expired") {
      const error = new LearningValidationError(
        "DEVICE_CLAIM_EXPIRED",
        "绑定二维码已过期，请在设备上重新生成"
      );
      error.status = 410;
      throw error;
    }
    if (claim.status !== "pending") {
      const error = new LearningValidationError(
        "DEVICE_CLAIM_UNAVAILABLE",
        "绑定申请已处理，不能重复确认"
      );
      error.status = 409;
      throw error;
    }
    const student = this.getStudent(studentId, { familyId });
    if (!student || student.status !== "active") {
      const error = new LearningValidationError(
        "DEVICE_STUDENT_NOT_FOUND",
        "绑定孩子不存在、已归档或不属于当前家庭"
      );
      error.status = 404;
      throw error;
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE device_pairing_claims
         SET status = 'approved', family_id = ?, student_id = ?,
             approved_by_user_id = ?, approved_at = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .run(
        Number(familyId),
        Number(studentId),
        Number(approvedByUserId),
        timestamp,
        timestamp,
        claim.id
      );
    return {
      claim: this.getDevicePairingClaim(claim.id),
      student
    };
  }

  claimDevicePairingClaim({
    claimId,
    pollSecretHash,
    publicId,
    tokenHash
  } = {}) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const claim = this.getDevicePairingClaim(claimId);
      if (!claim) {
        throw new LearningValidationError(
          "DEVICE_CLAIM_NOT_FOUND",
          "绑定申请不存在"
        );
      }
      if (claim.pollSecretHash !== String(pollSecretHash || "")) {
        const error = new LearningValidationError(
          "DEVICE_CLAIM_SECRET_INVALID",
          "设备绑定凭据无效"
        );
        error.status = 403;
        throw error;
      }
      if (claim.status === "pending") {
        this.db.exec("COMMIT");
        return { pending: true, claim };
      }
      if (claim.status === "expired") {
        const error = new LearningValidationError(
          "DEVICE_CLAIM_EXPIRED",
          "绑定二维码已过期"
        );
        error.status = 410;
        throw error;
      }
      if (claim.status !== "approved" || !claim.familyId || !claim.studentId) {
        const error = new LearningValidationError(
          "DEVICE_CLAIM_USED",
          "绑定申请已经领取"
        );
        error.status = 409;
        throw error;
      }
      const quotaRow = this.db
        .prepare(
          "SELECT max_devices FROM family_quotas WHERE family_id = ?"
        )
        .get(claim.familyId);
      const maxDevices = Number(quotaRow?.max_devices || DEFAULT_DEVICE_QUOTA);
      if (this.countActiveDevices(claim.familyId) >= maxDevices) {
        const error = new LearningValidationError(
          "DEVICE_QUOTA_REACHED",
          "家庭设备数量已达到上限"
        );
        error.status = 409;
        throw error;
      }
      const timestamp = nowIso();
      const inserted = this.db
        .prepare(
          `INSERT INTO devices (
            family_id, public_id, name, kind, bound_student_id, status,
            token_hash, paired_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
        )
        .run(
          claim.familyId,
          String(publicId),
          claim.name,
          claim.kind,
          claim.studentId,
          String(tokenHash),
          timestamp,
          timestamp,
          timestamp
        );
      const deviceId = Number(inserted.lastInsertRowid);
      this.db
        .prepare(
          `UPDATE device_pairing_claims
           SET status = 'claimed', claimed_at = ?, claimed_device_id = ?,
               updated_at = ?
           WHERE id = ? AND status = 'approved'`
        )
        .run(timestamp, deviceId, timestamp, claim.id);
      const student = this.getStudent(claim.studentId, {
        familyId: claim.familyId
      });
      this.db.exec("COMMIT");
      return {
        pending: false,
        claim: this.getDevicePairingClaim(claim.id),
        device: this.getDevice(deviceId, claim.familyId),
        student
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getDevice(deviceId, familyId = null) {
    const row = this.db
      .prepare(
        `SELECT d.*, s.name AS student_name, s.grade AS student_grade
         FROM devices d
         JOIN students s ON s.id = d.bound_student_id
         WHERE d.id = ? AND (? IS NULL OR d.family_id = ?)`
      )
      .get(Number(deviceId), familyId, familyId);
    if (!row) return null;
    return {
      ...mapDeviceRow(row),
      studentName: row.student_name,
      studentGrade: Number(row.student_grade)
    };
  }

  listFamilyDevices(familyId, { includeRevoked = false } = {}) {
    const statusClause = includeRevoked
      ? ""
      : " AND d.status = 'active' AND d.revoked_at IS NULL";
    return this.db
      .prepare(
        `SELECT d.*, s.name AS student_name, s.grade AS student_grade
         FROM devices d
         JOIN students s ON s.id = d.bound_student_id
         WHERE d.family_id = ?${statusClause}
         ORDER BY d.status, d.id`
      )
      .all(Number(familyId))
      .map((row) => ({
        ...mapDeviceRow(row),
        studentName: row.student_name,
        studentGrade: Number(row.student_grade)
      }));
  }

  updateDeviceBinding({
    deviceId,
    familyId,
    studentId
  } = {}) {
    const device = this.getDevice(deviceId, familyId);
    if (!device) {
      throw new LearningValidationError(
        "DEVICE_NOT_FOUND",
        "设备不存在"
      );
    }
    const student = this.getStudent(studentId, { familyId });
    if (!student || student.status !== "active") {
      throw new LearningValidationError(
        "DEVICE_STUDENT_NOT_FOUND",
        "绑定孩子不存在或已归档"
      );
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE devices
         SET cache_epoch = CASE
               WHEN bound_student_id IS NOT ? THEN cache_epoch + 1
               ELSE cache_epoch
             END,
             bound_student_id = ?, updated_at = ?
         WHERE id = ? AND family_id = ?`
      )
      .run(
        Number(studentId),
        Number(studentId),
        timestamp,
        Number(deviceId),
        Number(familyId)
      );
    return {
      before: device,
      after: this.getDevice(deviceId, familyId),
      student
    };
  }

  revokeDevice({ deviceId, familyId } = {}) {
    const device = this.getDevice(deviceId, familyId);
    if (!device) {
      throw new LearningValidationError(
        "DEVICE_NOT_FOUND",
        "设备不存在"
      );
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE devices
         SET cache_epoch = CASE
               WHEN status <> 'revoked' THEN cache_epoch + 1
               ELSE cache_epoch
             END,
             status = 'revoked', revoked_at = ?, updated_at = ?
         WHERE id = ? AND family_id = ?`
      )
      .run(timestamp, timestamp, Number(deviceId), Number(familyId));
    return { before: device, after: this.getDevice(deviceId, familyId) };
  }

  resolveDeviceToken(token) {
    const normalized = String(token || "").trim();
    if (!normalized) return null;
    const row = this.db
      .prepare(
        `SELECT d.*, s.family_id AS student_family_id,
                s.status AS student_status, s.name AS student_name,
                s.grade AS student_grade, f.status AS family_status
         FROM devices d
         JOIN students s ON s.id = d.bound_student_id
         JOIN families f ON f.id = d.family_id
         WHERE d.token_hash = ?`
      )
      .get(hashDeviceToken(normalized));
    if (!row) return null;
    if (
      row.status !== "active" ||
      row.revoked_at ||
      row.family_status !== "active" ||
      row.student_status !== "active" ||
      Number(row.student_family_id) !== Number(row.family_id)
    ) {
      return null;
    }
    return {
      ...mapDeviceRow(row),
      studentName: row.student_name,
      studentGrade: Number(row.student_grade)
    };
  }

  touchDevice(deviceId) {
    const timestamp = nowIso();
    this.db
      .prepare("UPDATE devices SET last_seen_at = ?, updated_at = ? WHERE id = ?")
      .run(timestamp, timestamp, Number(deviceId));
    return this.getDevice(deviceId);
  }

  listFamilyStudents(familyId) {
    return this.listFamilyStudentsWithOptions(familyId);
  }

  listFamilyStudentsWithOptions(familyId, { includeArchived = false } = {}) {
    return this.db
      .prepare(
        `SELECT id, family_id, name, grade, status, textbook_id,
                textbook_selected_at
         FROM students
         WHERE family_id = ?
           AND (? = 1 OR status = 'active')
         ORDER BY id`
      )
      .all(Number(familyId), includeArchived ? 1 : 0)
      .map((row) => ({
        id: Number(row.id),
        familyId: Number(row.family_id),
        name: row.name,
        grade: row.grade,
        status: row.status,
        textbookId: row.textbook_id || null,
        textbookSelectedAt: row.textbook_selected_at || null
      }));
  }

  getFamilyQuota(familyId) {
    const row = this.db
      .prepare(
        `SELECT family_id, max_children, max_devices, updated_by_type,
                updated_by_id, updated_at
         FROM family_quotas WHERE family_id = ?`
      )
      .get(Number(familyId));
    return mapFamilyQuotaRow(row);
  }

  setFamilyQuota({
    familyId,
    maxChildren,
    maxDevices,
    updatedByType = "system",
    updatedById = null
  } = {}) {
    const family = this.getFamily(familyId);
    if (!family) throw new Error("家庭不存在");
    const timestamp = nowIso();
    const before = this.getFamilyQuota(family.id);
    const nextMaxChildren =
      maxChildren === undefined
        ? before?.maxChildren ?? DEFAULT_CHILD_QUOTA
        : Number(maxChildren);
    const nextMaxDevices =
      maxDevices === undefined
        ? before?.maxDevices ?? DEFAULT_DEVICE_QUOTA
        : Number(maxDevices);
    if (!Number.isInteger(nextMaxChildren) || nextMaxChildren <= 0) {
      throw new Error("孩子配额必须是正整数");
    }
    if (!Number.isInteger(nextMaxDevices) || nextMaxDevices <= 0) {
      throw new Error("设备配额必须是正整数");
    }
    this.db
      .prepare(
        `INSERT INTO family_quotas (
          family_id, max_children, max_devices, updated_by_type,
          updated_by_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(family_id) DO UPDATE SET
          max_children = excluded.max_children,
          max_devices = excluded.max_devices,
          updated_by_type = excluded.updated_by_type,
          updated_by_id = excluded.updated_by_id,
          updated_at = excluded.updated_at`
      )
      .run(
        family.id,
        nextMaxChildren,
        nextMaxDevices,
        updatedByType,
        updatedById,
        timestamp
      );
    return { before, after: this.getFamilyQuota(family.id) };
  }

  createFamilyStudent({ familyId, name, grade } = {}) {
    const family = this.getFamily(familyId);
    if (!family || family.status !== "active") {
      throw new Error("家庭不存在或已停用");
    }
    const normalizedName = String(name || "").trim();
    if (!normalizedName) throw new Error("请填写孩子姓名");
    const normalizedGrade = Number(grade);
    if (!Number.isInteger(normalizedGrade) || normalizedGrade < 1 || normalizedGrade > 12) {
      throw new Error("孩子年级必须是 1～12 的整数");
    }
    const quota = this.getFamilyQuota(family.id);
    const activeCount = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM students
         WHERE family_id = ? AND status = 'active'`
      )
      .get(family.id).count;
    if (quota && Number(activeCount) >= quota.maxChildren) {
      throw new Error(`孩子数量已达到家庭配额 ${quota.maxChildren}`);
    }
    const result = this.db
      .prepare(
        `INSERT INTO students (family_id, name, grade, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(family.id, normalizedName, normalizedGrade, nowIso());
    return this.getStudent(Number(result.lastInsertRowid), { familyId: family.id });
  }

  updateFamilyStudent({
    familyId,
    studentId,
    name,
    grade,
    status
  } = {}) {
    const family = this.getFamily(familyId);
    if (!family || family.status !== "active") {
      throw new Error("家庭不存在或已停用");
    }
    const before = this.getStudent(studentId, { familyId: family.id });
    if (!before) throw new Error("没有找到这个孩子");

    const nextName = name === undefined ? before.name : String(name || "").trim();
    if (!nextName) throw new Error("请填写孩子姓名");
    const nextGrade = grade === undefined ? before.grade : Number(grade);
    if (!Number.isInteger(nextGrade) || nextGrade < 1 || nextGrade > 12) {
      throw new Error("孩子年级必须是 1～12 的整数");
    }
    const nextStatus =
      status === undefined ? before.status || "active" : String(status);
    if (!["active", "archived"].includes(nextStatus)) {
      throw new Error("孩子状态无效");
    }
    if (before.status === "archived" && nextStatus === "active") {
      const quota = this.getFamilyQuota(family.id);
      const activeCount = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM students
           WHERE family_id = ? AND status = 'active'`
        )
        .get(family.id).count;
      if (quota && Number(activeCount) >= quota.maxChildren) {
        throw new Error(`孩子数量已达到家庭配额 ${quota.maxChildren}`);
      }
    }

    this.db
      .prepare(
        `UPDATE students
         SET name = ?, grade = ?, status = ?
         WHERE id = ? AND family_id = ?`
      )
      .run(nextName, nextGrade, nextStatus, Number(studentId), family.id);
    return {
      before,
      after: this.getStudent(studentId, { familyId: family.id })
    };
  }

  archiveFamilyStudent({ familyId, studentId } = {}) {
    return this.updateFamilyStudent({
      familyId,
      studentId,
      status: "archived"
    });
  }

  assignStudentInitialMathTextbook({
    familyId,
    studentId,
    textbookId,
    confirmCrossGrade = false,
    gradeChangeReason = ""
  } = {}) {
    const before = this.getStudent(studentId, { familyId });
    if (!before || before.status !== "active") {
      throw new Error("没有找到这个孩子");
    }
    if (before.textbookId) {
      throw new Error("孩子已有数学教材，请使用教材切换预演与执行流程");
    }
    const textbook = this.getTextbook(textbookId);
    if (!textbook || textbook.subject !== "math") {
      throw new Error("所选数学教材不存在或学科不匹配");
    }
    if (!textbook.selectable) {
      throw new Error("所选数学教材已下架");
    }
    const crossGrade =
      Number(textbook.grade) !== Number(before.grade);
    if (crossGrade && !confirmCrossGrade) {
      throw new Error("所选教材与孩子当前年级不一致，需要二次确认");
    }
    const reason = String(gradeChangeReason || "").trim();
    if (crossGrade && (reason.length < 2 || reason.length > 200)) {
      throw new Error("跨年级选择教材需要填写 2～200 字的原因");
    }
    const existingMistakes = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM mistakes WHERE student_id = ? AND subject = 'math'"
      )
      .get(before.id).count;
    if (Number(existingMistakes) > 0) {
      throw new Error("孩子已有数学错题，请使用教材切换预演与执行流程");
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE students
         SET textbook_id = ?, textbook_selected_at = ?
         WHERE id = ? AND family_id = ?`
      )
      .run(textbook.id, timestamp, before.id, Number(familyId));
    return {
      before,
      after: this.getStudent(before.id, { familyId }),
      gradeChange: {
        fromGrade: before.grade,
        targetGrade: textbook.grade,
        crossGrade,
        reason: crossGrade ? reason : ""
      }
    };
  }

  getFamilyUserCredentialsByLogin(loginName) {
    const row = this.db
      .prepare(
        `SELECT id, family_id, login_name, password_hash, role, status,
                last_login_at, created_at, updated_at
         FROM family_users
         WHERE login_name = ? COLLATE NOCASE`
      )
      .get(String(loginName || "").trim());
    if (!row) return null;
    return {
      ...mapFamilyUserRow(row),
      passwordHash: row.password_hash
    };
  }

  markFamilyUserLogin(userId, at = nowIso()) {
    this.db
      .prepare(
        "UPDATE family_users SET last_login_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(at, at, Number(userId));
    return this.getFamilyUser(userId);
  }

  initializeDefaultFamilyOwner({ loginName, passwordHash } = {}) {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const userCount = this.db
        .prepare("SELECT COUNT(*) AS count FROM family_users")
        .get().count;
      if (Number(userCount) > 0) {
        throw new Error("默认家庭所有者已经初始化");
      }
      const family = this.getDefaultFamily();
      if (!family) throw new Error("默认家庭不存在");
      const user = this.createFamilyUser({
        familyId: family.id,
        loginName,
        passwordHash
      });
      this.insertAuditEvent({
        familyId: family.id,
        actorType: "system",
        actorId: null,
        action: "family.owner_initialized",
        targetType: "family_user",
        targetId: user.id,
        before: {},
        after: { loginName: user.loginName, role: user.role }
      });
      this.db.exec("COMMIT");
      return { family, user };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  validateInviteCode(code, at = nowIso()) {
    const normalizedCode = String(code || "").trim();
    if (!normalizedCode) {
      return { valid: false, reason: "INVITE_CODE_REQUIRED", invite: null };
    }
    const row = this.db
      .prepare(
        `SELECT * FROM family_invite_codes WHERE code_hash = ?`
      )
      .get(hashInviteCode(normalizedCode));
    if (!row) {
      return { valid: false, reason: "INVITE_CODE_NOT_FOUND", invite: null };
    }
    const invite = mapInviteCodeRow(row);
    if (invite.status === "exhausted") {
      return { valid: false, reason: "INVITE_CODE_EXHAUSTED", invite };
    }
    if (invite.status !== "active") {
      return { valid: false, reason: "INVITE_CODE_INACTIVE", invite };
    }
    if (String(invite.expiresAt) <= at) {
      return { valid: false, reason: "INVITE_CODE_EXPIRED", invite };
    }
    if (invite.usedCount >= invite.maxUses) {
      return { valid: false, reason: "INVITE_CODE_EXHAUSTED", invite };
    }
    return { valid: true, reason: null, invite };
  }

  registerFamilyWithInvite({
    inviteCode,
    familyName,
    loginName,
    passwordHash,
    childName,
    childGrade
  } = {}) {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const validation = this.validateInviteCode(inviteCode, timestamp);
      if (!validation.valid) {
        throw new Error(validation.reason);
      }
      const activeFamilies = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM families WHERE status = 'active'"
        )
        .get().count;
      if (Number(activeFamilies) >= MAX_FAMILIES) {
        throw new Error("FAMILY_LIMIT_REACHED");
      }

      const family = this.createFamily({ name: familyName });
      const user = this.createFamilyUser({
        familyId: family.id,
        loginName,
        passwordHash
      });
      const child = this.createFamilyStudent({
        familyId: family.id,
        name: childName || "孩子",
        grade: childGrade ?? 6
      });

      const usedCount = validation.invite.usedCount + 1;
      this.db
        .prepare(
          `UPDATE family_invite_codes
           SET used_count = ?, used_by_family_id = ?,
               status = CASE WHEN ? >= max_uses THEN 'exhausted' ELSE status END,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          usedCount,
          family.id,
          usedCount,
          timestamp,
          validation.invite.id
        );
      this.insertPlatformAuditEvent({
        adminId: validation.invite.createdByAdmin,
        action: "invite_code.used",
        targetType: "family",
        targetId: family.id,
        before: {
          usedCount: validation.invite.usedCount
        },
        after: { usedCount, status: usedCount >= validation.invite.maxUses ? "exhausted" : "active" },
        createdAt: timestamp
      });
      this.insertAuditEvent({
        familyId: family.id,
        actorType: "parent",
        actorId: user.id,
        action: "family.created",
        targetType: "family",
        targetId: family.id,
        before: {},
        after: { name: family.name, childId: child.id },
        createdAt: timestamp
      });
      this.db.exec("COMMIT");
      return { family, user, child, invite: validation.invite };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createPlatformAdmin({
    loginName,
    passwordHash,
    role = "admin"
  } = {}) {
    const normalizedLoginName = String(loginName || "").trim();
    if (!normalizedLoginName) throw new Error("请填写管理员登录名");
    const normalizedPasswordHash = String(passwordHash || "").trim();
    if (normalizedPasswordHash.length < 20) {
      throw new Error("管理员密码哈希格式无效");
    }
    const normalizedRole = String(role || "admin");
    if (!["admin", "reviewer", "ops"].includes(normalizedRole)) {
      throw new Error("管理员角色无效");
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO platform_admins (
          login_name, password_hash, role, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'active', ?, ?)`
      )
      .run(
        normalizedLoginName,
        normalizedPasswordHash,
        normalizedRole,
        timestamp,
        timestamp
      );
    return this.getPlatformAdmin(Number(result.lastInsertRowid));
  }

  ensurePlatformAdmin({ loginName, passwordHash, role = "admin" } = {}) {
    const existing = this.getPlatformAdminCredentialsByLogin(loginName);
    if (existing) return this.getPlatformAdmin(existing.id);
    return this.createPlatformAdmin({ loginName, passwordHash, role });
  }

  getPlatformAdmin(adminId) {
    const row = this.db
      .prepare(
        `SELECT id, login_name, role, status, last_login_at, created_at,
                updated_at
         FROM platform_admins WHERE id = ?`
      )
      .get(Number(adminId));
    return mapPlatformAdminRow(row);
  }

  getPlatformAdminCredentialsByLogin(loginName) {
    const row = this.db
      .prepare(
        `SELECT id, login_name, password_hash, role, status, last_login_at,
                created_at, updated_at
         FROM platform_admins
         WHERE login_name = ? COLLATE NOCASE`
      )
      .get(String(loginName || "").trim());
    if (!row) return null;
    return {
      ...mapPlatformAdminRow(row),
      passwordHash: row.password_hash
    };
  }

  markPlatformAdminLogin(adminId, at = nowIso()) {
    this.db
      .prepare(
        "UPDATE platform_admins SET last_login_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(at, at, Number(adminId));
    return this.getPlatformAdmin(adminId);
  }

  createPlatformSession({ adminId, ttlMs = FAMILY_SESSION_TTL_MS } = {}) {
    const admin = this.getPlatformAdmin(adminId);
    if (!admin || admin.status !== "active") {
      throw new Error("管理员账号不存在或已停用");
    }
    const duration = Number(ttlMs);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("会话有效期无效");
    }
    const token = randomBytes(32).toString("base64url");
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + duration);
    this.db
      .prepare(
        `INSERT INTO platform_sessions (
          admin_id, token_hash, created_at, expires_at
        ) VALUES (?, ?, ?, ?)`
      )
      .run(
        admin.id,
        hashFamilySessionToken(token),
        createdAt.toISOString(),
        expiresAt.toISOString()
      );
    return { token, session: this.resolvePlatformSession(token) };
  }

  resolvePlatformSession(token) {
    const normalizedToken = String(token || "").trim();
    if (!normalizedToken) return null;
    const row = this.db
      .prepare(
        `SELECT s.id, s.admin_id, s.created_at, s.expires_at, s.revoked_at,
                a.role, a.status AS admin_status
         FROM platform_sessions s
         JOIN platform_admins a ON a.id = s.admin_id
         WHERE s.token_hash = ?`
      )
      .get(hashFamilySessionToken(normalizedToken));
    if (!row || row.revoked_at || row.admin_status !== "active") return null;
    const now = nowIso();
    if (String(row.expires_at) <= now) return null;
    this.db
      .prepare("UPDATE platform_sessions SET last_seen_at = ? WHERE id = ?")
      .run(now, row.id);
    return {
      id: Number(row.id),
      adminId: Number(row.admin_id),
      role: row.role,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeenAt: now
    };
  }

  revokePlatformSession(token) {
    const normalizedToken = String(token || "").trim();
    if (!normalizedToken) return false;
    const result = this.db
      .prepare(
        `UPDATE platform_sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND revoked_at IS NULL`
      )
      .run(nowIso(), hashFamilySessionToken(normalizedToken));
    return Number(result.changes) > 0;
  }

  createInviteCode({
    adminId,
    maxUses = 1,
    expiresAt,
    ttlDays = 7
  } = {}) {
    const admin = this.getPlatformAdmin(adminId);
    if (!admin || admin.role !== "admin" || admin.status !== "active") {
      throw new Error("只有启用的管理员可以创建邀请码");
    }
    const normalizedMaxUses = Number(maxUses);
    if (!Number.isInteger(normalizedMaxUses) || normalizedMaxUses <= 0) {
      throw new Error("邀请码最大使用次数必须是正整数");
    }
    const timestamp = nowIso();
    const expiry = expiresAt
      ? new Date(expiresAt).toISOString()
      : new Date(Date.now() + Number(ttlDays) * 24 * 60 * 60 * 1000).toISOString();
    if (String(expiry) <= timestamp) throw new Error("邀请码有效期必须晚于当前时间");
    const code = randomBytes(18).toString("base64url");
    const result = this.db
      .prepare(
        `INSERT INTO family_invite_codes (
          code_hash, created_by_admin, max_uses, used_count, expires_at,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, 0, ?, 'active', ?, ?)`
      )
      .run(
        hashInviteCode(code),
        admin.id,
        normalizedMaxUses,
        expiry,
        timestamp,
        timestamp
      );
    const invite = mapInviteCodeRow(
      this.db
        .prepare("SELECT * FROM family_invite_codes WHERE id = ?")
        .get(Number(result.lastInsertRowid))
    );
    this.insertPlatformAuditEvent({
      adminId: admin.id,
      action: "invite_code.created",
      targetType: "family_invite_code",
      targetId: invite.id,
      before: {},
      after: {
        maxUses: invite.maxUses,
        expiresAt: invite.expiresAt
      },
      createdAt: timestamp
    });
    return { code, invite };
  }

  listInviteCodes({ limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
    return this.db
      .prepare(
        `SELECT * FROM family_invite_codes
         ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit)
      .map(mapInviteCodeRow);
  }

  revokeInviteCode(id, { adminId } = {}) {
    const invite = mapInviteCodeRow(
      this.db
        .prepare("SELECT * FROM family_invite_codes WHERE id = ?")
        .get(Number(id))
    );
    if (!invite) return false;
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE family_invite_codes
         SET status = 'revoked', updated_at = ?
         WHERE id = ? AND status = 'active'`
      )
      .run(timestamp, invite.id);
    if (Number(result.changes) > 0) {
      this.insertPlatformAuditEvent({
        adminId,
        action: "invite_code.revoked",
        targetType: "family_invite_code",
        targetId: invite.id,
        before: { status: invite.status },
        after: { status: "revoked" },
        createdAt: timestamp
      });
    }
    return Number(result.changes) > 0;
  }

  insertAuditEvent({
    familyId,
    actorType = "system",
    actorId = null,
    action,
    targetType,
    targetId = null,
    before = {},
    after = {},
    createdAt = nowIso()
  } = {}) {
    this.db
      .prepare(
        `INSERT INTO audit_events (
          family_id, actor_type, actor_id, action, target_type, target_id,
          before_json, after_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        Number(familyId),
        actorType,
        actorId,
        action,
        targetType,
        targetId,
        JSON.stringify(before || {}),
        JSON.stringify(after || {}),
        createdAt
      );
  }

  listAuditEvents(familyId, { limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    return this.db
      .prepare(
        `SELECT * FROM audit_events
         WHERE family_id = ?
         ORDER BY id DESC LIMIT ?`
      )
      .all(Number(familyId), safeLimit)
      .map(mapAuditEventRow);
  }

  insertPlatformAuditEvent({
    adminId = null,
    action,
    targetType,
    targetId = null,
    before = {},
    after = {},
    createdAt = nowIso()
  } = {}) {
    this.db
      .prepare(
        `INSERT INTO platform_audit_events (
          admin_id, action, target_type, target_id, before_json, after_json,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        adminId,
        action,
        targetType,
        targetId,
        JSON.stringify(before || {}),
        JSON.stringify(after || {}),
        createdAt
      );
  }

  listPlatformAuditEvents({ limit = 50, action = null } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const normalizedAction =
      action === null || action === undefined
        ? null
        : String(action).trim() || null;
    const rows = normalizedAction
      ? this.db
          .prepare(
            `SELECT * FROM platform_audit_events
             WHERE action = ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(normalizedAction, safeLimit)
      : this.db
          .prepare(
            `SELECT * FROM platform_audit_events
             ORDER BY id DESC LIMIT ?`
          )
          .all(safeLimit);
    return rows.map(mapPlatformAuditEventRow);
  }

  listPlatformFeatureFlags() {
    return this.db
      .prepare(
        `SELECT key, enabled, updated_by_admin_id, updated_at
         FROM platform_feature_flags
         ORDER BY key`
      )
      .all()
      .map(mapPlatformFeatureFlagRow);
  }

  getPlatformFeatureFlag(key) {
    const row = this.db
      .prepare(
        `SELECT key, enabled, updated_by_admin_id, updated_at
         FROM platform_feature_flags WHERE key = ?`
      )
      .get(String(key || ""));
    return mapPlatformFeatureFlagRow(row);
  }

  setPlatformFeatureFlag({
    key,
    enabled,
    adminId = null,
    updatedAt = nowIso()
  } = {}) {
    this.db
      .prepare(
        `INSERT INTO platform_feature_flags (
           key, enabled, updated_by_admin_id, updated_at
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           enabled = excluded.enabled,
           updated_by_admin_id = excluded.updated_by_admin_id,
           updated_at = excluded.updated_at`
      )
      .run(
        String(key || ""),
        enabled ? 1 : 0,
        adminId === null ? null : Number(adminId),
        updatedAt
      );
    return this.getPlatformFeatureFlag(key);
  }

  getStudent(studentId = null, context = null) {
    const effectiveContext = context || getCurrentTenantContext();
    const familyId = effectiveContext?.familyId
      ? Number(effectiveContext.familyId)
      : null;
    const contextStudentId = Number.isInteger(
      Number(effectiveContext?.studentId)
    )
      ? Number(effectiveContext.studentId)
      : null;
    const deviceStudentId =
      effectiveContext?.source === "device_token" ? contextStudentId : null;
    if (
      deviceStudentId &&
      studentId !== null &&
      Number(studentId) !== deviceStudentId
    ) {
      return null;
    }
    const scopedStudentId = studentId ?? contextStudentId;
    let row;
    if (scopedStudentId && familyId) {
      row = this.db
        .prepare(
          `SELECT id, family_id, name, grade, status, textbook_id,
                  textbook_selected_at
           FROM students WHERE id = ? AND family_id = ?`
        )
        .get(scopedStudentId, familyId);
    } else if (scopedStudentId) {
      row = this.db
        .prepare(
          `SELECT id, family_id, name, grade, status, textbook_id,
                  textbook_selected_at
           FROM students WHERE id = ?`
        )
        .get(scopedStudentId);
    } else if (familyId) {
      row = this.db
        .prepare(
          `SELECT id, family_id, name, grade, status, textbook_id,
                  textbook_selected_at
           FROM students
           WHERE family_id = ? AND status = 'active'
           ORDER BY id LIMIT 1`
        )
        .get(familyId);
    } else {
      row = this.db
        .prepare(
          `SELECT id, family_id, name, grade, status, textbook_id,
                  textbook_selected_at
           FROM students WHERE status = 'active' ORDER BY id LIMIT 1`
        )
        .get();
    }
    if (!row) return null;
    const textbook = this.getTextbook(row.textbook_id);
    return {
      id: row.id,
      familyId: row.family_id ? Number(row.family_id) : null,
      name: row.name,
      grade: row.grade,
      status: row.status || "active",
      textbookId: row.textbook_id,
      textbookSelectedAt: row.textbook_selected_at,
      textbook
    };
  }

  tenantStudentScopeClause(alias, student) {
    if (student) {
      return {
        clause: `${alias}.student_id = ?`,
        parameters: [student.id]
      };
    }
    const context = getCurrentTenantContext();
    if (context?.familyId) {
      return {
        clause: `${alias}.student_id IN (
          SELECT id FROM students WHERE family_id = ?
        )`,
        parameters: [Number(context.familyId)]
      };
    }
    return { clause: null, parameters: [] };
  }

  getKnowledgePoints() {
    return this.db
      .prepare("SELECT id, name FROM knowledge_points ORDER BY position, id")
      .all();
  }

  getKnowledgePoint(name, studentId = null) {
    const student = this.getStudent(studentId);
    const textbook = student?.textbook;
    if (textbook) {
      const point = this.resolveCurriculumPointByName(textbook.id, name);
      if (point) {
        return {
          id: point.id,
          name: point.name,
          position: point.position,
          curriculumPointId: point.id,
          textbookId: textbook.id
        };
      }
    }
    return (
      this.db
        .prepare(
          "SELECT id, name, position FROM knowledge_points WHERE name = ?"
        )
        .get(name) || null
    );
  }

  insertAttachment(input) {
    const timestamp = input.createdAt || nowIso();
    const assetRole = normalizeAttachmentAssetRole(input.assetRole);
    let familyId =
      input.familyId ?? getCurrentTenantContext()?.familyId ?? null;
    if (!familyId && input.mistakeId) {
      const owner = this.db
        .prepare(
          `SELECT s.family_id
           FROM mistakes m
           JOIN students s ON s.id = m.student_id
           WHERE m.id = ?`
        )
        .get(input.mistakeId);
      familyId = owner?.family_id ?? null;
    }
    if (!familyId) familyId = this.getDefaultFamily()?.id ?? null;
    const result = this.db
      .prepare(
        `INSERT INTO attachments (
          mistake_id, family_id, kind, asset_role, storage_key, mime_type,
          byte_size, width, height, sha256, original_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.mistakeId ?? null,
        familyId,
        input.kind || "question",
        assetRole,
        input.storageKey,
        input.mimeType,
        input.byteSize,
        input.width,
        input.height,
        input.sha256,
        input.originalName || "",
        timestamp
      );
    return this.getAttachment(Number(result.lastInsertRowid));
  }

  getAttachment(id, { includeStorageKey = false } = {}) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const row = this.db
      .prepare(
        `${ATTACHMENT_SELECT}
         LEFT JOIN mistakes m ON m.id = a.mistake_id
         LEFT JOIN students s ON s.id = m.student_id
         WHERE a.id = ? AND (? IS NULL OR a.family_id = ?)
           AND (
             ? IS NULL
             OR (m.id IS NOT NULL AND s.id = ?)
             OR (
               a.mistake_id IS NULL
               AND EXISTS (
                 SELECT 1
                 FROM question_scan_images qsi
                 JOIN question_scan_tasks qst ON qst.id = qsi.scan_task_id
                 WHERE qsi.attachment_id = a.id
                   AND qst.student_id = ?
               )
             )
           )`
      )
      .get(
        id,
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    if (!row) return null;
    if (!includeStorageKey) return mapAttachment(row);
    return {
      ...mapAttachment(row),
      mistakeId: row.mistake_id,
      storageKey: row.storage_key,
      sha256: row.sha256,
      originalMimeType: row.mime_type,
      originalByteSize: row.byte_size,
      originalWidth: row.width,
      originalHeight: row.height,
      cropStorageKey: row.crop_storage_key || null,
      cropMimeType: row.crop_mime_type || null,
      cropSha256: row.crop_sha256 || null
    };
  }

  listMistakeAttachments(
    mistakeId,
    { assetRole = ATTACHMENT_ASSET_ROLE.CONTENT } = {}
  ) {
    return this.db
      .prepare(
        `${ATTACHMENT_SELECT}
         WHERE a.mistake_id = ? AND a.asset_role = ?
         ORDER BY a.created_at, a.id`
      )
      .all(mistakeId, normalizeAttachmentAssetRole(assetRole))
      .map(mapAttachment);
  }

  listMistakeOcrEvidence(mistakeId) {
    return this.listMistakeAttachments(mistakeId, {
      assetRole: ATTACHMENT_ASSET_ROLE.OCR_EVIDENCE
    });
  }

  getReferencedAttachmentKeys() {
    return this.db
      .prepare(
        `SELECT storage_key FROM attachments
         UNION
         SELECT storage_key FROM attachment_crops
         UNION
         SELECT storage_key FROM learning_snapshot_assets
         ORDER BY storage_key`
      )
      .all()
      .map((row) => row.storage_key);
  }

  deleteStaleUnboundAttachments(cutoffIso) {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.storage_key, c.storage_key AS crop_storage_key
         FROM attachments a
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE a.mistake_id IS NULL AND a.created_at < ?
           AND NOT EXISTS (
             SELECT 1 FROM question_source_regions qsr
             WHERE qsr.attachment_id = a.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM question_content_units qcu
             WHERE qcu.attachment_id = a.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM question_image_derivations qid
             WHERE qid.attachment_id = a.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM question_options qo
             WHERE qo.image_attachment_id = a.id
           )`
      )
      .all(cutoffIso);
    const remove = this.db.prepare(
      "DELETE FROM attachments WHERE id = ? AND mistake_id IS NULL"
    );
    for (const row of rows) remove.run(row.id);
    return rows.flatMap((row) =>
      [row.storage_key, row.crop_storage_key].filter(Boolean)
    );
  }

  saveAttachmentCrop(input) {
    const attachment = this.db
      .prepare("SELECT id, asset_role FROM attachments WHERE id = ?")
      .get(input.attachmentId);
    if (!attachment) {
      throw new LearningValidationError(
        "ATTACHMENT_NOT_FOUND",
        "没有找到这张题目图片"
      );
    }
    if (attachment.asset_role !== ATTACHMENT_ASSET_ROLE.CONTENT) {
      const error = new LearningValidationError(
        "ATTACHMENT_NOT_CONTENT",
        "OCR 来源图只用于追溯，不能修改为题目裁剪图"
      );
      error.status = 409;
      throw error;
    }
    const previous = this.db
      .prepare(
        "SELECT storage_key FROM attachment_crops WHERE attachment_id = ?"
      )
      .get(input.attachmentId);
    const timestamp = input.updatedAt || nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO attachment_crops (
            attachment_id, storage_key, mime_type, byte_size, width, height,
            sha256, crop_x, crop_y, crop_width, crop_height, rotation,
            source_width, source_height, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(attachment_id) DO UPDATE SET
            storage_key = excluded.storage_key,
            mime_type = excluded.mime_type,
            byte_size = excluded.byte_size,
            width = excluded.width,
            height = excluded.height,
            sha256 = excluded.sha256,
            crop_x = excluded.crop_x,
            crop_y = excluded.crop_y,
            crop_width = excluded.crop_width,
            crop_height = excluded.crop_height,
            rotation = excluded.rotation,
            source_width = excluded.source_width,
            source_height = excluded.source_height,
            updated_at = excluded.updated_at`
        )
        .run(
          input.attachmentId,
          input.storageKey,
          input.mimeType,
          input.byteSize,
          input.width,
          input.height,
          input.sha256,
          input.cropX,
          input.cropY,
          input.cropWidth,
          input.cropHeight,
          input.rotation,
          input.sourceWidth,
          input.sourceHeight,
          input.createdAt || timestamp,
          timestamp
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const owner = this.db
      .prepare("SELECT mistake_id FROM attachments WHERE id = ?")
      .get(input.attachmentId);
    if (owner?.mistake_id) {
      this.refreshEinkFitStatus(owner.mistake_id);
    }
    return {
      attachment: this.getAttachment(input.attachmentId, {
        includeStorageKey: true
      }),
      previousStorageKey: previous?.storage_key || null
    };
  }

  getAttachmentCrop(attachmentId) {
    return (
      this.db
        .prepare("SELECT * FROM attachment_crops WHERE attachment_id = ?")
        .get(attachmentId) || null
    );
  }

  deleteAttachmentCrop(attachmentId) {
    const attachment = this.db
      .prepare("SELECT asset_role FROM attachments WHERE id = ?")
      .get(attachmentId);
    if (!attachment) return { deleted: false, storageKey: null };
    if (attachment.asset_role !== ATTACHMENT_ASSET_ROLE.CONTENT) {
      const error = new LearningValidationError(
        "ATTACHMENT_NOT_CONTENT",
        "OCR 来源图只用于追溯，不能修改题目裁剪图"
      );
      error.status = 409;
      throw error;
    }
    const row = this.getAttachmentCrop(attachmentId);
    if (!row) return { deleted: false, storageKey: null };
    this.db
      .prepare("DELETE FROM attachment_crops WHERE attachment_id = ?")
      .run(attachmentId);
    const owner = this.db
      .prepare("SELECT mistake_id FROM attachments WHERE id = ?")
      .get(attachmentId);
    if (owner?.mistake_id) {
      this.refreshEinkFitStatus(owner.mistake_id);
    }
    return { deleted: true, storageKey: row.storage_key };
  }

  saveAttachmentExtraction(input) {
    const result = this.db
      .prepare(
        `INSERT INTO attachment_extractions (
          attachment_id, raw_output, normalized_text, confidence, provider,
          model, prompt_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.attachmentId,
        input.rawOutput || "",
        input.normalizedText || "",
        input.confidence ?? null,
        input.provider || "",
        input.model || "",
        input.promptVersion || "",
        input.createdAt || nowIso()
      );
    return Number(result.lastInsertRowid);
  }

  getLatestAttachmentExtraction(attachmentId) {
    return (
      this.db
        .prepare(
          `SELECT * FROM attachment_extractions
           WHERE attachment_id = ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(attachmentId) || null
    );
  }

  deleteUnboundAttachment(id) {
    const familyId = getCurrentTenantContext()?.familyId ?? null;
    const row = this.db
      .prepare(
        `SELECT a.id, a.mistake_id, a.storage_key,
                c.storage_key AS crop_storage_key,
                (
                  EXISTS (
                    SELECT 1 FROM question_source_regions qsr
                    WHERE qsr.attachment_id = a.id
                  )
                  OR EXISTS (
                    SELECT 1 FROM question_content_units qcu
                    WHERE qcu.attachment_id = a.id
                  )
                  OR EXISTS (
                    SELECT 1 FROM question_image_derivations qid
                    WHERE qid.attachment_id = a.id
                  )
                  OR EXISTS (
                    SELECT 1 FROM question_options qo
                    WHERE qo.image_attachment_id = a.id
                  )
                ) AS referenced
         FROM attachments a
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE a.id = ? AND (? IS NULL OR a.family_id = ?)`
      )
      .get(id, familyId, familyId);
    if (!row) return { deleted: false, missing: true, bound: false };
    if (row.mistake_id !== null || Number(row.referenced) === 1) {
      return {
        deleted: false,
        missing: false,
        bound: row.mistake_id !== null,
        referenced: Number(row.referenced) === 1
      };
    }
    this.db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
    return {
      deleted: true,
      missing: false,
      bound: false,
      referenced: false,
      storageKey: row.storage_key,
      storageKeys: [row.storage_key, row.crop_storage_key].filter(Boolean)
    };
  }

  validateAttachmentSelection(attachmentIds, { mistakeId = null } = {}) {
    const ids = normalizeAttachmentIds(attachmentIds);
    const find = this.db.prepare(
      `SELECT id, mistake_id, family_id, asset_role, byte_size, storage_key
       FROM attachments WHERE id = ?`
    );
    const contextFamilyId = getCurrentTenantContext()?.familyId ?? null;
    const rows = [];
    let totalBytes = 0;
    for (const id of ids) {
      const row = find.get(id);
      if (
        !row ||
        (contextFamilyId !== null &&
          row.family_id !== null &&
          Number(row.family_id) !== Number(contextFamilyId))
      ) {
        throw new LearningValidationError(
          "ATTACHMENT_NOT_FOUND",
          "题目图片不存在或已失效，请重新上传"
        );
      }
      if (row.mistake_id !== null && row.mistake_id !== mistakeId) {
        throw new LearningValidationError(
          "ATTACHMENT_ALREADY_BOUND",
          "这张图片已关联到其他错题"
        );
      }
      if (row.asset_role !== ATTACHMENT_ASSET_ROLE.CONTENT) {
        throw new LearningValidationError(
          "ATTACHMENT_NOT_CONTENT",
          "OCR 来源图只用于追溯，不能作为题目附件；请上传或裁剪正式题图"
        );
      }
      totalBytes += Number(row.byte_size || 0);
      rows.push(row);
    }
    if (totalBytes > MAX_ATTACHMENTS_TOTAL_BYTES) {
      throw new LearningValidationError(
        "ATTACHMENTS_TOO_LARGE",
        "这道题的图片总大小不能超过 30 MB"
      );
    }
    return rows;
  }

  bindNewAttachments(mistakeId, attachmentIds, timestamp) {
    const rows = this.validateAttachmentSelection(attachmentIds);
    const update = this.db.prepare(
      `UPDATE attachments
       SET mistake_id = ?,
           family_id = COALESCE(
             family_id,
             (
               SELECT s.family_id
               FROM mistakes m
               JOIN students s ON s.id = m.student_id
               WHERE m.id = ?
             )
           )
       WHERE id = ? AND mistake_id IS NULL`
    );
    for (const row of rows) {
      const result = update.run(mistakeId, mistakeId, row.id);
      if (result.changes !== 1) {
        throw new LearningValidationError(
          "ATTACHMENT_ALREADY_BOUND",
          "图片已被其他错题使用，请重新上传"
        );
      }
    }
    return rows.length;
  }

  bindEvidenceAttachments(mistakeId, attachmentIds) {
    const ids = normalizeAttachmentIds(attachmentIds);
    const find = this.db.prepare(
      `SELECT a.id, a.mistake_id, a.family_id, a.asset_role, a.mime_type,
              s.family_id AS owner_family_id
       FROM attachments a
       JOIN mistakes m ON m.id = ?
       JOIN students s ON s.id = m.student_id
       WHERE a.id = ?`
    );
    const bind = this.db.prepare(
      `UPDATE attachments
       SET mistake_id = ?,
           family_id = COALESCE(
             family_id,
             (
               SELECT s.family_id
               FROM mistakes m
               JOIN students s ON s.id = m.student_id
               WHERE m.id = ?
             )
           )
       WHERE id = ? AND asset_role = ?
         AND (mistake_id IS NULL OR mistake_id = ?)`
    );
    const contextFamilyId = getCurrentTenantContext()?.familyId ?? null;
    let count = 0;
    for (const id of ids) {
      const row = find.get(mistakeId, id);
      if (
        !row ||
        (contextFamilyId !== null &&
          Number(row.owner_family_id) !== Number(contextFamilyId)) ||
        (row.family_id !== null &&
          Number(row.family_id) !== Number(row.owner_family_id)) ||
        (contextFamilyId !== null &&
          row.family_id !== null &&
          Number(row.family_id) !== Number(contextFamilyId)) ||
        (row.mistake_id !== null && Number(row.mistake_id) !== Number(mistakeId)) ||
        row.asset_role !== ATTACHMENT_ASSET_ROLE.OCR_EVIDENCE ||
        !String(row.mime_type).startsWith("image/")
      ) {
        throw new LearningValidationError(
          "INVALID_OCR_EVIDENCE_ATTACHMENT",
          "OCR 来源证据图片无效或已绑定到其他题目"
        );
      }
      const result = bind.run(
        mistakeId,
        mistakeId,
        row.id,
        ATTACHMENT_ASSET_ROLE.OCR_EVIDENCE,
        mistakeId
      );
      count += Number(result.changes || 0);
    }
    return count;
  }

  replaceMistakeAttachments(mistakeId, attachmentIds) {
    const proposedIds = normalizeAttachmentIds(attachmentIds);
    const currentRows = this.db
      .prepare(
        `SELECT a.id, a.storage_key, c.storage_key AS crop_storage_key
         FROM attachments a
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE a.mistake_id = ? AND a.asset_role = ?
         ORDER BY a.id`
      )
      .all(mistakeId, ATTACHMENT_ASSET_ROLE.CONTENT);
    const currentIds = currentRows.map((row) => row.id);
    const proposedRows = this.validateAttachmentSelection(proposedIds, {
      mistakeId
    });
    const removed = currentRows.filter((row) => !proposedIds.includes(row.id));
    const added = proposedRows.filter((row) => !currentIds.includes(row.id));
    const remove = this.db.prepare("DELETE FROM attachments WHERE id = ?");
    for (const row of removed) remove.run(row.id);
    this.bindNewAttachments(mistakeId, added.map((row) => row.id), nowIso());
    return {
      changed:
        removed.length > 0 ||
        added.length > 0 ||
        proposedIds.length !== currentIds.length,
      removedStorageKeys: removed.flatMap((row) =>
        [row.storage_key, row.crop_storage_key].filter(Boolean)
      )
    };
  }

  readAttachmentFile(storageKey) {
    if (!this.attachmentDirectory) return null;
    const key = String(storageKey || "");
    if (!/^[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(key)) return null;
    const filePath = path.resolve(this.attachmentDirectory, key);
    const root = path.resolve(this.attachmentDirectory);
    if (!filePath.startsWith(`${root}${path.sep}`)) return null;
    try {
      return fs.readFileSync(filePath);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  removeAttachmentFiles(storageKeys, { preserveReferenced = true } = {}) {
    if (!this.attachmentDirectory) return [];
    const preserved = preserveReferenced
      ? new Set(this.getReferencedAttachmentKeys())
      : new Set();
    const deletedFiles = [];
    for (const storageKey of new Set(storageKeys || [])) {
      if (preserved.has(storageKey)) continue;
      if (!/^[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(storageKey)) continue;
      try {
        fs.unlinkSync(path.join(this.attachmentDirectory, storageKey));
        deletedFiles.push(storageKey);
      } catch (error) {
        if (error.code !== "ENOENT") {
          // Files are best-effort; startup GC handles persistent failures.
        }
      }
    }
    return deletedFiles;
  }

  knowledgeContentVersion(card) {
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          name: card.name,
          aliases: card.aliases,
          unit: card.unit,
          prerequisites: card.prerequisites,
          keywords: card.keywords,
          summary: card.summary,
          hint: card.hint,
          steps: card.steps,
          commonErrors: card.commonErrors,
          sourceKeys: card.sourceKeys,
          chunks: card.chunks
        })
      )
      .digest("hex")
      .slice(0, 12);
    return `${KNOWLEDGE_CONTENT_VERSION}:${fingerprint}`;
  }

  knowledgeCitation(source, card, chunk) {
    const sourceKey = source.source_key || source.key;
    return `${source.title}（${source.edition}）· ${card.name} / ${chunk.title} [${sourceKey}]`;
  }

  rebuildKnowledgeFts() {
    this.db.prepare("DELETE FROM knowledge_chunks_fts").run();
    const rows = this.db
      .prepare("SELECT id, title, content, citation FROM knowledge_chunks")
      .all();
    const insert = this.db.prepare(
      "INSERT INTO knowledge_chunks_fts (chunk_id, document) VALUES (?, ?)"
    );
    for (const row of rows) {
      insert.run(
        row.id,
        segmentKnowledgeText(`${row.title} ${row.content} ${row.citation}`)
      );
    }
  }

  syncKnowledgeBase() {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const sourceByKey = new Map();
      const upsertSource = this.db.prepare(`
        INSERT INTO knowledge_sources (
          source_key, kind, title, publisher, edition, locator, note,
          verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_key) DO UPDATE SET
          kind = excluded.kind,
          title = excluded.title,
          publisher = excluded.publisher,
          edition = excluded.edition,
          locator = excluded.locator,
          note = excluded.note,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at
      `);
      for (const source of KNOWLEDGE_SOURCES) {
        upsertSource.run(
          source.key,
          source.kind,
          source.title,
          source.publisher,
          source.edition,
          source.locator,
          source.note,
          source.verifiedAt || null,
          timestamp,
          timestamp
        );
        const row = this.db
          .prepare("SELECT * FROM knowledge_sources WHERE source_key = ?")
          .get(source.key);
        sourceByKey.set(source.key, row);
      }

      let changedPoints = 0;
      let insertedChunks = 0;
      for (const [position, card] of KNOWLEDGE_CARDS.entries()) {
        const contentVersion = this.knowledgeContentVersion(card);
        const existing = this.db
          .prepare(
            "SELECT id, content_version FROM knowledge_points WHERE slug = ? OR name = ? ORDER BY id LIMIT 1"
          )
          .get(card.slug, card.name);
        const values = [
          card.name,
          card.slug,
          JSON.stringify(card.aliases || []),
          card.unit || "",
          card.textbookVersion || "",
          JSON.stringify(card.prerequisites || []),
          JSON.stringify(card.keywords || []),
          card.summary || "",
          card.hint || "",
          JSON.stringify(card.steps || []),
          JSON.stringify(card.commonErrors || []),
          contentVersion,
          card.reviewStatus || "self_reviewed",
          timestamp,
          position
        ];

        let pointId;
        if (existing) {
          pointId = existing.id;
          this.db
            .prepare(`
              UPDATE knowledge_points SET
                name = ?, slug = ?, aliases_json = ?, unit = ?,
                textbook_version = ?, prerequisites_json = ?, keywords_json = ?,
                summary = ?, hint = ?, method_steps_json = ?,
                common_errors_json = ?, content_version = ?, review_status = ?,
                updated_at = ?, position = ?
              WHERE id = ?
            `)
            .run(...values, pointId);
        } else {
          const result = this.db
            .prepare(`
              INSERT INTO knowledge_points (
                name, slug, aliases_json, unit, textbook_version,
                prerequisites_json, keywords_json, summary, hint,
                method_steps_json, common_errors_json, content_version,
                review_status, updated_at, position
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(...values);
          pointId = Number(result.lastInsertRowid);
        }

        const chunkCount = Number(
          this.db
            .prepare(
              "SELECT COUNT(*) AS count FROM knowledge_chunks WHERE knowledge_point_id = ?"
            )
            .get(pointId).count
        );
        const needsChunkSync =
          !existing ||
          existing.content_version !== contentVersion ||
          chunkCount !== (card.chunks || []).length;

        if (needsChunkSync) {
          this.db
            .prepare(
              "DELETE FROM knowledge_chunks_fts WHERE chunk_id IN (SELECT id FROM knowledge_chunks WHERE knowledge_point_id = ?)"
            )
            .run(pointId);
          this.db
            .prepare("DELETE FROM knowledge_chunks WHERE knowledge_point_id = ?")
            .run(pointId);
          const insertChunk = this.db.prepare(`
            INSERT INTO knowledge_chunks (
              knowledge_point_id, chunk_key, kind, title, content, citation,
              source_id, position, content_version, review_status,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          (card.chunks || []).forEach((chunk, index) => {
            const source =
              sourceByKey.get(chunk.sourceKey) ||
              sourceByKey.get("self-authored-summary-v1");
            insertChunk.run(
              pointId,
              chunk.key,
              chunk.kind,
              chunk.title,
              chunk.content,
              this.knowledgeCitation(source, card, chunk),
              source.id,
              index + 1,
              contentVersion,
              card.reviewStatus || "self_reviewed",
              timestamp,
              timestamp
            );
            insertedChunks += 1;
          });
          changedPoints += 1;
        }

        this.db
          .prepare(`
            INSERT INTO knowledge_reviews (
              knowledge_point_id, content_version, checklist_version, status,
              reviewer, notes, reviewed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(knowledge_point_id, content_version) DO UPDATE SET
              checklist_version = excluded.checklist_version,
              status = excluded.status,
              reviewer = excluded.reviewer,
              notes = excluded.notes,
              reviewed_at = excluded.reviewed_at
          `)
          .run(
            pointId,
            contentVersion,
            "knowledge-review-v2",
            card.reviewStatus || "self_reviewed",
            "项目自检",
            card.reviewNote || "内容、例题和来源已完成项目自检。",
            timestamp
          );
      }

      this.rebuildKnowledgeFts();
      this.db.exec("COMMIT");
      return {
        cards: KNOWLEDGE_CARDS.length,
        changedPoints,
        insertedChunks,
        contentVersion: KNOWLEDGE_CONTENT_VERSION
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  syncCurriculum() {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const insertSource = this.db.prepare(`
        INSERT INTO knowledge_sources (
          source_key, kind, title, publisher, edition, locator, note,
          verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_key) DO UPDATE SET
          kind = excluded.kind,
          title = excluded.title,
          publisher = excluded.publisher,
          edition = excluded.edition,
          locator = excluded.locator,
          note = excluded.note,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at
      `);
      for (const source of CURRICULUM_SOURCES) {
        insertSource.run(
          source.key,
          source.kind,
          source.title,
          source.publisher,
          source.edition,
          source.locator,
          source.note,
          source.verifiedAt,
          timestamp,
          timestamp
        );
      }

      const upsertTextbook = this.db.prepare(`
        INSERT INTO textbooks (
          textbook_key, edition_key, publisher, edition, grade, semester,
          display_name, selectable, review_status, source_key,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(textbook_key) DO UPDATE SET
          edition_key = excluded.edition_key,
          publisher = excluded.publisher,
          edition = excluded.edition,
          grade = excluded.grade,
          semester = excluded.semester,
          display_name = excluded.display_name,
          selectable = excluded.selectable,
          review_status = excluded.review_status,
          source_key = excluded.source_key,
          updated_at = excluded.updated_at
      `);
      const upsertUnit = this.db.prepare(`
        INSERT INTO textbook_units (
          textbook_id, unit_no, teaching_unit_no, title, position,
          review_status, source_key, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)
        ON CONFLICT(textbook_id, unit_no) DO UPDATE SET
          teaching_unit_no = excluded.teaching_unit_no,
          title = excluded.title,
          position = excluded.position,
          review_status = excluded.review_status,
          source_key = excluded.source_key,
          updated_at = excluded.updated_at
      `);
      const upsertPoint = this.db.prepare(`
        INSERT INTO curriculum_points (
          textbook_id, unit_id, name, slug, aliases_json, semantic_keys_json,
          source_knowledge_slug, position, review_status, source_key,
          content_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(textbook_id, name) DO UPDATE SET
          unit_id = excluded.unit_id,
          slug = excluded.slug,
          aliases_json = excluded.aliases_json,
          semantic_keys_json = excluded.semantic_keys_json,
          source_knowledge_slug = excluded.source_knowledge_slug,
          position = excluded.position,
          review_status = excluded.review_status,
          source_key = excluded.source_key,
          content_version = excluded.content_version,
          updated_at = excluded.updated_at
      `);

      for (const textbook of TEXTBOOK_CATALOGS) {
        upsertTextbook.run(
          textbook.key,
          textbook.editionKey,
          textbook.publisher,
          textbook.edition,
          textbook.grade,
          textbook.semester,
          textbook.displayName,
          textbook.selectable ? 1 : 0,
          textbook.reviewStatus,
          textbook.sourceKey,
          timestamp,
          timestamp
        );
        const textbookRow = this.db
          .prepare("SELECT id FROM textbooks WHERE textbook_key = ?")
          .get(textbook.key);
        let teachingUnitNo = 0;
        for (const entry of textbook.units) {
          const currentTeachingUnitNo = entry.appendix
            ? null
            : ++teachingUnitNo;
          upsertUnit.run(
            textbookRow.id,
            entry.unitNo,
            currentTeachingUnitNo,
            entry.title,
            entry.unitNo,
            textbook.reviewStatus,
            textbook.sourceKey,
            timestamp,
            timestamp
          );
          const unitRow = this.db
            .prepare(
              "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = ?"
            )
            .get(textbookRow.id, entry.unitNo);
          entry.points.forEach((point, index) => {
            const slug = `${textbook.key}-${slugToken(point.sourceKnowledgeSlug || point.name)}-${entry.unitNo}-${index + 1}`;
            upsertPoint.run(
              textbookRow.id,
              unitRow.id,
              point.name,
              slug,
              JSON.stringify(point.aliases || []),
              JSON.stringify(point.semanticKeys || []),
              point.sourceKnowledgeSlug || null,
              entry.unitNo * 100 + index + 1,
              textbook.reviewStatus,
              textbook.sourceKey,
              KNOWLEDGE_CONTENT_VERSION,
              timestamp,
              timestamp
            );
          });
        }
      }

      const disableLegacy = this.db.prepare(
        `UPDATE textbooks
         SET selectable = 0, updated_at = ?
         WHERE textbook_key = ?`
      );
      for (const legacyKey of LEGACY_BEISHIDA_TEXTBOOKS.keys()) {
        disableLegacy.run(timestamp, legacyKey);
      }

      const legacyTextbook = this.db
        .prepare("SELECT id FROM textbooks WHERE textbook_key = ?")
        .get("renjiao-6-all");
      this.db
        .prepare(
          `UPDATE students
           SET textbook_id = COALESCE(textbook_id, ?),
               textbook_selected_at = COALESCE(textbook_selected_at, ?)`
        )
        .run(legacyTextbook.id, timestamp);
      this.db
        .prepare(
          `UPDATE mistakes
           SET textbook_id = (
             SELECT s.textbook_id FROM students s WHERE s.id = mistakes.student_id
           )
           WHERE textbook_id IS NULL AND subject = 'math'`
        )
        .run();

      const pendingMistakes = this.db
        .prepare(
          `SELECT m.id, m.textbook_id, m.knowledge_point
           FROM mistakes m
           WHERE m.subject = 'math'
             AND m.textbook_id IS NOT NULL
             AND (m.curriculum_point_id IS NULL OR m.curriculum_status = 'legacy')`
        )
        .all();
      const pointByName = this.db.prepare(
        "SELECT id FROM curriculum_points WHERE textbook_id = ? AND name = ?"
      );
      const updateMistakeCurriculum = this.db.prepare(
        `UPDATE mistakes
         SET curriculum_point_id = ?, curriculum_status = ?, updated_at = updated_at
         WHERE id = ?`
      );
      for (const mistake of pendingMistakes) {
        const point = pointByName.get(
          mistake.textbook_id,
          mistake.knowledge_point
        );
        updateMistakeCurriculum.run(
          point?.id ?? null,
          point ? "mapped" : "unmapped",
          mistake.id
        );
      }

      this.generateCurriculumMappings(timestamp);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.migrateLegacyBeishidaSelections(timestamp);
  }

  migrateLegacyBeishidaSelections(timestamp = nowIso()) {
    for (const [legacyKey, targetKey] of LEGACY_BEISHIDA_TEXTBOOKS) {
      const legacy = this.getTextbook(legacyKey);
      const target = this.getTextbook(targetKey);
      if (!legacy || !target) continue;
      const students = this.db
        .prepare("SELECT id FROM students WHERE textbook_id = ? ORDER BY id")
        .all(legacy.id);
      for (const student of students) {
        const preview = this.buildCurriculumSwitchPreview({
          studentId: student.id,
          targetTextbookId: target.id
        });
        const targetPoints = preview.targetPoints;
        const targetByName = new Map(
          targetPoints.map((point) => [point.name, point])
        );
        const choices = {};
        for (const item of preview.items) {
          const before = item.beforeCurriculumPointId
            ? this.getCurriculumPoint(
                legacy.id,
                item.beforeCurriculumPointId
              )
            : null;
          const exact = before ? targetByName.get(before.name) : null;
          const alias = before
            ? targetPoints.find((point) =>
                point.aliases.includes(before.name)
              )
            : null;
          choices[item.resolutionKey] = exact?.id || alias?.id || null;
        }
        this.executeCurriculumSwitch({
          studentId: student.id,
          targetTextbookId: target.id,
          previewToken: preview.previewToken,
          mappingChoices: choices,
          confirmUnmapped: true,
          idempotencyKey: `legacy-beishida-2024:${student.id}:${legacy.id}:${target.id}`,
          actor: "system:beishida-2024-migration",
          confirmer: "system:beishida-2024-migration"
        });
      }
    }
  }

  generateCurriculumMappings(timestamp = nowIso()) {
    this.db
      .prepare("DELETE FROM curriculum_mappings WHERE mapping_version = ?")
      .run(CURRICULUM_MAPPING_VERSION);
    const textbooks = this.db
      .prepare("SELECT * FROM textbooks ORDER BY id")
      .all();
    const rows = this.db
      .prepare(
        `SELECT p.*, u.unit_no, u.teaching_unit_no, u.title AS unit_title
         FROM curriculum_points p
         JOIN textbook_units u ON u.id = p.unit_id
         ORDER BY p.textbook_id, p.position, p.id`
      )
      .all();
    const pointsByTextbook = new Map();
    for (const row of rows) {
      const list = pointsByTextbook.get(row.textbook_id) || [];
      list.push({
        ...row,
        semanticKeys: new Set(parseJson(row.semantic_keys_json))
      });
      pointsByTextbook.set(row.textbook_id, list);
    }
    const insertMapping = this.db.prepare(`
      INSERT INTO curriculum_mappings (
        mapping_version, source_textbook_id, target_textbook_id,
        source_point_id, target_point_id, status, requires_confirmation,
        confidence, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const sourceTextbook of textbooks) {
      for (const targetTextbook of textbooks) {
        if (sourceTextbook.id === targetTextbook.id) continue;
        const sourcePoints = pointsByTextbook.get(sourceTextbook.id) || [];
        const targetPoints = pointsByTextbook.get(targetTextbook.id) || [];
        const targetByName = new Map(
          targetPoints.map((point) => [point.name, point])
        );
        const overrides =
          CURRICULUM_MAPPING_OVERRIDES[targetTextbook.textbook_key] || {};
        const matchesBySource = new Map();
        const incomingCount = new Map();
        for (const sourcePoint of sourcePoints) {
          const matches = targetPoints.filter((targetPoint) =>
            [...sourcePoint.semanticKeys].some((key) =>
              targetPoint.semanticKeys.has(key)
            )
          );
          matchesBySource.set(sourcePoint.id, matches);
          for (const match of matches) {
            incomingCount.set(match.id, (incomingCount.get(match.id) || 0) + 1);
          }
        }

        for (const sourcePoint of sourcePoints) {
          const override = overrides[sourcePoint.name];
          if (Array.isArray(override)) {
            if (!override.length) {
              insertMapping.run(
                CURRICULUM_MAPPING_VERSION,
                sourceTextbook.id,
                targetTextbook.id,
                sourcePoint.id,
                null,
                "uncovered",
                0,
                0,
                "映射表标注为当前教材未覆盖/待归类，不强行对应到其他知识点。",
                timestamp
              );
              continue;
            }
            for (const entry of override) {
              const targetPoint = targetByName.get(entry.targetPointName);
              if (!targetPoint) {
                insertMapping.run(
                  CURRICULUM_MAPPING_VERSION,
                  sourceTextbook.id,
                  targetTextbook.id,
                  sourcePoint.id,
                  null,
                  "uncovered",
                  0,
                  0,
                  `映射目标“${entry.targetPointName}”不存在，暂标记为待归类。`,
                  timestamp
                );
                continue;
              }
              insertMapping.run(
                CURRICULUM_MAPPING_VERSION,
                sourceTextbook.id,
                targetTextbook.id,
                sourcePoint.id,
                targetPoint.id,
                entry.status,
                entry.requiresConfirmation ? 1 : 0,
                entry.confidence,
                entry.note,
                timestamp
              );
            }
            continue;
          }

          const matches = matchesBySource.get(sourcePoint.id) || [];
          if (!matches.length) {
            insertMapping.run(
              CURRICULUM_MAPPING_VERSION,
              sourceTextbook.id,
              targetTextbook.id,
              sourcePoint.id,
              null,
              "uncovered",
              0,
              0,
              "目标教材没有对应知识点，切换后标记为当前教材未覆盖/待归类。",
              timestamp
            );
            continue;
          }

          const coveredKeys = new Set(
            matches.flatMap((match) => [...match.semanticKeys])
          );
          const allSourceKeysCovered = [...sourcePoint.semanticKeys].every(
            (key) => coveredKeys.has(key)
          );
          for (const match of matches) {
            let status;
            if (matches.length > 1 || !allSourceKeysCovered) {
              status = "split";
            } else if ((incomingCount.get(match.id) || 0) > 1) {
              status = "merged";
            } else if (match.name === sourcePoint.name) {
              status = "exact";
            } else {
              status = "renamed";
            }
            const confidence =
              status === "exact"
                ? 1
                : status === "renamed"
                  ? 0.95
                  : status === "merged"
                    ? 0.9
                    : 0.7;
            const note =
              status === "split"
                ? "知识点在目标教材中拆分或跨单元，需要本次人工确认。"
                : status === "merged"
                  ? "多个来源知识点合并到目标教材同一知识点。"
                  : status === "renamed"
                    ? "目标教材使用不同名称，按映射表自动对应。"
                    : "目标教材知识点名称一致，自动对应。";
            insertMapping.run(
              CURRICULUM_MAPPING_VERSION,
              sourceTextbook.id,
              targetTextbook.id,
              sourcePoint.id,
              match.id,
              status,
              status === "split" ? 1 : 0,
              confidence,
              note,
              timestamp
            );
          }
        }
      }
    }
  }

  getTextbooks({ selectable = false } = {}) {
    const where = selectable ? "WHERE selectable = 1" : "";
    return this.db
      .prepare(`SELECT * FROM textbooks ${where} ORDER BY id`)
      .all()
      .map(mapTextbook);
  }

  getTextbook(identifier) {
    if (identifier === null || identifier === undefined || identifier === "") {
      return null;
    }
    const row = /^\d+$/.test(String(identifier))
      ? this.db.prepare("SELECT * FROM textbooks WHERE id = ?").get(Number(identifier))
      : this.db
          .prepare("SELECT * FROM textbooks WHERE textbook_key = ?")
          .get(String(identifier));
    return mapTextbook(row);
  }

  getCurriculumPoints(textbookId) {
    return this.db
      .prepare(
        `SELECT p.*, u.unit_no, u.teaching_unit_no, u.title AS unit_title
         FROM curriculum_points p
         JOIN textbook_units u ON u.id = p.unit_id
         WHERE p.textbook_id = ?
         ORDER BY p.position, p.id`
      )
      .all(textbookId)
      .map(mapCurriculumPoint);
  }

  getCurriculumPoint(textbookId, identifier) {
    if (identifier === null || identifier === undefined || identifier === "") {
      return null;
    }
    const value = String(identifier);
    const row = this.db
      .prepare(
        `SELECT p.*, u.unit_no, u.teaching_unit_no, u.title AS unit_title
         FROM curriculum_points p
         JOIN textbook_units u ON u.id = p.unit_id
         WHERE p.textbook_id = ?
           AND (p.id = ? OR p.slug = ? OR p.name = ?)
         ORDER BY p.id
         LIMIT 1`
      )
      .get(
        textbookId,
        /^\d+$/.test(value) ? Number(value) : -1,
        value,
        value
      );
    return mapCurriculumPoint(row);
  }

  resolveCurriculumPointByName(textbookId, name) {
    const value = String(name || "").trim();
    if (!value) return null;
    const exact = this.getCurriculumPoint(textbookId, value);
    if (exact) return exact;
    return (
      this.getCurriculumPoints(textbookId).find((point) =>
        point.aliases.includes(value)
      ) || null
    );
  }

  resolveDiagnosisKnowledgePoint(knowledgePoint, student = this.getStudent()) {
    const textbook = student?.textbook;
    const requested = String(knowledgePoint || "").trim();
    if (!textbook || !requested) return null;
    const point = this.resolveCurriculumPointByName(textbook.id, requested);
    if (!point) return null;
    const source = point.sourceKnowledgeSlug
      ? CURRICULUM_POINTS.find(
          (candidate) =>
            candidate.textbookKey === "renjiao-6-all" &&
            candidate.slug === point.sourceKnowledgeSlug
        )
      : null;
    return { point, diagnosisName: source?.name || point.name };
  }

  buildCurriculumAwareDiagnosis(input, student = this.getStudent()) {
    const resolved = this.resolveDiagnosisKnowledgePoint(
      input.knowledgePoint,
      student
    );
    const diagnosis = buildMistakeDiagnosis({
      ...input,
      knowledgePoint: resolved?.diagnosisName || input.knowledgePoint
    });
    if (!resolved) return { diagnosis, resolvedPoint: null };
    diagnosis.knowledgePoint = resolved.point.name;
    if (!resolved.point.sourceKnowledgeSlug) {
      diagnosis.hint = `这个知识点（${resolved.point.name}）的讲解内容还在教师审核中。先回到教材例题，标出已知条件和要求，再独立写出第一步。`;
      diagnosis.methodSteps = [
        "读题并标出已知条件",
        "对照教材例题确定第一步",
        "完成后检查单位与答案是否合理"
      ];
      diagnosis.commonErrors = ["没有先梳理已知条件", "跳步计算"];
      diagnosis.diagnosis = `初步归因：${diagnosis.errorType}。该知识点属于教材新增编排，知识讲解待教师审核；先按教材例题梳理条件与第一步。`;
    }
    return { diagnosis, resolvedPoint: resolved.point };
  }

  getCurriculumUnits(textbookId) {
    return this.db
      .prepare(
        `SELECT id, unit_no, teaching_unit_no, title, position,
                review_status, source_key
         FROM textbook_units
         WHERE textbook_id = ?
         ORDER BY position, id`
      )
      .all(textbookId)
      .map((row) => ({
        id: row.id,
        unitNo: row.unit_no,
        teachingUnitNo: row.teaching_unit_no ?? null,
        title: row.title,
        position: row.position,
        reviewStatus: row.review_status,
        sourceKey: row.source_key
      }));
  }

  getCurriculumMappingRows(sourceTextbookId, targetTextbookId) {
    return this.db
      .prepare(
        `SELECT m.*, sp.name AS source_point_name,
                tp.name AS target_point_name,
                tu.title AS target_unit_title
         FROM curriculum_mappings m
         JOIN curriculum_points sp ON sp.id = m.source_point_id
         LEFT JOIN curriculum_points tp ON tp.id = m.target_point_id
         LEFT JOIN textbook_units tu ON tu.id = tp.unit_id
         WHERE m.mapping_version = ?
           AND m.source_textbook_id = ?
           AND m.target_textbook_id = ?
         ORDER BY sp.position, m.id`
      )
      .all(
        CURRICULUM_MAPPING_VERSION,
        sourceTextbookId,
        targetTextbookId
      )
      .map(mapCurriculumMapping);
  }

  getCurriculumMappingTable(sourceTextbookId, targetTextbookId) {
    const rows = this.getCurriculumMappingRows(
      sourceTextbookId,
      targetTextbookId
    );
    const grouped = new Map();
    for (const row of rows) {
      const key = row.sourcePointId;
      if (!grouped.has(key)) {
        grouped.set(key, {
          sourcePointId: row.sourcePointId,
          sourcePointName: row.sourcePointName,
          status: row.status,
          requiresConfirmation: row.requiresConfirmation,
          mappings: []
        });
      }
      const group = grouped.get(key);
      if (row.targetPointId) {
        group.mappings.push({
          id: row.id,
          targetPointId: row.targetPointId,
          targetPointName: row.targetPointName,
          targetUnitTitle: row.targetUnitTitle,
          status: row.status,
          requiresConfirmation: row.requiresConfirmation,
          confidence: row.confidence,
          note: row.note
        });
      }
    }
    return [...grouped.values()];
  }

  getCurriculumBaseData(studentId = null) {
    const student = this.getStudent(studentId);
    const textbook = student?.textbook;
    return {
      student,
      currentTextbook: textbook,
      textbooks: this.getTextbooks({ selectable: true }),
      allTextbooks: this.getTextbooks(),
      mappingVersion: CURRICULUM_MAPPING_VERSION,
      units: textbook ? this.getCurriculumUnits(textbook.id) : [],
      knowledgePoints: textbook
        ? this.getCurriculumPoints(textbook.id)
        : this.getKnowledgePoints()
    };
  }

  getUnmappedCurriculumMistakes(studentId = null) {
    const student = this.getStudent(studentId);
    if (!student) return [];
    const rows = this.db
      .prepare(
        `SELECT id FROM mistakes
         WHERE student_id = ?
           AND subject = 'math'
           AND curriculum_status IN ('unmapped', 'needs_confirmation')
         ORDER BY id DESC`
      )
      .all(student.id);
    return rows
      .map((row) => this.getMistake(row.id))
      .filter(Boolean)
      .map((mistake) => ({
        id: mistake.id,
        question: mistake.question,
        knowledgePoint: mistake.knowledgePoint,
        curriculumStatus: mistake.curriculumStatus,
        attachments: mistake.attachments
      }));
  }

  getCurriculumPointById(id) {
    if (!id) return null;
    const row = this.db
      .prepare(
        `SELECT p.*, u.unit_no, u.teaching_unit_no, u.title AS unit_title
         FROM curriculum_points p
         JOIN textbook_units u ON u.id = p.unit_id
         WHERE p.id = ?`
      )
      .get(id);
    return mapCurriculumPoint(row);
  }

  getLatestCurriculumRestoration({
    mistakeId,
    studentId = null,
    currentTextbookId,
    targetTextbookId,
    currentPointId
  }) {
    const clauses = ["i.mistake_id = ?"];
    const parameters = [mistakeId];
    if (studentId) {
      clauses.push("l.student_id = ?");
      parameters.push(studentId);
    }
    const rows = this.db
      .prepare(
        `SELECT i.before_textbook_id, i.before_curriculum_point_id,
                i.before_knowledge_point, i.after_textbook_id,
                i.after_curriculum_point_id
         FROM curriculum_switch_items i
         JOIN curriculum_switch_logs l ON l.id = i.switch_log_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY i.id DESC`
      )
      .all(...parameters);
    let textbookId = currentTextbookId;
    let pointId = currentPointId ?? null;
    for (const row of rows) {
      if (
        row.after_textbook_id !== textbookId ||
        (row.after_curriculum_point_id ?? null) !== pointId
      ) {
        continue;
      }
      textbookId = row.before_textbook_id;
      pointId = row.before_curriculum_point_id ?? null;
      if (textbookId === targetTextbookId) {
        return {
          before_curriculum_point_id: pointId,
          before_knowledge_point: row.before_knowledge_point
        };
      }
    }
    return null;
  }

  getHistoricalReportDayCount(studentId) {
    const student = this.getStudent(studentId);
    if (!student) return 0;
    const rows = this.db
      .prepare(
        `SELECT m.created_at AS created_at FROM mistakes m
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT a.created_at FROM attempts a
           JOIN mistakes m ON m.id = a.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT h.created_at FROM hint_events h
           JOIN mistakes m ON m.id = h.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT e.created_at FROM mastery_evidence e
           JOIN mistakes m ON m.id = e.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'`
      )
      .all(student.id, student.id, student.id, student.id);
    return new Set(
      rows
        .map((row) => row.created_at)
        .filter(Boolean)
        .map((value) => localDateKey(value))
    ).size;
  }

  getMistakeImpactCounts(mistakeIds) {
    if (!mistakeIds.length) {
      return {
        attachments: 0,
        attempts: 0,
        hintEvents: 0,
        masteryEvidence: 0,
        activeReviews: 0
      };
    }
    const placeholders = mistakeIds.map(() => "?").join(",");
    const scalar = (sql) =>
      Number(this.db.prepare(sql).get(...mistakeIds).count || 0);
    return {
      attachments: scalar(
        `SELECT COUNT(*) AS count FROM attachments WHERE mistake_id IN (${placeholders})`
      ),
      attempts: scalar(
        `SELECT COUNT(*) AS count FROM attempts WHERE mistake_id IN (${placeholders})`
      ),
      hintEvents: scalar(
        `SELECT COUNT(*) AS count FROM hint_events WHERE mistake_id IN (${placeholders})`
      ),
      masteryEvidence: scalar(
        `SELECT COUNT(*) AS count FROM mastery_evidence WHERE mistake_id IN (${placeholders})`
      ),
      activeReviews: scalar(
        `SELECT COUNT(*) AS count FROM review_schedule WHERE active = 1 AND mistake_id IN (${placeholders})`
      )
    };
  }

  buildCurriculumSwitchPreview({
    studentId = null,
    targetTextbookId,
    mappingChoices = {}
  } = {}) {
    const student = this.getStudent(studentId);
    if (!student) {
      throw curriculumValidationError("STUDENT_NOT_FOUND", "没有找到当前学生", 404);
    }
    const fromTextbook = student.textbook;
    const targetTextbook = this.getTextbook(targetTextbookId);
    if (!targetTextbook) {
      throw curriculumValidationError(
        "TEXTBOOK_NOT_FOUND",
        "没有找到目标教材",
        404
      );
    }
    if (!targetTextbook.selectable) {
      throw curriculumValidationError(
        "TEXTBOOK_NOT_SELECTABLE",
        "目标教材已下架，不能切换",
        400
      );
    }
    if (!fromTextbook) {
      throw curriculumValidationError(
        "CURRENT_TEXTBOOK_MISSING",
        "当前学生还没有教材记录，请先完成数据迁移",
        409
      );
    }
    const mistakes = this.db
      .prepare(
        `SELECT * FROM mistakes
         WHERE student_id = ? AND subject = 'math'
         ORDER BY id`
      )
      .all(student.id);
    const fromPoints = this.getCurriculumPoints(fromTextbook.id);
    const fromById = new Map(fromPoints.map((point) => [point.id, point]));
    const fromByName = new Map(fromPoints.map((point) => [point.name, point]));
    const targetPoints = this.getCurriculumPoints(targetTextbook.id);
    const targetById = new Map(targetPoints.map((point) => [point.id, point]));
    const newPointNames =
      CURRICULUM_NEW_POINT_NAMES.get(targetTextbook.textbookKey) || new Set();
    const newTargetPoints = targetPoints
      .filter((point) => newPointNames.has(point.name))
      .map((point) => ({
        id: point.id,
        name: point.name,
        unitNo: point.unitNo,
        teachingUnitNo: point.teachingUnitNo,
        unitTitle: point.unitTitle,
        reviewStatus: point.reviewStatus
      }));
    const mappingTable = this.getCurriculumMappingTable(
      fromTextbook.id,
      targetTextbook.id
    );
    const mappingBySource = new Map(
      mappingTable.map((group) => [group.sourcePointId, group])
    );

    const items = mistakes.map((mistake) => {
      let sourcePoint = mistake.curriculum_point_id
        ? fromById.get(mistake.curriculum_point_id)
        : null;
      if (!sourcePoint) {
        sourcePoint = fromByName.get(mistake.knowledge_point) || null;
      }
      const mapping = sourcePoint
        ? mappingBySource.get(sourcePoint.id)
        : null;
      const mappingTargets = mapping?.mappings || [];
      let fallbackPoint = null;
      let fallbackStatus = null;
      if (sourcePoint && !mapping) {
        const exactMatches = targetPoints.filter(
          (point) => point.name === sourcePoint.name
        );
        const aliasMatches = targetPoints.filter((point) =>
          point.aliases.includes(sourcePoint.name)
        );
        const semanticMatches = targetPoints.filter((point) =>
          point.semanticKeys.some((key) =>
            sourcePoint.semanticKeys.includes(key)
          )
        );
        const candidates = exactMatches.length
          ? exactMatches
          : aliasMatches.length
            ? aliasMatches
            : semanticMatches;
        if (candidates.length === 1) {
          fallbackPoint = candidates[0];
          fallbackStatus = exactMatches.length ? "exact" : "renamed";
        }
      }
      const restoration = this.getLatestCurriculumRestoration({
        mistakeId: mistake.id,
        studentId: student.id,
        currentTextbookId: fromTextbook.id,
        targetTextbookId: targetTextbook.id,
        currentPointId: sourcePoint?.id || null
      });
      const restoredPoint = restoration?.before_curriculum_point_id
        ? targetById.get(restoration.before_curriculum_point_id)
        : null;
      const resolutionKey = sourcePoint
        ? String(sourcePoint.id)
        : `mistake:${mistake.id}`;
      const explicitChoice = Object.hasOwn(mappingChoices, resolutionKey)
        ? mappingChoices[resolutionKey]
        : undefined;
      const candidateTarget = restoredPoint
        ? targetById.get(restoredPoint.id)
        : mappingTargets[0]?.targetPointId
          ? targetById.get(mappingTargets[0].targetPointId)
          : fallbackPoint;
      const chosenTarget =
        explicitChoice !== undefined
          ? explicitChoice === null || explicitChoice === "unmapped"
            ? null
            : targetById.get(Number(explicitChoice)) || null
          : candidateTarget;

      let mappingStatus = restoredPoint
        ? "restored"
        : mapping?.status ||
          fallbackStatus ||
          (sourcePoint ? "uncovered" : "conflict");
      let resolutionMode = restoredPoint
        ? "restored"
        : (mappingTargets.length && !mapping?.requiresConfirmation) ||
            fallbackPoint
          ? "automatic"
          : candidateTarget
            ? "manual"
            : "unmapped";
      if (explicitChoice !== undefined) {
        resolutionMode = chosenTarget ? "manual" : "unmapped";
        mappingStatus = chosenTarget
          ? mapping?.status === "uncovered"
            ? "manual"
            : mapping?.status || "manual"
          : "unmapped";
      }
      const conflict = !sourcePoint && !restoredPoint;
      const unmapped = !chosenTarget;
      const needsConfirmation = restoredPoint
        ? false
        : Boolean(mapping?.requiresConfirmation) || conflict || unmapped;
      return {
        mistakeId: mistake.id,
        question: String(mistake.question || "").slice(0, 120),
        hasAttachments: Boolean(
          this.db
            .prepare(
              `SELECT 1 AS found FROM attachments
               WHERE mistake_id = ? AND asset_role = ? LIMIT 1`
            )
            .get(mistake.id, ATTACHMENT_ASSET_ROLE.CONTENT)
        ),
        beforeTextbookId: fromTextbook.id,
        beforeCurriculumPointId: sourcePoint?.id || null,
        beforeKnowledgePoint: mistake.knowledge_point,
        mappingStatus,
        resolutionMode,
        requiresConfirmation: needsConfirmation,
        conflict,
        unmapped,
        resolutionKey,
        candidateTargetPointIds: mappingTargets.length
          ? mappingTargets.map((target) => target.targetPointId)
          : fallbackPoint
            ? [fallbackPoint.id]
            : [],
        targetPointId: chosenTarget?.id || null,
        targetKnowledgePoint: chosenTarget?.name || "待归类",
        targetUnit: chosenTarget
          ? curriculumUnitLabel(targetTextbook, chosenTarget)
          : `${targetTextbook.displayName} · 当前教材未覆盖/待归类`,
        preservedStatus: mistake.status,
        preservedDueAt:
          this.db
            .prepare(
              `SELECT next_review_at FROM review_schedule
               WHERE mistake_id = ? AND active = 1`
            )
            .get(mistake.id)?.next_review_at ||
          mistake.due_at ||
          null,
        note:
          restoredPoint
            ? "按历史切换记录还原到之前的教材知识点。"
            : mapping?.mappings?.[0]?.note || ""
      };
    });

    const summary = {
      totalMistakes: mistakes.length,
      affectedMistakes: items.length,
      autoMapped: items.filter((item) => item.resolutionMode === "automatic")
        .length,
      restored: items.filter((item) => item.resolutionMode === "restored")
        .length,
      needsConfirmation: items.filter((item) => item.requiresConfirmation)
        .length,
      unmapped: items.filter((item) => item.unmapped).length,
      conflicts: items.filter((item) => item.conflict).length,
      manualSelections: items.filter((item) => item.resolutionMode === "manual")
        .length,
      newPoints: newTargetPoints.length,
      statusCounts: mappingTable.reduce(
        (counts, group) => {
          counts[group.status] = (counts[group.status] || 0) + 1;
          return counts;
        },
        { exact: 0, renamed: 0, merged: 0, split: 0, uncovered: 0 }
      )
    };
    const impact = this.getMistakeImpactCounts(
      items.map((item) => item.mistakeId)
    );
    const affectedGroups = new Map();
    for (const item of items) {
      const key = item.beforeKnowledgePoint || "未分类";
      const group = affectedGroups.get(key) || {
        knowledgePoint: key,
        count: 0,
        statuses: new Set(),
        targetPoints: new Set()
      };
      group.count += 1;
      group.statuses.add(item.mappingStatus);
      group.targetPoints.add(item.targetKnowledgePoint);
      affectedGroups.set(key, group);
    }
    const previewCore = {
      studentId: student.id,
      fromTextbookId: fromTextbook.id,
      targetTextbookId: targetTextbook.id,
      mappingVersion: CURRICULUM_MAPPING_VERSION,
      items: items.map((item) => ({
        mistakeId: item.mistakeId,
        beforeCurriculumPointId: item.beforeCurriculumPointId,
        beforeKnowledgePoint: item.beforeKnowledgePoint,
        targetPointId: item.targetPointId,
        mappingStatus: item.mappingStatus
      }))
    };
    const previewToken = createHash("sha256")
      .update(stableJson(previewCore))
      .digest("hex");
    const crossGrade =
      Number(targetTextbook.grade) !== Number(student.grade);
    return {
      previewToken,
      alreadyCurrent: fromTextbook.id === targetTextbook.id,
      mappingVersion: CURRICULUM_MAPPING_VERSION,
      student: {
        id: student.id,
        name: student.name,
        grade: student.grade
      },
      fromTextbook,
      targetTextbook,
      gradeChange: {
        fromGrade: student.grade,
        targetGrade: targetTextbook.grade,
        fromSemester: fromTextbook.semester,
        targetSemester: targetTextbook.semester,
        crossGrade,
        requiresConfirmation: crossGrade,
        reasonRequired: crossGrade
      },
      mappingTable,
      targetPoints,
      newTargetPoints,
      items,
      summary: {
        ...summary,
        ...impact,
        historicalReportDays: this.getHistoricalReportDayCount(student.id)
      },
      affectedKnowledgePoints: [...affectedGroups.values()].map((group) => ({
        knowledgePoint: group.knowledgePoint,
        count: group.count,
        statuses: [...group.statuses],
        targetPoints: [...group.targetPoints]
      })),
      impacts: {
        mistakes: "仅更新当前教材关系；题目、答案和附件保留。",
        attempts: "作答历史保留，不重算。",
        hints: "提示记录保留，不重算。",
        mastery: "掌握状态、连续答对次数和掌握证据保留，不清零。",
        review: "复习队列和到期时间保留。",
        reports: "历史日/周报按切换前教材快照保留，并标注“按当时教材”。",
        search: "切换后按目标教材知识点和别名检索；未覆盖项不会伪造结果。"
      }
    };
  }

  executeCurriculumSwitch({
    studentId = null,
    targetTextbookId,
    previewToken,
    mappingChoices = {},
    confirmUnmapped = false,
    confirmCrossGrade = false,
    gradeChangeReason = "",
    idempotencyKey,
    actor = "",
    confirmer = ""
  } = {}) {
    const student = this.getStudent(studentId);
    if (!student) {
      throw curriculumValidationError("STUDENT_NOT_FOUND", "没有找到当前学生", 404);
    }
    const key = String(idempotencyKey || "").trim();
    if (!key) {
      throw curriculumValidationError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "切换教材请求缺少幂等键"
      );
    }
    const existing = this.db
      .prepare("SELECT * FROM curriculum_switch_logs WHERE idempotency_key = ?")
      .get(key);
    if (existing) {
      if (existing.student_id !== student.id) {
        throw curriculumValidationError(
          "IDEMPOTENCY_KEY_CONFLICT",
          "幂等键已被其他学生使用",
          409
        );
      }
      return {
        ...this.mapCurriculumSwitchLog(existing),
        idempotentReplay: true
      };
    }
    const targetTextbook = this.getTextbook(targetTextbookId);
    if (!targetTextbook) {
      throw curriculumValidationError(
        "TEXTBOOK_NOT_FOUND",
        "没有找到目标教材",
        404
      );
    }
    if (!targetTextbook.selectable) {
      throw curriculumValidationError(
        "TEXTBOOK_NOT_SELECTABLE",
        "目标教材已下架，不能切换",
        400
      );
    }
    const preview = this.buildCurriculumSwitchPreview({
      studentId: student.id,
      targetTextbookId
    });
    if (preview.alreadyCurrent) {
      return {
        alreadyCurrent: true,
        student,
        textbook: preview.targetTextbook,
        previewToken: preview.previewToken,
        mappingVersion: CURRICULUM_MAPPING_VERSION,
        affected: 0
      };
    }
    if (!previewToken || previewToken !== preview.previewToken) {
      throw curriculumValidationError(
        "PREVIEW_STALE",
        "预演结果已过期，请重新预演后再确认",
        409
      );
    }
    if (preview.gradeChange.crossGrade) {
      if (!confirmCrossGrade) {
        throw curriculumValidationError(
          "CROSS_GRADE_CONFIRMATION_REQUIRED",
          "目标教材与孩子当前年级不一致，需要二次确认后才能切换",
          409
        );
      }
      const reason = String(gradeChangeReason || "").trim();
      if (reason.length < 2 || reason.length > 200) {
        throw curriculumValidationError(
          "GRADE_CHANGE_REASON_REQUIRED",
          "跨年级切换需要填写 2～200 字的原因",
          400
        );
      }
    }

    const targetById = new Map(
      preview.targetPoints.map((point) => [point.id, point])
    );
    const blocking = [];
    const resolvedItems = preview.items.map((item) => {
      const rawChoice = Object.hasOwn(mappingChoices, item.resolutionKey)
        ? mappingChoices[item.resolutionKey]
        : Object.hasOwn(mappingChoices, String(item.mistakeId))
          ? mappingChoices[item.mistakeId]
          : undefined;
      let targetPoint = item.targetPointId
        ? targetById.get(item.targetPointId)
        : null;
      let resolutionMode = item.resolutionMode;

      if (resolutionMode === "restored" || resolutionMode === "automatic") {
        if (!targetPoint) {
          blocking.push({
            mistakeId: item.mistakeId,
            reason: "自动映射目标缺失"
          });
        }
      } else if (rawChoice === undefined) {
        if (item.mappingStatus === "split") {
          blocking.push({
            mistakeId: item.mistakeId,
            reason: "拆分映射需要人工确认"
          });
        } else if (item.unmapped) {
          if (!confirmUnmapped) {
            blocking.push({
              mistakeId: item.mistakeId,
              reason: "未覆盖项需要确认保留为待归类"
            });
          }
          targetPoint = null;
          resolutionMode = "unmapped";
        } else {
          blocking.push({
            mistakeId: item.mistakeId,
            reason: "映射冲突需要人工选择目标知识点"
          });
        }
      } else if (rawChoice === null || rawChoice === "unmapped") {
        if (!confirmUnmapped) {
          blocking.push({
            mistakeId: item.mistakeId,
            reason: "标记待归类需要明确确认"
          });
        }
        targetPoint = null;
        resolutionMode = "unmapped";
      } else {
        targetPoint = targetById.get(Number(rawChoice)) || null;
        if (!targetPoint) {
          blocking.push({
            mistakeId: item.mistakeId,
            reason: "选择的目标知识点不属于当前目标教材"
          });
        }
        resolutionMode = targetPoint ? "manual" : "unmapped";
      }

      const mapped = Boolean(targetPoint);
      return {
        mistakeId: item.mistakeId,
        beforeKnowledgePoint: item.beforeKnowledgePoint,
        beforeCurriculumPointId: item.beforeCurriculumPointId,
        afterCurriculumPointId: targetPoint?.id || null,
        afterKnowledgePoint: targetPoint?.name || "待归类",
        mappingStatus: mapped
          ? resolutionMode === "manual" && item.mappingStatus === "uncovered"
            ? "manual"
            : item.mappingStatus
          : "unmapped",
        resolutionMode,
        conflict: item.conflict ? 1 : 0,
        unmapped: mapped ? 0 : 1,
        curriculumStatus: mapped ? "mapped" : "unmapped",
        detail: {
          targetUnit: targetPoint
            ? curriculumUnitLabel(preview.targetTextbook, targetPoint)
            : "当前教材未覆盖/待归类",
          note: item.note
        }
      };
    });
    if (blocking.length) {
      const error = curriculumValidationError(
        "MAPPING_CONFIRMATION_REQUIRED",
        `还有 ${blocking.length} 道题需要人工确认或处理未映射项`,
        409
      );
      error.details = { blocking };
      throw error;
    }

    const rollbackPlan = {
      strategy: "single_transaction",
      student: {
        id: student.id,
        textbookId: preview.fromTextbook.id
      },
      mistakes: preview.items.map((item) => ({
        mistakeId: item.mistakeId,
        textbookId: item.beforeTextbookId,
        curriculumPointId: item.beforeCurriculumPointId,
        knowledgePoint: item.beforeKnowledgePoint,
        status: item.preservedStatus,
        dueAt: item.preservedDueAt
      }))
    };
    const snapshots = this.collectHistoricalReportSnapshots({
      studentId: student.id,
      textbook: preview.fromTextbook
    });
    const timestamp = nowIso();
    const autoCount = resolvedItems.filter((item) =>
      ["automatic", "restored"].includes(item.resolutionMode)
    ).length;
    const manualCount = resolvedItems.filter(
      (item) => item.resolutionMode === "manual"
    ).length;
    const unmappedCount = resolvedItems.filter(
      (item) => item.resolutionMode === "unmapped"
    ).length;
    const conflictCount = resolvedItems.filter((item) => item.conflict).length;
    const resultPayload = {
      mappingVersion: CURRICULUM_MAPPING_VERSION,
      previewHash: preview.previewToken,
      fromTextbook: preview.fromTextbook,
      targetTextbook: preview.targetTextbook,
      summary: {
        affectedMistakes: resolvedItems.length,
        autoMapped: autoCount,
        manualMapped: manualCount,
        unmapped: unmappedCount,
        conflicts: conflictCount,
        reportSnapshots: snapshots.length,
        preserved: {
          attachments: preview.summary.attachments,
          attempts: preview.summary.attempts,
          hintEvents: preview.summary.hintEvents,
          masteryEvidence: preview.summary.masteryEvidence,
          activeReviews: preview.summary.activeReviews
        }
      },
      gradeChange: {
        fromGrade: preview.gradeChange.fromGrade,
        targetGrade: preview.gradeChange.targetGrade,
        crossGrade: preview.gradeChange.crossGrade,
        confirmed: preview.gradeChange.crossGrade ? true : false,
        reason: preview.gradeChange.crossGrade
          ? String(gradeChangeReason || "").trim()
          : ""
      },
      items: resolvedItems,
      rollbackPlan
    };

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updateMistake = this.db.prepare(
        `UPDATE mistakes
         SET textbook_id = ?, curriculum_point_id = ?, knowledge_point = ?,
             curriculum_status = ?, updated_at = ?
         WHERE id = ? AND student_id = ?`
      );
      const selectActiveParts = this.db.prepare(
        `SELECT id, knowledge_point FROM mistake_parts
         WHERE mistake_id = ? AND active = 1`
      );
      const updatePartKnowledgePoint = this.db.prepare(
        "UPDATE mistake_parts SET knowledge_point = ?, updated_at = ? WHERE id = ?"
      );
      for (const item of resolvedItems) {
        const result = updateMistake.run(
          preview.targetTextbook.id,
          item.afterCurriculumPointId,
          item.afterKnowledgePoint,
          item.curriculumStatus,
          timestamp,
          item.mistakeId,
          student.id
        );
        if (!result.changes) {
          throw new Error(`错题 ${item.mistakeId} 不属于当前学生，切换已回滚`);
        }
        for (const part of selectActiveParts.all(item.mistakeId)) {
          let nextKnowledgePoint = part.knowledge_point;
          if (
            !nextKnowledgePoint ||
            nextKnowledgePoint === item.beforeKnowledgePoint
          ) {
            nextKnowledgePoint = item.afterKnowledgePoint;
          } else {
            const resolved = this.resolveMistakeCurriculum(
              nextKnowledgePoint,
              { textbook: preview.targetTextbook }
            );
            nextKnowledgePoint =
              resolved.curriculumStatus === "mapped"
                ? resolved.knowledgePoint
                : item.afterKnowledgePoint;
          }
          if (nextKnowledgePoint !== part.knowledge_point) {
            updatePartKnowledgePoint.run(
              nextKnowledgePoint,
              timestamp,
              part.id
            );
          }
        }
      }
      const logResult = this.db
        .prepare(
          `INSERT INTO curriculum_switch_logs (
            student_id, operation, from_textbook_id, to_textbook_id,
            from_grade, from_semester, to_grade, to_semester,
            mapping_version, preview_hash, idempotency_key, actor, confirmer,
            status, affected_count, auto_count, manual_count, unmapped_count,
            conflict_count, result_json, rollback_json, created_at
          ) VALUES (?, 'switch', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed',
                    ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          student.id,
          preview.fromTextbook.id,
          preview.targetTextbook.id,
          preview.fromTextbook.grade,
          preview.fromTextbook.semester,
          preview.targetTextbook.grade,
          preview.targetTextbook.semester,
          CURRICULUM_MAPPING_VERSION,
          preview.previewToken,
          key,
          String(actor || student.name || "当前用户"),
          String(confirmer || actor || student.name || "当前用户"),
          resolvedItems.length,
          autoCount,
          manualCount,
          unmappedCount,
          conflictCount,
          JSON.stringify(resultPayload),
          JSON.stringify(rollbackPlan),
          timestamp
        );
      const switchLogId = Number(logResult.lastInsertRowid);
      const insertItem = this.db.prepare(
        `INSERT INTO curriculum_switch_items (
          switch_log_id, mistake_id, before_textbook_id, after_textbook_id,
          before_curriculum_point_id, after_curriculum_point_id,
          before_knowledge_point, after_knowledge_point, mapping_status,
          resolution_mode, conflict, unmapped, detail_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of resolvedItems) {
        insertItem.run(
          switchLogId,
          item.mistakeId,
          preview.fromTextbook.id,
          preview.targetTextbook.id,
          item.beforeCurriculumPointId,
          item.afterCurriculumPointId,
          item.beforeKnowledgePoint,
          item.afterKnowledgePoint,
          item.mappingStatus,
          item.resolutionMode,
          item.conflict,
          item.unmapped,
          JSON.stringify(item.detail),
          timestamp
        );
      }
      this.insertReportSnapshots(snapshots, {
        studentId: student.id,
        textbook: preview.fromTextbook,
        switchLogId
      });
      this.db
        .prepare(
          `UPDATE students
           SET textbook_id = ?, textbook_selected_at = ?
           WHERE id = ?`
        )
        .run(preview.targetTextbook.id, timestamp, student.id);
      this.db.exec("COMMIT");
      return this.getCurriculumSwitchLog(switchLogId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  mapCurriculumSwitchLog(row) {
    if (!row) return null;
    const items = this.db
      .prepare(
        `SELECT * FROM curriculum_switch_items
         WHERE switch_log_id = ?
         ORDER BY id`
      )
      .all(row.id)
      .map((item) => ({
        id: item.id,
        mistakeId: item.mistake_id,
        beforeTextbookId: item.before_textbook_id,
        afterTextbookId: item.after_textbook_id,
        beforeCurriculumPointId: item.before_curriculum_point_id,
        afterCurriculumPointId: item.after_curriculum_point_id,
        beforeKnowledgePoint: item.before_knowledge_point,
        afterKnowledgePoint: item.after_knowledge_point,
        mappingStatus: item.mapping_status,
        resolutionMode: item.resolution_mode,
        conflict: item.conflict === 1,
        unmapped: item.unmapped === 1,
        detail: parseJsonObject(item.detail_json),
        createdAt: item.created_at
      }));
    return {
      id: row.id,
      studentId: row.student_id,
      operation: row.operation,
      fromTextbook: this.getTextbook(row.from_textbook_id),
      toTextbook: this.getTextbook(row.to_textbook_id),
      fromGrade: row.from_grade,
      fromSemester: row.from_semester,
      toGrade: row.to_grade,
      toSemester: row.to_semester,
      mappingVersion: row.mapping_version,
      previewHash: row.preview_hash,
      idempotencyKey: row.idempotency_key,
      actor: row.actor,
      confirmer: row.confirmer,
      status: row.status,
      affectedCount: row.affected_count,
      autoCount: row.auto_count,
      manualCount: row.manual_count,
      unmappedCount: row.unmapped_count,
      conflictCount: row.conflict_count,
      result: parseJsonObject(row.result_json),
      rollback: parseJsonObject(row.rollback_json),
      items,
      createdAt: row.created_at
    };
  }

  getCurriculumSwitchLog(id) {
    return this.mapCurriculumSwitchLog(
      this.db
        .prepare("SELECT * FROM curriculum_switch_logs WHERE id = ?")
        .get(id)
    );
  }

  getCurriculumSwitchLogs({ studentId = null, mistakeId = null, limit = 20 } = {}) {
    const student = this.getStudent(studentId);
    if (!student) return [];
    const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
    const rows = mistakeId
      ? this.db
          .prepare(
            `SELECT DISTINCT l.*
             FROM curriculum_switch_logs l
             JOIN curriculum_switch_items i ON i.switch_log_id = l.id
             WHERE l.student_id = ? AND i.mistake_id = ?
             ORDER BY l.id DESC
             LIMIT ?`
          )
          .all(student.id, mistakeId, safeLimit)
      : this.db
          .prepare(
            `SELECT * FROM curriculum_switch_logs
             WHERE student_id = ?
             ORDER BY id DESC
             LIMIT ?`
          )
          .all(student.id, safeLimit);
    return rows.map((row) => this.mapCurriculumSwitchLog(row));
  }

  assignMistakeCurriculum({
    studentId = null,
    mistakeId,
    targetCurriculumPointId,
    idempotencyKey,
    actor = "",
    confirmer = ""
  } = {}) {
    const student = this.getStudent(studentId);
    if (!student) {
      throw curriculumValidationError("STUDENT_NOT_FOUND", "没有找到当前学生", 404);
    }
    const key = String(idempotencyKey || "").trim();
    if (!key) {
      throw curriculumValidationError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "未映射处理请求缺少幂等键"
      );
    }
    const existing = this.db
      .prepare("SELECT * FROM curriculum_switch_logs WHERE idempotency_key = ?")
      .get(key);
    if (existing) {
      if (existing.student_id !== student.id) {
        throw curriculumValidationError(
          "IDEMPOTENCY_KEY_CONFLICT",
          "幂等键已被其他学生使用",
          409
        );
      }
      return {
        ...this.mapCurriculumSwitchLog(existing),
        idempotentReplay: true
      };
    }
    const mistake = this.db
      .prepare(
        `SELECT * FROM mistakes
         WHERE id = ? AND student_id = ? AND subject = 'math'`
      )
      .get(mistakeId, student.id);
    if (!mistake) {
      throw curriculumValidationError("MISTAKE_NOT_FOUND", "没有找到这道错题", 404);
    }
    const textbook = student.textbook;
    const targetPoint = this.getCurriculumPoint(
      textbook.id,
      targetCurriculumPointId
    );
    if (!targetPoint) {
      throw curriculumValidationError(
        "TARGET_POINT_NOT_FOUND",
        "目标知识点不属于当前教材",
        400
      );
    }
    if (
      mistake.textbook_id === textbook.id &&
      mistake.curriculum_point_id === targetPoint.id
    ) {
      return {
        alreadyResolved: true,
        mistake: this.getMistake(mistake.id, { includeSolution: true })
      };
    }
    const timestamp = nowIso();
    const previewHash = createHash("sha256")
      .update(
        stableJson({
          operation: "manual_resolve",
          studentId: student.id,
          mistakeId: mistake.id,
          textbookId: textbook.id,
          beforePointId: mistake.curriculum_point_id,
          targetPointId: targetPoint.id
        })
      )
      .digest("hex");
    const rollbackPlan = {
      strategy: "single_transaction",
      mistakeId: mistake.id,
      textbookId: mistake.textbook_id,
      curriculumPointId: mistake.curriculum_point_id,
      knowledgePoint: mistake.knowledge_point
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE mistakes
           SET textbook_id = ?, curriculum_point_id = ?, knowledge_point = ?,
               curriculum_status = 'mapped', updated_at = ?
           WHERE id = ? AND student_id = ?`
        )
        .run(
          textbook.id,
          targetPoint.id,
          targetPoint.name,
          timestamp,
          mistake.id,
          student.id
        );
      this.db
        .prepare(
          `UPDATE mistake_parts
           SET knowledge_point = ?, updated_at = ?
           WHERE mistake_id = ? AND active = 1
             AND (knowledge_point = ? OR knowledge_point = '')`
        )
        .run(
          targetPoint.name,
          timestamp,
          mistake.id,
          mistake.knowledge_point
        );
      const logResult = this.db
        .prepare(
          `INSERT INTO curriculum_switch_logs (
            student_id, operation, from_textbook_id, to_textbook_id,
            from_grade, from_semester, to_grade, to_semester,
            mapping_version, preview_hash, idempotency_key, actor, confirmer,
            status, affected_count, auto_count, manual_count, unmapped_count,
            conflict_count, result_json, rollback_json, created_at
          ) VALUES (?, 'manual_resolve', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    'confirmed', 1, 0, 1, 0, 0, ?, ?, ?)`
        )
        .run(
          student.id,
          textbook.id,
          textbook.id,
          textbook.grade,
          textbook.semester,
          textbook.grade,
          textbook.semester,
          CURRICULUM_MAPPING_VERSION,
          previewHash,
          key,
          String(actor || student.name || "当前用户"),
          String(confirmer || actor || student.name || "当前用户"),
          JSON.stringify({
            mappingVersion: CURRICULUM_MAPPING_VERSION,
            operation: "manual_resolve",
            mistakeId: mistake.id,
            beforeKnowledgePoint: mistake.knowledge_point,
            afterKnowledgePoint: targetPoint.name,
            targetPoint
          }),
          JSON.stringify(rollbackPlan),
          timestamp
        );
      const switchLogId = Number(logResult.lastInsertRowid);
      this.db
        .prepare(
          `INSERT INTO curriculum_switch_items (
            switch_log_id, mistake_id, before_textbook_id, after_textbook_id,
            before_curriculum_point_id, after_curriculum_point_id,
            before_knowledge_point, after_knowledge_point, mapping_status,
            resolution_mode, conflict, unmapped, detail_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'manual', 0, 0, ?, ?)`
        )
        .run(
          switchLogId,
          mistake.id,
          mistake.textbook_id,
          textbook.id,
          mistake.curriculum_point_id,
          targetPoint.id,
          mistake.knowledge_point,
          targetPoint.name,
          JSON.stringify({
            targetUnit: curriculumUnitLabel(textbook, targetPoint)
          }),
          timestamp
        );
      this.db.exec("COMMIT");
      return this.getCurriculumSwitchLog(switchLogId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getKnowledgeCards() {
    const points = this.db
      .prepare(`
        SELECT id, name, slug, aliases_json, unit, textbook_version,
               prerequisites_json, keywords_json, summary, hint,
               method_steps_json, common_errors_json, content_version,
               review_status, updated_at, position
        FROM knowledge_points
        ORDER BY position, id
      `)
      .all();
    const sources = this.db
      .prepare("SELECT * FROM knowledge_sources ORDER BY id")
      .all();
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    const sourceByKey = new Map(
      sources.map((source) => [source.source_key, source])
    );
    const catalogBySlug = new Map(
      KNOWLEDGE_CARDS.map((card) => [card.slug, card])
    );
    const chunks = this.db
      .prepare("SELECT * FROM knowledge_chunks ORDER BY position, id")
      .all();
    const chunksByPoint = new Map();
    for (const chunk of chunks) {
      if (!chunksByPoint.has(chunk.knowledge_point_id)) {
        chunksByPoint.set(chunk.knowledge_point_id, []);
      }
      chunksByPoint.get(chunk.knowledge_point_id).push(chunk);
    }

    const mapSource = (source) => ({
      key: source.source_key,
      kind: source.kind,
      title: source.title,
      publisher: source.publisher,
      edition: source.edition,
      locator: source.locator,
      note: source.note,
      verifiedAt: source.verified_at,
      citation: `${source.title}（${source.edition}）· ${source.locator} [${source.source_key}]`
    });

    return points.map((point) => {
      const pointChunks = (chunksByPoint.get(point.id) || []).map((chunk) => {
        const source = sourceById.get(chunk.source_id);
        return {
          id: chunk.id,
          chunkKey: chunk.chunk_key,
          kind: chunk.kind,
          title: chunk.title,
          content: chunk.content,
          citation: chunk.citation,
          reviewStatus: chunk.review_status,
          source: source ? mapSource(source) : null
        };
      });
      const sourceMap = new Map();
      for (const chunk of pointChunks) {
        if (chunk.source) sourceMap.set(chunk.source.key, chunk.source);
      }
      const catalogCard = catalogBySlug.get(point.slug);
      for (const sourceKey of catalogCard?.sourceKeys || []) {
        const source = sourceByKey.get(sourceKey);
        if (source) {
          const mapped = mapSource(source);
          sourceMap.set(mapped.key, mapped);
        }
      }
      return {
        id: point.id,
        name: point.name,
        slug: point.slug,
        aliases: parseJson(point.aliases_json),
        unit: point.unit,
        textbookVersion: point.textbook_version,
        prerequisites: parseJson(point.prerequisites_json),
        keywords: parseJson(point.keywords_json),
        summary: point.summary,
        hint: point.hint,
        steps: parseJson(point.method_steps_json),
        commonErrors: parseJson(point.common_errors_json),
        contentVersion: point.content_version,
        reviewStatus: point.review_status,
        updatedAt: point.updated_at,
        position: point.position,
        chunks: pointChunks,
        sources: [...sourceMap.values()]
      };
    });
  }

  getKnowledgeCard(identifier) {
    const value = String(identifier || "").trim();
    if (!value) return null;
    return (
      this.getKnowledgeCards().find(
        (card) =>
          String(card.id) === value ||
          card.slug === value ||
          card.name === value
      ) || null
    );
  }

  getCurriculumKnowledgeCards(textbookId) {
    const textbook = this.getTextbook(textbookId);
    if (!textbook) return [];
    const cards = this.getKnowledgeCards();
    const cardsBySlug = new Map(cards.map((card) => [card.slug, card]));
    const sources = this.db
      .prepare("SELECT * FROM knowledge_sources ORDER BY id")
      .all();
    const sourceByKey = new Map(
      sources.map((source) => [source.source_key, source])
    );
    const mapSource = (source) => ({
      key: source.source_key,
      kind: source.kind,
      title: source.title,
      publisher: source.publisher,
      edition: source.edition,
      locator: source.locator,
      note: source.note,
      verifiedAt: source.verified_at,
      citation: `${source.title}（${source.edition}）· ${source.locator} [${source.source_key}]`
    });

    return this.getCurriculumPoints(textbook.id)
      .map((point) => {
        const base = cardsBySlug.get(point.sourceKnowledgeSlug);
        const summarySourceRow = sourceByKey.get(point.sourceKey);
        const outlineSourceRow = sourceByKey.get(
          textbook.editionKey === "beishida"
            ? "beishida-outline-v1"
            : "renjiao-outline-v1"
        );
        const summarySource = summarySourceRow
          ? mapSource(summarySourceRow)
          : null;
        const outlineSource = outlineSourceRow
          ? mapSource(outlineSourceRow)
          : null;
        const targetSources = [summarySource, outlineSource].filter(Boolean);
        if (!base) {
          return {
            id: point.id,
            sourceCardId: null,
            curriculumPointId: point.id,
            name: point.name,
            slug: point.slug,
            unit: curriculumUnitLabel(textbook, point),
            unitNo: point.unitNo,
            teachingUnitNo: point.teachingUnitNo,
            unitTitle: point.unitTitle,
            textbookVersion: textbook.displayName,
            textbookId: textbook.id,
            aliases: point.aliases,
            prerequisites: [],
            keywords: point.semanticKeys,
            summary:
              "该知识点属于北师大版新增编排内容，教材摘要尚未通过任课教师审核，暂不提供自动知识讲解。",
            hint: "",
            steps: [],
            commonErrors: [],
            contentVersion: point.contentVersion,
            reviewStatus: "unreviewed",
            updatedAt: point.updatedAt,
            position: point.position,
            chunks: [],
            sources: targetSources
          };
        }
        const chunks = base.chunks.map((chunk) => ({
          ...chunk,
          citation: summarySource
            ? `${summarySource.title} · ${point.name} / ${chunk.title} [${summarySource.key}]`
            : `${point.name} / ${chunk.title}`,
          source: summarySource
        }));
        return {
          ...base,
          id: point.id,
          sourceCardId: base.id,
          curriculumPointId: point.id,
          name: point.name,
          slug: point.slug,
          unit: curriculumUnitLabel(textbook, point),
          unitNo: point.unitNo,
          teachingUnitNo: point.teachingUnitNo,
          unitTitle: point.unitTitle,
          textbookVersion: textbook.displayName,
          textbookId: textbook.id,
          aliases: [
            ...new Set([
              ...point.aliases,
              ...base.aliases,
              ...(base.name !== point.name ? [base.name] : [])
            ])
          ],
          reviewStatus: point.reviewStatus,
          contentVersion: point.contentVersion,
          chunks,
          sources: targetSources
        };
      })
      .filter(Boolean);
  }

  getCurriculumKnowledgeBaseData(textbookId) {
    const cards = this.getCurriculumKnowledgeCards(textbookId);
    const textbook = this.getTextbook(textbookId);
    const reviewCounts = {};
    for (const card of cards) {
      reviewCounts[card.reviewStatus] =
        (reviewCounts[card.reviewStatus] || 0) + 1;
    }
    const sourceKeys = new Set(
      cards.flatMap((card) => card.sources.map((source) => source.key))
    );
    return {
      stats: {
        knowledgePoints: cards.length,
        units: new Set(cards.map((card) => card.unitNo)).size,
        chunks: cards.reduce((total, card) => total + card.chunks.length, 0),
        sources: sourceKeys.size,
        reviewCounts,
        textbookVersion: textbook?.displayName || "",
        textbookId: textbook?.id || null,
        contentVersion: KNOWLEDGE_CONTENT_VERSION
      },
      cards
    };
  }

  searchKnowledge({
    query,
    knowledgePoint = null,
    limit = 3,
    includeCard = false,
    textbookId = null
  }) {
    const cards = textbookId
      ? this.getCurriculumKnowledgeCards(textbookId)
      : this.getKnowledgeCards();
    const ftsHits = new Map();
    const ftsQuery = buildKnowledgeFtsQuery(query);
    if (ftsQuery) {
      try {
        const rows = this.db
          .prepare(
            "SELECT chunk_id FROM knowledge_chunks_fts WHERE document MATCH ? LIMIT 400"
          )
          .all(ftsQuery);
        const pointByChunk = new Map();
        for (const card of cards) {
          for (const chunk of card.chunks) {
            pointByChunk.set(chunk.id, card.id);
          }
        }
        for (const row of rows) {
          const pointId = pointByChunk.get(Number(row.chunk_id));
          if (!pointId) continue;
          ftsHits.set(pointId, (ftsHits.get(pointId) || 0) + 1);
        }
      } catch {
        ftsHits.clear();
      }
    }
    return searchKnowledgeCards(cards, {
      query,
      knowledgePoint,
      limit,
      includeCard,
      ftsHits
    });
  }

  getKnowledgeBaseStats({ textbookId = null } = {}) {
    if (textbookId) {
      return this.getCurriculumKnowledgeBaseData(textbookId).stats;
    }
    const cards = this.getKnowledgeCards();
    const reviewCounts = {};
    for (const card of cards) {
      reviewCounts[card.reviewStatus] = (reviewCounts[card.reviewStatus] || 0) + 1;
    }
    const sourceKeys = new Set(
      cards.flatMap((card) => card.sources.map((source) => source.key))
    );
    return {
      knowledgePoints: cards.length,
      chunks: cards.reduce((total, card) => total + card.chunks.length, 0),
      sources: sourceKeys.size,
      reviewCounts,
      textbookVersion: cards[0]?.textbookVersion || "",
      contentVersion: KNOWLEDGE_CONTENT_VERSION,
      cards: cards.map((card) => ({
        id: card.id,
        name: card.name,
        slug: card.slug,
        unit: card.unit,
        reviewStatus: card.reviewStatus,
        contentVersion: card.contentVersion,
        chunks: card.chunks.length,
        sources: card.sources.length,
        aliases: card.aliases,
        prerequisites: card.prerequisites
      }))
    };
  }

  createMistakeDraft(input) {
    assertToolWriteAllowed();
    const student = this.getStudent();
    const questionType = parseQuestionType("math", input.questionType);
    const calculationLayout = parseCalculationLayout(
      questionType,
      input.calculationLayout
    );
    const parts = normalizeParts(input, { questionType });
    for (const part of parts) {
      if (!part.knowledgePoint) continue;
      const resolvedPart = this.resolveDiagnosisKnowledgePoint(
        part.knowledgePoint,
        student
      );
      if (resolvedPart) part.knowledgePoint = resolvedPart.point.name;
    }
    const diagnosisInput = {
      ...input,
      studentAnswer:
        input.studentAnswer || parts.map((part) => part.studentAnswer).join("；"),
      correctAnswer:
        input.correctAnswer || parts[0]?.acceptedAnswers[0] || ""
    };
    const { diagnosis } = this.buildCurriculumAwareDiagnosis(
      diagnosisInput,
      student
    );
    const id = randomUUID();
    const timestamp = nowIso();
    const expiresAt = toIsoAfterDays(1);

    this.db
      .prepare(
        `INSERT INTO mistake_drafts (
          id, student_id, question, student_answer, correct_answer, analysis,
          knowledge_point, error_type, diagnosis_json, parts_json, status,
          created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`
      )
      .run(
        id,
        student.id,
        input.question,
        diagnosisInput.studentAnswer,
        diagnosisInput.correctAnswer,
        input.analysis || "",
        diagnosis.knowledgePoint,
        diagnosis.errorType,
        JSON.stringify({
          ...diagnosis,
          _draft: { questionType, calculationLayout }
        }),
        JSON.stringify(parts),
        timestamp,
        timestamp,
        expiresAt
      );
    return this.getMistakeDraft(id);
  }

  getMistakeDraft(id) {
    return mapDraft(
      this.db.prepare("SELECT * FROM mistake_drafts WHERE id = ?").get(id)
    );
  }

  saveMistakeDraft(id) {
    assertToolWriteAllowed();
    const draft = this.getMistakeDraft(id);
    if (!draft) return null;
    if (draft.status === "saved" && draft.savedMistakeId) {
      return {
        status: "saved",
        alreadySaved: true,
        mistake: this.getMistake(draft.savedMistakeId, {
          includeSolution: true
        })
      };
    }
    if (draft.status === "expired" || draft.expiresAt <= nowIso()) {
      this.db
        .prepare(
          "UPDATE mistake_drafts SET status = 'expired', updated_at = ? WHERE id = ?"
        )
        .run(nowIso(), id);
      return { status: "expired", alreadySaved: false, mistake: null };
    }

    const diagnosis = draft.diagnosis;
    const questionType = parseQuestionType("math", draft.questionType);
    const calculationLayout = parseCalculationLayout(
      questionType,
      draft.calculationLayout
    );
    const parts = normalizeParts(
      {
        parts: draft.parts,
        studentAnswer: draft.studentAnswer,
        correctAnswer: draft.correctAnswer,
        knowledgePoint: draft.knowledgePoint
      },
      { questionType }
    );
    const draftStudent = this.getStudent(draft.studentId);
    for (const part of parts) {
      if (!part.knowledgePoint) continue;
      const resolvedPart = this.resolveDiagnosisKnowledgePoint(
        part.knowledgePoint,
        draftStudent
      );
      if (resolvedPart) part.knowledgePoint = resolvedPart.point.name;
    }
    const curriculum = this.resolveMistakeCurriculum(
      draft.knowledgePoint,
      draftStudent
    );
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db
        .prepare(
          `INSERT INTO mistakes (
            student_id, subject, question, student_answer, correct_answer, analysis,
            knowledge_point, textbook_id, curriculum_point_id,
            curriculum_status, error_type, hint, method_steps, common_errors,
            diagnosis, question_type, calculation_layout, status, due_at,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?
          )`
        )
        .run(
          draft.studentId,
          "math",
          draft.question,
          draft.studentAnswer,
          draft.correctAnswer,
          draft.analysis,
          curriculum.knowledgePoint,
          curriculum.textbookId,
          curriculum.curriculumPointId,
          curriculum.curriculumStatus,
          draft.errorType,
          diagnosis.hint || "",
          JSON.stringify(diagnosis.methodSteps || []),
          JSON.stringify(diagnosis.commonErrors || []),
          diagnosis.diagnosis || "",
          questionType,
          calculationLayout,
          timestamp,
          timestamp,
          timestamp
        );
      const mistakeId = Number(result.lastInsertRowid);
      this.insertMistakeParts(
        mistakeId,
        parts,
        timestamp,
        curriculum.knowledgePoint
      );
      this.refreshEinkFitStatus(mistakeId);
      this.insertDiagnosis(mistakeId, diagnosis, timestamp);
      const reviewScheduleId = this.insertReviewSchedule({
        mistakeId,
        nextReviewAt: timestamp,
        intervalDays: REVIEW_INTERVAL_DAYS.newMistake,
        reason: "new_mistake",
        ruleVersion: LEARNING_POLICY_VERSION,
        createdAt: timestamp
      });
      this.insertMasteryEvidence({
        mistakeId,
        evidenceType: "created",
        ruleVersion: LEARNING_POLICY_VERSION,
        previousStatus: "",
        nextStatus: "new",
        reviewScheduleId,
        reason: "mistake_created",
        detail: { source: "save_mistake_draft" },
        createdAt: timestamp
      });
      this.db
        .prepare(
          `UPDATE mistake_drafts
           SET status = 'saved', saved_mistake_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(mistakeId, timestamp, id);
      this.db.exec("COMMIT");
      return {
        status: "saved",
        alreadySaved: false,
        mistake: this.getMistake(mistakeId, { includeSolution: true })
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  resolveMistakeCurriculum(knowledgePoint, student = this.getStudent()) {
    const sourceName = String(knowledgePoint || "").trim();
    const textbook = student?.textbook;
    if (!textbook) {
      return {
        textbookId: null,
        curriculumPointId: null,
        curriculumStatus: "legacy",
        knowledgePoint: sourceName
      };
    }
    const direct = this.resolveCurriculumPointByName(textbook.id, sourceName);
    if (direct) {
      return {
        textbookId: textbook.id,
        curriculumPointId: direct.id,
        curriculumStatus: "mapped",
        knowledgePoint: direct.name
      };
    }

    const legacy = this.getTextbook("renjiao-6-all");
    const sourcePoint =
      legacy && this.resolveCurriculumPointByName(legacy.id, sourceName);
    if (sourcePoint && legacy.id !== textbook.id) {
      const rows = this.getCurriculumMappingRows(legacy.id, textbook.id).filter(
        (row) => row.sourcePointId === sourcePoint.id
      );
      const targets = [
        ...new Map(
          rows
            .filter((row) => row.targetPointId)
            .map((row) => [row.targetPointId, row])
        ).values()
      ];
      if (targets.length === 1 && !targets[0].requiresConfirmation) {
        return {
          textbookId: textbook.id,
          curriculumPointId: targets[0].targetPointId,
          curriculumStatus: "mapped",
          knowledgePoint: targets[0].targetPointName
        };
      }
      if (targets.length) {
        return {
          textbookId: textbook.id,
          curriculumPointId: null,
          curriculumStatus: "needs_confirmation",
          knowledgePoint: "待归类"
        };
      }
    }

    return {
      textbookId: textbook.id,
      curriculumPointId: null,
      curriculumStatus: "unmapped",
      knowledgePoint: "待归类"
    };
  }

  prepareMistakeCreation(input) {
    const student = this.getStudent();
    const subject = parseQuestionSubject(input.subject, {
      defaultSubject: "math"
    });
    const questionType = parseQuestionType(subject, input.questionType);
    const calculationLayout = parseCalculationLayout(
      questionType,
      input.calculationLayout
    );
    const attachmentIds = normalizeAttachmentIds(input.attachmentIds);
    const question = String(input.question || "").trim();
    if (!question && !attachmentIds.length) {
      throw new LearningValidationError(
        "EMPTY_MISTAKE",
        "请填写题目或添加题目图片"
      );
    }
    const parts = normalizeParts(input, { questionType });
    if (subject === "math") {
      for (const part of parts) {
        if (!part.knowledgePoint) continue;
        const resolvedPart = this.resolveDiagnosisKnowledgePoint(
          part.knowledgePoint,
          student
        );
        if (resolvedPart) part.knowledgePoint = resolvedPart.point.name;
      }
    }
    const combinedStudentAnswer = parts
      .map((part) => part.studentAnswer)
      .join("；");
    const combinedCorrectAnswer = parts
      .map((part) => part.acceptedAnswers[0] || "")
      .join("；");
    const diagnosisInput = {
      ...input,
      studentAnswer: input.studentAnswer || combinedStudentAnswer,
      correctAnswer: input.correctAnswer || combinedCorrectAnswer
    };
    const { diagnosis } =
      subject === "math"
        ? this.buildCurriculumAwareDiagnosis(diagnosisInput, student)
        : { diagnosis: buildGeneralSubjectDiagnosis(diagnosisInput, subject) };
    const curriculum =
      subject === "math"
        ? this.resolveMistakeCurriculum(diagnosis.knowledgePoint, student)
        : {
            knowledgePoint: diagnosis.knowledgePoint,
            textbookId: null,
            curriculumPointId: null,
            curriculumStatus: "unmapped"
          };
    return {
      student,
      subject,
      questionType,
      calculationLayout,
      attachmentIds,
      question,
      studentAnswer: combinedStudentAnswer,
      correctAnswer: combinedCorrectAnswer,
      analysis: String(input.analysis || ""),
      solutionSteps: normalizeSolutionSteps(input.solutionSteps),
      parts,
      diagnosis,
      curriculum
    };
  }

  insertMistakeRecord({
    student,
    subject,
    questionType,
    calculationLayout,
    attachmentIds,
    question,
    studentAnswer,
    correctAnswer,
    analysis,
    solutionSteps,
    parts,
    diagnosis,
    curriculum
  }) {
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, student_answer, correct_answer, analysis,
          knowledge_point, textbook_id, curriculum_point_id,
          curriculum_status, error_type, hint, method_steps, common_errors,
          diagnosis, question_type, calculation_layout, status, due_at,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )`
      )
      .run(
        student.id,
        subject,
        question,
        studentAnswer,
        correctAnswer,
        analysis,
        curriculum.knowledgePoint,
        curriculum.textbookId,
        curriculum.curriculumPointId,
        curriculum.curriculumStatus,
        diagnosis.errorType,
        diagnosis.hint,
        JSON.stringify(
          solutionSteps.length ? solutionSteps : diagnosis.methodSteps
        ),
        JSON.stringify(diagnosis.commonErrors),
        diagnosis.diagnosis,
        questionType,
        calculationLayout,
        "new",
        timestamp,
        timestamp,
        timestamp
      );
    const mistakeId = Number(result.lastInsertRowid);
    this.linkMistakeToQuestionLayer({
      mistakeId,
      student,
      subject,
      question,
      studentAnswer,
      correctAnswer,
      analysis,
      solutionSteps,
      parts,
      diagnosis,
      curriculum,
      questionType,
      calculationLayout,
      timestamp
    });
    this.insertMistakeParts(
      mistakeId,
      parts,
      timestamp,
      diagnosis.knowledgePoint
    );
    this.bindNewAttachments(mistakeId, attachmentIds, timestamp);
    this.ensureQuestionCompatibility(
      mistakeId,
      question,
      attachmentIds,
      timestamp
    );
    this.refreshEinkFitStatus(mistakeId);
    this.insertDiagnosis(mistakeId, diagnosis, timestamp);
    const reviewScheduleId = this.insertReviewSchedule({
      mistakeId,
      nextReviewAt: timestamp,
      intervalDays: REVIEW_INTERVAL_DAYS.newMistake,
      reason: "new_mistake",
      ruleVersion: LEARNING_POLICY_VERSION,
      createdAt: timestamp
    });
    this.insertMasteryEvidence({
      mistakeId,
      evidenceType: "created",
      ruleVersion: LEARNING_POLICY_VERSION,
      previousStatus: "",
      nextStatus: "new",
      reviewScheduleId,
      reason: "mistake_created",
      detail: { source: "create_mistake" },
      createdAt: timestamp
    });
    return { mistakeId, timestamp };
  }

  linkMistakeToQuestionLayer({
    mistakeId,
    student,
    subject,
    question,
    studentAnswer,
    correctAnswer,
    analysis,
    solutionSteps,
    parts,
    diagnosis,
    curriculum,
    questionType,
    calculationLayout,
    timestamp
  }) {
    const familyId = Number(student.familyId);
    if (!familyId) throw new Error("孩子没有所属家庭，无法建立题目记录");
    const content = {
      question,
      studentAnswer,
      correctAnswer,
      analysis,
      solutionSteps,
      parts,
      knowledgePoint: curriculum.knowledgePoint,
      errorType: diagnosis.errorType,
      hint: diagnosis.hint,
      methodSteps: diagnosis.methodSteps,
      commonErrors: diagnosis.commonErrors,
      diagnosis: diagnosis.diagnosis,
      questionType,
      calculationLayout,
      subject,
      textbookId: curriculum.textbookId,
      curriculumPointId: curriculum.curriculumPointId,
      legacyMistakeId: mistakeId
    };
    const contentJson = JSON.stringify(content);
    const contentHash = createHash("sha256").update(contentJson).digest("hex");
    const context = getCurrentTenantContext();
    const createdByType =
      context?.source === "parent_session" ? "parent" : "system";
    const createdById = context?.userId ?? null;
    const questionRecord = this.db
      .prepare(
        `INSERT INTO questions (
          scope, owner_family_id, status, current_version_id,
          origin_question_id, origin_version_id, subject, grade,
          textbook_alignments_json, content_tags_json,
          created_by_type, created_by_id, created_at, updated_at
        ) VALUES ('family', ?, 'draft', NULL, NULL, NULL, ?, ?, ?, '[]', ?, ?, ?, ?)`
      )
      .run(
        familyId,
        subject,
        student.grade ?? null,
        JSON.stringify(
          curriculum.textbookId
            ? [{ textbookId: Number(curriculum.textbookId) }]
            : []
        ),
        createdByType,
        createdById,
        timestamp,
        timestamp
      );
    const questionId = Number(questionRecord.lastInsertRowid);
    const version = this.db
      .prepare(
        `INSERT INTO question_versions (
          question_id, version_no, content_json, content_hash, published_at,
          published_by_type, published_by_id, created_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        questionId,
        contentJson,
        contentHash,
        timestamp,
        createdByType,
        createdById,
        timestamp
      );
    const versionId = Number(version.lastInsertRowid);
    this.db
      .prepare(
        `UPDATE questions
         SET status = 'published', current_version_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(versionId, timestamp, questionId);
    this.db
      .prepare(
        "UPDATE mistakes SET question_id = ?, question_version_id = ? WHERE id = ?"
      )
      .run(questionId, versionId, mistakeId);
    this.db
      .prepare(
        `INSERT INTO student_question_items (
          family_id, student_id, question_id, question_version_id,
          category_tags_json, status, mastery, added_at, updated_at
        ) VALUES (?, ?, ?, ?, '[]', 'new', NULL, ?, ?)`
      )
      .run(
        familyId,
        student.id,
        questionId,
        versionId,
        timestamp,
        timestamp
      );
    return { questionId, versionId };
  }

  createMistake(input) {
    assertToolWriteAllowed();
    const prepared = this.prepareMistakeCreation(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { mistakeId } = this.insertMistakeRecord(prepared);
      this.db.exec("COMMIT");
      return this.getMistake(mistakeId, { includeSolution: true });
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getMistake(id, { includeSolution = false } = {}) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const row = this.db
      .prepare(
        `SELECT m.*, COALESCE(k.name, m.knowledge_point) AS knowledge_point
         FROM mistakes m
         JOIN students s ON s.id = m.student_id
         LEFT JOIN knowledge_points k ON k.name = m.knowledge_point
         WHERE m.id = ? AND (? IS NULL OR s.family_id = ?)
           AND (? IS NULL OR s.id = ?)`
      )
      .get(
        id,
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    const mistake = mapMistake(row, { includeSolution });
    if (mistake) {
      mistake.parts = this.getMistakeParts(id, { includeSolution });
      mistake.partCount = mistake.parts.length;
      mistake.attachments = this.listMistakeAttachments(id);
    }
    return mistake;
  }

  refreshEinkFitStatus(mistakeId) {
    const mistake = this.getMistake(mistakeId, { includeSolution: true });
    if (!mistake) return null;
    const { status } = evaluateEinkFit(mistake);
    this.db
      .prepare("UPDATE mistakes SET eink_fit_status = ? WHERE id = ?")
      .run(status, mistakeId);
    return status;
  }

  getMistakeParts(id, { includeSolution = false } = {}) {
    const rows = this.db
      .prepare(
        `SELECT * FROM mistake_parts
         WHERE mistake_id = ? AND active = 1
         ORDER BY part_no, id`
      )
      .all(id);
    const answersStatement = this.db.prepare(
      `SELECT answer FROM accepted_answers
       WHERE part_id = ? ORDER BY position, id`
    );

    return rows.map((row) => {
      const answers = includeSolution
        ? answersStatement.all(row.id).map((answer) => answer.answer)
        : [];
      return mapPart(row, answers, { includeSolution });
    });
  }

  insertMistakeParts(mistakeId, parts, timestamp, fallbackKnowledgePoint) {
    const insertPart = this.db.prepare(
      `INSERT INTO mistake_parts (
        mistake_id, part_no, label, prompt, student_answer, answer_type,
        comparison_rule, knowledge_point, hint, explanation,
        calculation_layout, active,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );
    const insertAnswer = this.db.prepare(
      `INSERT INTO accepted_answers (
        part_id, position, answer, variant_type, created_at
      ) VALUES (?, ?, ?, 'expected', ?)`
    );
    const inserted = [];
    for (const part of parts) {
      const result = insertPart.run(
        mistakeId,
        part.partNo,
        part.label,
        part.prompt,
        part.studentAnswer,
        part.answerType,
        part.comparisonRule,
        part.knowledgePoint || fallbackKnowledgePoint,
        part.hint,
        part.explanation,
        part.calculationLayout || null,
        timestamp,
        timestamp
      );
      const partId = Number(result.lastInsertRowid);
      part.acceptedAnswers.forEach((answer, index) => {
        insertAnswer.run(partId, index + 1, answer, timestamp);
      });
      inserted.push({ ...part, id: partId });
    }
    return inserted;
  }

  ensureQuestionCompatibility(
    mistakeId,
    question,
    attachmentIds,
    timestamp
  ) {
    const text = String(question || "").trim();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO question_categories
         (question_id, category, source, created_at)
         VALUES (?, 'mistake', 'legacy', ?)`
      )
      .run(mistakeId, timestamp);

    if (text) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO question_content_units (
            question_id, position, unit_type, text_content, attachment_id,
            region_json, source, created_at, updated_at
          ) VALUES (?, 1, 'text', ?, NULL, '{}', 'legacy', ?, ?)`
        )
        .run(mistakeId, text, timestamp, timestamp);
    } else {
      for (const [index, attachmentId] of attachmentIds.entries()) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO question_content_units (
              question_id, position, unit_type, text_content, attachment_id,
              region_json, source, created_at, updated_at
            ) VALUES (?, ?, 'image', '', ?, '{}', 'legacy', ?, ?)`
          )
          .run(mistakeId, index + 1, attachmentId, timestamp, timestamp);
      }
    }

    const attachmentStatement = this.db.prepare(
      "SELECT storage_key FROM attachments WHERE id = ?"
    );
    for (const attachmentId of attachmentIds) {
      const attachment = attachmentStatement.get(attachmentId);
      if (!attachment) continue;
      this.db
        .prepare(
          `INSERT OR IGNORE INTO question_image_derivations (
            question_id, attachment_id, derivation_type, storage_key,
            region_json, created_at
          ) VALUES (?, ?, 'original', ?, '{}', ?)`
        )
        .run(mistakeId, attachmentId, attachment.storage_key, timestamp);
    }
  }

  updateLegacyQuestionContentUnit(mistakeId, question, timestamp) {
    const text = String(question || "").trim();
    const unit = this.db
      .prepare(
        `SELECT id, unit_type FROM question_content_units
         WHERE question_id = ? AND position = 1`
      )
      .get(mistakeId);
    if (!unit) {
      this.ensureQuestionCompatibility(mistakeId, text, [], timestamp);
      return;
    }
    if (unit.unit_type !== "text") return;
    this.db
      .prepare(
        `UPDATE question_content_units
         SET text_content = ?, source = 'legacy', updated_at = ?
         WHERE id = ?`
      )
      .run(text, timestamp, unit.id);
  }

  listQuestionCategories(questionId) {
    return this.db
      .prepare(
        `SELECT category FROM question_categories
         WHERE question_id = ? ORDER BY id`
      )
      .all(questionId)
      .map((row) => row.category);
  }

  listQuestionTags(questionId) {
    return this.db
      .prepare(
        `SELECT tag FROM question_tags
         WHERE question_id = ? ORDER BY id`
      )
      .all(questionId)
      .map((row) => row.tag);
  }

  insertQuestionTagRecords(questionId, tags, timestamp) {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO question_tags
       (question_id, tag, normalized_tag, created_at)
       VALUES (?, ?, ?, ?)`
    );
    for (const tag of tags) {
      insert.run(questionId, tag.name, tag.normalizedTag, timestamp);
    }
  }

  replaceQuestionTags(questionId, values) {
    assertToolWriteAllowed();
    const tags = normalizeQuestionTags(values, {
      maxTags: MAX_QUESTION_TAGS
    });
    const id = Number(questionId);
    const student = this.getStudent();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const question = student
        ? this.db
            .prepare(
              "SELECT id FROM mistakes WHERE id = ? AND student_id = ?"
            )
            .get(id, student.id)
        : null;
      if (!question) {
        const error = new LearningValidationError(
          "QUESTION_NOT_FOUND",
          "没有找到这道题目"
        );
        error.status = 404;
        throw error;
      }
      this.db
        .prepare("DELETE FROM question_tags WHERE question_id = ?")
        .run(id);
      this.insertQuestionTagRecords(id, tags, nowIso());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestion(id);
  }

  mergeNormalizedQuestionTags(questionId, tags) {
    const id = Number(questionId);
    const student = this.getStudent();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const question = student
        ? this.db
            .prepare(
              "SELECT id FROM mistakes WHERE id = ? AND student_id = ?"
            )
            .get(id, student.id)
        : null;
      if (!question) {
        const error = new LearningValidationError(
          "QUESTION_NOT_FOUND",
          "没有找到这道题目"
        );
        error.status = 404;
        throw error;
      }
      this.insertQuestionTagRecords(id, tags, nowIso());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestion(id);
  }

  mergeQuestionTags(questionId, values) {
    assertToolWriteAllowed();
    return this.mergeNormalizedQuestionTags(
      questionId,
      normalizeQuestionTags(values, { maxTags: MAX_SCAN_IMPORT_TAGS })
    );
  }

  listQuestionTagSuggestions({
    query = null,
    limit = 20,
    subject: subjectValue = "math"
  } = {}) {
    const student = this.getStudent();
    if (!student) return { total: 0, tags: [] };
    const subject = parseQuestionSubject(subjectValue);
    const clauses = ["m.student_id = ?", "m.subject = ?"];
    const parameters = [student.id, subject];
    if (query !== null && query !== undefined) {
      const normalizedQuery = normalizeQuestionTag(query).normalizedTag;
      clauses.push("qt.normalized_tag LIKE ? ESCAPE '\\'");
      parameters.push(
        `%${normalizedQuery.replace(/[\\%_]/g, "\\$&")}%`
      );
    }
    const rows = this.db
      .prepare(
        `SELECT qt.normalized_tag,
                (
                  SELECT first_tag.tag
                  FROM question_tags first_tag
                  JOIN mistakes first_mistake
                    ON first_mistake.id = first_tag.question_id
                  WHERE first_tag.normalized_tag = qt.normalized_tag
                    AND first_mistake.student_id = ?
                    AND first_mistake.subject = ?
                  ORDER BY first_tag.created_at, first_tag.id
                  LIMIT 1
                ) AS name,
                COUNT(*) AS question_count,
                MAX(qt.created_at) AS last_used_at
         FROM question_tags qt
         JOIN mistakes m ON m.id = qt.question_id
         WHERE ${clauses.join(" AND ")}
         GROUP BY qt.normalized_tag
         ORDER BY question_count DESC, name COLLATE NOCASE ASC`
      )
      .all(student.id, subject, ...parameters);
    const safeLimit = Math.max(
      1,
      Math.min(50, Number.isInteger(Number(limit)) ? Number(limit) : 20)
    );
    return {
      total: rows.length,
      tags: rows.slice(0, safeLimit).map((row) => ({
        name: row.name,
        questionCount: row.question_count,
        lastUsedAt: row.last_used_at
      }))
    };
  }

  listQuestionContentUnits(questionId) {
    return this.db
      .prepare(
        `SELECT u.*
         FROM question_content_units u
         LEFT JOIN attachments a ON a.id = u.attachment_id
         WHERE u.question_id = ?
           AND (
             u.unit_type <> 'image'
             OR u.attachment_id IS NULL
             OR a.asset_role = ?
           )
         ORDER BY u.position, u.id`
      )
      .all(questionId, ATTACHMENT_ASSET_ROLE.CONTENT)
      .map(mapQuestionContentUnit);
  }

  listQuestionOptions(questionId) {
    return this.db
      .prepare(
        `SELECT qo.*, a.asset_role AS image_asset_role
         FROM question_options qo
         LEFT JOIN attachments a ON a.id = qo.image_attachment_id
         WHERE qo.question_id = ? ORDER BY qo.position, qo.id`
      )
      .all(questionId)
      .map((row) => ({
        id: row.id,
        partId: row.part_id,
        position: row.position,
        label: row.label,
        text: row.text_content,
        imageAttachmentId:
          row.image_asset_role === ATTACHMENT_ASSET_ROLE.CONTENT
            ? row.image_attachment_id
            : null,
        isCorrect: row.is_correct === 1
      }));
  }

  listQuestionSources(questionId) {
    return this.db
      .prepare(
        `SELECT * FROM question_sources
         WHERE question_id = ? ORDER BY id`
      )
      .all(questionId)
      .map(mapQuestionSource);
  }

  listQuestionImageDerivations(questionId) {
    return this.db
      .prepare(
        `SELECT d.*
         FROM question_image_derivations d
         JOIN attachments a ON a.id = d.attachment_id
         WHERE d.question_id = ? AND a.asset_role = ?
         ORDER BY d.id`
      )
      .all(questionId, ATTACHMENT_ASSET_ROLE.CONTENT)
      .map((row) => ({
        id: row.id,
        attachmentId: row.attachment_id,
        type: row.derivation_type,
        region: parseJsonObject(row.region_json),
        createdAt: row.created_at
      }));
  }

  listQuestionSourceRegions(questionId) {
    return this.db
      .prepare(
        `SELECT * FROM question_source_regions
         WHERE question_id = ?
         ORDER BY page_no, id`
      )
      .all(Number(questionId))
      .map((row) => ({
        id: row.id,
        attachmentId: row.attachment_id,
        pageNo: row.page_no,
        region: parseJsonObject(row.region_json),
        candidateId: row.candidate_id || null,
        createdAt: row.created_at
      }));
  }

  getQuestion(id, { includeSolution = false } = {}) {
    const question = this.getMistake(id, { includeSolution });
    if (!question) return null;
    const group = this.db
      .prepare(
        `SELECT qgi.position, qg.id, qg.title
         FROM question_group_items qgi
         JOIN question_groups qg ON qg.id = qgi.group_id
         WHERE qgi.question_id = ?`
      )
      .get(Number(id));
    return {
      ...question,
      groupId: group?.id || null,
      groupPosition: group?.position || null,
      groupTitle: group?.title || "",
      categories: this.listQuestionCategories(id),
      tags: this.listQuestionTags(id),
      contentUnits: this.listQuestionContentUnits(id),
      options: this.listQuestionOptions(id),
      sources: this.listQuestionSources(id),
      sourceRegions: this.listQuestionSourceRegions(id),
      ocrEvidence: this.listMistakeOcrEvidence(id),
      imageDerivations: this.listQuestionImageDerivations(id)
    };
  }

  createQuestionGroup({
    subject: subjectValue,
    title = "",
    groupType = "general",
    sourceAttachmentId = null
  }) {
    const student = this.getStudent();
    if (!student) {
      throw new LearningValidationError(
        "STUDENT_NOT_FOUND",
        "没有找到当前学生"
      );
    }
    const subject = parseQuestionSubject(subjectValue);
    const normalizedType = ["calculation_set", "reading_set", "general"].includes(
      groupType
    )
      ? groupType
      : null;
    if (!normalizedType) {
      throw new LearningValidationError(
        "QUESTION_GROUP_TYPE_INVALID",
        "题组类型无效"
      );
    }
    const normalizedTitle = String(title || "").trim().slice(0, 200);
    let attachmentId = null;
    if (sourceAttachmentId !== null && sourceAttachmentId !== undefined) {
      attachmentId = Number(sourceAttachmentId);
      if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
        throw new LearningValidationError(
          "INVALID_ATTACHMENT",
          "题组来源图片编号无效"
        );
      }
      if (!this.getAttachment(attachmentId)) {
        throw new LearningValidationError(
          "ATTACHMENT_NOT_FOUND",
          "题组来源图片不存在"
        );
      }
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO question_groups (
          student_id, subject, title, group_type, source_attachment_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        student.id,
        subject,
        normalizedTitle,
        normalizedType,
        attachmentId,
        timestamp,
        timestamp
      );
    return this.getQuestionGroup(result.lastInsertRowid);
  }

  getQuestionGroup(groupId) {
    const student = this.getStudent();
    if (!student) return null;
    const row = this.db
      .prepare(
        `SELECT qg.*,
                (SELECT COUNT(*) FROM question_group_items qgi
                 WHERE qgi.group_id = qg.id) AS question_count
         FROM question_groups qg
         WHERE qg.id = ? AND qg.student_id = ?`
      )
      .get(Number(groupId), student.id);
    if (!row) return null;
    const questions = this.listQuestions({ subject: row.subject }).filter(
      (question) => question.groupId === row.id
    );
    return {
      id: row.id,
      subject: row.subject,
      title: row.title,
      groupType: row.group_type,
      sourceAttachmentId: row.source_attachment_id || null,
      questionCount: Number(row.question_count) || 0,
      questions,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  updateQuestionGroup(
    groupId,
    { title, groupType } = {}
  ) {
    const group = this.getQuestionGroup(groupId);
    if (!group) return null;
    const nextTitle =
      title === undefined ? group.title : String(title || "").trim().slice(0, 200);
    const nextType =
      groupType === undefined ? group.groupType : String(groupType || "");
    if (!["calculation_set", "reading_set", "general"].includes(nextType)) {
      throw new LearningValidationError(
        "QUESTION_GROUP_TYPE_INVALID",
        "题组类型无效"
      );
    }
    this.db
      .prepare(
        `UPDATE question_groups
         SET title = ?, group_type = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextTitle, nextType, nowIso(), group.id);
    return this.getQuestionGroup(group.id);
  }

  deleteQuestionGroup(groupId) {
    const group = this.getQuestionGroup(groupId);
    if (!group) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("DELETE FROM question_group_items WHERE group_id = ?")
        .run(group.id);
      this.db
        .prepare("DELETE FROM question_groups WHERE id = ?")
        .run(group.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return true;
  }

  addQuestionGroupItems(groupId, questionIds) {
    const group = this.getQuestionGroup(groupId);
    if (!group) {
      throw new LearningValidationError(
        "QUESTION_GROUP_NOT_FOUND",
        "没有找到这个题组"
      );
    }
    const ids = [
      ...new Set(
        (Array.isArray(questionIds) ? questionIds : [])
          .map(Number)
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    ];
    if (!ids.length) {
      throw new LearningValidationError(
        "QUESTION_GROUP_ITEMS_REQUIRED",
        "请至少选择一道题目"
      );
    }
    const placeholders = ids.map(() => "?").join(",");
    const questions = this.db
      .prepare(
        `SELECT id, subject, student_id FROM mistakes
         WHERE id IN (${placeholders})`
      )
      .all(...ids);
    if (questions.length !== ids.length) {
      throw new LearningValidationError(
        "QUESTION_NOT_FOUND",
        "部分题目不存在"
      );
    }
    if (
      questions.some(
        (question) =>
          question.student_id !== this.getStudent().id ||
          question.subject !== group.subject
      )
    ) {
      throw new LearningValidationError(
        "QUESTION_GROUP_SUBJECT_MISMATCH",
        "题目学科必须与题组一致"
      );
    }
    const grouped = this.db
      .prepare(
        `SELECT question_id FROM question_group_items
         WHERE question_id IN (${placeholders})`
      )
      .all(...ids);
    if (grouped.length) {
      const error = new LearningValidationError(
        "QUESTION_ALREADY_GROUPED",
        "一道题只能属于一个题组"
      );
      error.status = 409;
      throw error;
    }
    const next = this.db
      .prepare(
        `SELECT COALESCE(MAX(position), 0) + 1 AS position
         FROM question_group_items WHERE group_id = ?`
      )
      .get(group.id).position;
    const timestamp = nowIso();
    const insert = this.db.prepare(
      `INSERT INTO question_group_items (
        group_id, question_id, position, created_at
      ) VALUES (?, ?, ?, ?)`
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      ids.forEach((questionId, index) => {
        insert.run(group.id, questionId, next + index, timestamp);
      });
      this.db
        .prepare("UPDATE question_groups SET updated_at = ? WHERE id = ?")
        .run(timestamp, group.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionGroup(group.id);
  }

  removeQuestionGroupItem(groupId, questionId) {
    const group = this.getQuestionGroup(groupId);
    if (!group) return false;
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `DELETE FROM question_group_items
         WHERE group_id = ? AND question_id = ?`
      )
      .run(group.id, Number(questionId));
    if (result.changes) {
      this.db
        .prepare("UPDATE question_groups SET updated_at = ? WHERE id = ?")
        .run(timestamp, group.id);
    }
    return result.changes > 0;
  }

  listQuestions({
    status = "all",
    category = null,
    tag = null,
    subject: subjectValue = "math",
    questionType: questionTypeValue = null,
    grouped = null
  } = {}) {
    const student = this.getStudent();
    if (!student) return [];
    const subject = parseQuestionSubject(subjectValue);
    const questionType = questionTypeValue
      ? parseQuestionType(subject, questionTypeValue, {
          defaultIfMissing: false
        })
      : null;
    const validStatus = ["new", "practicing", "mastered", "relearning"].includes(status)
      ? status
      : "all";
    const normalizedCategory = String(category || "").trim() || null;
    const normalizedTag =
      tag === null || tag === undefined
        ? null
        : normalizeQuestionTag(tag).normalizedTag;
    const clauses = ["m.student_id = ?", "m.subject = ?"];
    const parameters = [student.id, subject];
    if (validStatus !== "all") {
      clauses.push("m.status = ?");
      parameters.push(validStatus);
    }
    if (normalizedCategory === "mistake") {
      clauses.push(QUESTION_IS_MISTAKE_SQL);
    } else if (normalizedCategory) {
      clauses.push(
        `EXISTS (
          SELECT 1 FROM question_categories qc
          WHERE qc.question_id = m.id AND qc.category = ?
        )`
      );
      parameters.push(normalizedCategory);
    }
    if (normalizedTag) {
      clauses.push(
        `EXISTS (
          SELECT 1 FROM question_tags qt
          WHERE qt.question_id = m.id AND qt.normalized_tag = ?
        )`
      );
      parameters.push(normalizedTag);
    }
    if (questionType) {
      clauses.push("m.question_type = ?");
      parameters.push(questionType);
    }
    if (grouped === false) {
      clauses.push(
        `NOT EXISTS (
          SELECT 1 FROM question_group_items qgi_filter
          WHERE qgi_filter.question_id = m.id
        )`
      );
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const orderBy =
      grouped === true
        ? `CASE WHEN qg.id IS NULL THEN 1 ELSE 0 END,
           qg.id, qgi.position, m.id DESC`
        : `CASE m.status
             WHEN 'new' THEN 0
             WHEN 'relearning' THEN 1
             WHEN 'practicing' THEN 2
             ELSE 3
           END,
           COALESCE(m.due_at, m.created_at) ASC,
           m.id DESC`;
    const rows = this.db
      .prepare(
        `SELECT m.*, COALESCE(k.name, m.knowledge_point) AS knowledge_point,
                qgi.position AS group_position,
                qg.id AS question_group_id,
                qg.title AS question_group_title
         FROM mistakes m
         LEFT JOIN knowledge_points k ON k.name = m.knowledge_point
         LEFT JOIN question_group_items qgi ON qgi.question_id = m.id
         LEFT JOIN question_groups qg ON qg.id = qgi.group_id
         ${where}
         ORDER BY ${orderBy}`
      )
      .all(...parameters);
    const partsByMistake = new Map();
    const tagsByQuestion = new Map();
    if (rows.length) {
      const questionIds = rows.map((row) => row.id);
      const placeholders = questionIds.map(() => "?").join(",");
      const partRows = this.db
        .prepare(
          `SELECT mistake_id, label, prompt, calculation_layout
           FROM mistake_parts
           WHERE active = 1 AND mistake_id IN (${placeholders})
           ORDER BY mistake_id, part_no, id`
        )
        .all(...questionIds);
      for (const part of partRows) {
        const list = partsByMistake.get(part.mistake_id) || [];
        list.push({
          label: part.label,
          prompt: part.prompt,
          calculationLayout: part.calculation_layout || null
        });
        partsByMistake.set(part.mistake_id, list);
      }
      const tagRows = this.db
        .prepare(
          `SELECT question_id, tag FROM question_tags
           WHERE question_id IN (${placeholders})
           ORDER BY question_id, id`
        )
        .all(...questionIds);
      for (const tagRow of tagRows) {
        const list = tagsByQuestion.get(tagRow.question_id) || [];
        list.push(tagRow.tag);
        tagsByQuestion.set(tagRow.question_id, list);
      }
    }
    return rows.map((row) => {
      const question = mapMistake(row);
      question.parts = partsByMistake.get(row.id) || [];
      question.tags = tagsByQuestion.get(row.id) || [];
      question.groupId = row.question_group_id || null;
      question.groupPosition = row.group_position || null;
      question.groupTitle = row.question_group_title || "";
      question.attachments = this.listMistakeAttachments(question.id);
      question.sourceRegions = this.listQuestionSourceRegions(question.id);
      const categories = this.listQuestionCategories(question.id);
      question.categories = categories.length ? categories : ["mistake"];
      return question;
    });
  }

  listCandidateFailures(candidateId) {
    return this.db
      .prepare(
        `SELECT * FROM candidate_failures
         WHERE candidate_id = ?
         ORDER BY id`
      )
      .all(Number(candidateId))
      .map(mapCandidateFailureRow);
  }

  replaceCandidateFailures(
    candidateId,
    failures,
    timestamp = nowIso(),
    { resolvedBy = null } = {}
  ) {
    if (resolvedBy) {
      this.db
        .prepare(
          `UPDATE candidate_failures
           SET resolved_by = ?, resolved_at = ?, updated_at = ?
           WHERE candidate_id = ? AND resolved_at IS NULL`
        )
        .run(resolvedBy, timestamp, timestamp, Number(candidateId));
    }
    const upsert = this.db.prepare(
      `INSERT INTO candidate_failures (
        candidate_id, code, severity, retryable, target_json, resolution,
        resolved_by, resolved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(candidate_id, code) DO UPDATE SET
        severity = excluded.severity,
        retryable = excluded.retryable,
        target_json = excluded.target_json,
        resolution = excluded.resolution,
        resolved_by = excluded.resolved_by,
        resolved_at = excluded.resolved_at,
        updated_at = excluded.updated_at`
    );
    for (const failure of normalizeCandidateFailures(failures)) {
      upsert.run(
        Number(candidateId),
        failure.code,
        failure.severity,
        failure.retryable ? 1 : 0,
        JSON.stringify(failure.target || {}),
        failure.resolution,
        failure.resolvedBy || "",
        failure.resolvedAt || null,
        timestamp,
        timestamp
      );
    }
    return this.listCandidateFailures(candidateId);
  }

  createQuestionScanTask({
    subject: subjectValue = "math",
    attachmentIds,
    candidates = [],
    scanMode = "single",
    status = "ready",
    stage = null,
    errorCode = "",
    errorMessage = "",
    scanner = {},
    ocr = {},
    idempotencyKey = "",
    requestFingerprint = ""
  } = {}) {
    const subject = parseQuestionSubject(subjectValue);
    if (!Array.isArray(attachmentIds) || !attachmentIds.length) {
      throw new LearningValidationError(
        "SCAN_IMAGE_REQUIRED",
        "请先选择一张作业或试卷图片"
      );
    }
    const ids = [...new Set(attachmentIds.map(Number))];
    if (
      ids.some((id) => !Number.isInteger(id) || id <= 0)
    ) {
      throw new LearningValidationError(
        "INVALID_SCAN_IMAGES",
        "扫描图片编号无效"
      );
    }
    if (ids.length > 1) {
      throw new LearningValidationError(
        "SCAN_SINGLE_IMAGE_ONLY",
        "首期只支持单页单图，多图请分别扫描"
      );
    }
    const familyId = getCurrentTenantContext()?.familyId ?? null;
    const attachments = this.db
      .prepare(
        `SELECT id, mistake_id, asset_role, mime_type FROM attachments
         WHERE id IN (${ids.map(() => "?").join(",")})
           AND (? IS NULL OR family_id = ?)`
      )
      .all(...ids, familyId, familyId);
    if (attachments.length !== ids.length) {
      throw new LearningValidationError(
        "ATTACHMENT_NOT_FOUND",
        "扫描图片不存在或已被清理"
      );
    }
    if (attachments.some((item) => item.mistake_id !== null)) {
      throw new LearningValidationError(
        "SCAN_IMAGE_ALREADY_BOUND",
        "扫描图片必须使用尚未绑定题目的新上传图片"
      );
    }
    if (
      attachments.some(
        (item) => item.asset_role !== ATTACHMENT_ASSET_ROLE.CONTENT
      )
    ) {
      throw new LearningValidationError(
        "SCAN_IMAGE_NOT_CONTENT",
        "OCR 来源图只用于追溯，不能作为新的扫描原图"
      );
    }
    if (attachments.some((item) => !String(item.mime_type).startsWith("image/"))) {
      throw new LearningValidationError(
        "INVALID_SCAN_IMAGES",
        "扫描素材必须是图片"
      );
    }
    if (!Array.isArray(candidates) || candidates.length > MAX_SCAN_CANDIDATES) {
      throw new LearningValidationError(
        "SCAN_TOO_MANY_CANDIDATES",
        `单次扫描最多 ${MAX_SCAN_CANDIDATES} 道候选，请分批扫描`
      );
    }
    const normalizedStatus = [
      "queued",
      "processing",
      "ready",
      "partial",
      "failed",
      "cancelled",
      "expired"
    ].includes(status)
      ? status
      : "ready";
    const normalizedScanMode = scanMode === "multi" ? "multi" : "single";
    if (
      ["ready", "partial"].includes(normalizedStatus) &&
      !candidates.length
    ) {
      throw new LearningValidationError(
        "SCAN_EMPTY_RESULT",
        "没有识别到候选题，请重拍或改用手动录入"
      );
    }
    const normalizedStage = [
      "queued",
      "ocr",
      "grouping",
      "question_analysis",
      "evidence_validation",
      "content_validation",
      "complete"
    ].includes(stage)
      ? stage
      : normalizedStatus === "queued"
        ? "queued"
        : normalizedStatus === "processing"
          ? "ocr"
          : "complete";

    const timestamp = nowIso();
    const expiresAt = new Date(
      Date.now() + QUESTION_SCAN_TTL_MS
    ).toISOString();
    const student = this.getStudent();
    let taskId = null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const task = this.db
        .prepare(
          `INSERT INTO question_scan_tasks (
            student_id, subject, status, scan_mode, stage, error_code,
            error_message, candidate_count,
            scanner_provider, scanner_model, prompt_version,
            ocr_provider, ocr_model, ocr_blocks_json, ocr_run_id,
            ocr_service_version, progress_json, idempotency_key,
            request_fingerprint, created_at, updated_at, expires_at,
            started_at, completed_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?
          )`
        )
        .run(
          student.id,
          subject,
          normalizedStatus,
          normalizedScanMode,
          normalizedStage,
          String(errorCode || "").slice(0, 100),
          String(errorMessage || "").slice(0, 1000),
          ["ready", "partial"].includes(normalizedStatus)
            ? candidates.length
            : 0,
          String(scanner.provider || "").slice(0, 100),
          String(scanner.model || "").slice(0, 200),
          String(scanner.promptVersion || "").slice(0, 100),
          String(ocr.provider || "").slice(0, 100),
          String(ocr.model || "").slice(0, 200),
          JSON.stringify(Array.isArray(ocr.blocks) ? ocr.blocks : []),
          String(ocr.runId || "").slice(0, 200),
          String(ocr.version || "").slice(0, 200),
          JSON.stringify(
            ["ready", "partial"].includes(normalizedStatus)
              ? {
                  current: 1,
                  total: 1,
                  percent: 100,
                  candidates: candidates.length,
                  updatedAt: timestamp
                }
              : {
                  current: 0,
                  total: 1,
                  percent: 0,
                  candidates: 0,
                  updatedAt: timestamp
                }
          ),
          String(idempotencyKey || "").slice(0, 200),
          String(requestFingerprint || "").slice(0, 64),
          timestamp,
          timestamp,
          expiresAt,
          null,
          ["ready", "partial", "failed", "cancelled", "expired"].includes(
            normalizedStatus
          )
            ? timestamp
            : null
        );
      taskId = Number(task.lastInsertRowid);
      const insertImage = this.db.prepare(
        `INSERT INTO question_scan_images (
          scan_task_id, attachment_id, role, position, created_at
        ) VALUES (?, ?, ?, ?, ?)`
      );
      ids.forEach((attachmentId, index) => {
        insertImage.run(
          taskId,
          attachmentId,
          index === 0 ? "primary" : "supplement",
          index + 1,
          timestamp
        );
      });
      if (["ready", "partial"].includes(normalizedStatus)) {
        const insertCandidate = this.db.prepare(
          `INSERT INTO question_scan_candidates (
            scan_task_id, candidate_no, status, completeness_status,
            suspected_wrong, answer_pending, selected, manually_selected,
            recognized_text, confidence, region_json, analysis_json,
            imported_question_id, recognition_error, analysis_status,
            review_status, version, analysis_raw_json, analysis_version,
            prompt_version, ocr_run_id, page_no, reviewed_by, reviewed_at,
            imported_at, import_batch_id,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, NULL, ?, ?, ?, 1,
            ?, ?, ?, ?, ?, '', NULL, NULL, NULL, ?, ?
          )`
        );
        candidates.forEach((candidate, index) => {
          const candidateNo = index + 1;
          const analysisStage =
            candidate.analysisStage === "discovered"
              ? "discovered"
              : "analyzed";
          const candidateStatus = candidate.status === "failed"
            ? "failed"
            : candidate.status === "excluded"
              ? "excluded"
            : "ready";
          const analysisStatus = normalizeAnalysisStatus(
            candidate.analysisStatus,
            candidateStatus === "failed"
              ? "failed"
              : analysisStage === "discovered"
                ? "pending"
                : "succeeded"
          );
          const reviewStatus = normalizeReviewStatus(
            candidate.reviewStatus,
            candidateStatus === "excluded" ? "excluded" : "pending"
          );
          const parts =
            analysisStage === "discovered"
              ? []
              : normalizeScanCandidateParts(candidate.parts, {
                  prompt: candidate.text,
                  studentAnswer: candidate.studentAnswer,
                  suggestedAnswer:
                    candidate.suggestedAnswer || candidate.answer,
                  confidence: candidate.confidence,
                  pendingReasons: candidate.pendingReasons,
                  questionType: candidate.questionType || "general"
                });
          const studentAnswer = parts
            .map((part) => part.studentAnswer)
            .filter(Boolean)
            .join("；");
          const suggestedAnswer = parts
            .map((part) => part.suggestedAnswer)
            .filter(Boolean)
            .join("；");
          const failures = deriveCandidateFailures({
            ...candidate,
            parts
          });
          const answerPending =
            normalizeScanBoolean(candidate.answerPending) ||
            parts.some((part) => part.pendingReasons.length > 0) ||
            failures.some((failure) =>
              ["ANSWER_MISSING", "NO_ANSWER_REQUIRED"].includes(failure.code)
            );
          insertCandidate.run(
            taskId,
            candidateNo,
            candidateStatus,
            normalizeScanCompleteness(candidate.completenessStatus),
            normalizeScanBoolean(candidate.suspectedWrong) ? 1 : 0,
            answerPending ? 1 : 0,
            String(candidate.text || "").slice(0, 5000),
            normalizeOptionalConfidence(candidate.confidence),
            JSON.stringify(normalizeScanRegion(candidate.region)),
            JSON.stringify({
              analysisStage,
              questionNo: Number(candidate.questionNo) || candidateNo,
              questionType: candidate.questionType || "general",
              calculationLayout:
                candidate.questionType === "calculation"
                  ? candidate.calculationLayout || null
                  : null,
              solutionThought: String(candidate.solutionThought || "").slice(
                0,
                4000
              ),
              solutionSteps: normalizeSolutionSteps(candidate.solutionSteps),
              answer: String(candidate.answer || suggestedAnswer).slice(0, 2000),
              options: Array.isArray(candidate.options)
                ? candidate.options.slice(0, 20)
                : [],
              studentAnswer,
              suggestedAnswer,
              parts,
              fieldOrigins: candidate.fieldOrigins || {},
              fieldEvidence: candidate.fieldEvidence || {},
              sourceBlocks: Array.isArray(candidate.sourceBlocks)
                ? candidate.sourceBlocks.slice(0, 80)
                : []
            }),
            String(candidate.recognitionError || "").slice(0, 1000),
            analysisStatus,
            reviewStatus,
            String(candidate.analysisRawJson || "").slice(0, 1_000_000),
            String(
              candidate.analysisVersion || scanner.promptVersion || ""
            ).slice(0, 100),
            String(candidate.promptVersion || scanner.promptVersion || "")
              .slice(0, 100),
            String(candidate.ocrRunId || ocr.runId || "").slice(0, 200),
            Number.isInteger(Number(candidate.pageNo))
              ? Math.max(1, Number(candidate.pageNo))
              : 1,
            timestamp,
            timestamp
          );
          const candidateRow = this.db
            .prepare(
              `SELECT id FROM question_scan_candidates
               WHERE scan_task_id = ? AND candidate_no = ?`
            )
            .get(taskId, candidateNo);
          this.replaceCandidateFailures(candidateRow.id, failures, timestamp);
        });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScan(taskId);
  }

  findQuestionScanByIdempotencyKey(idempotencyKey) {
    const key = String(idempotencyKey || "").trim();
    if (!key) return null;
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const student = familyId ? this.getStudent() : null;
    if (familyId && !student) return null;
    const row = this.db
      .prepare(
        `SELECT id, request_fingerprint
         FROM question_scan_tasks
         WHERE idempotency_key = ?
           AND (? IS NULL OR student_id = ?)`
      )
      .get(key, student?.id ?? null, student?.id ?? null);
    if (!row) return null;
    return {
      id: row.id,
      requestFingerprint: row.request_fingerprint || "",
      scan: this.getQuestionScan(row.id)
    };
  }

  getQuestionScanWorkItem(scanId) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const row = this.db
      .prepare(
        `SELECT qst.id, qst.student_id, s.family_id, qst.status,
                qst.stage, qst.progress_json
         FROM question_scan_tasks qst
         JOIN students s ON s.id = qst.student_id
         WHERE qst.id = ? AND (? IS NULL OR s.family_id = ?)
           AND (? IS NULL OR s.id = ?)`
      )
      .get(
        Number(scanId),
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    if (!row) return null;
    const progress = parseJsonObject(row.progress_json);
    const analysisCandidateIds = [
      ...new Set(
        (Array.isArray(progress.analysisCandidateIds)
          ? progress.analysisCandidateIds
          : []
        )
          .map(Number)
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    ];
    return {
      id: row.id,
      studentId: Number(row.student_id),
      familyId: Number(row.family_id),
      status: row.status,
      stage: row.stage,
      operation:
        progress.operation === "analysis" && analysisCandidateIds.length
          ? "analysis"
          : "scan",
      analysisCandidateIds
    };
  }

  queueQuestionAnalysisTask(scanId, candidateIds) {
    this.assertQuestionScanAccess(scanId);
    const id = Number(scanId);
    const ids = [
      ...new Set(
        (Array.isArray(candidateIds) ? candidateIds : [])
          .map(Number)
          .filter((candidateId) =>
            Number.isInteger(candidateId) && candidateId > 0
          )
      )
    ];
    if (!ids.length) {
      throw new LearningValidationError(
        "SCAN_SELECTION_REQUIRED",
        "请先选择要分析的题目"
      );
    }
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const context = getCurrentTenantContext();
      const familyId = context?.familyId ?? null;
      const row = this.db
        .prepare(
          `SELECT status, stage, progress_json
           FROM question_scan_tasks
           WHERE id = ?
             AND (? IS NULL OR student_id IN (
               SELECT id FROM students WHERE family_id = ?
             ))`
        )
        .get(id, familyId, familyId);
      if (!row) {
        throw new LearningValidationError(
          "SCAN_NOT_FOUND",
          "没有找到这次扫描任务"
        );
      }
      const existingProgress = parseJsonObject(row.progress_json);
      const existingIds = [
        ...new Set(
          (Array.isArray(existingProgress.analysisCandidateIds)
            ? existingProgress.analysisCandidateIds
            : []
          )
            .map(Number)
            .filter((candidateId) =>
              Number.isInteger(candidateId) && candidateId > 0
            )
        )
      ].sort((left, right) => left - right);
      const requestedIds = [...ids].sort((left, right) => left - right);
      if (
        ["queued", "processing"].includes(row.status) &&
        existingProgress.operation === "analysis" &&
        existingIds.length
      ) {
        const sameRequest =
          existingIds.length === requestedIds.length &&
          existingIds.every(
            (candidateId, index) => candidateId === requestedIds[index]
          );
        if (!sameRequest) {
          const error = new LearningValidationError(
            "SCAN_ANALYSIS_IN_PROGRESS",
            "这批候选题目正在分析，请等待完成后再提交其他题目"
          );
          error.status = 409;
          throw error;
        }
        this.db.exec("COMMIT");
        return { scan: this.getQuestionScan(id), replayed: true, queued: false };
      }
      if (!["ready", "partial"].includes(row.status)) {
        const error = new LearningValidationError(
          "SCAN_NOT_ANALYZABLE",
          "这次扫描没有可分析的候选题目"
        );
        error.status = 409;
        throw error;
      }
      const progress = {
        current: 0,
        total: requestedIds.length,
        percent: 40,
        operation: "analysis",
        analysisCandidateIds: requestedIds,
        updatedAt: timestamp
      };
      const result = this.db
        .prepare(
          `UPDATE question_scan_tasks
           SET status = 'queued',
               stage = 'question_analysis',
               error_code = '',
               error_message = '',
               progress_json = ?,
               started_at = NULL,
               completed_at = NULL,
               updated_at = ?
           WHERE id = ? AND status IN ('ready', 'partial')`
        )
        .run(JSON.stringify(progress), timestamp, id);
      if (!result.changes) {
        const error = new LearningValidationError(
          "SCAN_ANALYSIS_CONFLICT",
          "扫描任务状态已变化，请刷新后重试"
        );
        error.status = 409;
        throw error;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { scan: this.getQuestionScan(id), replayed: false, queued: true };
  }

  findActiveQuestionScanForAttachment(attachmentId) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const row = this.db
      .prepare(
        `SELECT qst.id
         FROM question_scan_images qsi
         JOIN question_scan_tasks qst ON qst.id = qsi.scan_task_id
         JOIN students s ON s.id = qst.student_id
         WHERE qsi.attachment_id = ?
           AND qst.status IN ('queued', 'processing')
           AND (? IS NULL OR s.family_id = ?)
           AND (? IS NULL OR s.id = ?)
         ORDER BY qst.id DESC
         LIMIT 1`
      )
      .get(
        Number(attachmentId),
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    return row ? this.getQuestionScan(row.id) : null;
  }

  claimQuestionScanTask(scanId) {
    const workItem = this.getQuestionScanWorkItem(scanId);
    if (workItem?.operation === "analysis") return null;
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET status = 'processing',
             stage = 'ocr',
             progress_json = ?,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ? AND status = 'queued'`
      )
      .run(
        JSON.stringify({
          current: 0,
          total: 1,
          percent: 5,
          updatedAt: timestamp
        }),
        timestamp,
        timestamp,
        Number(scanId)
      );
    return result.changes ? this.getQuestionScan(scanId) : null;
  }

  claimQuestionAnalysisTask(scanId) {
    const workItem = this.getQuestionScanWorkItem(scanId);
    if (
      !workItem ||
      workItem.operation !== "analysis" ||
      workItem.status !== "queued"
    ) {
      return null;
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET status = 'processing',
             stage = 'question_analysis',
             progress_json = ?,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ? AND status = 'queued'`
      )
      .run(
        JSON.stringify({
          current: 0,
          total: workItem.analysisCandidateIds.length,
          percent: 40,
          operation: "analysis",
          analysisCandidateIds: workItem.analysisCandidateIds,
          updatedAt: timestamp
        }),
        timestamp,
        timestamp,
        Number(scanId)
      );
    return result.changes ? this.getQuestionScan(scanId) : null;
  }

  updateQuestionAnalysisTaskProgress(
    scanId,
    {
      current = 0,
      total = 1,
      percent = 40,
      errorCode = "",
      errorMessage = ""
    } = {}
  ) {
    const workItem = this.getQuestionScanWorkItem(scanId);
    if (!workItem || workItem.operation !== "analysis") return false;
    const normalizedTotal = Math.max(
      1,
      Number(total) || workItem.analysisCandidateIds.length || 1
    );
    const normalizedCurrent = Math.max(
      0,
      Math.min(normalizedTotal, Number(current) || 0)
    );
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET stage = 'question_analysis',
             progress_json = ?,
             error_code = CASE WHEN ? <> '' THEN ? ELSE error_code END,
             error_message = CASE WHEN ? <> '' THEN ? ELSE error_message END,
             updated_at = ?
         WHERE id = ? AND status = 'processing'`
      )
      .run(
        JSON.stringify({
          current: normalizedCurrent,
          total: normalizedTotal,
          percent: Math.max(0, Math.min(99, Number(percent) || 40)),
          operation: "analysis",
          analysisCandidateIds: workItem.analysisCandidateIds,
          updatedAt: timestamp
        }),
        String(errorCode || ""),
        String(errorCode || "").slice(0, 100),
        String(errorMessage || ""),
        String(errorMessage || "").slice(0, 1000),
        timestamp,
        Number(scanId)
      );
    return result.changes > 0;
  }

  updateQuestionScanTaskProgress(
    scanId,
    {
      stage,
      current = 0,
      total = 1,
      percent = 0,
      errorCode = "",
      errorMessage = ""
    } = {}
  ) {
    const normalizedStage = [
      "queued",
      "ocr",
      "grouping",
      "question_analysis",
      "evidence_validation",
      "content_validation",
      "complete"
    ].includes(stage)
      ? stage
      : "ocr";
    const normalizedTotal = Math.max(1, Number(total) || 1);
    const normalizedCurrent = Math.max(
      0,
      Math.min(normalizedTotal, Number(current) || 0)
    );
    const normalizedPercent = Math.max(
      0,
      Math.min(100, Number(percent) || 0)
    );
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET stage = ?,
             progress_json = ?,
             error_code = CASE WHEN ? <> '' THEN ? ELSE error_code END,
             error_message = CASE WHEN ? <> '' THEN ? ELSE error_message END,
             updated_at = ?
         WHERE id = ? AND status = 'processing'`
      )
      .run(
        normalizedStage,
        JSON.stringify({
          current: normalizedCurrent,
          total: normalizedTotal,
          percent: Math.round(normalizedPercent),
          updatedAt: timestamp
        }),
        String(errorCode || ""),
        String(errorCode || "").slice(0, 100),
        String(errorMessage || ""),
        String(errorMessage || "").slice(0, 1000),
        timestamp,
        Number(scanId)
      );
    return result.changes > 0;
  }

  failQuestionScanTask(scanId, { code = "", message = "" } = {}) {
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET status = 'failed',
             stage = 'complete',
             error_code = ?,
             error_message = ?,
             progress_json = ?,
             completed_at = ?,
             updated_at = ?
         WHERE id = ? AND status IN ('queued', 'processing')`
      )
      .run(
        String(code || "SCAN_FAILED").slice(0, 100),
        String(message || "题目扫描失败，请重试").slice(0, 1000),
        JSON.stringify({
          current: 0,
          total: 1,
          percent: 100,
          updatedAt: timestamp
        }),
        timestamp,
        timestamp,
        Number(scanId)
      );
    return result.changes ? this.getQuestionScan(scanId) : null;
  }

  cancelQuestionScanTask(scanId) {
    this.assertQuestionScanAccess(scanId);
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const context = getCurrentTenantContext();
      const familyId = context?.familyId ?? null;
      const row = this.db
        .prepare(
          `SELECT status FROM question_scan_tasks
           WHERE id = ?
             AND (? IS NULL OR student_id IN (
               SELECT id FROM students WHERE family_id = ?
             ))`
        )
        .get(Number(scanId), familyId, familyId);
      if (!row) {
        throw new LearningValidationError(
          "SCAN_NOT_FOUND",
          "没有找到这次扫描任务"
        );
      }
      if (!["queued", "processing"].includes(row.status)) {
        const error = new LearningValidationError(
          "SCAN_NOT_CANCELLABLE",
          "当前扫描任务已结束，不能取消"
        );
        error.status = 409;
        throw error;
      }
      this.db
        .prepare(
          `UPDATE question_scan_tasks
           SET status = 'cancelled',
               completed_at = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(timestamp, timestamp, Number(scanId));
      this.db
        .prepare(
          `UPDATE question_scan_candidates
           SET analysis_status = 'pending',
               updated_at = ?
           WHERE scan_task_id = ? AND analysis_status = 'running'`
        )
        .run(timestamp, Number(scanId));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScan(scanId);
  }

  recoverQuestionScanTasks() {
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET status = 'expired',
             completed_at = ?,
             updated_at = ?
         WHERE status IN ('queued', 'processing')
           AND expires_at <= ?`
      )
      .run(timestamp, timestamp, timestamp);
    const interrupted = this.db
      .prepare(
        `SELECT id, progress_json
         FROM question_scan_tasks
         WHERE status = 'processing'`
      )
      .all();
    const requeue = this.db.prepare(
      `UPDATE question_scan_tasks
       SET status = 'queued',
           stage = ?,
           progress_json = ?,
           started_at = NULL,
           updated_at = ?
       WHERE id = ? AND status = 'processing'`
    );
    const resetCandidate = this.db.prepare(
      `UPDATE question_scan_candidates
       SET analysis_status = 'pending',
           updated_at = ?
       WHERE scan_task_id = ? AND analysis_status = 'running'`
    );
    for (const task of interrupted) {
      const progress = parseJsonObject(task.progress_json);
      const analysisCandidateIds = [
        ...new Set(
          (Array.isArray(progress.analysisCandidateIds)
            ? progress.analysisCandidateIds
            : []
          )
            .map(Number)
            .filter(
              (candidateId) =>
                Number.isInteger(candidateId) && candidateId > 0
            )
        )
      ];
      const isAnalysis =
        progress.operation === "analysis" && analysisCandidateIds.length > 0;
      if (isAnalysis) {
        resetCandidate.run(timestamp, Number(task.id));
      }
      requeue.run(
        isAnalysis ? "question_analysis" : "queued",
        JSON.stringify(
          isAnalysis
            ? {
                current: 0,
                total: analysisCandidateIds.length,
                percent: 40,
                operation: "analysis",
                analysisCandidateIds,
                updatedAt: timestamp
              }
            : {
                current: 0,
                total: 1,
                percent: 0,
                updatedAt: timestamp
              }
        ),
        timestamp,
        Number(task.id)
      );
    }
    return this.db
      .prepare(
        `SELECT id FROM question_scan_tasks
         WHERE status = 'queued'
         ORDER BY created_at, id`
      )
      .all()
      .map((row) => Number(row.id));
  }

  completeQuestionAnalysisTask(
    scanId,
    { results = [], scanner = {}, status = "ready" } = {}
  ) {
    const workItem = this.getQuestionScanWorkItem(scanId);
    if (!workItem || workItem.operation !== "analysis") {
      return this.getQuestionScan(scanId);
    }
    const normalizedStatus = status === "partial" ? "partial" : "ready";
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `UPDATE question_scan_tasks
         SET status = ?,
             stage = 'complete',
             scanner_provider = CASE WHEN ? <> '' THEN ? ELSE scanner_provider END,
             scanner_model = CASE WHEN ? <> '' THEN ? ELSE scanner_model END,
             prompt_version = CASE WHEN ? <> '' THEN ? ELSE prompt_version END,
             progress_json = ?,
             completed_at = ?,
             updated_at = ?
         WHERE id = ? AND status = 'processing'`
      )
      .run(
        normalizedStatus,
        String(scanner.provider || ""),
        String(scanner.provider || "").slice(0, 100),
        String(scanner.model || ""),
        String(scanner.model || "").slice(0, 200),
        String(scanner.promptVersion || ""),
        String(scanner.promptVersion || "").slice(0, 100),
        JSON.stringify({
          current: workItem.analysisCandidateIds.length,
          total: Math.max(1, workItem.analysisCandidateIds.length),
          percent: 100,
          operation: "analysis",
          analysisCandidateIds: workItem.analysisCandidateIds,
          completedResults: results.length,
          updatedAt: timestamp
        }),
        timestamp,
        timestamp,
        Number(scanId)
      );
    return this.getQuestionScan(scanId);
  }

  completeQuestionScanTask(
    scanId,
    {
      candidates = [],
      scanner = {},
      ocr = {},
      status = "ready"
    } = {}
  ) {
    const normalizedStatus = status === "partial" ? "partial" : "ready";
    if (!Array.isArray(candidates) || !candidates.length) {
      throw new LearningValidationError(
        "SCAN_EMPTY_RESULT",
        "没有识别到候选题，请重拍或改用手动录入"
      );
    }
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const task = this.db
        .prepare("SELECT status FROM question_scan_tasks WHERE id = ?")
        .get(Number(scanId));
      if (!task) {
        throw new LearningValidationError(
          "SCAN_NOT_FOUND",
          "没有找到这次扫描任务"
        );
      }
      if (task.status !== "processing") {
        this.db.exec("ROLLBACK");
        return this.getQuestionScan(scanId);
      }
      const insertCandidate = this.db.prepare(
        `INSERT INTO question_scan_candidates (
          scan_task_id, candidate_no, status, completeness_status,
          suspected_wrong, answer_pending, selected, manually_selected,
          recognized_text, confidence, region_json, analysis_json,
          imported_question_id, recognition_error, analysis_status,
          review_status, version, analysis_raw_json, analysis_version,
          prompt_version, ocr_run_id, page_no, reviewed_by, reviewed_at,
          imported_at, import_batch_id, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, NULL, ?, ?, ?, 1,
          ?, ?, ?, ?, ?, '', NULL, NULL, NULL, ?, ?
        )`
      );
      candidates.forEach((candidate, index) => {
        const candidateNo = index + 1;
        const analysisStage =
          candidate.analysisStage === "discovered"
            ? "discovered"
            : "analyzed";
        const candidateStatus = candidate.status === "failed"
          ? "failed"
          : candidate.status === "excluded"
            ? "excluded"
            : "ready";
        const analysisStatus = normalizeAnalysisStatus(
          candidate.analysisStatus,
          candidateStatus === "failed"
            ? "failed"
            : analysisStage === "discovered"
              ? "pending"
              : "succeeded"
        );
        const reviewStatus = normalizeReviewStatus(
          candidate.reviewStatus,
          candidateStatus === "excluded" ? "excluded" : "pending"
        );
        const parts =
          analysisStage === "discovered"
            ? []
            : normalizeScanCandidateParts(candidate.parts, {
                prompt: candidate.text,
                studentAnswer: candidate.studentAnswer,
                suggestedAnswer:
                  candidate.suggestedAnswer || candidate.answer,
                confidence: candidate.confidence,
                pendingReasons: candidate.pendingReasons,
                questionType: candidate.questionType || "general"
              });
        const studentAnswer = parts
          .map((part) => part.studentAnswer)
          .filter(Boolean)
          .join("；");
        const suggestedAnswer = parts
          .map((part) => part.suggestedAnswer)
          .filter(Boolean)
          .join("；");
        const failures = deriveCandidateFailures({ ...candidate, parts });
        const answerPending =
          normalizeScanBoolean(candidate.answerPending) ||
          parts.some((part) => part.pendingReasons.length > 0) ||
          failures.some((failure) =>
            ["ANSWER_MISSING", "NO_ANSWER_REQUIRED"].includes(failure.code)
          );
        insertCandidate.run(
          Number(scanId),
          candidateNo,
          candidateStatus,
          normalizeScanCompleteness(candidate.completenessStatus),
          normalizeScanBoolean(candidate.suspectedWrong) ? 1 : 0,
          answerPending ? 1 : 0,
          String(candidate.text || "").slice(0, 5000),
          normalizeOptionalConfidence(candidate.confidence),
          JSON.stringify(normalizeScanRegion(candidate.region)),
          JSON.stringify({
            analysisStage,
            questionNo: Number(candidate.questionNo) || candidateNo,
            questionType: candidate.questionType || "general",
            calculationLayout:
              candidate.questionType === "calculation"
                ? candidate.calculationLayout || null
                : null,
            solutionThought: String(candidate.solutionThought || "").slice(
              0,
              4000
            ),
            solutionSteps: normalizeSolutionSteps(candidate.solutionSteps),
            answer: String(candidate.answer || suggestedAnswer).slice(0, 2000),
            options: Array.isArray(candidate.options)
              ? candidate.options.slice(0, 20)
              : [],
            studentAnswer,
            suggestedAnswer,
            parts,
            fieldOrigins: candidate.fieldOrigins || {},
            fieldEvidence: candidate.fieldEvidence || {},
            sourceBlocks: Array.isArray(candidate.sourceBlocks)
              ? candidate.sourceBlocks.slice(0, 80)
              : []
          }),
          String(candidate.recognitionError || "").slice(0, 1000),
          analysisStatus,
          reviewStatus,
          String(candidate.analysisRawJson || "").slice(0, 1_000_000),
          String(
            candidate.analysisVersion || scanner.promptVersion || ""
          ).slice(0, 100),
          String(candidate.promptVersion || scanner.promptVersion || "")
            .slice(0, 100),
          String(candidate.ocrRunId || ocr.runId || "").slice(0, 200),
          Number.isInteger(Number(candidate.pageNo))
            ? Math.max(1, Number(candidate.pageNo))
            : 1,
          timestamp,
          timestamp
        );
        const candidateRow = this.db
          .prepare(
            `SELECT id FROM question_scan_candidates
             WHERE scan_task_id = ? AND candidate_no = ?`
          )
          .get(Number(scanId), candidateNo);
        this.replaceCandidateFailures(candidateRow.id, failures, timestamp);
      });
      this.db
        .prepare(
          `UPDATE question_scan_tasks
           SET status = ?,
               stage = 'complete',
               candidate_count = ?,
               scanner_provider = ?,
               scanner_model = ?,
               prompt_version = ?,
               ocr_provider = ?,
               ocr_model = ?,
               ocr_blocks_json = ?,
               ocr_run_id = ?,
               ocr_service_version = ?,
               progress_json = ?,
               completed_at = ?,
               updated_at = ?
           WHERE id = ? AND status = 'processing'`
        )
        .run(
          normalizedStatus,
          candidates.length,
          String(scanner.provider || "").slice(0, 100),
          String(scanner.model || "").slice(0, 200),
          String(scanner.promptVersion || "").slice(0, 100),
          String(ocr.provider || "").slice(0, 100),
          String(ocr.model || "").slice(0, 200),
          JSON.stringify(Array.isArray(ocr.blocks) ? ocr.blocks : []),
          String(ocr.runId || "").slice(0, 200),
          String(ocr.version || "").slice(0, 200),
          JSON.stringify({
            current: 1,
            total: 1,
            percent: 100,
            candidates: candidates.length,
            updatedAt: timestamp
          }),
          timestamp,
          timestamp,
          Number(scanId)
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScan(scanId);
  }

  getQuestionScan(scanId) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const row = this.db
      .prepare(
        `SELECT qst.*
         FROM question_scan_tasks qst
         JOIN students s ON s.id = qst.student_id
         WHERE qst.id = ? AND (? IS NULL OR s.family_id = ?)
           AND (? IS NULL OR s.id = ?)`
      )
      .get(
        scanId,
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    if (!row) return null;
    const expired = Date.parse(row.expires_at) <= Date.now();
    const effectiveStatus =
      !["failed", "cancelled", "expired"].includes(row.status) && expired
        ? "expired"
        : row.status;
    const images = this.db
      .prepare(
        `SELECT si.*,
                a.mime_type, a.byte_size, a.width, a.height,
                c.storage_key AS crop_storage_key,
                c.mime_type AS crop_mime_type,
                c.byte_size AS crop_byte_size,
                c.width AS crop_width_px,
                c.height AS crop_height_px
         FROM question_scan_images si
         JOIN attachments a ON a.id = si.attachment_id
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE si.scan_task_id = ?
         ORDER BY si.position, si.id`
      )
      .all(scanId)
      .map((image) => ({
        id: image.id,
        attachmentId: image.attachment_id,
        role: image.role,
        position: image.position,
        mimeType: image.crop_storage_key
          ? image.crop_mime_type
          : image.mime_type,
        byteSize: image.crop_storage_key
          ? image.crop_byte_size
          : image.byte_size,
        width: image.crop_storage_key ? image.crop_width_px : image.width,
        height: image.crop_storage_key ? image.crop_height_px : image.height,
        url: `/api/attachments/${image.attachment_id}?variant=${
          image.crop_storage_key ? "crop" : "original"
        }`
      }));
    const candidates = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE scan_task_id = ?
         ORDER BY candidate_no, id`
      )
      .all(scanId)
      .map((candidate) =>
        mapQuestionScanCandidate(
          candidate,
          scanId,
          this.listCandidateFailures(candidate.id)
        )
      );
    const selectedCandidates = candidates.filter((item) => item.selected);
    const analyzedCandidates = candidates.filter(
      (item) => item.analysisStage === "analyzed"
    );
    const discoveredCandidates = candidates.filter(
      (item) => item.analysisStage === "discovered"
    );
    const selectedDiscoveredCandidates = selectedCandidates.filter(
      (item) => item.analysisStage === "discovered"
    );
    const analysisStage =
      !candidates.length
        ? "empty"
        : !discoveredCandidates.length
          ? "analyzed"
          : !analyzedCandidates.length
            ? "discovered"
            : "partially_analyzed";
    const storedProgress = parseJsonObject(row.progress_json);
    const {
      operation: _storedOperation,
      analysisCandidateIds: _analysisCandidateIds,
      ...publicProgress
    } = storedProgress;
    const progressTotal = Math.max(1, Number(storedProgress.total) || 1);
    const progressCurrent = Math.max(
      0,
      Math.min(progressTotal, Number(storedProgress.current) || 0)
    );
    const progressPercent = Math.max(
      0,
      Math.min(
        100,
        Number.isFinite(Number(storedProgress.percent))
          ? Number(storedProgress.percent)
          : Math.round((progressCurrent / progressTotal) * 100)
      )
    );
    return {
      id: row.id,
      subject: row.subject,
      status: effectiveStatus,
      storedStatus: row.status,
      stage: row.stage || "complete",
      expired,
      scanMode: row.scan_mode === "multi" ? "multi" : "single",
      analysisStage,
      error:
        row.status === "failed" && row.error_message
          ? {
              code: row.error_code || "SCAN_FAILED",
              message: row.error_message
            }
          : null,
      errorMessage: row.error_message,
      candidateCount: row.candidate_count,
      selectedCount: selectedCandidates.length,
      analyzedCount: analyzedCandidates.length,
      selectedDiscoveredCount: selectedDiscoveredCandidates.length,
      incompleteSelectedCount: selectedCandidates.filter(
        (item) => item.completenessStatus !== "complete"
      ).length,
      scanner: {
        provider: row.scanner_provider,
        model: row.scanner_model,
        promptVersion: row.prompt_version
      },
      ocr: {
        provider: row.ocr_provider,
        model: row.ocr_model,
        version: row.ocr_service_version || "",
        runId: row.ocr_run_id || "",
        blocks: parseJson(row.ocr_blocks_json)
      },
      progress: {
        ...publicProgress,
        current: progressCurrent,
        total: progressTotal,
        percent: progressPercent
      },
      confirmedCount: candidates.filter(
        (candidate) => candidate.reviewStatus === "confirmed"
      ).length,
      importableCount: candidates.filter(
        (candidate) => candidate.canImport
      ).length,
      blockedCount: candidates.filter(
        (candidate) => candidate.unresolvedBlockerCount > 0
      ).length,
      images,
      candidates,
      canImport:
        ["ready", "partial"].includes(effectiveStatus) &&
        candidates.some((candidate) => candidate.canImport),
      canAnalyze:
        ["ready", "partial"].includes(effectiveStatus) &&
        selectedDiscoveredCandidates.length > 0,
      importStage: "ready",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at
    };
  }

  assertQuestionScanAccess(scanId) {
    const scan = this.getQuestionScan(scanId);
    if (!scan) {
      const error = new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
      error.status = 404;
      throw error;
    }
    return scan;
  }

  updateQuestionScanSelection(scanId, { action, candidateId } = {}) {
    const scan = this.getQuestionScan(scanId);
    if (!scan) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    if (scan.status === "expired") {
      const error = new LearningValidationError(
        "SCAN_EXPIRED",
        "扫描任务已失效，请重新扫描"
      );
      error.status = 409;
      throw error;
    }
    if (!["ready", "partial"].includes(scan.storedStatus)) {
      throw new LearningValidationError(
        "SCAN_NOT_SELECTABLE",
        "这次扫描没有可选择的候选题目"
      );
    }
    const allowed = new Set([
      "select_all",
      "select_wrong",
      "clear_all",
      "select_candidate",
      "unselect_candidate"
    ]);
    if (!allowed.has(action)) {
      throw new LearningValidationError(
        "INVALID_SELECTION_ACTION",
        "候选选择操作无效"
      );
    }
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (action === "select_all") {
        const includeDiscovered =
          scan.scanMode === "multi" && scan.analysisStage !== "analyzed";
        this.db
          .prepare(
            `UPDATE question_scan_candidates
             SET selected = CASE
               WHEN status = 'ready'
                 AND (
                   completeness_status = 'complete'
                   ${includeDiscovered
                     ? "OR json_extract(analysis_json, '$.analysisStage') = 'discovered'"
                     : ""}
                 )
                 AND imported_question_id IS NULL THEN 1
               WHEN manually_selected = 1 THEN 1
               ELSE 0
             END,
             updated_at = ?
             WHERE scan_task_id = ?`
          )
          .run(timestamp, scanId);
      } else if (action === "select_wrong") {
        this.db
          .prepare(
            `UPDATE question_scan_candidates
             SET selected = CASE
               WHEN status = 'ready'
                 AND completeness_status = 'complete'
                 AND imported_question_id IS NULL
                 AND suspected_wrong = 1 THEN 1
               WHEN manually_selected = 1 THEN 1
               ELSE 0
             END,
             updated_at = ?
             WHERE scan_task_id = ?`
          )
          .run(timestamp, scanId);
      } else if (action === "clear_all") {
        this.db
          .prepare(
            `UPDATE question_scan_candidates
             SET selected = 0, manually_selected = 0, updated_at = ?
             WHERE scan_task_id = ?`
          )
          .run(timestamp, scanId);
      } else {
        const id = Number(candidateId);
        const candidate = this.db
          .prepare(
            `SELECT * FROM question_scan_candidates
             WHERE id = ? AND scan_task_id = ?`
          )
          .get(id, scanId);
        if (!candidate) {
          throw new LearningValidationError(
            "SCAN_CANDIDATE_NOT_FOUND",
            "没有找到这道候选题"
          );
        }
        if (action === "select_candidate") {
          if (candidate.status === "failed" || candidate.status === "excluded") {
            throw new LearningValidationError(
              "SCAN_CANDIDATE_NOT_SELECTABLE",
              "识别失败或已排除的候选不能选择"
            );
          }
          if (candidate.imported_question_id) {
            throw new LearningValidationError(
              "SCAN_CANDIDATE_ALREADY_IMPORTED",
              "这道候选题已经导入题库"
            );
          }
          this.db
            .prepare(
              `UPDATE question_scan_candidates
               SET selected = 1, manually_selected = 1, updated_at = ?
               WHERE id = ?`
            )
            .run(timestamp, id);
        } else {
          this.db
            .prepare(
              `UPDATE question_scan_candidates
               SET selected = 0, manually_selected = 0, updated_at = ?
               WHERE id = ?`
            )
            .run(timestamp, id);
        }
      }
      this.db
        .prepare(
          "UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?"
        )
        .run(timestamp, scanId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScan(scanId);
  }

  updateQuestionScanCandidate(scanId, candidateId, input = {}) {
    if (input.reviewStatus !== undefined) {
      throw new LearningValidationError(
        "REVIEW_STATUS_IMMUTABLE",
        "候选审核状态只能通过确认、排除或恢复接口修改"
      );
    }
    if (input.excluded === true) {
      return this.excludeQuestionScanCandidate(scanId, candidateId, {
        expectedVersion: input.expectedVersion,
        reviewedBy: input.reviewedBy
      });
    }
    if (input.excluded === false) {
      return this.restoreQuestionScanCandidate(scanId, candidateId, {
        expectedVersion: input.expectedVersion,
        reviewedBy: input.reviewedBy
      });
    }
    const scan = this.getQuestionScan(scanId);
    if (!scan) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    if (scan.status === "expired") {
      const error = new LearningValidationError(
        "SCAN_EXPIRED",
        "扫描任务已失效，请重新扫描"
      );
      error.status = 409;
      throw error;
    }
    const id = Number(candidateId);
    const current = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE id = ? AND scan_task_id = ?`
      )
      .get(id, scanId);
    if (!current) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "没有找到这道候选题"
      );
    }
    if (current.imported_question_id) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_ALREADY_IMPORTED",
        "已经导入题库的候选不能再修改"
      );
    }
    if (current.status === "excluded") {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_EXCLUDED",
        "已排除的候选需要先恢复再修改"
      );
      error.status = 409;
      throw error;
    }
    const expectedVersion = input.expectedVersion;
    if (
      expectedVersion !== undefined &&
      (!Number.isInteger(Number(expectedVersion)) ||
        Number(expectedVersion) !== Number(current.version))
    ) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_VERSION_CONFLICT",
        "候选题已被其他操作更新，请刷新后重试"
      );
      error.status = 409;
      throw error;
    }
    let text = current.recognized_text;
    if (Object.hasOwn(input, "text")) {
      text = String(input.text || "").trim().slice(0, 5000);
    }
    const currentAnalysis = parseJsonObject(current.analysis_json);
    const partsProvided = Object.hasOwn(input, "parts");
    if (
      partsProvided &&
      (!Array.isArray(input.parts) || input.parts.length === 0)
    ) {
      throw new LearningValidationError(
        "SCAN_PARTS_REQUIRED",
        "请至少保留一个小问"
      );
    }
    const questionType =
      input.questionType === undefined
        ? currentAnalysis.questionType || "general"
        : String(input.questionType || "general");
    parseQuestionType(scan.subject, questionType);
    const calculationLayout =
      input.calculationLayout !== undefined
        ? parseCalculationLayout(questionType, input.calculationLayout)
        : questionType === "calculation"
          ? parseCalculationLayout(
              questionType,
              currentAnalysis.calculationLayout
            )
          : null;
    const completenessStatus =
      input.completenessStatus === undefined
        ? current.completeness_status
        : normalizeScanCompleteness(input.completenessStatus);
    const confidence =
      input.confidence === undefined
        ? current.confidence
        : normalizeOptionalConfidence(input.confidence);
    let analysisStage =
      input.analysisStage === "discovered"
        ? "discovered"
        : input.analysisStage === "analyzed"
          ? "analyzed"
          : currentAnalysis.analysisStage === "discovered"
            ? "discovered"
            : "analyzed";
    if (
      analysisStage === "discovered" &&
      input.analysisStatus === "succeeded" &&
      partsProvided
    ) {
      analysisStage = "analyzed";
    }
    const questionNo =
      Number.isInteger(Number(input.questionNo)) && Number(input.questionNo) > 0
        ? Number(input.questionNo)
        : currentAnalysis.questionNo || current.candidate_no;
    const recognitionError =
      Object.hasOwn(input, "recognitionError")
        ? String(input.recognitionError || "").trim().slice(0, 1000)
        : current.recognition_error;
    const parts =
      analysisStage === "discovered" && !partsProvided
        ? []
        : normalizeScanCandidateParts(
            partsProvided ? input.parts : currentAnalysis.parts,
            {
              prompt: text,
              studentAnswer:
                input.studentAnswer ?? currentAnalysis.studentAnswer,
              suggestedAnswer:
                input.suggestedAnswer ?? currentAnalysis.suggestedAnswer,
              confidence: current.confidence,
              pendingReasons:
                input.pendingReasons ?? currentAnalysis.pendingReasons,
              questionType
            }
          );
    const studentAnswer =
      partsProvided
        ? parts
            .map((part) => part.studentAnswer)
            .filter(Boolean)
            .join("；")
        : input.studentAnswer === undefined
        ? String(currentAnalysis.studentAnswer || "")
        : String(input.studentAnswer || "").trim().slice(0, 2000);
    const suggestedAnswer =
      partsProvided
        ? parts
            .map((part) => part.suggestedAnswer)
            .filter(Boolean)
            .join("；")
        : input.suggestedAnswer === undefined
        ? String(currentAnalysis.suggestedAnswer || "")
        : String(input.suggestedAnswer || "").trim().slice(0, 2000);
    const solutionThought =
      input.solutionThought === undefined
        ? String(
            currentAnalysis.solutionThought || currentAnalysis.analysis || ""
          )
            .trim()
            .slice(0, 4000)
        : String(input.solutionThought || "").trim().slice(0, 4000);
    const solutionSteps =
      input.solutionSteps === undefined
        ? normalizeSolutionSteps(currentAnalysis.solutionSteps)
        : normalizeSolutionSteps(input.solutionSteps);
    let region = normalizeScanRegion(parseJsonObject(current.region_json));
    if (Object.hasOwn(input, "region")) {
      region = normalizeScanRegion(input.region, { strict: true });
    }
    const criticalFields = [
      "text",
      "questionType",
      "calculationLayout",
      "solutionThought",
      "solutionSteps",
      "studentAnswer",
      "suggestedAnswer",
      "parts",
      "options",
      "region"
    ].filter((field) => Object.hasOwn(input, field));
    const analysisInput =
      Object.hasOwn(input, "analysisStatus") ||
      Object.hasOwn(input, "analysisRawJson") ||
      Object.hasOwn(input, "pendingReasons") ||
      Object.hasOwn(input, "sourceBlocks");
    const userEdited = criticalFields.length > 0 && !analysisInput;
    const timestamp = nowIso();
    const options = Array.isArray(input.options)
      ? input.options.slice(0, 20)
      : Array.isArray(currentAnalysis.options)
        ? currentAnalysis.options
        : [];
    const sourceBlocks = Array.isArray(input.sourceBlocks)
      ? input.sourceBlocks.slice(0, 80)
      : Array.isArray(currentAnalysis.sourceBlocks)
        ? currentAnalysis.sourceBlocks
        : [];
    const nextAnalysisStatus = normalizeAnalysisStatus(
      input.analysisStatus,
      normalizeAnalysisStatus(current.analysis_status)
    );
    const status =
      text && current.status === "failed" && nextAnalysisStatus !== "failed"
        ? "ready"
        : current.status;
    const failureInput = {
      text,
      questionType,
      parts,
      pendingReasons:
        input.pendingReasons === undefined
          ? currentAnalysis.pendingReasons
          : input.pendingReasons,
      failures: Array.isArray(input.failures) ? input.failures : [],
      region
    };
    const fieldOrigins = {
      ...(currentAnalysis.fieldOrigins &&
      typeof currentAnalysis.fieldOrigins === "object"
        ? currentAnalysis.fieldOrigins
        : {})
    };
    if (partsProvided) {
      parts.forEach((part, index) => {
        fieldOrigins[`parts[${index}].prompt`] =
          analysisInput ? "ocr" : "user";
        fieldOrigins[`parts[${index}].studentAnswer`] =
          analysisInput ? "ocr" : "user";
        fieldOrigins[`parts[${index}].suggestedAnswer`] =
          analysisInput ? "model_derived" : "user";
      });
    } else {
      if (Object.hasOwn(input, "text")) fieldOrigins.text = "user";
      if (Object.hasOwn(input, "studentAnswer")) {
        fieldOrigins.studentAnswer = "user";
      }
      if (Object.hasOwn(input, "suggestedAnswer")) {
        fieldOrigins.suggestedAnswer = "user";
      }
    }
    if (Object.hasOwn(input, "options")) {
      options.forEach((option, index) => {
        fieldOrigins[`options[${index}].text`] = "user";
      });
    }
    const fieldEvidence =
      input.fieldEvidence &&
      typeof input.fieldEvidence === "object" &&
      !Array.isArray(input.fieldEvidence)
        ? input.fieldEvidence
        : currentAnalysis.fieldEvidence &&
            typeof currentAnalysis.fieldEvidence === "object"
          ? currentAnalysis.fieldEvidence
          : {};
    this.db.exec("BEGIN IMMEDIATE");
    let failures;
    try {
      failures = this.replaceCandidateFailures(
        id,
        deriveCandidateFailures(failureInput, {
          manualEdited: userEdited
        }),
        timestamp,
        { resolvedBy: userEdited ? input.reviewedBy || "user" : null }
      );
      if (userEdited) {
        failures = this.replaceCandidateFailures(
          id,
          deriveCandidateFailures(failureInput, { manualEdited: true }),
          timestamp
        );
      }
      const answerPending = failures.some(
        (failure) =>
          !failure.resolvedAt &&
          ["ANSWER_MISSING", "NO_ANSWER_REQUIRED"].includes(failure.code)
      );
      const reviewStatus = userEdited || analysisInput
        ? "pending"
        : normalizeReviewStatus(current.review_status);
      const version = Number(current.version) + 1;
      this.db
        .prepare(
          `UPDATE question_scan_candidates
           SET status = ?, completeness_status = ?, recognized_text = ?,
               confidence = ?, region_json = ?, answer_pending = ?,
               recognition_error = ?, analysis_json = ?,
               analysis_status = ?, review_status = ?, version = ?,
               analysis_raw_json = ?, analysis_version = ?,
               prompt_version = ?, ocr_run_id = ?, page_no = ?,
               reviewed_by = ?, reviewed_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          status,
          completenessStatus,
          text,
          confidence,
          JSON.stringify(region),
          answerPending ? 1 : 0,
          recognitionError,
          JSON.stringify({
            ...currentAnalysis,
            analysisStage,
            questionNo,
            questionType,
            calculationLayout,
            solutionThought,
            solutionSteps,
            solutionPending: !solutionThought || !solutionSteps.length,
            answer: suggestedAnswer,
            options,
            studentAnswer,
            suggestedAnswer,
            parts,
            fieldOrigins,
            fieldEvidence,
            sourceBlocks
          }),
          nextAnalysisStatus,
          reviewStatus,
          version,
          current.analysis_raw_json ||
            String(input.analysisRawJson || "").slice(0, 1_000_000),
          String(
            input.analysisVersion ||
              current.analysis_version ||
              ""
          ).slice(0, 100),
          String(
            input.promptVersion ||
              current.prompt_version ||
              ""
          ).slice(0, 100),
          String(input.ocrRunId || current.ocr_run_id || "").slice(0, 200),
          Number.isInteger(Number(input.pageNo))
            ? Math.max(1, Number(input.pageNo))
            : Number(current.page_no) || 1,
          userEdited ? "" : current.reviewed_by,
          userEdited ? null : current.reviewed_at,
          timestamp,
          id
        );
      this.db
        .prepare("UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?")
        .run(timestamp, scanId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScan(scanId);
  }

  confirmQuestionScanCandidate(
    scanId,
    candidateId,
    { expectedVersion, reviewedBy = "student" } = {}
  ) {
    this.assertQuestionScanAccess(scanId);
    const scanTask = this.db
      .prepare("SELECT status, expires_at FROM question_scan_tasks WHERE id = ?")
      .get(Number(scanId));
    if (!scanTask) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    if (Date.parse(scanTask.expires_at) <= Date.now()) {
      const error = new LearningValidationError(
        "SCAN_EXPIRED",
        "扫描任务已失效，请重新扫描"
      );
      error.status = 409;
      throw error;
    }
    const candidate = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE id = ? AND scan_task_id = ?`
      )
      .get(Number(candidateId), Number(scanId));
    if (!candidate) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "没有找到这道候选题"
      );
    }
    if (
      expectedVersion !== undefined &&
      (!Number.isInteger(Number(expectedVersion)) ||
        Number(expectedVersion) !== Number(candidate.version))
    ) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_VERSION_CONFLICT",
        "候选题已被其他操作更新，请刷新后重试"
      );
      error.status = 409;
      throw error;
    }
    if (candidate.imported_question_id) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_ALREADY_IMPORTED",
        "这道候选题已经导入题库"
      );
      error.status = 409;
      throw error;
    }
    if (candidate.review_status === "excluded") {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_EXCLUDED",
        "已排除的候选需要先恢复"
      );
      error.status = 409;
      throw error;
    }
    if (candidate.analysis_status !== "succeeded") {
      const error = new LearningValidationError(
        "CANDIDATE_ANALYSIS_REQUIRED",
        "候选题需要先完成识别分析"
      );
      error.status = 409;
      throw error;
    }
    const candidateAnalysis = parseJsonObject(candidate.analysis_json);
    const candidateParts = normalizeScanCandidateParts(
      candidateAnalysis.parts,
      {
        prompt: candidate.recognized_text,
        studentAnswer: candidateAnalysis.studentAnswer,
        suggestedAnswer: candidateAnalysis.suggestedAnswer,
        confidence: candidate.confidence,
        pendingReasons: [],
        questionType: candidateAnalysis.questionType || "general"
      }
    );
    const candidateText = String(candidate.recognized_text || "").trim();
    this.replaceCandidateFailures(
      candidate.id,
      deriveCandidateFailures(
        {
          text: candidateText,
          questionType: candidateAnalysis.questionType,
          parts: candidateParts,
          region: normalizeScanRegion(parseJsonObject(candidate.region_json))
        },
        { manualEdited: true }
      ),
      nowIso()
    );
    const failures = this.listCandidateFailures(candidate.id);
    if (unresolvedBlockerCount(failures) > 0) {
      const error = new LearningValidationError(
        "CANDIDATE_HAS_BLOCKERS",
        "候选题还有必须处理的待确认问题"
      );
      error.status = 409;
      throw error;
    }
    if (!candidateText) {
      const error = new LearningValidationError(
        "CANDIDATE_CONTENT_REQUIRED",
        "候选题缺少文字或图片内容"
      );
      error.status = 409;
      throw error;
    }
    const timestamp = nowIso();
    this.db
      .prepare(
        `UPDATE question_scan_candidates
         SET review_status = 'confirmed', reviewed_by = ?, reviewed_at = ?,
             version = version + 1, updated_at = ?
         WHERE id = ? AND scan_task_id = ?`
      )
      .run(reviewedBy, timestamp, timestamp, candidate.id, Number(scanId));
    this.db
      .prepare("UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?")
      .run(timestamp, Number(scanId));
    return this.getQuestionScan(scanId);
  }

  excludeQuestionScanCandidate(
    scanId,
    candidateId,
    { expectedVersion, reviewedBy = "student" } = {}
  ) {
    return this.setQuestionScanCandidateReview(scanId, candidateId, {
      expectedVersion,
      reviewedBy,
      reviewStatus: "excluded"
    });
  }

  restoreQuestionScanCandidate(
    scanId,
    candidateId,
    { expectedVersion, reviewedBy = "student" } = {}
  ) {
    return this.setQuestionScanCandidateReview(scanId, candidateId, {
      expectedVersion,
      reviewedBy,
      reviewStatus: "pending"
    });
  }

  setQuestionScanCandidateReview(
    scanId,
    candidateId,
    { expectedVersion, reviewedBy = "student", reviewStatus }
  ) {
    this.assertQuestionScanAccess(scanId);
    const scanTask = this.db
      .prepare("SELECT expires_at FROM question_scan_tasks WHERE id = ?")
      .get(Number(scanId));
    if (!scanTask) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    if (Date.parse(scanTask.expires_at) <= Date.now()) {
      const error = new LearningValidationError(
        "SCAN_EXPIRED",
        "扫描任务已失效，请重新扫描"
      );
      error.status = 409;
      throw error;
    }
    const candidate = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE id = ? AND scan_task_id = ?`
      )
      .get(Number(candidateId), Number(scanId));
    if (!candidate) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "没有找到这道候选题"
      );
    }
    if (
      expectedVersion !== undefined &&
      (!Number.isInteger(Number(expectedVersion)) ||
        Number(expectedVersion) !== Number(candidate.version))
    ) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_VERSION_CONFLICT",
        "候选题已被其他操作更新，请刷新后重试"
      );
      error.status = 409;
      throw error;
    }
    if (candidate.imported_question_id) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_ALREADY_IMPORTED",
        "已导入的候选不能排除或恢复"
      );
      error.status = 409;
      throw error;
    }
    const timestamp = nowIso();
    const isExcluded = reviewStatus === "excluded";
    this.db
      .prepare(
        `UPDATE question_scan_candidates
         SET status = ?, review_status = ?, selected = ?,
             manually_selected = ?, reviewed_by = ?, reviewed_at = ?,
             version = version + 1, updated_at = ?
         WHERE id = ? AND scan_task_id = ?`
      )
      .run(
        isExcluded ? "excluded" : "ready",
        isExcluded ? "excluded" : "pending",
        isExcluded ? 0 : candidate.selected,
        isExcluded ? 0 : candidate.manually_selected,
        reviewedBy,
        timestamp,
        timestamp,
        candidate.id,
        Number(scanId)
      );
    this.db
      .prepare("UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?")
      .run(timestamp, Number(scanId));
    return this.getQuestionScan(scanId);
  }

  getQuestionScanImportBatch(idempotencyKey) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const student = familyId ? this.getStudent() : null;
    if (familyId && !student) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM question_scan_import_batches
         WHERE idempotency_key = ?
           AND (? IS NULL OR student_id = ?)`
      )
      .get(
        String(idempotencyKey || ""),
        student?.id ?? null,
        student?.id ?? null
      );
    if (!row) return null;
    return {
      id: row.id,
      scanId: row.scan_task_id,
      idempotencyKey: row.idempotency_key,
      request: parseJsonObject(row.request_json),
      response: parseJsonObject(row.response_json),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at || null
    };
  }

  beginQuestionScanImportBatch({
    scanId,
    idempotencyKey,
    request = {}
  }) {
    const existing = this.getQuestionScanImportBatch(idempotencyKey);
    if (existing) {
      if (Number(existing.scanId) !== Number(scanId)) {
        const error = new LearningValidationError(
          "IDEMPOTENCY_KEY_REUSED",
          "该 Idempotency-Key 已用于其他扫描批次"
        );
        error.status = 409;
        throw error;
      }
      if (
        JSON.stringify(existing.request) !== JSON.stringify(request)
      ) {
        const error = new LearningValidationError(
          "IDEMPOTENCY_KEY_REUSED",
          "该 Idempotency-Key 已用于不同的导入请求"
        );
        error.status = 409;
        throw error;
      }
      return existing;
    }
    const timestamp = nowIso();
    const student = this.getStudent();
    const familyId = student?.familyId ?? null;
    if (!student || !familyId) {
      throw new LearningValidationError(
        "TENANT_CONTEXT_REQUIRED",
        "导入批次需要孩子和家庭上下文"
      );
    }
    try {
      const result = this.db
        .prepare(
          `INSERT INTO question_scan_import_batches (
            scan_task_id, family_id, student_id, idempotency_key,
            request_json, response_json, status, created_at, updated_at,
            completed_at
          ) VALUES (?, ?, ?, ?, ?, '{}', 'in_progress', ?, ?, NULL)`
        )
        .run(
          Number(scanId),
          familyId,
          student.id,
          String(idempotencyKey),
          JSON.stringify(request),
          timestamp,
          timestamp
        );
      return this.getQuestionScanImportBatch(
        this.db
          .prepare(
            "SELECT idempotency_key FROM question_scan_import_batches WHERE id = ?"
          )
          .get(Number(result.lastInsertRowid)).idempotency_key
      );
    } catch (error) {
      const raced = this.getQuestionScanImportBatch(idempotencyKey);
      if (raced) return raced;
      throw error;
    }
  }

  completeQuestionScanImportBatch({
    batchId,
    response,
    items = [],
    status = "completed"
  }) {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE question_scan_import_batches
           SET response_json = ?, status = ?, updated_at = ?,
               completed_at = ?
           WHERE id = ?`
        )
        .run(
          JSON.stringify(response),
          status,
          timestamp,
          timestamp,
          Number(batchId)
        );
      const insertItem = this.db.prepare(
        `INSERT INTO question_scan_import_items (
          batch_id, candidate_id, status, question_id, error_code,
          error_message, tags_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(batch_id, candidate_id) DO UPDATE SET
          status = excluded.status,
          question_id = excluded.question_id,
          error_code = excluded.error_code,
          error_message = excluded.error_message,
          tags_json = excluded.tags_json`
      );
      for (const item of items) {
        insertItem.run(
          Number(batchId),
          Number(item.candidateId),
          String(item.status || "failed"),
          item.questionId ? Number(item.questionId) : null,
          String(item.errorCode || ""),
          String(item.error || "").slice(0, 2000),
          JSON.stringify(Array.isArray(item.tags) ? item.tags : []),
          timestamp
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getQuestionScanImportBatch(
      this.db
        .prepare(
          "SELECT idempotency_key FROM question_scan_import_batches WHERE id = ?"
        )
        .get(Number(batchId))?.idempotency_key || ""
    );
  }

  addManualQuestionScanCandidate(
    scanId,
    {
      text,
      questionType = "general",
      calculationLayout = null,
      questionNo = null,
      parts = null,
      suggestedAnswer = "",
      studentAnswer = "",
      region = { x: 0, y: 0, width: 1, height: 1 }
    } = {}
  ) {
    this.assertQuestionScanAccess(scanId);
    const scan = this.db
      .prepare("SELECT * FROM question_scan_tasks WHERE id = ?")
      .get(Number(scanId));
    if (!scan) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    if (
      ["queued", "processing", "cancelled", "expired"].includes(scan.status)
    ) {
      const error = new LearningValidationError(
        "SCAN_NOT_READY_FOR_MANUAL_ENTRY",
        scan.status === "cancelled"
          ? "扫描任务已取消，不能补录候选"
          : "扫描任务尚未结束或已失效，不能补录候选"
      );
      error.status = 409;
      throw error;
    }
    const safeQuestionType = parseQuestionType(scan.subject, questionType);
    const safeCalculationLayout = parseCalculationLayout(
      safeQuestionType,
      calculationLayout
    );
    const safeRegion = normalizeScanRegion(region, { strict: true });
    const normalizedText = String(text || "").trim().slice(0, 5000);
    const normalizedParts = normalizeScanCandidateParts(parts, {
      prompt: normalizedText,
      studentAnswer,
      suggestedAnswer,
      questionType: safeQuestionType
    }).map((part) => ({
      ...part,
      origin: "user",
      answerSource: "user_confirmed",
      suggestedAnswerOrigin: "user",
      answerReviewStatus: "confirmed"
    }));
    const nextCandidateNo =
      Number(
        this.db
          .prepare(
            `SELECT COALESCE(MAX(candidate_no), 0) + 1 AS next_no
             FROM question_scan_candidates WHERE scan_task_id = ?`
          )
          .get(Number(scanId)).next_no
      ) || 1;
    const safeQuestionNo =
      Number.isInteger(Number(questionNo)) && Number(questionNo) > 0
        ? Number(questionNo)
        : nextCandidateNo;
    const timestamp = nowIso();
    const failures = deriveCandidateFailures(
      {
        text: normalizedText,
        questionType: safeQuestionType,
        parts: normalizedParts,
        region: safeRegion
      },
      { manualEdited: true }
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db
        .prepare(
          `INSERT INTO question_scan_candidates (
            scan_task_id, candidate_no, status, completeness_status,
            suspected_wrong, answer_pending, selected, manually_selected,
            recognized_text, confidence, region_json, analysis_json,
            imported_question_id, recognition_error, analysis_status,
            review_status, version, analysis_raw_json, analysis_version,
            prompt_version, ocr_run_id, page_no, reviewed_by, reviewed_at,
            imported_at, import_batch_id, created_at, updated_at
          ) VALUES (
            ?, ?, 'ready', ?, 1, ?, 1, 1, ?, NULL, ?, ?, NULL, '',
            'succeeded', 'pending', 1, '', 'manual', 'manual-entry', '',
            1, '', NULL, NULL, NULL, ?, ?
          )`
        )
        .run(
          Number(scanId),
          nextCandidateNo,
          normalizedText ? "complete" : "unknown",
          failures.some((failure) => failure.code === "ANSWER_MISSING") ? 1 : 0,
          normalizedText,
          JSON.stringify(safeRegion),
          JSON.stringify({
            analysisStage: "analyzed",
            questionNo: safeQuestionNo,
            questionType: safeQuestionType,
            calculationLayout: safeCalculationLayout,
            options: [],
            studentAnswer: normalizedParts
              .map((part) => part.studentAnswer)
              .filter(Boolean)
              .join("；"),
            suggestedAnswer: normalizedParts
              .map((part) => part.suggestedAnswer)
              .filter(Boolean)
              .join("；"),
            parts: normalizedParts,
            fieldOrigins: Object.fromEntries(
              normalizedParts.flatMap((part, index) => [
                [`parts[${index}].prompt`, "user"],
                [`parts[${index}].studentAnswer`, "user"],
                [`parts[${index}].suggestedAnswer`, "user"]
              ])
            ),
            fieldEvidence: {},
            sourceBlocks: []
          }),
          timestamp,
          timestamp
        );
      const candidateId = Number(result.lastInsertRowid);
      this.replaceCandidateFailures(candidateId, failures, timestamp);
      this.db
        .prepare(
          `UPDATE question_scan_tasks
           SET status = 'ready',
               candidate_count = (
                 SELECT COUNT(*) FROM question_scan_candidates
                 WHERE scan_task_id = ?
               ),
               updated_at = ?
           WHERE id = ?`
        )
        .run(Number(scanId), timestamp, Number(scanId));
      this.db.exec("COMMIT");
      return this.getQuestionScan(scanId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  splitQuestionScanCandidate(
    scanId,
    candidateId,
    { expectedVersion, regions = [], reviewedBy = "student" } = {}
  ) {
    this.assertQuestionScanAccess(scanId);
    const current = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE id = ? AND scan_task_id = ?`
      )
      .get(Number(candidateId), Number(scanId));
    if (!current) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "没有找到这道候选题"
      );
    }
    if (
      !Number.isInteger(Number(expectedVersion)) ||
      Number(expectedVersion) !== Number(current.version)
    ) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_VERSION_CONFLICT",
        "候选题已被其他操作更新，请刷新后重试"
      );
      error.status = 409;
      throw error;
    }
    if (current.imported_question_id) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_ALREADY_IMPORTED",
        "已导入的候选不能拆分"
      );
      error.status = 409;
      throw error;
    }
    if (!Array.isArray(regions) || regions.length < 2 || regions.length > 20) {
      throw new LearningValidationError(
        "SCAN_SPLIT_REGIONS_INVALID",
        "拆分操作需要 2～20 个题目区域"
      );
    }
    const analysis = parseJsonObject(current.analysis_json);
    const sourceBlocks = Array.isArray(analysis.sourceBlocks)
      ? analysis.sourceBlocks
      : [];
    const timestamp = nowIso();
    let nextCandidateNo =
      Number(
        this.db
          .prepare(
            `SELECT COALESCE(MAX(candidate_no), 0) + 1 AS next_no
             FROM question_scan_candidates WHERE scan_task_id = ?`
          )
          .get(Number(scanId)).next_no
      ) || 1;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE question_scan_candidates
           SET status = 'excluded', review_status = 'excluded',
               selected = 0, manually_selected = 0, reviewed_by = ?,
               reviewed_at = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        )
        .run(reviewedBy, timestamp, timestamp, current.id);
      const insert = this.db.prepare(
        `INSERT INTO question_scan_candidates (
          scan_task_id, candidate_no, status, completeness_status,
          suspected_wrong, answer_pending, selected, manually_selected,
          recognized_text, confidence, region_json, analysis_json,
          imported_question_id, recognition_error, analysis_status,
          review_status, version, analysis_raw_json, analysis_version,
          prompt_version, ocr_run_id, page_no, reviewed_by, reviewed_at,
          imported_at, import_batch_id, created_at, updated_at
        ) VALUES (
          ?, ?, 'ready', 'unknown', 0, 0, 1, 1, '', NULL, ?, ?,
          NULL, '', 'pending', 'pending', 1, '', '', '', '',
          ?, '', NULL, NULL, NULL, ?, ?
        )`
      );
      for (const [index, value] of regions.entries()) {
        const region = normalizeScanRegion(value?.region, { strict: true });
        const sourceIds = new Set(
          (Array.isArray(value?.sourceBlockIds)
            ? value.sourceBlockIds
            : []
          ).map(String)
        );
        const selectedBlocks = sourceIds.size
          ? sourceBlocks.filter((block) => sourceIds.has(String(block.id)))
          : [];
        const result = insert.run(
          Number(scanId),
          nextCandidateNo++,
          JSON.stringify(region),
          JSON.stringify({
            analysisStage: "discovered",
            questionNo: Number(value?.questionNo) || nextCandidateNo - 1,
            questionType: "general",
            options: [],
            studentAnswer: "",
            suggestedAnswer: "",
            parts: [],
            fieldOrigins: {},
            fieldEvidence: {},
            sourceBlocks: selectedBlocks,
            splitFromCandidateId: current.id,
            splitPart: index + 1
          }),
          Number(current.page_no) || 1,
          timestamp,
          timestamp
        );
        this.replaceCandidateFailures(
          Number(result.lastInsertRowid),
          [],
          timestamp
        );
      }
      this.db
        .prepare(
          `UPDATE question_scan_tasks
           SET candidate_count = (
                 SELECT COUNT(*) FROM question_scan_candidates
                 WHERE scan_task_id = ?
               ), updated_at = ?
           WHERE id = ?`
        )
        .run(Number(scanId), timestamp, Number(scanId));
      this.db.exec("COMMIT");
      return this.getQuestionScan(scanId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  mergeQuestionScanCandidates(
    scanId,
    candidateId,
    { expectedVersion, candidateIds = [], reviewedBy = "student" } = {}
  ) {
    this.assertQuestionScanAccess(scanId);
    const ids = [
      Number(candidateId),
      ...new Set(
        (Array.isArray(candidateIds) ? candidateIds : [])
          .map(Number)
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    ].filter((id, index, values) => values.indexOf(id) === index);
    if (ids.length < 2) {
      throw new LearningValidationError(
        "SCAN_MERGE_CANDIDATES_REQUIRED",
        "并题至少需要两道候选"
      );
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE scan_task_id = ? AND id IN (${ids.map(() => "?").join(",")})
         ORDER BY candidate_no`
      )
      .all(Number(scanId), ...ids);
    if (rows.length !== ids.length) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "部分候选题不属于这次扫描"
      );
    }
    const target = rows.find((row) => Number(row.id) === Number(candidateId));
    if (
      !Number.isInteger(Number(expectedVersion)) ||
      Number(expectedVersion) !== Number(target.version)
    ) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_VERSION_CONFLICT",
        "候选题已被其他操作更新，请刷新后重试"
      );
      error.status = 409;
      throw error;
    }
    if (rows.some((row) => row.imported_question_id)) {
      const error = new LearningValidationError(
        "SCAN_CANDIDATE_ALREADY_IMPORTED",
        "已导入的候选不能并题"
      );
      error.status = 409;
      throw error;
    }
    if (new Set(rows.map((row) => Number(row.page_no) || 1)).size > 1) {
      const error = new LearningValidationError(
        "PAGE_BREAK_CONTINUATION",
        "首期仅支持单页单图，不能跨页并题"
      );
      error.status = 409;
      throw error;
    }
    const analyses = rows.map((row) => parseJsonObject(row.analysis_json));
    const sourceBlocks = analyses.flatMap((analysis) =>
      Array.isArray(analysis.sourceBlocks) ? analysis.sourceBlocks : []
    );
    const regions = rows.map((row) =>
      normalizeScanRegion(parseJsonObject(row.region_json))
    );
    const left = Math.min(...regions.map((region) => region.x));
    const top = Math.min(...regions.map((region) => region.y));
    const right = Math.max(
      ...regions.map((region) => region.x + region.width)
    );
    const bottom = Math.max(
      ...regions.map((region) => region.y + region.height)
    );
    const mergedRegion = normalizeScanRegion(
      { x: left, y: top, width: right - left, height: bottom - top },
      { strict: true }
    );
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE question_scan_candidates
           SET status = 'ready', recognized_text = '',
               region_json = ?, analysis_json = ?, analysis_status = 'pending',
               review_status = 'pending', selected = 1, manually_selected = 1,
               reviewed_by = '', reviewed_at = NULL, version = version + 1,
               updated_at = ?
           WHERE id = ? AND scan_task_id = ?`
        )
        .run(
          JSON.stringify(mergedRegion),
          JSON.stringify({
            analysisStage: "discovered",
            questionNo:
              parseJsonObject(target.analysis_json).questionNo ||
              target.candidate_no,
            questionType: "general",
            options: [],
            studentAnswer: "",
            suggestedAnswer: "",
            parts: [],
            fieldOrigins: {},
            fieldEvidence: {},
            sourceBlocks,
            mergedFromCandidateIds: ids
          }),
          timestamp,
          target.id,
          Number(scanId)
        );
      this.replaceCandidateFailures(target.id, [], timestamp, {
        resolvedBy: reviewedBy
      });
      const exclude = this.db.prepare(
        `UPDATE question_scan_candidates
         SET status = 'excluded', review_status = 'excluded',
             selected = 0, manually_selected = 0, reviewed_by = ?,
             reviewed_at = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND scan_task_id = ?`
      );
      for (const row of rows) {
        if (Number(row.id) === Number(target.id)) continue;
        exclude.run(
          reviewedBy,
          timestamp,
          timestamp,
          row.id,
          Number(scanId)
        );
      }
      this.db
        .prepare("UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?")
        .run(timestamp, Number(scanId));
      this.db.exec("COMMIT");
      return this.getQuestionScan(scanId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getQuestionScanImageContext(scanId, candidateId) {
    const context = getCurrentTenantContext();
    const familyId = context?.familyId ?? null;
    if (context && !familyId) return null;
    const deviceScope = resolveDeviceStudentScope(context);
    if (deviceScope.restricted && !deviceScope.studentId) return null;
    const task = this.db
      .prepare(
        `SELECT qst.id
         FROM question_scan_tasks qst
         JOIN students s ON s.id = qst.student_id
         WHERE qst.id = ? AND (? IS NULL OR s.family_id = ?)
           AND (? IS NULL OR s.id = ?)`
      )
      .get(
        scanId,
        familyId,
        familyId,
        deviceScope.studentId,
        deviceScope.studentId
      );
    if (!task) return null;
    const primary = this.db
      .prepare(
        `SELECT si.attachment_id,
                a.storage_key, a.mime_type, a.width, a.height,
                c.storage_key AS crop_storage_key,
                c.mime_type AS crop_mime_type,
                c.width AS crop_width_px,
                c.height AS crop_height_px
         FROM question_scan_images si
         JOIN attachments a ON a.id = si.attachment_id
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE si.scan_task_id = ? AND si.role = 'primary'
         ORDER BY si.position LIMIT 1`
      )
      .get(scanId);
    if (!primary) return null;
    let region = { x: 0, y: 0, width: 1, height: 1 };
    let pageNo = 1;
    if (candidateId !== null && candidateId !== undefined) {
      const candidate = this.db
        .prepare(
          `SELECT region_json, page_no FROM question_scan_candidates
           WHERE id = ? AND scan_task_id = ?`
        )
        .get(Number(candidateId), scanId);
      if (!candidate) return null;
      region = normalizeScanRegion(parseJsonObject(candidate.region_json));
      pageNo = Number(candidate.page_no) || 1;
    }
    return {
      attachmentId: primary.attachment_id,
      storageKey: primary.crop_storage_key || primary.storage_key,
      mimeType: primary.crop_storage_key
        ? primary.crop_mime_type
        : primary.mime_type,
      width: primary.crop_storage_key
        ? primary.crop_width_px
        : primary.width,
      height: primary.crop_storage_key
        ? primary.crop_height_px
        : primary.height,
      region,
      pageNo
    };
  }

  applyQuestionScanCandidateImport({
    scanId,
    candidateId,
    questionId,
    subject,
    questionType,
    calculationLayout,
    completenessStatus,
    answerPending,
    suspectedWrong,
    options = [],
    tags = [],
    sourceAttachmentId = null,
    pageNo = 1,
    region = {},
    importBatchId = null,
    timestamp = nowIso()
  }) {
    const safeSubject = parseQuestionSubject(subject);
    const safeQuestionType = parseQuestionType(safeSubject, questionType);
    this.db
      .prepare(
        `UPDATE mistakes
         SET question_type = ?, calculation_layout = ?, completeness_status = ?,
             answer_review_status = ?, source_status = 'none',
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        safeQuestionType,
        calculationLayout || null,
        ["confirmed", "incomplete", "unknown"].includes(completenessStatus)
          ? completenessStatus
          : "unknown",
        answerPending ? "pending" : "confirmed",
        timestamp,
        Number(questionId)
      );
    this.db
      .prepare(
        `DELETE FROM question_categories
         WHERE question_id = ? AND category = 'mistake' AND source = 'legacy'`
      )
      .run(Number(questionId));
    this.db
      .prepare(
        `INSERT OR IGNORE INTO question_categories
         (question_id, category, source, created_at)
         VALUES (?, ?, 'scan', ?)`
      )
      .run(
        Number(questionId),
        suspectedWrong ? "mistake" : "normal",
        timestamp
      );
    const insertOption = this.db.prepare(
      `INSERT INTO question_options (
        question_id, part_id, position, label, text_content,
        image_attachment_id, is_correct, created_at
      ) VALUES (?, NULL, ?, ?, ?, NULL, 0, ?)`
    );
    const normalizedOptions = Array.isArray(options) ? options.slice(0, 20) : [];
    normalizedOptions.forEach((option, index) => {
      const text = String(option?.text || "").trim().slice(0, 2000);
      if (!text) return;
      insertOption.run(
        Number(questionId),
        index + 1,
        String(option?.label || "").trim().slice(0, 20),
        text,
        timestamp
      );
    });
    this.insertQuestionTagRecords(Number(questionId), tags, timestamp);
    if (sourceAttachmentId) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO question_source_regions (
            question_id, attachment_id, page_no, region_json,
            candidate_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          Number(questionId),
          Number(sourceAttachmentId),
          Math.max(1, Number(pageNo) || 1),
          JSON.stringify(normalizeScanRegion(region)),
          Number(candidateId),
          timestamp
        );
    }
    this.db
      .prepare(
        `UPDATE question_scan_candidates
         SET imported_question_id = ?, selected = 0, manually_selected = 0,
             review_status = 'confirmed', imported_at = ?,
             import_batch_id = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND scan_task_id = ?`
      )
      .run(
        Number(questionId),
        timestamp,
        importBatchId === null ? null : Number(importBatchId),
        timestamp,
        Number(candidateId),
        Number(scanId)
      );
    this.db
      .prepare("UPDATE question_scan_tasks SET updated_at = ? WHERE id = ?")
      .run(timestamp, Number(scanId));
  }

  importQuestionScanCandidate({
    scanId,
    candidateId,
    input,
    questionType,
    calculationLayout,
    completenessStatus,
    answerPending,
    suspectedWrong,
    options = [],
    tags = [],
    normalizedTags = null,
    expectedVersion = null,
    importBatchId = null,
    sourceAttachmentId = null,
    evidenceAttachmentIds = [],
    pageNo = 1
  }) {
    assertToolWriteAllowed();
    const preparedTags =
      normalizedTags ||
      normalizeQuestionTags(tags, { maxTags: MAX_SCAN_IMPORT_TAGS });
    const current = this.db
      .prepare(
        `SELECT * FROM question_scan_candidates
         WHERE id = ? AND scan_task_id = ?`
      )
      .get(Number(candidateId), Number(scanId));
    if (!current) {
      throw new LearningValidationError(
        "SCAN_CANDIDATE_NOT_FOUND",
        "没有找到这道候选题"
      );
    }
    if (current.imported_question_id) {
      return {
        alreadyImported: true,
        question: this.mergeNormalizedQuestionTags(
          current.imported_question_id,
          preparedTags
        )
      };
    }

    const scanTask = this.db
      .prepare("SELECT subject FROM question_scan_tasks WHERE id = ?")
      .get(Number(scanId));
    if (!scanTask) {
      throw new LearningValidationError(
        "SCAN_NOT_FOUND",
        "没有找到这次扫描任务"
      );
    }
    const subject = parseQuestionSubject(scanTask.subject);
    const safeQuestionType = parseQuestionType(subject, questionType);
    const prepared = this.prepareMistakeCreation({
      ...input,
      subject,
      questionType: safeQuestionType,
      calculationLayout
    });
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const lockedCandidate = this.db
        .prepare(
          `SELECT imported_question_id, version, review_status, analysis_status
           FROM question_scan_candidates
           WHERE id = ? AND scan_task_id = ?`
        )
        .get(Number(candidateId), Number(scanId));
      if (!lockedCandidate) {
        throw new LearningValidationError(
          "SCAN_CANDIDATE_NOT_FOUND",
          "没有找到这道候选题"
        );
      }
      if (lockedCandidate.imported_question_id) {
        this.db.exec("ROLLBACK");
        return {
          alreadyImported: true,
          question: this.mergeNormalizedQuestionTags(
            lockedCandidate.imported_question_id,
            preparedTags
          )
        };
      }
      if (
        expectedVersion !== null &&
        Number(expectedVersion) !== Number(lockedCandidate.version)
      ) {
        const error = new LearningValidationError(
          "CANDIDATE_VERSION_CONFLICT",
          "候选题版本已变化，请刷新后重试"
        );
        error.status = 409;
        throw error;
      }
      if (lockedCandidate.review_status !== "confirmed") {
        const error = new LearningValidationError(
          "CANDIDATE_NOT_CONFIRMED",
          "候选题尚未确认，不能导入题库"
        );
        error.status = 409;
        throw error;
      }
      if (lockedCandidate.analysis_status !== "succeeded") {
        const error = new LearningValidationError(
          "CANDIDATE_ANALYSIS_REQUIRED",
          "候选题尚未完成分析"
        );
        error.status = 409;
        throw error;
      }
      if (unresolvedBlockerCount(this.listCandidateFailures(candidateId)) > 0) {
        const error = new LearningValidationError(
          "CANDIDATE_HAS_BLOCKERS",
          "候选题还有未解决的阻塞问题"
        );
        error.status = 409;
        throw error;
      }
      const { mistakeId, timestamp } = this.insertMistakeRecord(prepared);
      this.bindEvidenceAttachments(mistakeId, evidenceAttachmentIds);
      this.applyQuestionScanCandidateImport({
        scanId,
        candidateId,
        questionId: mistakeId,
        subject,
        questionType: safeQuestionType,
        calculationLayout: prepared.calculationLayout,
        completenessStatus,
        answerPending,
        suspectedWrong,
        options,
        tags: preparedTags,
        sourceAttachmentId,
        pageNo,
        region: input.sourceRegion || {},
        importBatchId,
        timestamp
      });
      this.db.exec("COMMIT");
      return {
        alreadyImported: false,
        question: this.getQuestion(mistakeId)
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  insertDiagnosis(mistakeId, diagnosis, timestamp) {
    const meta = diagnosis._meta || {};
    this.db
      .prepare(
        `INSERT INTO diagnoses (
          mistake_id, agent_run_id, knowledge_point, error_type, error_step,
          missing_concept, initial_hint, confidence, evidence,
          knowledge_sources, raw_output, provider, model, prompt_version,
          accepted_by_user, accepted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mistakeId,
        meta.agentRunId || null,
        diagnosis.knowledgePoint || null,
        diagnosis.errorType || null,
        diagnosis.errorStep || "",
        diagnosis.missingConcept || "",
        diagnosis.hint || "",
        Number.isFinite(diagnosis.confidence)
          ? diagnosis.confidence
          : null,
        JSON.stringify(diagnosis.evidence || []),
        JSON.stringify(diagnosis.knowledgeSources || []),
        JSON.stringify(meta.rawOutput || diagnosis),
        meta.provider || "rules",
        meta.model || "",
        meta.promptVersion || "",
        meta.acceptedByUser ? 1 : 0,
        meta.acceptedByUser ? timestamp : null,
        timestamp
      );
  }

  getActiveReviewSchedule(mistakeId) {
    const row = this.db
      .prepare(
        `SELECT * FROM review_schedule
         WHERE mistake_id = ? AND active = 1
         ORDER BY id DESC LIMIT 1`
      )
      .get(mistakeId);
    if (!row) return null;
    return {
      id: row.id,
      mistakeId: row.mistake_id,
      nextReviewAt: row.next_review_at,
      intervalDays: row.interval_days,
      reason: row.reason,
      ruleVersion: row.rule_version,
      active: row.active === 1,
      createdAt: row.created_at,
      supersededAt: row.superseded_at
    };
  }

  getMasteryEvidence(mistakeId) {
    return this.db
      .prepare(
        `SELECT
          e.*,
          a.answer AS attempt_answer,
          a.outcome AS attempt_outcome,
          a.independent AS attempt_independent,
          a.created_at AS attempt_created_at
         FROM mastery_evidence e
         LEFT JOIN attempts a ON a.id = e.attempt_id
         WHERE e.mistake_id = ?
         ORDER BY e.created_at ASC, e.id ASC`
      )
      .all(mistakeId)
      .map((row) => ({
        id: row.id,
        mistakeId: row.mistake_id,
        attemptId: row.attempt_id,
        evidenceType: row.evidence_type,
        ruleVersion: row.rule_version,
        independent:
          row.independent === 1
            ? true
            : row.independent === 0
              ? false
              : null,
        previousStatus: row.previous_status,
        nextStatus: row.next_status,
        outcome: row.outcome,
        consecutiveIndependentCorrect:
          row.consecutive_independent_correct,
        reviewScheduleId: row.review_schedule_id,
        reason: row.reason,
        detail: parseJsonObject(row.detail_json),
        createdAt: row.created_at,
        attempt: row.attempt_id
          ? {
              answer: row.attempt_answer,
              outcome: row.attempt_outcome,
              independent:
                row.attempt_independent === 1
                  ? true
                  : row.attempt_independent === 0
                    ? false
                    : null,
              createdAt: row.attempt_created_at
            }
          : null
      }));
  }

  insertReviewSchedule({
    mistakeId,
    nextReviewAt,
    intervalDays,
    reason,
    ruleVersion,
    createdAt
  }) {
    const result = this.db
      .prepare(
        `INSERT INTO review_schedule (
          mistake_id, next_review_at, interval_days, reason, rule_version,
          active, created_at, superseded_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?, NULL)`
      )
      .run(
        mistakeId,
        nextReviewAt,
        intervalDays,
        reason,
        ruleVersion,
        createdAt
      );
    return Number(result.lastInsertRowid);
  }

  replaceReviewSchedule({
    mistakeId,
    nextReviewAt,
    intervalDays,
    reason,
    ruleVersion,
    createdAt
  }) {
    this.db
      .prepare(
        `UPDATE review_schedule
         SET active = 0, superseded_at = ?
         WHERE mistake_id = ? AND active = 1`
      )
      .run(createdAt, mistakeId);
    return this.insertReviewSchedule({
      mistakeId,
      nextReviewAt,
      intervalDays,
      reason,
      ruleVersion,
      createdAt
    });
  }

  insertMasteryEvidence({
    mistakeId,
    attemptId = null,
    evidenceType,
    ruleVersion,
    independent = null,
    previousStatus = "",
    nextStatus,
    outcome = "",
    consecutiveIndependentCorrect = 0,
    reviewScheduleId = null,
    reason = "",
    detail = {},
    createdAt
  }) {
    const result = this.db
      .prepare(
        `INSERT INTO mastery_evidence (
          mistake_id, attempt_id, evidence_type, rule_version, independent,
          previous_status, next_status, outcome,
          consecutive_independent_correct, review_schedule_id, reason,
          detail_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mistakeId,
        attemptId,
        evidenceType,
        ruleVersion,
        independent === true ? 1 : independent === false ? 0 : null,
        previousStatus,
        nextStatus,
        outcome,
        consecutiveIndependentCorrect,
        reviewScheduleId,
        reason,
        JSON.stringify(detail),
        createdAt
      );
    return Number(result.lastInsertRowid);
  }

  updateMistake(id, input) {
    assertToolWriteAllowed();
    const current = this.getMistake(id, { includeSolution: true });
    if (!current) return null;
    if (Object.hasOwn(input, "subject")) {
      const requestedSubject = parseQuestionSubject(input.subject);
      if (requestedSubject !== current.subject) {
        throw new LearningValidationError(
          "QUESTION_SUBJECT_IMMUTABLE",
          "题目创建后不能修改学科"
        );
      }
    }
    const questionType = parseQuestionType(
      current.subject,
      input.questionType === undefined ? current.questionType : input.questionType
    );
    const calculationLayout =
      input.calculationLayout !== undefined
        ? parseCalculationLayout(questionType, input.calculationLayout)
        : questionType === "calculation"
          ? parseCalculationLayout(questionType, current.calculationLayout)
          : null;
    const student = this.getStudent();
    const attachmentsProvided = Object.hasOwn(input, "attachmentIds");
    const proposedAttachmentIds = attachmentsProvided
      ? normalizeAttachmentIds(input.attachmentIds)
      : (current.attachments || []).map((attachment) => attachment.id);
    const partsProvided = Array.isArray(input.parts);
    const partLayoutCleared =
      !partsProvided &&
      questionType !== "calculation" &&
      current.parts.some((part) => part.calculationLayout);
    const proposedParts = partsProvided
      ? normalizeParts({
          ...input,
          parts: input.parts.map((part, index) => {
            const existing = current.parts[index];
            return {
              ...part,
              hint: part.hint ?? existing?.hint ?? "",
              explanation: part.explanation ?? existing?.explanation ?? ""
            };
          })
        }, { questionType })
      : partLayoutCleared
        ? current.parts.map((part) => ({
            ...part,
            calculationLayout: null
          }))
        : current.parts;
    const combinedStudentAnswer = proposedParts
      .map((part) => part.studentAnswer)
      .join("；");
    const combinedCorrectAnswer = proposedParts
      .map((part) => part.acceptedAnswers?.[0] || "")
      .join("；");

    const proposed = {
      question: input.question ?? current.question,
      studentAnswer:
        input.studentAnswer ??
        (partsProvided ? combinedStudentAnswer : current.studentAnswer),
      correctAnswer:
        input.correctAnswer ??
        (partsProvided ? combinedCorrectAnswer : current.correctAnswer),
      analysis: input.analysis ?? current.analysis,
      knowledgePoint: input.knowledgePoint ?? current.knowledgePoint,
      errorType: input.errorType ?? current.errorType,
      questionType,
      calculationLayout,
      methodSteps:
        input.solutionSteps === undefined
          ? Array.isArray(current.methodSteps)
            ? current.methodSteps
            : []
          : normalizeSolutionSteps(input.solutionSteps)
    };
    if (current.subject === "math") {
      proposedParts.forEach((part) => {
        if (!part.knowledgePoint) return;
        const resolvedPart = this.resolveDiagnosisKnowledgePoint(
          part.knowledgePoint,
          student
        );
        if (resolvedPart) part.knowledgePoint = resolvedPart.point.name;
      });
    }
    if (!String(proposed.question || "").trim() && !proposedAttachmentIds.length) {
      throw new LearningValidationError(
        "EMPTY_MISTAKE",
        "请填写题目或保留至少一张题目图片"
      );
    }
    const { diagnosis } =
      current.subject === "math"
        ? this.buildCurriculumAwareDiagnosis(proposed, student)
        : {
            diagnosis: buildGeneralSubjectDiagnosis(
              proposed,
              current.subject
            )
          };
    const finalFields = {
      ...proposed,
      knowledgePoint: diagnosis.knowledgePoint,
      errorType: diagnosis.errorType
    };
    const curriculum =
      current.subject === "math"
        ? this.resolveMistakeCurriculum(finalFields.knowledgePoint, student)
        : {
            knowledgePoint: finalFields.knowledgePoint,
            textbookId: null,
            curriculumPointId: null,
            curriculumStatus: "unmapped"
          };
    finalFields.knowledgePoint = curriculum.knowledgePoint;
    finalFields.textbookId = curriculum.textbookId;
    finalFields.curriculumPointId = curriculum.curriculumPointId;
    finalFields.curriculumStatus = curriculum.curriculumStatus;
    for (const part of proposedParts) {
      if (!part.knowledgePoint) {
        part.knowledgePoint = finalFields.knowledgePoint;
      }
    }
    const changedFields = Object.keys(finalFields).filter(
      (field) => finalFields[field] !== current[field]
    );
    const comparablePart = (part) => ({
      partNo: part.partNo,
      label: part.label || "",
      prompt: part.prompt || "",
      studentAnswer: part.studentAnswer || "",
      answerType: part.answerType || "auto",
      comparisonRule: part.comparisonRule || "auto",
      knowledgePoint: part.knowledgePoint || "",
      calculationLayout: part.calculationLayout || null,
      acceptedAnswers: part.acceptedAnswers || []
    });
    const partsContentChanged =
      (partsProvided || partLayoutCleared) &&
      JSON.stringify(proposedParts.map(comparablePart)) !==
        JSON.stringify(current.parts.map(comparablePart));
    const partsMetadataChanged =
      partsProvided &&
      JSON.stringify(
        proposedParts.map((part) => ({
          hint: part.hint || "",
          explanation: part.explanation || ""
        }))
      ) !==
        JSON.stringify(
          current.parts.map((part) => ({
            hint: part.hint || "",
            explanation: part.explanation || ""
          }))
        );
    const partsChanged = partsContentChanged || partsMetadataChanged;
    if (partsChanged) changedFields.push("parts");
    if (
      JSON.stringify(proposed.methodSteps || []) !==
      JSON.stringify(current.methodSteps || [])
    ) {
      changedFields.push("methodSteps");
    }
    const currentAttachmentIds = (current.attachments || []).map(
      (attachment) => attachment.id
    );
    const attachmentIdsChanged =
      attachmentsProvided &&
      JSON.stringify([...proposedAttachmentIds].sort()) !==
        JSON.stringify([...currentAttachmentIds].sort());
    if (attachmentIdsChanged) changedFields.push("attachments");
    if (!changedFields.length) {
      return {
        mistake: current,
        changedFields: [],
        learningReset: false,
        revisionBefore: current.revision,
        revisionAfter: current.revision
      };
    }

    const resetLearning =
      partsContentChanged ||
      changedFields.some((field) =>
        ["question", "correctAnswer", "knowledgePoint", "attachments"].includes(
          field
        )
      );
    const revisionAfter = current.revision + 1;
    const timestamp = nowIso();
    const nextLearningState = resetLearning
      ? {
          status: "new",
          consecutiveCorrect: 0,
          attemptCount: 0,
          dueAt: timestamp,
          lastReviewedAt: null
        }
      : {
          status: current.status,
          consecutiveCorrect: current.consecutiveCorrect,
          attemptCount: current.attemptCount,
          dueAt: current.dueAt,
          lastReviewedAt: current.lastReviewedAt
        };
    const beforeSnapshot = {
      subject: current.subject,
      ...Object.fromEntries(
        Object.keys(finalFields).map((field) => [field, current[field]])
      ),
      status: current.status,
      consecutiveCorrect: current.consecutiveCorrect,
      attemptCount: current.attemptCount,
      dueAt: current.dueAt,
      parts: current.parts,
      attachments: current.attachments
    };
    const afterSnapshot = {
      subject: current.subject,
      ...finalFields,
      ...nextLearningState,
      parts: proposedParts,
      attachments: attachmentIdsChanged
        ? proposedAttachmentIds.map((attachmentId) =>
            this.getAttachment(attachmentId)
          )
        : current.attachments
    };

    let removedAttachmentKeys = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE mistakes SET
             question = ?, student_answer = ?, correct_answer = ?, analysis = ?,
             knowledge_point = ?, textbook_id = ?, curriculum_point_id = ?,
             curriculum_status = ?, error_type = ?, hint = ?, method_steps = ?,
             common_errors = ?, diagnosis = ?, question_type = ?,
             calculation_layout = ?, revision = ?, status = ?,
             consecutive_correct = ?, attempt_count = ?, due_at = ?,
             last_reviewed_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          finalFields.question,
          finalFields.studentAnswer,
          finalFields.correctAnswer,
          finalFields.analysis,
          finalFields.knowledgePoint,
          finalFields.textbookId,
          finalFields.curriculumPointId,
          finalFields.curriculumStatus,
          finalFields.errorType,
          diagnosis.hint,
          JSON.stringify(
            finalFields.methodSteps.length
              ? finalFields.methodSteps
              : diagnosis.methodSteps
          ),
          JSON.stringify(diagnosis.commonErrors),
          diagnosis.diagnosis,
          finalFields.questionType,
          finalFields.calculationLayout,
          revisionAfter,
          nextLearningState.status,
          nextLearningState.consecutiveCorrect,
          nextLearningState.attemptCount,
          nextLearningState.dueAt,
          nextLearningState.lastReviewedAt,
          timestamp,
          id
        );
      if (resetLearning) {
        const reviewScheduleId = this.replaceReviewSchedule({
          mistakeId: id,
          nextReviewAt: timestamp,
          intervalDays: REVIEW_INTERVAL_DAYS.newMistake,
          reason: "content_changed_reset",
          ruleVersion: LEARNING_POLICY_VERSION,
          createdAt: timestamp
        });
        this.insertMasteryEvidence({
          mistakeId: id,
          evidenceType: "learning_reset",
          ruleVersion: LEARNING_POLICY_VERSION,
          previousStatus: current.status,
          nextStatus: "new",
          reviewScheduleId,
          reason: "content_changed",
          detail: {
            changedFields,
            revisionBefore: current.revision,
            revisionAfter
          },
          createdAt: timestamp
        });
      }
      if (partsProvided && partsChanged) {
        this.db
          .prepare(
            `UPDATE mistake_parts
             SET active = 0, updated_at = ?
             WHERE mistake_id = ? AND active = 1`
          )
          .run(timestamp, id);
        this.insertMistakeParts(
          id,
          proposedParts,
          timestamp,
          finalFields.knowledgePoint
        );
      } else if (questionType !== "calculation") {
        this.db
          .prepare(
            `UPDATE mistake_parts
             SET calculation_layout = NULL, updated_at = ?
             WHERE mistake_id = ? AND active = 1
               AND calculation_layout IS NOT NULL`
          )
          .run(timestamp, id);
      } else if (
        current.parts.length === 1 &&
        (Object.hasOwn(input, "correctAnswer") ||
          Object.hasOwn(input, "studentAnswer") ||
          Object.hasOwn(input, "knowledgePoint"))
      ) {
        const part = current.parts[0];
        const acceptedAnswers = splitAcceptedAnswers(finalFields.correctAnswer);
        this.db
          .prepare(
            `UPDATE mistake_parts
             SET student_answer = ?, knowledge_point = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            finalFields.studentAnswer,
            finalFields.knowledgePoint,
            timestamp,
            part.id
          );
        this.db
          .prepare("DELETE FROM accepted_answers WHERE part_id = ?")
          .run(part.id);
        const insertAnswer = this.db.prepare(
          `INSERT INTO accepted_answers (
            part_id, position, answer, variant_type, created_at
          ) VALUES (?, ?, ?, 'expected', ?)`
        );
        acceptedAnswers.forEach((answer, index) => {
          insertAnswer.run(part.id, index + 1, answer, timestamp);
        });
      }
      if (attachmentIdsChanged) {
        const attachmentResult = this.replaceMistakeAttachments(
          id,
          proposedAttachmentIds
        );
        removedAttachmentKeys = attachmentResult.removedStorageKeys;
      }
      if (changedFields.includes("question")) {
        this.updateLegacyQuestionContentUnit(
          id,
          finalFields.question,
          timestamp
        );
      }
      this.refreshEinkFitStatus(id);
      this.db
        .prepare(
          `INSERT INTO mistake_edits (
            mistake_id, revision_before, revision_after,
            changed_fields_json, before_json, after_json,
            reset_learning, edited_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          current.revision,
          revisionAfter,
          JSON.stringify(changedFields),
          JSON.stringify(beforeSnapshot),
          JSON.stringify(afterSnapshot),
          resetLearning ? 1 : 0,
          timestamp
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.removeAttachmentFiles(removedAttachmentKeys);

    return {
      mistake: this.getMistake(id, { includeSolution: true }),
      changedFields,
      learningReset: resetLearning,
      revisionBefore: current.revision,
      revisionAfter
    };
  }

  listMistakes({ status = "all", subject = "math" } = {}) {
    return this.listQuestions({ status, category: "mistake", subject }).map(
      ({ categories, ...mistake }) => mistake
    );
  }

  deleteMistake(id) {
    assertToolWriteAllowed();
    const existing = this.getMistake(id);
    if (!existing) return false;
    const storageKeys = this.db
      .prepare(
        `SELECT a.storage_key, c.storage_key AS crop_storage_key
         FROM attachments a
         LEFT JOIN attachment_crops c ON c.attachment_id = a.id
         WHERE a.mistake_id = ?`
      )
      .all(id)
      .flatMap((row) => [row.storage_key, row.crop_storage_key].filter(Boolean));
    this.db.exec("BEGIN IMMEDIATE");
    let deleted = false;
    try {
      const result = this.db.prepare("DELETE FROM mistakes WHERE id = ?").run(id);
      deleted = result.changes > 0;
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (deleted) this.removeAttachmentFiles(storageKeys);
    return deleted;
  }

  getNextReview({ subject: subjectValue = "math" } = {}) {
    const timestamp = nowIso();
    const student = this.getStudent();
    if (!student) return null;
    const subject = parseQuestionSubject(subjectValue);
    const row = this.db
      .prepare(
        `SELECT m.*, COALESCE(k.name, m.knowledge_point) AS knowledge_point,
                rs.next_review_at AS scheduled_review_at,
                rs.interval_days AS review_interval_days,
                rs.reason AS review_reason
         FROM mistakes m
         LEFT JOIN knowledge_points k ON k.name = m.knowledge_point
         LEFT JOIN review_schedule rs
           ON rs.mistake_id = m.id AND rs.active = 1
         WHERE COALESCE(rs.next_review_at, m.due_at, m.created_at) <= ?
           AND ${QUESTION_IS_MISTAKE_SQL}
           AND m.student_id = ?
           AND m.subject = ?
         ORDER BY
           CASE m.status
             WHEN 'new' THEN 0
             WHEN 'relearning' THEN 1
             WHEN 'practicing' THEN 2
             ELSE 3
           END,
           COALESCE(rs.next_review_at, m.due_at, m.created_at) ASC,
           m.id ASC
         LIMIT 1`
      )
      .get(timestamp, student.id, subject);
    const mistake = mapMistake(row, { includeSolution: true });
    if (mistake) {
      mistake.parts = this.getMistakeParts(mistake.id, {
        includeSolution: true
      });
      mistake.partCount = mistake.parts.length;
      mistake.attachments = this.listMistakeAttachments(mistake.id);
    }
    return mistake;
  }

  listDueReviews({
    limit = 5,
    at = nowIso(),
    subject: subjectValue = "math"
  } = {}) {
    const student = this.getStudent();
    if (!student) return [];
    const subject = parseQuestionSubject(subjectValue);
    const safeLimit = Math.max(1, Math.min(Number(limit) || 5, 20));
    return this.db
      .prepare(
        `SELECT m.*, COALESCE(k.name, m.knowledge_point) AS knowledge_point,
                rs.next_review_at AS scheduled_review_at,
                rs.interval_days AS review_interval_days,
                rs.reason AS review_reason
         FROM mistakes m
         LEFT JOIN knowledge_points k ON k.name = m.knowledge_point
         LEFT JOIN review_schedule rs
           ON rs.mistake_id = m.id AND rs.active = 1
         WHERE COALESCE(rs.next_review_at, m.due_at, m.created_at) <= ?
           AND ${QUESTION_IS_MISTAKE_SQL}
           AND m.student_id = ?
           AND m.subject = ?
         ORDER BY
           CASE m.status
             WHEN 'new' THEN 0
             WHEN 'relearning' THEN 1
             WHEN 'practicing' THEN 2
             ELSE 3
           END,
           COALESCE(rs.next_review_at, m.due_at, m.created_at) ASC,
           m.id ASC
         LIMIT ?`
      )
      .all(at, student.id, subject, safeLimit)
      .map((row) =>
        this.getMistake(row.id, {
          includeSolution: false
        })
      );
  }

  getDueReviewCandidates({
    at = nowIso(),
    subject: subjectValue = "math"
  } = {}) {
    const student = this.getStudent();
    if (!student) return [];
    const subject = parseQuestionSubject(subjectValue);
    return this.db
      .prepare(
        `SELECT m.id,
                m.revision,
                m.eink_fit_status,
                COALESCE(k.name, m.knowledge_point) AS kp,
                EXISTS(
                  SELECT 1 FROM attachments a
                  WHERE a.mistake_id = m.id
                    AND a.asset_role = 'content'
                    AND a.kind IN ('question', 'part')
                ) AS has_photo,
                COALESCE((
                  SELECT COUNT(*) FROM mistake_parts p
                  WHERE p.mistake_id = m.id AND p.active = 1
                ), 0) AS part_count
         FROM mistakes m
         LEFT JOIN knowledge_points k ON k.name = m.knowledge_point
         LEFT JOIN review_schedule rs
           ON rs.mistake_id = m.id AND rs.active = 1
         WHERE COALESCE(rs.next_review_at, m.due_at, m.created_at) <= ?
           AND ${QUESTION_IS_MISTAKE_SQL}
           AND m.student_id = ?
           AND m.subject = ?
         ORDER BY
           CASE m.status
             WHEN 'new' THEN 0
             WHEN 'relearning' THEN 1
             WHEN 'practicing' THEN 2
             ELSE 3
           END,
           COALESCE(rs.next_review_at, m.due_at, m.created_at) ASC,
           m.id ASC`
      )
      .all(at, student.id, subject)
      .map((row) => ({
        id: row.id,
        revision: Number(row.revision),
        einkFitStatus: row.eink_fit_status || "unchecked",
        hasPhoto: Boolean(row.has_photo),
        partCount: Math.max(1, Number(row.part_count) || 0),
        ...(row.kp ? { kp: row.kp } : {})
      }));
  }

  getDueReviewQueue({
    limit = 20,
    at = nowIso(),
    subject = "math"
  } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 20));
    const visible = this.getDueReviewCandidates({ at, subject }).filter(
      (row) => row.einkFitStatus !== "unfit"
    );
    return {
      count: visible.length,
      items: visible.slice(0, safeLimit).map((row, index) => ({
        id: row.id,
        index: index + 1,
        hasPhoto: row.hasPhoto,
        partCount: row.partCount,
        ...(row.kp ? { kp: row.kp } : {})
      }))
    };
  }

  recordAttempt(
    id,
    answer,
    {
      independent = null,
      hintLevel = null,
      evaluationSource = "rule",
      agentRunId = null,
      answers = null
    } = {}
  ) {
    assertToolWriteAllowed();
    const mistake = this.getMistake(id, { includeSolution: true });
    if (!mistake) {
      return null;
    }
    validateSubmittedPartAnswers(mistake.parts || [], answers);
    const pendingHints = this.getPendingHintContext(id);
    const effectiveIndependent =
      pendingHints.count > 0 ? false : independent;
    const effectiveHintLevel =
      pendingHints.count > 0 ? pendingHints.maxLevel : hintLevel;

    const submittedAnswers =
      Array.isArray(answers) && answers.length
        ? answers
        : [{ partNo: 1, value: answer }];
    const evaluation = evaluatePartResponses(
      mistake.parts || [],
      submittedAnswers
    );
    const timestamp = nowIso();
    const policy = evaluateAttemptState({
      mistake,
      correct: evaluation.allCorrect,
      outcome: evaluation.outcome,
      correctPartCount: evaluation.correctPartCount,
      totalPartCount: evaluation.totalPartCount,
      independent: effectiveIndependent,
      hintLevel: effectiveHintLevel,
      now: timestamp
    });

    let attemptId = null;
    let reviewScheduleId = null;
    this.db.exec("BEGIN");
    try {
      const attemptResult = this.db
        .prepare(
          `INSERT INTO attempts
           (mistake_id, answer, is_correct, outcome, hint_level, independent,
            evaluation_source, agent_run_id, feedback, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          Array.isArray(answers) && answers.length > 0
            ? JSON.stringify(answers)
            : String(answer || ""),
          policy.correct ? 1 : 0,
          policy.outcome,
          effectiveHintLevel,
          effectiveIndependent === true
            ? 1
            : effectiveIndependent === false
              ? 0
              : null,
          evaluationSource,
          agentRunId,
          policy.feedback,
          timestamp
        );
      attemptId = Number(attemptResult.lastInsertRowid);
      if (pendingHints.count > 0) {
        this.db
          .prepare(
            `UPDATE hint_events
             SET attempt_id = ?
             WHERE mistake_id = ? AND attempt_id IS NULL`
          )
          .run(attemptId, id);
      }
      const insertPartResult = this.db.prepare(
        `INSERT INTO attempt_part_results (
          attempt_id, part_id, raw_answer, outcome, feedback, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      const partFeedbackById = new Map(
        evaluation.results.map((result) => [result.partId, result])
      );
      for (const part of mistake.parts || []) {
        const result = partFeedbackById.get(part.id);
        if (!result) continue;
        insertPartResult.run(
          attemptId,
          part.id,
          result.rawAnswer,
          result.outcome,
          result.outcome === "correct"
            ? "这一小问答对了。"
            : "这一小问还需要订正。",
          timestamp
        );
      }
      this.db
        .prepare(
          `UPDATE mistakes
           SET status = ?, consecutive_correct = ?, attempt_count = attempt_count + 1,
               due_at = ?, last_reviewed_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          policy.nextStatus,
          policy.nextConsecutiveCorrect,
          policy.dueAt,
          timestamp,
          timestamp,
          id
        );
      reviewScheduleId = this.replaceReviewSchedule({
        mistakeId: id,
        nextReviewAt: policy.dueAt,
        intervalDays: policy.intervalDays,
        reason: policy.reviewReason,
        ruleVersion: policy.policyVersion,
        createdAt: timestamp
      });
      this.insertMasteryEvidence({
        mistakeId: id,
        attemptId,
        evidenceType: policy.evidenceType,
        ruleVersion: policy.policyVersion,
        independent: effectiveIndependent,
        previousStatus: policy.previousStatus,
        nextStatus: policy.nextStatus,
        outcome: policy.outcome,
        consecutiveIndependentCorrect:
          policy.nextConsecutiveCorrect,
        reviewScheduleId,
        reason: policy.reviewReason,
        detail: {
          correctPartCount: evaluation.correctPartCount,
          totalPartCount: evaluation.totalPartCount,
          linkedHintCount: pendingHints.count,
          evaluationSource
        },
        createdAt: timestamp
      });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return {
      attemptId,
      independent: effectiveIndependent,
      hintLevel: effectiveHintLevel,
      linkedHintCount: pendingHints.count,
      correct: policy.correct,
      mastered: policy.mastered,
      previousStatus: policy.previousStatus,
      nextStatus: policy.nextStatus,
      statusChanged: policy.statusChanged,
      evidenceType: policy.evidenceType,
      intervalDays: policy.intervalDays,
      reviewReason: policy.reviewReason,
      reviewScheduleId,
      feedback: policy.feedback,
      answer: mistake.correctAnswer,
      analysis: mistake.analysis,
      hint: mistake.hint,
      methodSteps: mistake.methodSteps,
      commonErrors: mistake.commonErrors,
      diagnosis: mistake.diagnosis,
      nextReviewAt: policy.dueAt,
      policyVersion: policy.policyVersion,
      independentEvidence: policy.independentEvidence,
      usedHint: policy.usedHint,
      partResults: evaluation.results,
      correctPartCount: evaluation.correctPartCount,
      totalPartCount: evaluation.totalPartCount,
      outcome: evaluation.outcome,
      mistake: this.getMistake(id)
    };
  }

  recordHint(
    { mistakeId, hintLevel, content, source = "", partId = null },
    { agentRunId = null } = {}
  ) {
    assertToolWriteAllowed();
    const mistake = this.getMistake(mistakeId);
    if (!mistake) return null;
    if (partId !== null && partId !== undefined) {
      const part = (mistake.parts || []).find(
        (candidate) => Number(candidate.id) === Number(partId)
      );
      if (!part) {
        throw new LearningValidationError(
          "INVALID_ARGUMENTS",
          "提示关联的小问不属于当前错题"
        );
      }
    }
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO hint_events (
          mistake_id, attempt_id, agent_run_id, hint_level, content, source,
          part_id, created_at
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mistakeId,
        agentRunId,
        hintLevel,
        content,
        source,
        partId,
        timestamp
      );
    return {
      hintEventId: Number(result.lastInsertRowid),
      mistakeId,
      hintLevel,
      partId,
      createdAt: timestamp
    };
  }

  getMaxHintLevel(mistakeId, partId = null) {
    const row =
      partId === null
        ? this.db
            .prepare(
              `SELECT COALESCE(MAX(hint_level), 0) AS level
               FROM hint_events WHERE mistake_id = ?`
            )
            .get(mistakeId)
        : this.db
            .prepare(
              `SELECT COALESCE(MAX(hint_level), 0) AS level
               FROM hint_events
               WHERE mistake_id = ? AND part_id = ?`
            )
            .get(mistakeId, partId);
    return Number(row?.level || 0);
  }

  getPendingHintContext(mistakeId) {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) AS count,
          COALESCE(MAX(hint_level), 0) AS max_level
         FROM hint_events
         WHERE mistake_id = ? AND attempt_id IS NULL`
      )
      .get(mistakeId);
    return {
      count: Number(row?.count || 0),
      maxLevel: Number(row?.max_level || 0)
    };
  }

  saveAttemptEvaluation({
    attemptId,
    outcome,
    finalAnswerAssessment = "",
    stepAssessment = [],
    firstError = "",
    feedback = "",
    nextHintLevel = 0,
    masteryEvidence = [],
    sources = [],
    provider = "",
    model = "",
    promptVersion = "",
    createdAt = nowIso()
  }) {
    this.db
      .prepare(
        `INSERT INTO attempt_evaluations (
          attempt_id, outcome, final_answer_assessment, step_assessment_json,
          first_error, feedback, next_hint_level, mastery_evidence_json,
          sources_json, provider, model, prompt_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        attemptId,
        outcome,
        finalAnswerAssessment,
        JSON.stringify(stepAssessment),
        firstError,
        feedback,
        nextHintLevel,
        JSON.stringify(masteryEvidence),
        JSON.stringify(sources),
        provider,
        model,
        promptVersion,
        createdAt
      );
    return this.db
      .prepare("SELECT * FROM attempt_evaluations WHERE attempt_id = ?")
      .get(attemptId);
  }

  getLatestAttemptEvaluation(mistakeId) {
    return (
      this.db
        .prepare(
          `SELECT e.*
           FROM attempt_evaluations e
           JOIN attempts a ON a.id = e.attempt_id
           WHERE a.mistake_id = ?
           ORDER BY e.id DESC LIMIT 1`
        )
        .get(mistakeId) || null
    );
  }

  createAgentRun({
    taskType,
    goal = "",
    status = "in_progress",
    startedAt = nowIso()
  }) {
    const result = this.db
      .prepare(
        `INSERT INTO agent_runs (task_type, goal, status, started_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(taskType, goal, status, startedAt);
    return Number(result.lastInsertRowid);
  }

  getAgentRun(id) {
    return (
      this.db.prepare("SELECT * FROM agent_runs WHERE id = ?").get(id) || null
    );
  }

  finishAgentRun(id, { status, errorMessage = null }) {
    this.db
      .prepare(
        `UPDATE agent_runs
         SET status = ?, finished_at = ?, error_message = ?
         WHERE id = ?`
      )
      .run(status, nowIso(), errorMessage, id);
  }

  recordLlmCall({
    runId,
    provider,
    model,
    promptVersion,
    inputSummary = "",
    outputSummary = "",
    inputTokens = 0,
    outputTokens = 0,
    latencyMs = null,
    status,
    errorMessage = null,
    createdAt = nowIso()
  }) {
    const result = this.db
      .prepare(
        `INSERT INTO llm_calls (
          run_id, provider, model, prompt_version, input_summary,
          output_summary, input_tokens, output_tokens, latency_ms, status,
          error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        runId,
        provider,
        model,
        promptVersion,
        inputSummary,
        outputSummary,
        inputTokens,
        outputTokens,
        latencyMs,
        status,
        errorMessage,
        createdAt
      );
    return Number(result.lastInsertRowid);
  }

  beginToolCall({
    runId,
    toolName,
    argumentsJson,
    idempotencyKey = null
  }) {
    const timestamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO tool_calls (
          run_id, tool_name, arguments_json, result_json, status,
          idempotency_key, created_at, updated_at
        ) VALUES (?, ?, ?, '{}', 'running', ?, ?, ?)`
      )
      .run(
        runId,
        toolName,
        argumentsJson,
        idempotencyKey,
        timestamp,
        timestamp
      );
    return Number(result.lastInsertRowid);
  }

  finishToolCall(
    id,
    { status, resultJson = "{}", latencyMs = null, errorMessage = null }
  ) {
    this.db
      .prepare(
        `UPDATE tool_calls
         SET status = ?, result_json = ?, latency_ms = ?, error_message = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        status,
        resultJson,
        latencyMs,
        errorMessage,
        nowIso(),
        id
      );
  }

  findToolCallByIdempotency(toolName, idempotencyKey) {
    return (
      this.db
        .prepare(
          `SELECT * FROM tool_calls
           WHERE tool_name = ? AND idempotency_key = ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(toolName, idempotencyKey) || null
    );
  }

  buildOperationalMetrics({
    from = null,
    to = null,
    costPer1kInput = 0,
    costPer1kOutput = 0
  } = {}) {
    const buildRange = (column) => {
      const clauses = [];
      const parameters = [];
      if (from) {
        clauses.push(`${column} >= ?`);
        parameters.push(from);
      }
      if (to) {
        clauses.push(`${column} <= ?`);
        parameters.push(to);
      }
      return {
        sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "",
        parameters
      };
    };
    const llmRange = buildRange("created_at");
    const toolRange = buildRange("created_at");
    const runRange = buildRange("started_at");
    const diagnosisRange = buildRange("created_at");

    const llm = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
          COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens
         FROM llm_calls WHERE 1 = 1${llmRange.sql}`
      )
      .get(...llmRange.parameters);
    const llmLatencies = this.db
      .prepare(
        `SELECT latency_ms FROM llm_calls
         WHERE latency_ms IS NOT NULL${llmRange.sql}
         ORDER BY latency_ms ASC`
      )
      .all(...llmRange.parameters)
      .map((row) => Number(row.latency_ms));
    const percentile = (values, ratio) => {
      if (!values.length) return null;
      const index = Math.min(
        values.length - 1,
        Math.max(0, Math.ceil(values.length * ratio) - 1)
      );
      return values[index];
    };

    const tools = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
          COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN error_message LIKE '%TOOL_TIMEOUT%' THEN 1 ELSE 0 END), 0) AS timeouts,
          AVG(latency_ms) AS average_latency_ms
         FROM tool_calls WHERE 1 = 1${toolRange.sql}`
      )
      .get(...toolRange.parameters);
    const runs = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
          COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN status IN ('created', 'in_progress', 'awaiting_user') THEN 1 ELSE 0 END), 0) AS active
         FROM agent_runs WHERE 1 = 1${runRange.sql}`
      )
      .get(...runRange.parameters);
    const diagnoses = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN provider = 'rules' THEN 1 ELSE 0 END), 0) AS rules,
          COALESCE(SUM(CASE WHEN provider != 'rules' AND provider != '' THEN 1 ELSE 0 END), 0) AS llm,
          COALESCE(SUM(CASE WHEN accepted_by_user = 1 THEN 1 ELSE 0 END), 0) AS accepted
         FROM diagnoses WHERE 1 = 1${diagnosisRange.sql}`
      )
      .get(...diagnosisRange.parameters);

    const inputTokens = Number(llm.input_tokens || 0);
    const outputTokens = Number(llm.output_tokens || 0);
    const totalDiagnoses = Number(diagnoses.total || 0);
    const ruleDiagnoses = Number(diagnoses.rules || 0);
    const estimatedCost =
      (inputTokens / 1000) * Number(costPer1kInput || 0) +
      (outputTokens / 1000) * Number(costPer1kOutput || 0);

    return {
      generatedAt: nowIso(),
      period: { from, to },
      llm: {
        calls: Number(llm.total || 0),
        succeeded: Number(llm.succeeded || 0),
        failed: Number(llm.failed || 0),
        inputTokens,
        outputTokens,
        averageLatencyMs: llmLatencies.length
          ? Math.round(
              llmLatencies.reduce((total, value) => total + value, 0) /
                llmLatencies.length
            )
          : null,
        p50LatencyMs: percentile(llmLatencies, 0.5),
        p95LatencyMs: percentile(llmLatencies, 0.95)
      },
      tools: {
        calls: Number(tools.total || 0),
        succeeded: Number(tools.succeeded || 0),
        failed: Number(tools.failed || 0),
        timeouts: Number(tools.timeouts || 0),
        averageLatencyMs:
          tools.average_latency_ms === null
            ? null
            : Math.round(Number(tools.average_latency_ms))
      },
      agentRuns: {
        total: Number(runs.total || 0),
        completed: Number(runs.completed || 0),
        failed: Number(runs.failed || 0),
        active: Number(runs.active || 0)
      },
      diagnoses: {
        total: totalDiagnoses,
        rules: ruleDiagnoses,
        llm: Number(diagnoses.llm || 0),
        accepted: Number(diagnoses.accepted || 0),
        degradationRate: totalDiagnoses ? ruleDiagnoses / totalDiagnoses : null
      },
      cost: {
        currency: "USD",
        inputTokens,
        outputTokens,
        costPer1kInput: Number(costPer1kInput || 0),
        costPer1kOutput: Number(costPer1kOutput || 0),
        estimated: Number(estimatedCost.toFixed(6))
      }
    };
  }

  deleteFamilyLearningData(familyId) {
    const normalizedFamilyId = Number(familyId);
    if (!Number.isInteger(normalizedFamilyId) || normalizedFamilyId <= 0) {
      throw new LearningValidationError(
        "FAMILY_ID_REQUIRED",
        "缺少有效的家庭编号"
      );
    }
    const runRows = this.db
      .prepare(
        `SELECT DISTINCT agent_run_id
         FROM (
           SELECT d.agent_run_id
           FROM diagnoses d
           JOIN mistakes m ON m.id = d.mistake_id
           JOIN students s ON s.id = m.student_id
           WHERE s.family_id = ? AND d.agent_run_id IS NOT NULL
           UNION ALL
           SELECT a.agent_run_id
           FROM attempts a
           JOIN mistakes m ON m.id = a.mistake_id
           JOIN students s ON s.id = m.student_id
           WHERE s.family_id = ? AND a.agent_run_id IS NOT NULL
           UNION ALL
           SELECT h.agent_run_id
           FROM hint_events h
           JOIN mistakes m ON m.id = h.mistake_id
           JOIN students s ON s.id = m.student_id
           WHERE s.family_id = ? AND h.agent_run_id IS NOT NULL
         )`
      )
      .all(normalizedFamilyId, normalizedFamilyId, normalizedFamilyId)
      .map((row) => Number(row.agent_run_id));
    const storageKeys = this.db
      .prepare(
        `SELECT a.storage_key
         FROM attachments a
         WHERE a.family_id = ?
         UNION ALL
         SELECT c.storage_key
         FROM attachment_crops c
         JOIN attachments a ON a.id = c.attachment_id
         WHERE a.family_id = ?
         UNION ALL
         SELECT sa.storage_key
         FROM learning_snapshot_assets sa
         WHERE sa.family_id = ?`
      )
      .all(normalizedFamilyId, normalizedFamilyId, normalizedFamilyId)
      .map((row) => row.storage_key);
    const familyStudentClause =
      "student_id IN (SELECT id FROM students WHERE family_id = ?)";
    const cleanup = [
      ...LEARNING_CHILD_DATA_DELETE_TABLES.map((table) => [
        table,
        "family_id = ?",
        [normalizedFamilyId]
      ]),
      ["student_question_items", "family_id = ?", [normalizedFamilyId]],
      ["question_scan_tasks", familyStudentClause, [normalizedFamilyId]],
      ["question_groups", familyStudentClause, [normalizedFamilyId]],
      ["mistake_drafts", familyStudentClause, [normalizedFamilyId]],
      ["mistakes", familyStudentClause, [normalizedFamilyId]],
      ["attachments", "family_id = ?", [normalizedFamilyId]]
    ];
    const runPlaceholders = runRows.map(() => "?").join(",");
    if (runRows.length) {
      cleanup.push(
        ["tool_calls", `run_id IN (${runPlaceholders})`, runRows],
        ["llm_calls", `run_id IN (${runPlaceholders})`, runRows],
        ["agent_runs", `id IN (${runPlaceholders})`, runRows]
      );
    }
    const deleted = {
      tool_calls: 0,
      llm_calls: 0,
      agent_runs: 0
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [table, where, parameters] of cleanup) {
        deleted[table] = Number(
          this.db
            .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
            .get(...parameters).count || 0
        );
        this.db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...parameters);
      }
      this.db
        .prepare(
          `UPDATE devices
           SET cache_epoch = cache_epoch + 1, updated_at = ?
           WHERE family_id = ?`
        )
        .run(nowIso(), normalizedFamilyId);
      const cursorStudents = this.db
        .prepare("SELECT id FROM students WHERE family_id = ?")
        .all(normalizedFamilyId);
      const bumpCursorRevision = this.db.prepare(
        `INSERT INTO learning_cursor_revisions (
           family_id, student_id, revision, updated_at
         ) VALUES (?, ?, 1, ?)
         ON CONFLICT(family_id, student_id) DO UPDATE SET
           revision = revision + 1,
           updated_at = excluded.updated_at`
      );
      const cursorTimestamp = nowIso();
      for (const student of cursorStudents) {
        bumpCursorRevision.run(
          normalizedFamilyId,
          Number(student.id),
          cursorTimestamp
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.removeAttachmentFiles(storageKeys);
    return {
      familyId: normalizedFamilyId,
      deleted,
      total: Object.values(deleted).reduce((sum, value) => sum + value, 0)
    };
  }

  deleteFamilyStudentLearningData({ familyId, studentId } = {}) {
    const normalizedFamilyId = Number(familyId);
    if (!Number.isInteger(normalizedFamilyId) || normalizedFamilyId <= 0) {
      throw new LearningValidationError(
        "FAMILY_ID_REQUIRED",
        "缺少有效的家庭编号"
      );
    }
    const normalizedStudentId = Number(studentId);
    if (!Number.isInteger(normalizedStudentId) || normalizedStudentId <= 0) {
      throw new LearningValidationError(
        "STUDENT_ID_REQUIRED",
        "缺少有效的孩子编号"
      );
    }
    const student = this.db
      .prepare("SELECT id FROM students WHERE id = ? AND family_id = ?")
      .get(normalizedStudentId, normalizedFamilyId);
    if (!student) {
      throw new LearningValidationError("STUDENT_NOT_FOUND", "没有找到这个孩子");
    }

    const ownerWhere = "family_id = ? AND student_id = ?";
    const ownerParameters = [normalizedFamilyId, normalizedStudentId];
    const storageKeys = this.db
      .prepare(
        `SELECT storage_key
         FROM learning_snapshot_assets
         WHERE family_id = ? AND student_id = ?`
      )
      .all(...ownerParameters)
      .map((row) => row.storage_key);
    const deleted = {};

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const table of LEARNING_CHILD_DATA_DELETE_TABLES) {
        deleted[table] = Number(
          this.db
            .prepare(
              `SELECT COUNT(*) AS count FROM ${table} WHERE ${ownerWhere}`
            )
            .get(...ownerParameters).count || 0
        );
        this.db
          .prepare(`DELETE FROM ${table} WHERE ${ownerWhere}`)
          .run(...ownerParameters);
      }
      this.db
        .prepare(
          `UPDATE devices
           SET cache_epoch = cache_epoch + 1, updated_at = ?
           WHERE family_id = ? AND bound_student_id = ?`
        )
        .run(nowIso(), normalizedFamilyId, normalizedStudentId);
      this.db
        .prepare(
          `INSERT INTO learning_cursor_revisions (
             family_id, student_id, revision, updated_at
           ) VALUES (?, ?, 1, ?)
           ON CONFLICT(family_id, student_id) DO UPDATE SET
             revision = revision + 1,
             updated_at = excluded.updated_at`
        )
        .run(
          normalizedFamilyId,
          normalizedStudentId,
          nowIso()
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.removeAttachmentFiles(storageKeys);
    return {
      familyId: normalizedFamilyId,
      studentId: normalizedStudentId,
      deleted,
      total: Object.values(deleted).reduce((sum, value) => sum + value, 0)
    };
  }

  deleteAllLearningData({ familyId = getCurrentTenantContext()?.familyId ?? null } = {}) {
    if (familyId !== null && familyId !== undefined) {
      return this.deleteFamilyLearningData(familyId);
    }
    const tables = [
      ...LEARNING_CHILD_DATA_DELETE_TABLES,
      "question_scan_import_items",
      "question_scan_import_batches",
      "candidate_failures",
      "question_source_regions",
      "question_scan_candidates",
      "question_scan_images",
      "question_scan_tasks",
      "question_image_derivations",
      "question_sources",
      "question_options",
      "question_content_units",
      "question_tags",
      "question_categories",
      "question_group_items",
      "question_groups",
      "attachment_extractions",
      "attachment_crops",
      "attachments",
      "attempt_part_results",
      "attempt_evaluations",
      "mastery_evidence",
      "review_schedule",
      "hint_events",
      "attempts",
      "diagnoses",
      "mistake_parts",
      "mistake_edits",
      "mistake_drafts",
      "mistakes",
      "tool_calls",
      "llm_calls",
      "agent_runs"
    ];
    const storageKeys = this.db
      .prepare(
        `SELECT storage_key FROM attachments
         UNION ALL
         SELECT storage_key FROM attachment_crops
         UNION ALL
         SELECT storage_key FROM learning_snapshot_assets`
      )
      .all()
      .map((row) => row.storage_key);
    const deleted = {};
    this.db.exec("BEGIN");
    try {
      for (const table of tables) {
        deleted[table] = Number(
          this.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
            .count || 0
        );
        this.db.prepare(`DELETE FROM ${table}`).run();
      }
      this.db
        .prepare(
          `UPDATE devices
           SET cache_epoch = cache_epoch + 1, updated_at = ?`
        )
        .run(nowIso());
      const cursorStudents = this.db
        .prepare("SELECT family_id, id FROM students")
        .all();
      const bumpCursorRevision = this.db.prepare(
        `INSERT INTO learning_cursor_revisions (
           family_id, student_id, revision, updated_at
         ) VALUES (?, ?, 1, ?)
         ON CONFLICT(family_id, student_id) DO UPDATE SET
           revision = revision + 1,
           updated_at = excluded.updated_at`
      );
      const cursorTimestamp = nowIso();
      for (const student of cursorStudents) {
        bumpCursorRevision.run(
          Number(student.family_id),
          Number(student.id),
          cursorTimestamp
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.removeAttachmentFiles(storageKeys);
    return {
      deleted,
      total: Object.values(deleted).reduce((sum, value) => sum + value, 0)
    };
  }

  listAttemptDays({ studentId, sinceDateKey }) {
    return this.db
      .prepare(
        `SELECT DISTINCT date(a.created_at, '+8 hours') AS day
         FROM attempts a
         JOIN mistakes m ON m.id = a.mistake_id
         WHERE m.student_id = ? AND m.subject = 'math'
           AND date(a.created_at, '+8 hours') >= ?
         ORDER BY day`
      )
      .all(studentId, sinceDateKey)
      .map((row) => row.day)
      .filter(Boolean);
  }

  getDashboard() {
    const timestamp = nowIso();
    const student = this.getStudent();
    if (!student) {
      return {
        stats: {
          total: 0,
          new: 0,
          practicing: 0,
          mastered: 0,
          relearning: 0,
          due: 0
        },
        nextReview: null,
        recent: []
      };
    }
    const counts = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN m.status = 'new' THEN 1 ELSE 0 END) AS new_count,
          SUM(CASE WHEN m.status = 'practicing' THEN 1 ELSE 0 END) AS practicing_count,
          SUM(CASE WHEN m.status = 'mastered' THEN 1 ELSE 0 END) AS mastered_count,
          SUM(CASE WHEN m.status = 'relearning' THEN 1 ELSE 0 END) AS relearning_count,
          SUM(CASE WHEN ${QUESTION_IS_MISTAKE_SQL}
                        AND COALESCE(rs.next_review_at, m.due_at, m.created_at) <= ?
                   THEN 1 ELSE 0 END) AS due_count
         FROM mistakes m
         LEFT JOIN review_schedule rs
           ON rs.mistake_id = m.id AND rs.active = 1
         WHERE m.student_id = ? AND m.subject = 'math'`
      )
      .get(timestamp, student.id);
    const nextReview = this.getNextReview({ subject: "math" });
    const recent = this.listMistakes({ subject: "math" }).slice(0, 5);

    return {
      stats: {
        total: Number(counts.total || 0),
        new: Number(counts.new_count || 0),
        practicing: Number(counts.practicing_count || 0),
        mastered: Number(counts.mastered_count || 0),
        relearning: Number(counts.relearning_count || 0),
        due: Number(counts.due_count || 0)
      },
      nextReview: nextReview
        ? {
            id: nextReview.id,
            question: nextReview.question,
            knowledgePoint: nextReview.knowledgePoint,
            errorType: nextReview.errorType,
            attemptCount: nextReview.attemptCount,
            attachments: nextReview.attachments || []
          }
        : null,
      recent
    };
  }

  getKnowledgeSummary() {
    const points = this.getKnowledgePoints();
    const student = this.getStudent();
    if (!student) {
      return points.map((point) => ({
        id: point.id,
        name: point.name,
        total: 0,
        new: 0,
        practicing: 0,
        relearning: 0,
        mastered: 0,
        mastery: null
      }));
    }
    const rows = this.db
      .prepare(
        `SELECT knowledge_point, status, consecutive_correct, attempt_count
         FROM mistakes
         WHERE subject = 'math' AND student_id = ?`
      )
      .all(student.id);
    const grouped = new Map();
    for (const row of rows) {
      if (!grouped.has(row.knowledge_point)) {
        grouped.set(row.knowledge_point, []);
      }
      grouped.get(row.knowledge_point).push(row);
    }

    return points.map((point) => {
      const items = grouped.get(point.name) || [];
      const mastered = items.filter((item) => item.status === "mastered").length;
      const practicing = items.filter(
        (item) => item.status === "practicing"
      ).length;
      const relearning = items.filter(
        (item) => item.status === "relearning"
      ).length;
      const newCount = items.filter((item) => item.status === "new").length;
      const score = items.length
        ? Math.round(
            items.reduce((total, item) => {
              if (item.status === "mastered") return total + 100;
              if (item.status === "practicing") {
                return total + Math.min(80, 25 + item.consecutive_correct * 25);
              }
              if (item.status === "relearning") {
                return total + Math.min(60, 10 + item.consecutive_correct * 20);
              }
              return total + 10;
            }, 0) / items.length
          )
        : null;

      return {
        id: point.id,
        name: point.name,
        total: items.length,
        new: newCount,
        practicing,
        relearning,
        mastered,
        mastery: score
      };
    });
  }

  getCurriculumKnowledgeSummary(textbookId, studentId = null) {
    const textbook = this.getTextbook(textbookId);
    if (!textbook) return [];
    const points = this.getCurriculumPoints(textbook.id);
    const clauses = ["m.textbook_id = ?"];
    const parameters = [textbook.id];
    if (studentId) {
      clauses.push("m.student_id = ?");
      parameters.push(studentId);
    }
    clauses.push("m.subject = 'math'");
    const rows = this.db
      .prepare(
        `SELECT m.curriculum_point_id, m.knowledge_point, m.status,
                m.consecutive_correct, m.attempt_count
         FROM mistakes m
         WHERE ${clauses.join(" AND ")}`
      )
      .all(...parameters);
    const grouped = new Map();
    for (const row of rows) {
      const key = row.curriculum_point_id ?? "unmapped";
      const list = grouped.get(key) || [];
      list.push(row);
      grouped.set(key, list);
    }

    const summarize = (items) => {
      const mastered = items.filter((item) => item.status === "mastered").length;
      const practicing = items.filter(
        (item) => item.status === "practicing"
      ).length;
      const relearning = items.filter(
        (item) => item.status === "relearning"
      ).length;
      const newCount = items.filter((item) => item.status === "new").length;
      const mastery = items.length
        ? Math.round(
            items.reduce((total, item) => {
              if (item.status === "mastered") return total + 100;
              if (item.status === "practicing") {
                return total + Math.min(80, 25 + item.consecutive_correct * 25);
              }
              if (item.status === "relearning") {
                return total + Math.min(60, 10 + item.consecutive_correct * 20);
              }
              return total + 10;
            }, 0) / items.length
          )
        : null;
      return {
        total: items.length,
        new: newCount,
        practicing,
        relearning,
        mastered,
        mastery
      };
    };

    const result = points.map((point) => ({
      id: point.id,
      name: point.name,
      unitNo: point.unitNo,
      teachingUnitNo: point.teachingUnitNo,
      unitTitle: point.unitTitle,
      unit: curriculumUnitLabel(textbook, point),
      textbookId: textbook.id,
      textbookLabel: textbook.displayName,
      reviewStatus: point.reviewStatus,
      mapped: true,
      ...summarize(grouped.get(point.id) || [])
    }));
    const unmapped = grouped.get("unmapped") || [];
    if (unmapped.length) {
      result.push({
        id: "unmapped",
        name: "待归类",
        unitNo: null,
        teachingUnitNo: null,
        unitTitle: "当前教材未覆盖/待归类",
        unit: `${textbook.displayName} · 当前教材未覆盖/待归类`,
        textbookId: textbook.id,
        textbookLabel: textbook.displayName,
        reviewStatus: textbook.reviewStatus,
        mapped: false,
        ...summarize(unmapped)
      });
    }
    return result;
  }

  getCurriculumUnitLookup(textbookId) {
    const textbook = this.getTextbook(textbookId);
    if (!textbook) return null;
    const points = this.getCurriculumPoints(textbook.id);
    const byName = new Map();
    const entries = new Map();
    for (const point of points) {
      const entry = {
        textbookId: textbook.id,
        unit: curriculumUnitLabel(textbook, point),
        unitNo: point.unitNo,
        teachingUnitNo: point.teachingUnitNo,
        unitTitle: point.unitTitle,
        matched: true
      };
      entries.set(point.id, entry);
      byName.set(point.name, entry);
    }
    for (const point of points) {
      const entry = entries.get(point.id);
      for (const alias of point.aliases) {
        if (!byName.has(alias)) byName.set(alias, entry);
      }
    }
    return { textbook, byName };
  }

  enrichReportUnitLabels(report) {
    if (!report || typeof report !== "object") return report;
    const textbookId = report.textbookScope?.textbookId;
    if (!textbookId) return report;
    const lookup = this.getCurriculumUnitLookup(textbookId);
    if (!lookup) return report;
    const enrichPoint = (point) => {
      if (!point || typeof point !== "object") return point;
      if (point.unitMatched === true) return point;
      const unit = lookup.byName.get(String(point.knowledgePoint || "").trim());
      return {
        ...point,
        unit: unit?.unit ?? null,
        unitNo: unit?.unitNo ?? null,
        teachingUnitNo: unit?.teachingUnitNo ?? null,
        unitTitle: unit?.unitTitle ?? null,
        unitMatched: Boolean(unit)
      };
    };
    const enrichList = (list) =>
      Array.isArray(list) ? list.map(enrichPoint) : list;
    return {
      ...report,
      knowledgePoints: enrichList(report.knowledgePoints),
      parentReport:
        report.parentReport && typeof report.parentReport === "object"
          ? {
              ...report.parentReport,
              knowledgePoints: enrichList(report.parentReport.knowledgePoints)
            }
          : report.parentReport
    };
  }

  buildLearningSummary({
    from,
    to,
    knowledgePoint = null,
    studentId = null
  }) {
    const student = this.getStudent(studentId);
    const studentScope = this.tenantStudentScopeClause("m", student);
    const mistakeClauses = [
      "m.created_at >= ?",
      "m.created_at <= ?",
      "m.subject = 'math'"
    ];
    const mistakeParameters = [from, to];
    if (studentScope.clause) {
      mistakeClauses.push(studentScope.clause);
      mistakeParameters.push(...studentScope.parameters);
    }
    if (knowledgePoint) {
      mistakeClauses.push("m.knowledge_point = ?");
      mistakeParameters.push(knowledgePoint);
    }
    const unitLookup = student?.textbook
      ? this.getCurriculumUnitLookup(student.textbook.id)
      : null;
    const unitFor = (name) =>
      unitLookup?.byName.get(String(name || "").trim()) || null;

    const mistakes = this.db
      .prepare(
        `SELECT m.knowledge_point, m.status, m.attempt_count
         FROM mistakes m
         WHERE ${mistakeClauses.join(" AND ")}`
      )
      .all(...mistakeParameters);

    const attemptClauses = [
      "a.created_at >= ?",
      "a.created_at <= ?",
      "m.subject = 'math'"
    ];
    const attemptParameters = [from, to];
    if (studentScope.clause) {
      attemptClauses.push(studentScope.clause);
      attemptParameters.push(...studentScope.parameters);
    }
    if (knowledgePoint) {
      attemptClauses.push("m.knowledge_point = ?");
      attemptParameters.push(knowledgePoint);
    }
    const attempts = this.db
      .prepare(
        `SELECT a.outcome, a.independent, m.knowledge_point
         FROM attempts a
         JOIN mistakes m ON m.id = a.mistake_id
         WHERE ${attemptClauses.join(" AND ")}`
      )
      .all(...attemptParameters);

    const hintClauses = [
      "h.created_at >= ?",
      "h.created_at <= ?",
      "m.subject = 'math'"
    ];
    const hintParameters = [from, to];
    if (studentScope.clause) {
      hintClauses.push(studentScope.clause);
      hintParameters.push(...studentScope.parameters);
    }
    if (knowledgePoint) {
      hintClauses.push("m.knowledge_point = ?");
      hintParameters.push(knowledgePoint);
    }
    const hints = this.db
      .prepare(
        `SELECT h.id, m.knowledge_point
         FROM hint_events h
         JOIN mistakes m ON m.id = h.mistake_id
         WHERE ${hintClauses.join(" AND ")}`
      )
      .all(...hintParameters);

    const evidenceClauses = [
      "e.created_at >= ?",
      "e.created_at <= ?",
      "e.attempt_id IS NOT NULL",
      "e.next_status != e.previous_status",
      "e.evidence_type NOT IN ('legacy_backfill', 'legacy_seed')",
      "e.rule_version != 'legacy'",
      "m.subject = 'math'"
    ];
    const evidenceParameters = [from, to];
    if (studentScope.clause) {
      evidenceClauses.push(studentScope.clause);
      evidenceParameters.push(...studentScope.parameters);
    }
    if (knowledgePoint) {
      evidenceClauses.push("m.knowledge_point = ?");
      evidenceParameters.push(knowledgePoint);
    }
    const masteryChanges = this.db
      .prepare(
        `SELECT
          e.id, e.mistake_id, e.attempt_id, e.previous_status,
          e.next_status, e.outcome, e.independent, e.created_at,
          m.knowledge_point, m.question
         FROM mastery_evidence e
         JOIN mistakes m ON m.id = e.mistake_id
         WHERE ${evidenceClauses.join(" AND ")}
         ORDER BY e.created_at ASC, e.id ASC`
      )
      .all(...evidenceParameters)
      .map((row) => ({
        evidenceId: row.id,
        mistakeId: row.mistake_id,
        attemptId: row.attempt_id,
        knowledgePoint: row.knowledge_point,
        question: row.question,
        previousStatus: row.previous_status,
        nextStatus: row.next_status,
        outcome: row.outcome,
        independent:
          row.independent === 1 ? true : row.independent === 0 ? false : null,
        createdAt: row.created_at
      }));

    const legacyClauses = [
      "(e.evidence_type IN ('legacy_backfill', 'legacy_seed') OR e.rule_version = 'legacy')",
      "m.subject = 'math'"
    ];
    const legacyParameters = [];
    if (studentScope.clause) {
      legacyClauses.push(studentScope.clause);
      legacyParameters.push(...studentScope.parameters);
    }
    const legacyEvidence = Number(
      this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM mastery_evidence e
           JOIN mistakes m ON m.id = e.mistake_id
           WHERE ${legacyClauses.join(" AND ")}`
        )
        .get(...legacyParameters).count || 0
    );

    const pointStatistics = new Map();
    const ensurePoint = (name) => {
      if (!pointStatistics.has(name)) {
        const unit = unitFor(name);
        pointStatistics.set(name, {
          knowledgePoint: name,
          unit: unit?.unit ?? null,
          unitNo: unit?.unitNo ?? null,
          teachingUnitNo: unit?.teachingUnitNo ?? null,
          unitTitle: unit?.unitTitle ?? null,
          unitMatched: Boolean(unit),
          mistakes: 0,
          activeMistakes: 0,
          masteredMistakes: 0,
          relearningMistakes: 0,
          attempts: 0,
          correctAttempts: 0,
          independentCorrectAttempts: 0,
          hintDependentAttempts: 0,
          hints: 0
        });
      }
      return pointStatistics.get(name);
    };

    for (const mistake of mistakes) {
      const point = ensurePoint(mistake.knowledge_point);
      point.mistakes += 1;
      if (mistake.status === "mastered") {
        point.masteredMistakes += 1;
      } else {
        point.activeMistakes += 1;
      }
      if (mistake.status === "relearning") {
        point.relearningMistakes += 1;
      }
    }
    for (const attempt of attempts) {
      const point = ensurePoint(attempt.knowledge_point);
      point.attempts += 1;
      if (attempt.outcome === "correct") point.correctAttempts += 1;
      if (attempt.outcome === "correct" && attempt.independent === 1) {
        point.independentCorrectAttempts += 1;
      }
      if (attempt.independent === 0) point.hintDependentAttempts += 1;
    }
    for (const hint of hints) {
      ensurePoint(hint.knowledge_point).hints += 1;
    }

    const knowledgePoints = [...pointStatistics.values()]
      .map((point) => ({
        ...point,
        mastery: point.mistakes
          ? Math.round((point.masteredMistakes / point.mistakes) * 100)
          : null
      }))
      .sort(
        (a, b) =>
          (a.mastery ?? 101) - (b.mastery ?? 101) ||
          b.activeMistakes - a.activeMistakes
      );

    const correctAttempts = attempts.filter(
      (attempt) => attempt.outcome === "correct"
    ).length;
    const partialAttempts = attempts.filter(
      (attempt) => attempt.outcome === "partial"
    ).length;
    const incorrectAttempts = attempts.filter(
      (attempt) => attempt.outcome === "incorrect"
    ).length;
    const independentAttempts = attempts.filter(
      (attempt) => attempt.independent === 1
    ).length;
    const hintDependentAttempts = attempts.filter(
      (attempt) => attempt.independent === 0
    ).length;
    const unknownDependencyAttempts = attempts.filter(
      (attempt) => attempt.independent !== 0 && attempt.independent !== 1
    ).length;
    const independentCorrectAttempts = attempts.filter(
      (attempt) => attempt.outcome === "correct" && attempt.independent === 1
    ).length;
    const hintDependentCorrectAttempts = attempts.filter(
      (attempt) => attempt.outcome === "correct" && attempt.independent === 0
    ).length;
    const knownDependencyAttempts =
      independentAttempts + hintDependentAttempts;
    const mastered = mistakes.filter(
      (mistake) => mistake.status === "mastered"
    ).length;
    const relearning = mistakes.filter(
      (mistake) => mistake.status === "relearning"
    ).length;
    const toMastered = masteryChanges.filter(
      (change) => change.nextStatus === "mastered"
    ).length;
    const toRelearning = masteryChanges.filter(
      (change) => change.nextStatus === "relearning"
    ).length;

    return {
      period: { from, to },
      policyVersion: LEARNING_POLICY_VERSION,
      totals: {
        mistakes: mistakes.length,
        activeMistakes: mistakes.length - mastered,
        masteredMistakes: mastered,
        relearningMistakes: relearning,
        attempts: attempts.length,
        correctAttempts,
        partialAttempts,
        incorrectAttempts,
        independentCorrectAttempts,
        hintDependentCorrectAttempts,
        hints: hints.length
      },
      rates: {
        accuracy: safeRatio(correctAttempts, attempts.length),
        independentCorrectRate: safeRatio(
          independentCorrectAttempts,
          attempts.length
        ),
        hintDependencyRate: safeRatio(
          hintDependentAttempts,
          knownDependencyAttempts
        ),
        independentAnswerRate: safeRatio(
          independentAttempts,
          knownDependencyAttempts
        )
      },
      dependency: {
        knownAttempts: knownDependencyAttempts,
        independentAttempts,
        hintDependentAttempts,
        unknownAttempts: unknownDependencyAttempts,
        hintEvents: hints.length,
        rateAvailable: knownDependencyAttempts > 0
      },
      masteryChanges: {
        toMastered,
        toRelearning,
        items: masteryChanges
      },
      knowledgePoints,
      dataStatus: {
        hasData:
          mistakes.length > 0 ||
          attempts.length > 0 ||
          hints.length > 0 ||
          masteryChanges.length > 0,
        hasMistakes: mistakes.length > 0,
        hasAttempts: attempts.length > 0,
        hasHints: hints.length > 0,
        hasMasteryChanges: masteryChanges.length > 0,
        hasLegacyEvidence: legacyEvidence > 0,
        dependencyRateAvailable: knownDependencyAttempts > 0
      }
    };
  }

  countDueReviews({ at = nowIso(), studentId = null } = {}) {
    const student = this.getStudent(studentId);
    const scope = this.tenantStudentScopeClause("m", student);
    const clause = scope.clause ? ` AND ${scope.clause}` : "";
    const parameters = [at, ...scope.parameters];
    return Number(
      this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM mistakes m
           LEFT JOIN review_schedule rs
             ON rs.mistake_id = m.id AND rs.active = 1
           WHERE COALESCE(rs.next_review_at, m.due_at, m.created_at) <= ?
             AND m.subject = 'math'
             AND ${QUESTION_IS_MISTAKE_SQL}${clause}`
        )
        .get(...parameters).count || 0
    );
  }

  isReportPeriodClosed(reportType, periodKey) {
    if (reportType !== "daily" && reportType !== "weekly") return true;
    return String(periodKey) < localDateKey(nowIso());
  }

  getReportSnapshot(reportType, periodKey, studentId = null) {
    if (!this.isReportPeriodClosed(reportType, periodKey)) return null;
    const student = this.getStudent(studentId);
    if (!student) return null;
    const row = this.db
      .prepare(
        `SELECT payload_json FROM report_snapshots
         WHERE student_id = ? AND report_type = ? AND period_key = ?`
      )
      .get(student.id, reportType, periodKey);
    if (!row) return null;
    try {
      return this.enrichReportUnitLabels(JSON.parse(row.payload_json));
    } catch {
      return null;
    }
  }

  collectHistoricalReportSnapshots({ studentId = null, textbook = null } = {}) {
    const student = this.getStudent(studentId);
    if (!student) return [];
    const currentTextbook = textbook || student.textbook;
    const activityRows = this.db
      .prepare(
        `SELECT m.created_at AS created_at FROM mistakes m
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT a.created_at FROM attempts a
           JOIN mistakes m ON m.id = a.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT h.created_at FROM hint_events h
           JOIN mistakes m ON m.id = h.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'
         UNION ALL
         SELECT e.created_at FROM mastery_evidence e
           JOIN mistakes m ON m.id = e.mistake_id
           WHERE m.student_id = ? AND m.subject = 'math'`
      )
      .all(student.id, student.id, student.id, student.id);
    const dateKeys = [
      ...new Set(
        activityRows
          .map((row) => row.created_at)
          .filter(Boolean)
          .map((value) => localDateKey(value))
      )
    ].sort();
    const closedPeriodCutoff = localDateKey(nowIso());
    const existing = new Set(
      this.db
        .prepare(
          `SELECT report_type, period_key FROM report_snapshots
           WHERE student_id = ?`
        )
        .all(student.id)
        .map((row) => `${row.report_type}:${row.period_key}`)
    );
    const snapshots = [];
    for (const dateKey of dateKeys) {
      if (dateKey >= closedPeriodCutoff) continue;
      const [year, month, day] = dateKey.split("-").map(Number);
      const dayStart = new Date(year, month - 1, day);
      const dayEnd = new Date(year, month - 1, day + 1);
      if (!existing.has(`daily:${dateKey}`)) {
        const payload = this.buildDailySummary({
          from: dayStart.toISOString(),
          to: dayEnd.toISOString(),
          at: dayEnd.toISOString(),
          studentId: student.id,
          useSnapshot: false
        });
        snapshots.push({
          reportType: "daily",
          periodKey: dateKey,
          payload: withTextbookScope(payload, currentTextbook)
        });
      }
      if (!existing.has(`weekly:${dateKey}`)) {
        const weeklyStart = new Date(year, month - 1, day - 6);
        const payload = this.buildWeeklyReport({
          from: weeklyStart.toISOString(),
          to: dayEnd.toISOString(),
          at: dayEnd.toISOString(),
          studentId: student.id,
          useSnapshot: false
        });
        snapshots.push({
          reportType: "weekly",
          periodKey: dateKey,
          payload: withTextbookScope(payload, currentTextbook)
        });
      }
    }
    return snapshots;
  }

  insertReportSnapshots(snapshots, { studentId, textbook, switchLogId }) {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO report_snapshots (
        student_id, report_type, period_key, textbook_id, textbook_label,
        payload_json, switch_log_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const timestamp = nowIso();
    for (const snapshot of snapshots) {
      insert.run(
        studentId,
        snapshot.reportType,
        snapshot.periodKey,
        textbook?.id ?? null,
        textbook?.displayName || "",
        JSON.stringify(snapshot.payload),
        switchLogId,
        timestamp
      );
    }
    return snapshots.length;
  }

  buildDailySummary({
    from,
    to,
    knowledgePoint = null,
    at = null,
    studentId = null,
    useSnapshot = true
  }) {
    if (useSnapshot) {
      const snapshot = this.getReportSnapshot(
        "daily",
        localDateKey(to),
        studentId
      );
      if (snapshot) return snapshot;
    }
    const summary = this.buildLearningSummary({
      from,
      to,
      knowledgePoint,
      studentId
    });
    const dueCount = this.countDueReviews({ at: at || to, studentId });
    const attempts = summary.totals.attempts;
    const hints = summary.totals.hints;
    const independentCorrect = summary.totals.independentCorrectAttempts;
    const sentences = [];
    if (attempts > 0) {
      sentences.push(
        `今天完成 ${attempts} 次作答，其中 ${summary.totals.correctAttempts} 次全部答对。`
      );
    }
    if (independentCorrect > 0) {
      sentences.push(`其中 ${independentCorrect} 次是独立答对。`);
    }
    if (hints > 0) {
      sentences.push(`今天使用了 ${hints} 次提示；提示帮助不计入独立掌握。`);
    }
    if (summary.masteryChanges.toMastered > 0) {
      sentences.push(
        `今天有 ${summary.masteryChanges.toMastered} 道题达到已掌握状态。`
      );
    }
    if (summary.masteryChanges.toRelearning > 0) {
      sentences.push(
        `今天有 ${summary.masteryChanges.toRelearning} 道题回到巩固阶段。`
      );
    }
    if (!attempts && !hints) {
      sentences.push("今天还没有作答或提示记录，暂时不能判断掌握变化。");
    }

    const nextStep =
      dueCount > 0
        ? `接下来可以先复习 ${dueCount} 道到期的题。`
        : attempts > 0
          ? "今天没有到期复习，可以休息一下，明天再巩固。"
          : "先选一道错题独立重做，日总结就会有内容。";

    const report = {
      ...summary,
      kind: "daily",
      hasData: summary.dataStatus.hasData,
      insufficientData: !summary.dataStatus.hasData,
      dueCount,
      childSummary: {
        headline:
          attempts > 0
            ? `今天完成了 ${attempts} 次作答`
            : hints > 0
              ? `今天有 ${hints} 次提示记录`
              : "今天还没有学习记录",
        sentences,
        nextStep
      },
      limitations: [
        ...(attempts === 0
          ? ["没有作答记录，无法判断今天的掌握变化。"]
          : []),
        ...(!summary.dataStatus.dependencyRateAvailable
          ? ["没有可用于判断独立作答与提示依赖的作答记录。"]
          : []),
        ...(summary.dataStatus.hasLegacyEvidence
          ? ["历史导入的掌握证据不计入今天的掌握变化统计。"]
          : [])
      ]
    };
    const student = this.getStudent(studentId);
    return withTextbookScope(report, student?.textbook, "当前教材");
  }

  buildFeedbackCalendar({ month, studentId = null }) {
    const bounds = shanghaiMonthBounds(month);
    const student = this.getStudent(studentId);
    const scope = this.tenantStudentScopeClause("m", student);
    const studentClause =
      " AND m.subject = 'math'" + (scope.clause ? ` AND ${scope.clause}` : "");
    const parameters = [bounds.from, bounds.to, ...scope.parameters];
    const attemptRows = this.db
      .prepare(
        `SELECT date(a.created_at, '+8 hours') AS day,
          COUNT(*) AS attempt_count,
          COUNT(DISTINCT a.mistake_id) AS completed_count
         FROM attempts a
         JOIN mistakes m ON m.id = a.mistake_id
         WHERE a.created_at >= ? AND a.created_at < ?${studentClause}
         GROUP BY day`
      )
      .all(...parameters);
    const latestRows = this.db
      .prepare(
        `WITH ranked AS (
          SELECT a.mistake_id,
            date(a.created_at, '+8 hours') AS day,
            a.outcome,
            a.is_correct,
            ROW_NUMBER() OVER (
              PARTITION BY date(a.created_at, '+8 hours'), a.mistake_id
              ORDER BY a.created_at DESC, a.id DESC
            ) AS row_no
          FROM attempts a
          JOIN mistakes m ON m.id = a.mistake_id
          WHERE a.created_at >= ? AND a.created_at < ?${studentClause}
        )
        SELECT day,
          SUM(
            CASE
              WHEN outcome = 'correct' THEN 1
              WHEN outcome IS NULL AND is_correct = 1 THEN 1
              ELSE 0
            END
          ) AS correct_count
        FROM ranked
        WHERE row_no = 1
        GROUP BY day`
      )
      .all(...parameters);
    const hintRows = this.db
      .prepare(
        `SELECT date(h.created_at, '+8 hours') AS day,
          COUNT(*) AS hint_count
         FROM hint_events h
         JOIN mistakes m ON m.id = h.mistake_id
         WHERE h.created_at >= ? AND h.created_at < ?${studentClause}
         GROUP BY day`
      )
      .all(...parameters);

    const attemptByDay = new Map(
      attemptRows.map((row) => [
        row.day,
        {
          attemptCount: row.attempt_count,
          completedCount: row.completed_count
        }
      ])
    );
    const correctByDay = new Map(
      latestRows.map((row) => [row.day, row.correct_count])
    );
    const hintByDay = new Map(
      hintRows.map((row) => [row.day, row.hint_count])
    );

    const days = bounds.days.map((date) => {
      const attempt = attemptByDay.get(date) || {};
      return {
        date,
        completedCount: attempt.completedCount || 0,
        correctCount: correctByDay.get(date) || 0,
        attemptCount: attempt.attemptCount || 0,
        hintCount: hintByDay.get(date) || 0,
        hasActivity: (attempt.attemptCount || 0) > 0
      };
    });
    const summary = days.reduce(
      (total, day) => ({
        checkInDays: total.checkInDays + (day.hasActivity ? 1 : 0),
        completedCount: total.completedCount + day.completedCount,
        correctCount: total.correctCount + day.correctCount
      }),
      { checkInDays: 0, completedCount: 0, correctCount: 0 }
    );

    return {
      month,
      today: shanghaiDateKey(),
      days,
      summary
    };
  }

  buildFeedbackDay({ date, studentId = null }) {
    const bounds = shanghaiDayBounds(date);
    const student = this.getStudent(studentId);
    const scope = this.tenantStudentScopeClause("m", student);
    const studentClause =
      " AND m.subject = 'math'" + (scope.clause ? ` AND ${scope.clause}` : "");
    const parameters = [bounds.from, bounds.to, ...scope.parameters];
    const rows = this.db
      .prepare(
        `SELECT a.mistake_id,
          a.created_at,
          a.outcome,
          a.is_correct,
          m.question,
          m.knowledge_point,
          m.curriculum_status,
          m.curriculum_point_id,
          cp.unit_id,
          tu.title AS unit_title,
          tu.teaching_unit_no
         FROM attempts a
         JOIN mistakes m ON m.id = a.mistake_id
         LEFT JOIN curriculum_points cp ON cp.id = m.curriculum_point_id
         LEFT JOIN textbook_units tu ON tu.id = cp.unit_id
         WHERE a.created_at >= ? AND a.created_at < ?${studentClause}
         ORDER BY a.created_at DESC, a.id DESC`
      )
      .all(...parameters);
    const hintRows = this.db
      .prepare(
        `SELECT h.mistake_id, COUNT(*) AS hint_count
         FROM hint_events h
         JOIN mistakes m ON m.id = h.mistake_id
         WHERE h.created_at >= ? AND h.created_at < ?${studentClause}
         GROUP BY h.mistake_id`
      )
      .all(...parameters);
    const hintByMistake = new Map(
      hintRows.map((row) => [row.mistake_id, row.hint_count])
    );

    const grouped = new Map();
    for (const row of rows) {
      if (!grouped.has(row.mistake_id)) {
        const unitMapped =
          row.curriculum_status === "mapped" &&
          Boolean(row.curriculum_point_id) &&
          Boolean(row.unit_title);
        grouped.set(row.mistake_id, {
          mistakeId: row.mistake_id,
          question: row.question,
          knowledgePoint: row.knowledge_point || "待归类",
          unitTitle: unitMapped ? row.unit_title : "",
          teachingUnitNo: unitMapped ? row.teaching_unit_no ?? null : null,
          unitMapped,
          attemptCount: 0,
          hintCount: hintByMistake.get(row.mistake_id) || 0,
          lastOutcome: normalizeAttemptOutcome(row.outcome, row.is_correct),
          lastAt: row.created_at
        });
      }
      grouped.get(row.mistake_id).attemptCount += 1;
    }

    const items = [...grouped.values()].sort((left, right) =>
      right.lastAt.localeCompare(left.lastAt)
    );
    const correctCount = items.filter(
      (item) => item.lastOutcome === "correct"
    ).length;
    return {
      date,
      summary: {
        completedCount: items.length,
        attemptCount: items.reduce(
          (sum, item) => sum + item.attemptCount,
          0
        ),
        correctCount,
        needsCorrectionCount: items.length - correctCount
      },
      items
    };
  }

  buildWeeklyReport({
    from,
    to,
    knowledgePoint = null,
    at = null,
    studentId = null,
    useSnapshot = true
  }) {
    if (useSnapshot) {
      const snapshot = this.getReportSnapshot(
        "weekly",
        localDateKey(to),
        studentId
      );
      if (snapshot) return snapshot;
    }
    const summary = this.buildLearningSummary({
      from,
      to,
      knowledgePoint,
      studentId
    });
    const dueCount = this.countDueReviews({ at: at || to, studentId });
    const statements = [];
    if (summary.totals.attempts > 0) {
      statements.push({
        text: `本周完成 ${summary.totals.attempts} 次作答，其中 ${summary.totals.correctAttempts} 次全部答对。`,
        basis: { metric: "attempts", value: summary.totals.attempts }
      });
      statements.push({
        text: `独立答对 ${summary.totals.independentCorrectAttempts} 次，提示后答对 ${summary.totals.hintDependentCorrectAttempts} 次。`,
        basis: {
          metric: "independentCorrectAttempts",
          value: summary.totals.independentCorrectAttempts
        }
      });
    }
    if (summary.totals.hints > 0) {
      statements.push({
        text: `本周共使用 ${summary.totals.hints} 次提示。`,
        basis: { metric: "hints", value: summary.totals.hints }
      });
    }
    if (summary.masteryChanges.toMastered > 0) {
      statements.push({
        text: `本周有 ${summary.masteryChanges.toMastered} 道题进入已掌握状态。`,
        basis: {
          metric: "toMastered",
          value: summary.masteryChanges.toMastered
        }
      });
    }
    if (summary.masteryChanges.toRelearning > 0) {
      statements.push({
        text: `本周有 ${summary.masteryChanges.toRelearning} 道题回到巩固阶段。`,
        basis: {
          metric: "toRelearning",
          value: summary.masteryChanges.toRelearning
        }
      });
    }

    const report = {
      ...summary,
      kind: "weekly",
      hasData: summary.dataStatus.hasData,
      insufficientData: !summary.dataStatus.hasData,
      dueCount,
      parentReport: {
        statements,
        summaryText: statements.map((statement) => statement.text).join(" "),
        limitations: [
          ...(summary.totals.attempts === 0
            ? ["本周没有作答记录，无法判断掌握变化。"]
            : []),
          ...(summary.dependency.knownAttempts > 0 &&
          summary.dependency.knownAttempts < 3
            ? ["本周可用于判断提示依赖的作答少于 3 次，比例仅供事实参考。"]
            : []),
          ...(summary.dependency.knownAttempts === 0
            ? ["本周没有可用于判断提示依赖的作答记录。"]
            : []),
          ...(summary.dataStatus.hasLegacyEvidence
            ? ["历史导入的掌握证据不计入本周掌握变化统计。"]
            : [])
        ],
        knowledgePoints: summary.knowledgePoints,
        masteryChanges: summary.masteryChanges.items
      }
    };
    const student = this.getStudent(studentId);
    return withTextbookScope(report, student?.textbook, "当前教材");
  }

  addDemoData() {
    assertToolWriteAllowed();
    const existing = this.getDashboard().stats.total;
    if (existing > 0) {
      return { added: 0 };
    }

    const samples = [
      {
        question:
          "一件商品原价 240 元，先涨价 20%，再降价 20%。现在的价格是多少元？",
        studentAnswer: "240元",
        correctAnswer: "230.4元",
        analysis:
          "涨价和降价对应的单位“1”不同。应依次计算 240×(1+20%)，再乘 (1-20%)。",
        knowledgePoint: "百分数",
        errorType: "单位“1”找错"
      },
      {
        question:
          "一个圆形花坛的直径是 8 米，在花坛周围修一条宽 1 米的小路。小路的面积是多少平方米？",
        studentAnswer: "28.26平方米",
        correctAnswer: "28.26平方米",
        analysis:
          "先分别求外圆和内圆面积，再用外圆面积减内圆面积。半径要先加 1 米。",
        knowledgePoint: "圆",
        errorType: "半径变化漏算"
      },
      {
        question:
          "把 3/4 升果汁平均倒入 3 个杯子，每杯有多少升？",
        studentAnswer: "9/4升",
        correctAnswer: "1/4升",
        analysis:
          "平均分求每份，应该用总量除以份数，即 3/4÷3。",
        knowledgePoint: "分数乘除法",
        errorType: "乘除法意义混淆"
      },
      {
        question:
          "甲数和乙数的比是 2:3，乙数是 18，甲数是多少？",
        studentAnswer: "27",
        correctAnswer: "12",
        analysis: "乙数对应 3 份，先求每份 18÷3=6，再求甲数 6×2=12。",
        knowledgePoint: "比和比例",
        errorType: "前后项对应反了"
      },
      {
        question:
          "一个圆柱的底面半径是 2 厘米，高是 5 厘米，它的体积是多少立方厘米？（π 取 3.14）",
        studentAnswer: "",
        correctAnswer: "62.8立方厘米",
        analysis: "圆柱体积 V=πr²h，先算 3.14×2×2，再乘高 5。",
        knowledgePoint: "圆柱与圆锥",
        errorType: "不会做"
      }
    ];

    for (const sample of samples) {
      this.createMistake(sample);
    }
    return { added: samples.length };
  }

  close() {
    this.db.close();
  }
}

export function createRepository(filePath, options) {
  return new LearningRepository(filePath, options);
}
